// 実機モードのユーザー定義(環境変数 LAB_USERS)の検査と、パスワードのハッシュ(scrypt)。
// 画面の API(src/app/api/lab/login)と scripts/user-hash.mjs / scripts/lab-flags.mjs が共用する。
// パスワードの平文は、環境変数にもコードにも置かない。ここで扱うのはハッシュだけ。
import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

/** ユーザーID の形式 */
export const USER_ID_PATTERN = /^[a-z0-9]{3,16}$/;
/** 1つの LAB_USERS に入れられるユーザー数の上限 */
export const MAX_USERS = 100;
/** パスワードの最小の長さ(ハッシュを作るとき) */
export const PASSWORD_MIN_LENGTH = 10;
/** scrypt の既定の設定。cost(N)・r・p はハッシュの文字列に含めるので、後から変えても古いハッシュは読める */
export const SCRYPT_DEFAULTS = Object.freeze({ cost: 32768, blockSize: 8, parallelization: 1, keyLength: 32, saltBytes: 16 });
const MAXMEM = 160 * 1024 * 1024;
const b64 = buffer => buffer.toString("base64url");

/** パスワードから `scrypt$<N>$<r>$<p>$<salt>$<hash>` の文字列を作る */
export function hashPassword(password, options = {}) {
  if (typeof password !== "string" || password.length < PASSWORD_MIN_LENGTH) {
    throw new Error(`パスワードは ${PASSWORD_MIN_LENGTH} 文字以上にしてください。`);
  }
  const { cost, blockSize, parallelization, keyLength, saltBytes } = { ...SCRYPT_DEFAULTS, ...options };
  const salt = randomBytes(saltBytes);
  const key = scryptSync(password.normalize("NFKC"), salt, keyLength, { N: cost, r: blockSize, p: parallelization, maxmem: MAXMEM });
  return `scrypt$${cost}$${blockSize}$${parallelization}$${b64(salt)}$${b64(key)}`;
}

/** ハッシュの文字列を読み解く。戻り値: { ok: true, ... } または { ok: false, reason } */
export function parsePasswordHash(value) {
  if (typeof value !== "string" || value.length > 512) return { ok: false, reason: "passwordHash が文字列ではありません" };
  const parts = value.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return { ok: false, reason: "passwordHash の形式が scrypt$... ではありません" };
  const [, cost, blockSize, parallelization, salt, key] = parts;
  const numbers = [cost, blockSize, parallelization].map(n => (/^[0-9]{1,7}$/.test(n) ? Number(n) : NaN));
  if (numbers.some(n => !Number.isInteger(n) || n < 1)) return { ok: false, reason: "passwordHash のパラメータが数値ではありません" };
  const [N, r, p] = numbers;
  // 1回のハッシュに使うメモリ(128 * N * r バイト)が大きすぎる指定は拒否する
  if (128 * N * r > MAXMEM) return { ok: false, reason: "passwordHash のパラメータが大きすぎます" };
  if (!/^[A-Za-z0-9_-]{16,}$/.test(salt) || !/^[A-Za-z0-9_-]{32,}$/.test(key)) return { ok: false, reason: "passwordHash のソルト・ハッシュの形式が正しくありません" };
  return { ok: true, cost: N, blockSize: r, parallelization: p, salt: Buffer.from(salt, "base64url"), key: Buffer.from(key, "base64url") };
}

/** パスワードとハッシュを照合する(一定時間の比較) */
export function verifyPassword(passwordHash, password) {
  const parsed = parsePasswordHash(passwordHash);
  if (!parsed.ok || typeof password !== "string" || password.length === 0 || password.length > 1024) return false;
  let derived;
  try {
    derived = scryptSync(password.normalize("NFKC"), parsed.salt, parsed.key.length, { N: parsed.cost, r: parsed.blockSize, p: parsed.parallelization, maxmem: MAXMEM });
  } catch { return false; }
  return timingSafeEqual(derived, parsed.key);
}

/**
 * ID の有無で応答が変わらないようにするための、照合用のダミーのハッシュ。
 * 知らない ID でも同じだけ計算してから失敗を返す。
 */
export function dummyPasswordHash(options = {}) {
  const { cost, blockSize, parallelization, keyLength, saltBytes } = { ...SCRYPT_DEFAULTS, ...options };
  return `scrypt$${cost}$${blockSize}$${parallelization}$${b64(Buffer.alloc(saltBytes, 7))}$${b64(Buffer.alloc(keyLength, 9))}`;
}

/**
 * LAB_USERS(JSON の配列)を検査して読み込む。
 * 戻り値: { ok: true, users } または { ok: false, errors }。errors にハッシュ・パスワードは含めない。
 */
export function parseLabUsers(raw) {
  const errors = [];
  if (typeof raw !== "string" || raw.trim() === "") return { ok: false, errors: ["LAB_USERS が未設定です。"] };
  let value;
  try { value = JSON.parse(raw); } catch { return { ok: false, errors: ["LAB_USERS が JSON ではありません。"] }; }
  if (!Array.isArray(value)) return { ok: false, errors: ["LAB_USERS は JSON の配列にしてください。"] };
  if (value.length === 0) return { ok: false, errors: ["LAB_USERS にユーザーが1人も入っていません。"] };
  if (value.length > MAX_USERS) return { ok: false, errors: [`LAB_USERS のユーザーは ${MAX_USERS} 人までです。`] };
  const users = [];
  const seen = new Set();
  value.forEach((entry, index) => {
    const at = `LAB_USERS[${index}]`;
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) { errors.push(`${at} がオブジェクトではありません。`); return; }
    const { id, name, passwordHash } = entry;
    if (typeof id !== "string" || !USER_ID_PATTERN.test(id)) { errors.push(`${at}.id は英小文字と数字の3〜16文字にしてください。`); return; }
    if (seen.has(id)) { errors.push(`${at}.id が重複しています: ${id}`); return; }
    const label = typeof name === "string" && name.trim() !== "" ? name.trim().slice(0, 64) : id;
    const parsed = parsePasswordHash(passwordHash);
    if (!parsed.ok) { errors.push(`${at}(${id})の ${parsed.reason}。npm run user:hash で作り直してください。`); return; }
    seen.add(id);
    users.push({ id, name: label, passwordHash });
  });
  if (errors.length) return { ok: false, errors };
  return { ok: true, users };
}
