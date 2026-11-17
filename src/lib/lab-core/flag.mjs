// 実機モードの FLAG の計算。画面の API(src/app/api/lab/flag)と scripts/lab-flags.mjs が共用する。
// FLAG = AQUA{<ステージID>_<HMAC-SHA256(LAB_FLAG_SECRET, "<userId>:<stageId>") の先頭16桁の16進>}
// 書式は模擬モードの FLAG と同じ。秘密の値(LAB_FLAG_SECRET)は、ブラウザにも Kali にも置かない。
import { createHash, createHmac, timingSafeEqual } from "node:crypto";

/** FLAG に使う16進の桁数 */
export const FLAG_HEX_LENGTH = 16;
/** 実機モードの FLAG の書式 */
export const FLAG_PATTERN = /^AQUA\{[A-Z0-9]{2,8}_[0-9a-f]{16}\}$/;
/** 提出された FLAG の長さの上限(模擬モードと同じ) */
export const FLAG_MAX_LENGTH = 160;
const USER_ID = /^[a-z0-9]{3,16}$/;
const STAGE_ID = /^[A-Z0-9]{2,8}$/;
/** 秘密の値の最小の長さ(バイト) */
export const SECRET_MIN_BYTES = 32;

/** 秘密の値を Buffer にし、長さを確かめる */
export function secretBytes(secret, name = "秘密の値") {
  const value = typeof secret === "string" ? Buffer.from(secret.trim(), "utf8") : secret;
  if (!Buffer.isBuffer(value) || value.length < SECRET_MIN_BYTES) {
    throw new Error(`${name} は ${SECRET_MIN_BYTES} バイト(32文字)以上にしてください。`);
  }
  return value;
}

/** ユーザーとステージから FLAG を計算する */
export function labFlag(secret, userId, stageId) {
  if (typeof userId !== "string" || !USER_ID.test(userId)) throw new Error("ユーザーIDの形式が正しくありません。");
  if (typeof stageId !== "string" || !STAGE_ID.test(stageId)) throw new Error("ステージIDの形式が正しくありません。");
  const digest = createHmac("sha256", secretBytes(secret, "LAB_FLAG_SECRET")).update(`${userId}:${stageId}`, "utf8").digest("hex");
  return `AQUA{${stageId}_${digest.slice(0, FLAG_HEX_LENGTH)}}`;
}

/** 提出された FLAG と正解を、長さの違いも含めて一定時間で比べる */
export function flagMatches(expected, submitted) {
  if (typeof submitted !== "string" || submitted.length > FLAG_MAX_LENGTH) return false;
  const digest = value => createHash("sha256").update(value, "utf8").digest();
  return timingSafeEqual(digest(expected), digest(submitted));
}
