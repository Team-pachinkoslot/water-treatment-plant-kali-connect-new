// ICS LAB 実機ターミナルの中継サーバー(ローカル専用)。
// ブラウザ(xterm.js) ⇄ WebSocket ws://127.0.0.1:<RELAY_PORT> ⇄ SSH ⇄ Kali の演習用ユーザーのシェル(PTY)
//
// - 待ち受けは 127.0.0.1 のみ。Origin が RELAY_ALLOWED_ORIGIN と一致しない接続は拒否する。
// - 接続先・ユーザー・鍵は環境変数だけで決まる。ブラウザからは input と resize しか送れない。
// - ログには接続・切断・エラーだけを記録し、入力した内容・出力は記録しない。
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { WebSocketServer } from "ws";
import {
  AUTH_TIMEOUT_MS, AuthBackoff, LIMITS, ConnectionLimiter, SessionTimers, UsedTokenStore,
  describeSshError, hostKeyFingerprint, isOriginAllowed, labUsername,
  loadConfig, outputMessage, parseClientMessage, statusMessage, verifyHostKey, verifyRelayToken,
} from "./lib.mjs";

const here = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_KNOWN_HOSTS_PATH = resolve(here, "../../.local/terminal-relay/known_hosts.json");
/** WebSocket の送信待ちがこれを超えたら、SSH からの読み取りを一時停止する */
const BACKPRESSURE_BYTES = 1024 * 1024;

/** 接続・切断・エラーだけを1行の JSON で記録する */
export function createLogger(write = line => console.log(line)) {
  return (event, fields = {}) => write(JSON.stringify({ at: new Date().toISOString(), event, ...fields }));
}

/** ホスト鍵の記録ファイル(JSON)。中継サーバーを動かすPCの .local/ に置く(Git の管理対象外) */
export function fileKnownHostStore(path) {
  return {
    read() {
      try { return JSON.parse(readFileSync(path, "utf8")); }
      catch (error) { if (error?.code === "ENOENT") return {}; throw error; }
    },
    write(value) {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      const tmp = `${path}.${process.pid}.tmp`;
      writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
      renameSync(tmp, path);
    },
  };
}

/**
 * ssh2 で Kali の対話シェル(PTY)を開く。戻り値はテスト用の差し替えと同じ形:
 * { write(data), resize(cols, rows), pause(), resume(), close(), onData(cb), onClose(cb) }
 */
export async function openSshShell({ ssh, size, knownHosts, log, connectionId }) {
  const { Client } = (await import("ssh2")).default;
  return new Promise((resolvePromise, rejectPromise) => {
    const conn = new Client();
    const hostId = `[${ssh.host}]:${ssh.port}`;
    let hostKeyMismatch = false;
    let settled = false;
    const fail = error => {
      if (settled) return;
      settled = true;
      conn.end();
      rejectPromise(hostKeyMismatch ? Object.assign(new Error("host key mismatch"), { code: "HOST_KEY_MISMATCH" }) : error);
    };
    conn.on("error", fail);
    conn.on("close", () => fail(Object.assign(new Error("SSH connection closed"), { code: "SSH_CLOSED" })));
    conn.on("ready", () => {
      conn.shell({ term: "xterm-256color", cols: size.cols, rows: size.rows }, (error, stream) => {
        if (error) return fail(error);
        settled = true;
        stream.setEncoding("utf8"); // マルチバイト文字がチャンクの境目で割れないようにする
        stream.stderr.setEncoding("utf8");
        const dataListeners = []; const closeListeners = [];
        // 受け取り側が onData を登録するまでに届いた出力(プロンプト・MOTD)は取っておき、登録時に渡す
        const early = [];
        const emit = chunk => { if (dataListeners.length) dataListeners.forEach(cb => cb(chunk)); else early.push(chunk); };
        stream.on("data", emit);
        stream.stderr.on("data", emit);
        let closed = false;
        const onClosed = () => { if (closed) return; closed = true; conn.end(); closeListeners.forEach(cb => cb()); };
        stream.on("close", onClosed);
        conn.on("close", onClosed);
        resolvePromise({
          write: data => stream.write(data),
          resize: (cols, rows) => stream.setWindow(rows, cols, 0, 0),
          pause: () => stream.pause(),
          resume: () => stream.resume(),
          close: () => { stream.close(); conn.end(); },
          onData: cb => { dataListeners.push(cb); early.splice(0).forEach(chunk => cb(chunk)); },
          onClose: cb => { closeListeners.push(cb); if (closed) queueMicrotask(cb); },
        });
      });
    });
    conn.connect({
      host: ssh.host,
      port: ssh.port,
      username: ssh.username,
      privateKey: ssh.privateKey,
      // パスワード・キーボード対話・エージェントは使わない(鍵認証だけ)
      tryKeyboard: false,
      readyTimeout: 10_000,
      keepaliveInterval: 30_000,
      hostVerifier: key => {
        const fingerprint = hostKeyFingerprint(key);
        let result;
        try { result = verifyHostKey(knownHosts, hostId, fingerprint); }
        catch (error) { log("error", { id: connectionId, reason: "known_hosts_unreadable", detail: String(error?.message ?? error) }); return false; }
        if (result === "recorded") log("host_key_recorded", { id: connectionId, host: hostId, fingerprint });
        if (result === "mismatch") { hostKeyMismatch = true; log("error", { id: connectionId, reason: "host_key_mismatch", host: hostId, fingerprint }); }
        return result !== "mismatch";
      },
    });
  });
}

