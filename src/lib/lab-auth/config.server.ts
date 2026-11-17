// 実機モードの設定(ユーザー定義と秘密の値)を環境変数から読み、形式を検査する。
// 形式が正しくないときは実機モードのログインを無効にし、理由をサーバーのログに1度だけ出す(ハッシュ・秘密の値は出さない)。
import { parseLabUsers, type LabUser } from "@/lib/lab-core/users.mjs";
import { SECRET_MIN_BYTES } from "@/lib/lab-core/flag.mjs";

export interface LabAuthConfig {
  readonly users: ReadonlyMap<string, LabUser>;
  readonly sessionSecret: Buffer;
  readonly flagSecret: Buffer;
  readonly relayTokenSecret: Buffer;
}
export type LabAuthState = { ok: true; config: LabAuthConfig } | { ok: false; reasons: readonly string[] };

/** セッション Cookie の名前と有効時間(8時間) */
export const SESSION_COOKIE = "lab_session";
export const SESSION_MAX_AGE_SECONDS = 8 * 60 * 60;
/** 接続トークンの有効時間(発行から60秒) */
export const RELAY_TOKEN_TTL_MS = 60_000;
export const PURPOSE = Object.freeze({ session: "lab-session", relay: "lab-relay", receipt: "lab-flag-receipt" });

function secret(name: string, value: string | undefined, reasons: string[]): Buffer | undefined {
  const text = (value ?? "").trim();
  if (text === "") { reasons.push(`${name} が未設定です。`); return undefined; }
  const bytes = Buffer.from(text, "utf8");
  if (bytes.length < SECRET_MIN_BYTES) { reasons.push(`${name} は ${SECRET_MIN_BYTES} 文字以上の乱数にしてください。`); return undefined; }
  return bytes;
}

export function buildLabAuthConfig(env: Record<string, string | undefined>): LabAuthState {
  const reasons: string[] = [];
  const parsed = parseLabUsers(env.LAB_USERS);
  if (!parsed.ok) reasons.push(...parsed.errors);
  const sessionSecret = secret("LAB_SESSION_SECRET", env.LAB_SESSION_SECRET, reasons);
  const flagSecret = secret("LAB_FLAG_SECRET", env.LAB_FLAG_SECRET, reasons);
  const relayTokenSecret = secret("RELAY_TOKEN_SECRET", env.RELAY_TOKEN_SECRET, reasons);
  const values = [sessionSecret, flagSecret, relayTokenSecret].filter((v): v is Buffer => v !== undefined).map(v => v.toString("utf8"));
  if (values.length === 3 && new Set(values).size !== 3) reasons.push("LAB_SESSION_SECRET・LAB_FLAG_SECRET・RELAY_TOKEN_SECRET には、それぞれ別の乱数を設定してください。");
  if (reasons.length || !parsed.ok || !sessionSecret || !flagSecret || !relayTokenSecret) return { ok: false, reasons };
  return { ok: true, config: { users: new Map(parsed.users.map(u => [u.id, u])), sessionSecret, flagSecret, relayTokenSecret } };
}

let cached: LabAuthState | undefined;
let logged = false;
/** 実機モードの設定。読めないときは理由を返し、ログインを無効にする */
export function labAuth(): LabAuthState {
  cached ??= buildLabAuthConfig(process.env as Record<string, string | undefined>);
  if (!cached.ok && !logged) {
    logged = true;
    // 設定されていない環境(模擬モードだけの公開版)では毎回出さないよう、1度だけ記録する
    if (process.env.LAB_USERS || process.env.LAB_SESSION_SECRET) {
      console.error(`[lab-auth] 実機モードのログインを無効にしました:\n${cached.reasons.map(r => `  - ${r}`).join("\n")}`);
    }
  }
  return cached;
}
/** テスト用。環境変数を差し替えたあとに呼ぶ */
export function resetLabAuthCache() { cached = undefined; logged = false; }
