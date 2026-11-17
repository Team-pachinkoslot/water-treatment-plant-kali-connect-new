// 中継サーバーの検査ロジック。外部パッケージに依存しない(ルートの vitest から単体テストする)。
// 接続先(ホスト・ユーザー・鍵)は環境変数だけで決まり、ブラウザからのメッセージでは変えられない。
// 複数ユーザー(RELAY_AUTH_MODE=token)のときは、接続してきたユーザーの id も、署名つきトークンから決める。
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";

/** §2 の上限。変える場合は docs/live-terminal.md も直す */
export const LIMITS = Object.freeze({
  maxConnections: 3,
  idleMs: 10 * 60_000,
  maxSessionMs: 60 * 60_000,
  /** 1メッセージの入力(data)の上限。UTF-8 のバイト数で数える */
  maxInputBytes: 4096,
  /** WebSocket の1フレームの上限。JSON のエスケープで data より大きくなる分を見込む */
  maxFrameBytes: 32 * 1024,
  minCols: 2,
  maxCols: 500,
  minRows: 1,
  maxRows: 200,
});

export const DEFAULTS = Object.freeze({
  sshPort: 22,
  sshUser: "trainee",
  relayPort: 3001,
  allowedOrigin: "http://localhost:3000",
  /** 複数ユーザーのときの Kali のアカウント名の接頭辞(user01 → lab_user01) */
  userPrefix: "lab_",
  /** 全体の同時接続の上限(RELAY_AUTH_MODE=token のとき) */
  maxSessions: 5,
});

/** 認証の仕方。none: ローカル専用(これまでどおり) / token: 画面が発行する署名つきトークン */
export const AUTH_MODES = Object.freeze(["none", "token"]);
/** 接続してから、正しい auth が届くまでに待つ時間 */
export const AUTH_TIMEOUT_MS = 5000;
/** 接続トークンの用途(画面側の署名と一致させる) */
export const RELAY_TOKEN_PURPOSE = "lab-relay";
/** ユーザーID の形式(画面側の LAB_USERS と同じ) */
export const USER_ID_PATTERN = /^[a-z0-9]{3,16}$/;
/** 接続トークンの秘密の値の最小の長さ(バイト) */
export const TOKEN_SECRET_MIN_BYTES = 32;

const USER_PATTERN = /^[a-z_][a-z0-9_-]{0,31}$/;

function port(value, fallback, name, errors) {
  if (value === undefined || value === "") return fallback;
  const n = Number(value);
  if (!/^\d+$/.test(String(value)) || !Number.isInteger(n) || n < 1 || n > 65535) {
    errors.push(`${name} は 1〜65535 のポート番号にしてください(現在: ${value})。`);
    return fallback;
  }
  return n;
}

/** RELAY_ALLOWED_ORIGIN はカンマ区切りで複数指定できる。各値は「スキーム://ホスト[:ポート]」の形 */
export function parseAllowedOrigins(value, errors = []) {
  const raw = value === undefined || value.trim() === "" ? DEFAULTS.allowedOrigin : value;
  const origins = [];
  for (const item of raw.split(",").map(s => s.trim()).filter(Boolean)) {
    let origin;
    try { origin = new URL(item).origin; } catch { origin = "null"; }
    if (origin === "null" || origin !== item.replace(/\/$/, "") || !/^https?:$/.test(new URL(item).protocol)) {
      errors.push(`RELAY_ALLOWED_ORIGIN の「${item}」は http://localhost:3000 のような形で指定してください(パスは付けません)。`);
      continue;
    }
    origins.push(origin);
  }
  if (!origins.length && !errors.length) errors.push("RELAY_ALLOWED_ORIGIN に、画面のURLのオリジン(例: http://localhost:3000)を指定してください。");
  return [...new Set(origins)];
}

/**
 * 環境変数から設定を作る。ファイルの読み取りは deps で差し替えられる(テスト用)。
 * 戻り値: { ok: true, config } または { ok: false, errors: string[] }
 */