/**
 * 中継サーバーを作る。openShell と log は差し替えられる(テスト用)。
 * listen() で 127.0.0.1 だけに待ち受ける。
 *
 * config.auth.mode が "token" のときは、WebSocket がつながった直後の最初のメッセージ
 * ({ type: "auth", token }) を確かめてから SSH を開く。接続先の Kali のアカウントは、
 * 認証済みのユーザーID だけから決める(ブラウザからは指定できない)。
 */
export function createRelayServer({ config, openShell = openSshShell, log = createLogger(), knownHosts = fileKnownHostStore(config.knownHostsPath), limits = LIMITS, timers = globalThis }) {
  const auth = config.auth;
  const tokenMode = auth?.mode === "token";
  const maxSessions = auth?.maxSessions ?? limits.maxConnections;
  const limiter = new ConnectionLimiter(maxSessions);
  /** 1ユーザー 1接続。userId → いまの接続 */
  const byUser = new Map();
  const usedTokens = new UsedTokenStore();
  const backoff = new AuthBackoff();
  /** 認証を待っている接続の数(認証前の接続で枠を埋め尽くされないようにする) */
  let pending = 0;
  const sleep = ms => new Promise(resolve => { if (ms > 0) timers.setTimeout(resolve, ms); else resolve(); });
  const sockets = new Set();
  const wss = new WebSocketServer({ noServer: true, maxPayload: limits.maxFrameBytes, perMessageDeflate: false, clientTracking: false });
  const http = createServer((req, res) => {
    // WebSocket 以外の要求には何も返さない(画面やAPIは持たない)
    res.writeHead(426, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
    res.end("WebSocket only\n");
  });
  const reject = (socket, status, text) => {
    socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  };

  http.on("upgrade", (req, socket, head) => {
    const origin = req.headers.origin;
    const path = new URL(req.url ?? "/", "http://relay.invalid").pathname;
    if (path !== "/" && path !== "/terminal") { log("rejected", { reason: "path", path }); return reject(socket, 404, "Not Found"); }
    if (!isOriginAllowed(origin, config.relay.allowedOrigins)) { log("rejected", { reason: "origin", origin: origin ?? null }); return reject(socket, 403, "Forbidden"); }
    wss.handleUpgrade(req, socket, head, ws => handleConnection(ws, req));
  });

  function handleConnection(ws, req) {
    const id = randomUUID().slice(0, 8);
    const remote = req.socket.remoteAddress ?? "unknown";
    sockets.add(ws);
    ws.on("close", () => sockets.delete(ws));
    const send = data => { if (ws.readyState === ws.OPEN) ws.send(data); };
    let shell; let closed = false; let reason = "client_closed";
    let size = { cols: 80, rows: 24 };
    let sessionTimers = null;
    let authTimer;
    let authed = !tokenMode;
    let userId = null;
    let acquired = false;
    let counted = false;
    let denying = false;
    /** ログに出すのは接続の識別子とユーザーID だけ(入力した内容・トークンは出さない) */
    const who = () => (userId ? { id, user: userId } : { id });
    const finish = (code, text, why) => {
      if (closed) return;
      closed = true; reason = why ?? reason;
      timers.clearTimeout(authTimer);
      sessionTimers?.stop();
      if (counted) { pending--; counted = false; }
      if (acquired) { limiter.release(); acquired = false; }
      if (userId && byUser.get(userId)?.ws === ws) byUser.delete(userId);
      shell?.close();
      if (text) send(statusMessage(code === 1000 ? "offline" : "error", text));
      if (ws.readyState === ws.OPEN || ws.readyState === ws.CONNECTING) ws.close(code, why?.slice(0, 100));
      log("disconnected", { ...who(), reason });
    };

    /** 認証が済んでから(ローカル専用のときは最初から)SSH を開く */
    function startSession(ssh) {
      sessionTimers = new SessionTimers({
        idleMs: limits.idleMs,
        maxMs: limits.maxSessionMs,
        timers,
        onExpire: why => why === "idle"
          ? finish(1000, `${Math.round(limits.idleMs / 60_000)}分間操作がなかったため、切断しました。続けるときは「接続」を押してください。`, "idle_timeout")
          : finish(1000, `1回の接続の上限(${Math.round(limits.maxSessionMs / 60_000)}分)に達したため、切断しました。続けるときは「接続」を押してください。`, "max_session"),
      });
      openShell({ ssh, size, knownHosts, log, connectionId: id }).then(opened => {
        if (closed) { opened.close(); return; }
        shell = opened;
        shell.resize(size.cols, size.rows);
        let paused = false;
        const drain = () => {
          if (closed) return;
          if (ws.bufferedAmount > BACKPRESSURE_BYTES) { timers.setTimeout(drain, 50); return; }
          paused = false; shell.resume();
        };
        shell.onData(chunk => {
          send(outputMessage(chunk));
          if (!paused && ws.bufferedAmount > BACKPRESSURE_BYTES) { paused = true; shell.pause(); timers.setTimeout(drain, 50); }
        });
        shell.onClose(() => finish(1000, "Kali のシェルが終了しました(exit など)。続けるときは「接続」を押してください。", "shell_exited"));
        send(statusMessage("online", `${ssh.username}@${ssh.host} に接続しました。`));
        log("shell_opened", who());
      }).catch(error => {
        if (error?.code === "HOST_KEY_MISMATCH") {
          return finish(1011, `Kali のホスト鍵が、前回記録したものと違います。安全のため接続しません。Kali を作り直した場合は、管理者が鍵を確認したうえで ${config.knownHostsPath} の該当行を削除してください。`, "host_key_mismatch");
        }
        log("error", { ...who(), reason: "ssh", code: error?.code ?? null, level: error?.level ?? null });
        finish(1011, describeSshError(error, ssh), "ssh_error");
      });
    }

    /**
     * 最初のメッセージで届いた接続トークンを確かめる。失敗の理由は画面に伝えない(同じ文言で返す)。
     * 失敗が続く接続元には、失敗の応答を返すまでの待ち時間を入れる(連続した試行を鈍らせる)。
     * 待たせるのは「失敗の応答」だけで、正しいトークンの確認は遅らせず、ブロックもしない
     * (トンネル経由だと、接続元はすべて同じアドレスに見えるため。1人の失敗で、ほかの利用者を止めない)。
     */
    async function authenticate(token) {
      if (authed || closed || denying) return;
      const deny = async why => {
        denying = true;
        log("auth_rejected", { id, remote, reason: why });
        // 待っている間は、接続の枠を使わない(認証前の接続で枠を埋め尽くされないようにする)
        if (counted) { pending--; counted = false; }
        await sleep(backoff.fail(remote));
        finish(1008, "接続の確認に失敗しました。画面を再読込してログインし直し、もう一度「接続」を押してください。", `auth_${why}`);
      };
      if (closed) return;
      const result = verifyRelayToken(auth.tokenSecret, token);
      if (!result.ok) return deny(result.reason);
      if (!auth.allowedUsers.includes(result.userId)) return deny("user_not_allowed");
      if (!usedTokens.tryUse(result.jti, result.exp)) return deny("token_reused");
      const username = labUsername(auth.userPrefix, result.userId);
      if (!username) return deny("username");
      backoff.reset(remote);
      authed = true; userId = result.userId;
      timers.clearTimeout(authTimer);
      if (counted) { pending--; counted = false; }
      // 1ユーザー 1接続。同じユーザーの古い接続は閉じる。
      byUser.get(userId)?.replace();
      if (!limiter.tryAcquire()) {
        log("rejected", { ...who(), reason: "too_many_connections", active: limiter.active });
        send(statusMessage("error", `同時に接続できるのは全体で ${maxSessions} つまでです。ほかの人の接続が終わってから、もう一度「接続」を押してください。`));
        return finish(1013, undefined, "too_many_connections");
      }
      acquired = true;
      byUser.set(userId, { ws, replace: () => finish(1000, "同じユーザーで新しく接続したため、この接続を閉じました。", "replaced_by_new_connection") });
      log("authenticated", who());
      startSession({ ...config.ssh, username });
    }

    ws.on("message", (raw, isBinary) => {
      const parsed = parseClientMessage(raw, isBinary);
      if (!parsed.ok) { log("error", { ...who(), reason: "invalid_message" }); return finish(1008, `${parsed.reason}接続を閉じました。`, "invalid_message"); }
      const message = parsed.message;
      if (!authed) {
        // 認証の前に届いた入力は捨てる(画面サイズだけは覚えておく)
        if (message.type === "resize") { size = { cols: message.cols, rows: message.rows }; return; }
        if (message.type === "auth") void authenticate(message.token);
        return;
      }
      if (message.type === "auth") { log("error", { ...who(), reason: "duplicate_auth" }); return finish(1008, "認証は接続のはじめに1度だけ行います。接続を閉じました。", "duplicate_auth"); }
      sessionTimers?.touch();
      if (message.type === "resize") { size = { cols: message.cols, rows: message.rows }; shell?.resize(message.cols, message.rows); }
      else shell?.write(message.data); // シェルが開く前の入力は捨てる(画面側は ONLINE になるまで入力させない)
    });
    ws.on("close", () => finish(1000, undefined, reason));
    ws.on("error", error => { log("error", { ...who(), reason: "websocket", detail: error?.code ?? "unknown" }); finish(1011, undefined, "websocket_error"); });

    if (!tokenMode) {
      if (!limiter.tryAcquire()) {
        log("rejected", { id, reason: "too_many_connections", active: limiter.active });
        send(statusMessage("error", `同時に接続できるのは ${maxSessions} つまでです。ほかのタブの実機ターミナルを切断してから、もう一度接続してください。`));
        ws.close(1013, "too many connections");
        return;
      }
      acquired = true;
      log("connected", { id, remote });
      startSession(config.ssh);
      return;
    }
    if (pending >= maxSessions + 5) {
      log("rejected", { id, reason: "too_many_pending" });
      send(statusMessage("error", "いま接続が混み合っています。少し待ってから、もう一度「接続」を押してください。"));
      ws.close(1013, "too many connections");
      return;
    }
    pending++; counted = true;
    log("connected", { id, remote });
    authTimer = timers.setTimeout(() => finish(1008, "接続の確認(auth)が届かなかったため、接続を閉じました。もう一度「接続」を押してください。", "auth_timeout"), AUTH_TIMEOUT_MS);
  }

  return {
    http,
    limiter,
    listen() {
      return new Promise((resolvePromise, rejectPromise) => {
        http.once("error", rejectPromise);
        http.listen(config.relay.port, config.relay.host, () => { http.off("error", rejectPromise); resolvePromise(http.address()); });
      });
    },
    close() {
      for (const ws of sockets) ws.terminate();
      wss.close();
      return new Promise(resolvePromise => http.close(() => resolvePromise()));
    },
  };
}

async function main() {
  const result = loadConfig(process.env, { readFile: path => readFileSync(path), defaultKnownHostsPath: DEFAULT_KNOWN_HOSTS_PATH });
  if (!result.ok) {
    console.error("中継サーバーを起動できません。設定を確認してください:\n" + result.errors.map(e => `  - ${e}`).join("\n") + "\n\n設定の例は .env.example、手順は docs/live-terminal.md を参照してください。");
    process.exit(1);
  }
  const { config } = result;
  const { utils } = (await import("ssh2")).default;
  const parsedKey = utils.parseKey(config.ssh.privateKey);
  if (parsedKey instanceof Error || (Array.isArray(parsedKey) && !parsedKey.length)) {
    console.error(`中継サーバーを起動できません。秘密鍵を読み込めません: ${config.ssh.keyPath}\n  - パスフレーズ付きの鍵には対応していません。演習用に、パスフレーズなしの ed25519 鍵を作ってください。\n  - 詳細: ${parsedKey instanceof Error ? parsedKey.message : "鍵が見つかりません"}`);
    process.exit(1);
  }
  const log = createLogger();
  const server = createRelayServer({ config, log });
  try {
    const address = await server.listen();
    const tokenMode = config.auth?.mode === "token";
    log("listening", {
      url: `ws://${address.address}:${address.port}`,
      allowedOrigins: config.relay.allowedOrigins,
      authMode: config.auth?.mode ?? "none",
      maxSessions: config.auth?.maxSessions ?? LIMITS.maxConnections,
      ...(tokenMode
        ? { users: config.auth.allowedUsers, target: `${config.auth.userPrefix}<id>@${config.ssh.host}:${config.ssh.port}` }
        : { target: `${config.ssh.username}@${config.ssh.host}:${config.ssh.port}` }),
    });
    console.log(`中継サーバーを起動しました: ws://${address.address}:${address.port}(このPCの中だけで待ち受けます。Ctrl+C で停止)`);
    console.log(tokenMode
      ? `認証: token(${config.auth.allowedUsers.length} 人。接続先は ${config.auth.userPrefix}<id>@${config.ssh.host})`
      : `認証: none(ローカル専用。接続先は ${config.ssh.username}@${config.ssh.host})`);
  } catch (error) {
    console.error(error?.code === "EADDRINUSE" ? `中継サーバーを起動できません。ポート ${config.relay.port} は使用中です。RELAY_PORT を変えるか、使用中のプロセスを止めてください。` : `中継サーバーを起動できません: ${error?.message ?? error}`);
    process.exit(1);
  }
  const stop = () => { log("stopping"); void server.close().then(() => process.exit(0)); };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) void main();