export function loadConfig(env, deps) {
  const errors = [];
  const host = (env.LAB_SSH_HOST ?? "").trim();
  if (!host) errors.push("LAB_SSH_HOST が未設定です。Kali の IP アドレス(ホストオンリーのネットワーク側)を指定してください。");
  else if (isIP(host) === 0) errors.push(`LAB_SSH_HOST には IP アドレスを指定してください(現在: ${host})。`);
  const sshPort = port(env.LAB_SSH_PORT, DEFAULTS.sshPort, "LAB_SSH_PORT", errors);
  const user = (env.LAB_SSH_USER ?? "").trim() || DEFAULTS.sshUser;
  if (!USER_PATTERN.test(user)) errors.push(`LAB_SSH_USER の形式が正しくありません(現在: ${user})。`);
  else if (user === "root") errors.push("LAB_SSH_USER に root は指定できません。sudo のない演習用ユーザー(例: trainee)を指定してください。");
  const keyPath = (env.LAB_SSH_KEY_PATH ?? "").trim();
  let privateKey;
  if (!keyPath) errors.push("LAB_SSH_KEY_PATH が未設定です。Kali の trainee に登録した秘密鍵(ed25519)のパスを指定してください。");
  else {
    try { privateKey = deps.readFile(keyPath); }
    catch (error) { errors.push(`LAB_SSH_KEY_PATH の秘密鍵を読めません: ${keyPath}(${error?.code ?? "読み取りエラー"})。パスと読み取り権限を確認してください。`); }
    if (privateKey !== undefined && !/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(privateKey.toString("utf8"))) {
      errors.push(`LAB_SSH_KEY_PATH のファイルは秘密鍵ではないようです: ${keyPath}(公開鍵 .pub ではなく、秘密鍵のファイルを指定してください)。`);
      privateKey = undefined;
    }
  }
  const relayPort = port(env.RELAY_PORT, DEFAULTS.relayPort, "RELAY_PORT", errors);
  const allowedOrigins = parseAllowedOrigins(env.RELAY_ALLOWED_ORIGIN, errors);
  const knownHostsPath = (env.LAB_SSH_KNOWN_HOSTS_PATH ?? "").trim() || deps.defaultKnownHostsPath;
  const auth = loadAuthConfig(env, allowedOrigins, errors);
  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    config: Object.freeze({
      ssh: Object.freeze({ host, port: sshPort, username: user, privateKey, keyPath }),
      relay: Object.freeze({ host: "127.0.0.1", port: relayPort, allowedOrigins: Object.freeze(allowedOrigins) }),
      auth,
      knownHostsPath,
    }),
  };
}

/** RELAY_ALLOWED_USERS(カンマ区切りのユーザーID)。中継サーバーが接続を許すユーザーの一覧 */
export function parseAllowedUsers(value, errors = []) {
  const ids = [];
  for (const item of String(value ?? "").split(",").map(s => s.trim()).filter(Boolean)) {
    if (!USER_ID_PATTERN.test(item)) { errors.push(`RELAY_ALLOWED_USERS の「${item}」は、英小文字と数字の3〜16文字にしてください。`); continue; }
    ids.push(item);
  }
  if (!ids.length && !errors.length) errors.push("RELAY_ALLOWED_USERS に、接続を許すユーザーID(カンマ区切り)を指定してください。");
  return [...new Set(ids)];
}

/** Kali のアカウント名。認証済みのユーザーID だけから決める(ブラウザからは指定できない) */
export function labUsername(prefix, userId) {
  if (!USER_ID_PATTERN.test(userId)) return null;
  const name = `${prefix}${userId}`;
  return USER_PATTERN.test(name) ? name : null;
}

/** 認証と上限の設定。RELAY_AUTH_MODE=none のときは、これまでどおりローカル専用として扱う */
function loadAuthConfig(env, allowedOrigins, errors) {
  const mode = (env.RELAY_AUTH_MODE ?? "none").trim() || "none";
  if (!AUTH_MODES.includes(mode)) {
    errors.push(`RELAY_AUTH_MODE は ${AUTH_MODES.join(" または ")} にしてください(現在: ${mode})。`);
    return undefined;
  }
  const maxSessions = port(env.RELAY_MAX_SESSIONS, DEFAULTS.maxSessions, "RELAY_MAX_SESSIONS", errors);
  if (maxSessions > 50) errors.push("RELAY_MAX_SESSIONS は 50 以下にしてください。");
  if (mode === "none") {
    // ローカル専用の使い方。画面が localhost:3000 のときだけ有効にする。
    const others = allowedOrigins.filter(origin => origin !== DEFAULTS.allowedOrigin);
    if (others.length) {
      errors.push(`RELAY_AUTH_MODE=none は ${DEFAULTS.allowedOrigin} からの接続だけで使えます。公開用のURL(${others.join(", ")})を許可するときは RELAY_AUTH_MODE=token を設定してください。`);
    }
    return Object.freeze({ mode, maxSessions, allowedUsers: Object.freeze([]), userPrefix: DEFAULTS.userPrefix, tokenSecret: undefined });
  }
  const secret = (env.RELAY_TOKEN_SECRET ?? "").trim();
  let tokenSecret;
  if (!secret) errors.push("RELAY_TOKEN_SECRET が未設定です。画面(Vercel)と同じ値を設定してください。");
  else if (Buffer.byteLength(secret, "utf8") < TOKEN_SECRET_MIN_BYTES) errors.push(`RELAY_TOKEN_SECRET は ${TOKEN_SECRET_MIN_BYTES} 文字以上の乱数にしてください。`);
  else tokenSecret = Buffer.from(secret, "utf8");
  const allowedUsers = parseAllowedUsers(env.RELAY_ALLOWED_USERS, errors);
  const userPrefix = (env.RELAY_USER_PREFIX ?? DEFAULTS.userPrefix).trim() || DEFAULTS.userPrefix;
  for (const id of allowedUsers) {
    if (!labUsername(userPrefix, id)) errors.push(`RELAY_USER_PREFIX と ユーザーID から作る Kali のアカウント名が正しくありません: ${userPrefix}${id}`);
  }
  return Object.freeze({ mode, maxSessions, allowedUsers: Object.freeze(allowedUsers), userPrefix, tokenSecret });
}

/**
 * 画面が発行した接続トークンを確かめる。形式は <base64url(JSON)>.<base64url(HMAC-SHA256)>。
 * 戻り値: { ok: true, userId, jti, exp } または { ok: false, reason }
 */
export function verifyRelayToken(secret, token, now = Date.now()) {
  if (!Buffer.isBuffer(secret) || secret.length < TOKEN_SECRET_MIN_BYTES) return { ok: false, reason: "secret" };
  if (typeof token !== "string" || token.length < 8 || token.length > 1024) return { ok: false, reason: "format" };
  const dot = token.indexOf(".");
  if (dot <= 0 || token.indexOf(".", dot + 1) !== -1) return { ok: false, reason: "format" };
  const body = token.slice(0, dot);
  const signature = token.slice(dot + 1);
  if (!/^[A-Za-z0-9_-]+$/.test(body) || !/^[A-Za-z0-9_-]{43}$/.test(signature)) return { ok: false, reason: "format" };
  const expected = createHmac("sha256", secret).update(`${RELAY_TOKEN_PURPOSE}.${body}`, "utf8").digest("base64url");
  if (expected.length !== signature.length || !timingSafeEqual(Buffer.from(expected), Buffer.from(signature))) return { ok: false, reason: "signature" };
  let payload;
  try { payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8")); } catch { return { ok: false, reason: "format" }; }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return { ok: false, reason: "format" };
  if (typeof payload.u !== "string" || !USER_ID_PATTERN.test(payload.u)) return { ok: false, reason: "user" };
  if (typeof payload.jti !== "string" || !/^[A-Za-z0-9_-]{8,64}$/.test(payload.jti)) return { ok: false, reason: "jti" };
  if (!Number.isFinite(payload.exp) || payload.exp <= now) return { ok: false, reason: "expired" };
  // 期限が長すぎるトークン(発行側の設定ミス)も受け付けない
  if (payload.exp - now > 10 * 60_000) return { ok: false, reason: "expired" };
  return { ok: true, userId: payload.u, jti: payload.jti, exp: payload.exp };
}

/** 使用済みの識別子(jti)。期限まで覚えておき、再利用を拒否する */
export class UsedTokenStore {
  #used = new Map();
  constructor(max = 10_000) { this.max = max; }
  get size() { return this.#used.size; }
  /** 初めて使う jti なら true。すでに使われていれば false */
  tryUse(jti, expiresAt, now = Date.now()) {
    for (const [key, exp] of this.#used) if (exp <= now) this.#used.delete(key);
    if (this.#used.has(jti)) return false;
    if (this.#used.size >= this.max) return false;
    this.#used.set(jti, expiresAt);
    return true;
  }
}

/** 認証に失敗した接続元に待ち時間を入れる(連続した試行を鈍らせる) */
export class AuthBackoff {
  #hits = new Map();
  constructor({ windowMs = 10 * 60_000, baseMs = 500, maxMs = 5000, limit = 10, max = 2000 } = {}) {
    Object.assign(this, { windowMs, baseMs, maxMs, limit, max });
  }
  #entry(key, now) {
    const current = this.#hits.get(key);
    if (current && now - current.since < this.windowMs) return current;
    if (this.#hits.size >= this.max) this.#hits.clear();
    const fresh = { count: 0, since: now };
    this.#hits.set(key, fresh);
    return fresh;
  }
  /** 次の試行を処理する前に待つ時間(ミリ秒) */
  penalty(key, now = Date.now()) {
    const { count } = this.#entry(key, now);
    return count === 0 ? 0 : Math.min(this.maxMs, this.baseMs * 2 ** Math.min(count - 1, 8));
  }
  /** 失敗を1回数え、次に待たせる時間を返す */
  fail(key, now = Date.now()) {
    const entry = this.#entry(key, now);
    entry.count++;
    return Math.min(this.maxMs, this.baseMs * 2 ** Math.min(entry.count - 1, 8));
  }
  blocked(key, now = Date.now()) { return this.#entry(key, now).count >= this.limit; }
  reset(key) { this.#hits.delete(key); }
}

/** Origin ヘッダーが許可リストと完全に一致するときだけ true。ヘッダーがない接続(ブラウザ以外)も拒否する */
export function isOriginAllowed(origin, allowedOrigins) {
  if (typeof origin !== "string" || origin === "" || origin === "null") return false;
  return allowedOrigins.includes(origin);
}

/**
 * ブラウザからのメッセージを検査する。許可するのは input と resize だけで、決められたキー以外を含むものは拒否する。
 * 戻り値: { ok: true, message } または { ok: false, reason }
 */
export function parseClientMessage(raw, isBinary = false) {
  if (isBinary) return { ok: false, reason: "テキスト以外のメッセージは受け付けません。" };
  const text = typeof raw === "string" ? raw : Buffer.isBuffer(raw) ? raw.toString("utf8") : null;
  if (text === null) return { ok: false, reason: "メッセージの形式が正しくありません。" };
  if (Buffer.byteLength(text, "utf8") > LIMITS.maxFrameBytes) return { ok: false, reason: "メッセージが大きすぎます。" };
  let value;
  try { value = JSON.parse(text); } catch { return { ok: false, reason: "メッセージが JSON ではありません。" }; }
  if (!value || typeof value !== "object" || Array.isArray(value)) return { ok: false, reason: "メッセージの形式が正しくありません。" };
  const keys = Object.keys(value).sort().join(",");
  if (value.type === "input") {
    if (keys !== "data,type") return { ok: false, reason: "input には type と data だけを指定してください。" };
    if (typeof value.data !== "string" || value.data.length === 0) return { ok: false, reason: "input の data は空でない文字列にしてください。" };
    if (Buffer.byteLength(value.data, "utf8") > LIMITS.maxInputBytes) return { ok: false, reason: `1回の入力は ${LIMITS.maxInputBytes} バイトまでです。` };
    return { ok: true, message: { type: "input", data: value.data } };
  }
  if (value.type === "auth") {
    if (keys !== "token,type") return { ok: false, reason: "auth には type と token だけを指定してください。" };
    if (typeof value.token !== "string" || value.token.length < 8 || value.token.length > 1024 || !/^[A-Za-z0-9_.-]+$/.test(value.token)) {
      return { ok: false, reason: "auth の token の形式が正しくありません。" };
    }
    return { ok: true, message: { type: "auth", token: value.token } };
  }
  if (value.type === "resize") {
    if (keys !== "cols,rows,type") return { ok: false, reason: "resize には type・cols・rows だけを指定してください。" };
    const { cols, rows } = value;
    if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < LIMITS.minCols || cols > LIMITS.maxCols || rows < LIMITS.minRows || rows > LIMITS.maxRows) {
      return { ok: false, reason: `resize の cols は ${LIMITS.minCols}〜${LIMITS.maxCols}、rows は ${LIMITS.minRows}〜${LIMITS.maxRows} の整数にしてください。` };
    }
    return { ok: true, message: { type: "resize", cols, rows } };
  }
  return { ok: false, reason: "未対応のメッセージです(input・resize・auth だけを受け付けます)。" };
}

export const outputMessage = data => JSON.stringify({ type: "output", data });
export const statusMessage = (state, message) => JSON.stringify({ type: "status", state, ...(message ? { message } : {}) });

/** 同時接続数の上限 */
export class ConnectionLimiter {
  #active = 0;
  constructor(max = LIMITS.maxConnections) { this.max = max; }
  get active() { return this.#active; }
  tryAcquire() {
    if (this.#active >= this.max) return false;
    this.#active++;
    return true;
  }
  release() { if (this.#active > 0) this.#active--; }
}

/** 無操作の切断と、1接続の最長時間。timers は差し替えられる(テスト用) */
export class SessionTimers {
  #idle; #max; #done = false;
  constructor({ idleMs = LIMITS.idleMs, maxMs = LIMITS.maxSessionMs, onExpire, timers = globalThis }) {
    this.idleMs = idleMs; this.onExpire = onExpire; this.timers = timers;
    this.#max = timers.setTimeout(() => this.#expire("max"), maxMs);
    this.touch();
  }
  /** ブラウザからの操作(入力・画面サイズの変更)があったときに呼ぶ */
  touch() {
    if (this.#done) return;
    if (this.#idle !== undefined) this.timers.clearTimeout(this.#idle);
    this.#idle = this.timers.setTimeout(() => this.#expire("idle"), this.idleMs);
  }
  #expire(reason) {
    if (this.#done) return;
    this.stop();
    this.onExpire(reason);
  }
  stop() {
    this.#done = true;
    this.timers.clearTimeout(this.#idle);
    this.timers.clearTimeout(this.#max);
  }
}

/** OpenSSH と同じ表記(SHA256:<base64>)のホスト鍵の指紋 */
export function hostKeyFingerprint(key) {
  return `SHA256:${createHash("sha256").update(key).digest("base64").replace(/=+$/, "")}`;
}

/**
 * ホスト鍵の確認(初回に記録し、次回から一致を確認する)。store は { read(): object, write(object) }。
 * 戻り値: "recorded"(初回・記録した) / "trusted"(一致) / "mismatch"(変わっている)
 */
export function verifyHostKey(store, hostId, fingerprint) {
  const known = store.read();
  const saved = known[hostId];
  if (saved === undefined) {
    store.write({ ...known, [hostId]: fingerprint });
    return "recorded";
  }
  return saved === fingerprint ? "trusted" : "mismatch";
}

/** SSH のエラーを、画面に表示する説明に置き換える。詳細(スタックなど)はブラウザに送らない */
export function describeSshError(error, { host, port, username }) {
  const code = error?.code;
  const level = error?.level;
  const text = String(error?.message ?? "");
  if (code === "ECONNREFUSED") return `Kali(${host}:${port})の SSH に接続を拒否されました。Kali で sshd が動いているか確認してください。`;
  if (code === "EHOSTUNREACH" || code === "ENETUNREACH" || code === "ETIMEDOUT" || /Timed out while waiting for handshake/i.test(text)) return `Kali(${host}:${port})に届きません。VM が起動しているか、ホストオンリーのネットワークと LAB_SSH_HOST を確認してください。`;
  if (level === "client-authentication" || /authentication methods failed/i.test(text)) return `${username} の鍵認証に失敗しました。Kali の ~${username}/.ssh/authorized_keys に公開鍵が登録されているか確認してください。`;
  if (level === "client-timeout") return "Kali からの応答がなく、接続を閉じました。";
  return "Kali との SSH 接続でエラーが起きました。中継サーバーのログを確認してください。";
}
