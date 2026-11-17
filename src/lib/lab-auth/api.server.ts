// 実機モードの API(/api/lab/*)の共通部分: 接続元の確認、本文の読み取り、ログイン状態の判定、応答の組み立て。
import { LabError } from "@/lib/scenarios/errors.server";
import { labAuth, PURPOSE, SESSION_COOKIE, SESSION_MAX_AGE_SECONDS, type LabAuthConfig } from "./config.server";
import { signToken, verifyToken } from "./tokens";
import type { LabUser } from "@/lib/lab-core/users.mjs";

const noStore = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
export function fail(code: string, message: string, status = 400): never { throw new LabError(code, message, status); }

/** 同じサイトからの JSON の要求だけを受け付ける(模擬モードの API と同じ考え方) */
export function checkRequest(request: Request, mutation: boolean) {
  const url = new URL(request.url);
  const local = (hostname: string) => ["127.0.0.1", "localhost", "[::1]"].includes(hostname);
  const host = request.headers.get("host") ?? url.host;
  let authority: URL;
  try { authority = new URL(`${url.protocol}//${host}`); } catch { return fail("ORIGIN_REJECTED", "接続先を確認してください。", 403); }
  const matches = authority.host === url.host || (local(authority.hostname) && local(url.hostname) && authority.port === url.port);
  if (!matches || authority.username || authority.password || authority.host !== host || (authority.protocol !== "https:" && !local(authority.hostname))) {
    fail("ORIGIN_REJECTED", "接続先を確認してください。", 403);
  }
  if (request.headers.get("sec-fetch-site") === "cross-site") fail("ORIGIN_REJECTED", "同じサイトから操作してください。", 403);
  if (mutation) {
    if (request.headers.get("origin") !== authority.origin) fail("ORIGIN_REJECTED", "同じサイトから操作してください。", 403);
    if (!request.headers.get("content-type")?.startsWith("application/json")) fail("INVALID_CONTENT_TYPE", "JSONで送信してください。", 415);
  }
  return { secure: authority.protocol === "https:" || url.protocol === "https:" };
}

export async function readJson(request: Request, limit = 64_000): Promise<Record<string, unknown>> {
  const reader = request.body?.getReader();
  if (!reader) fail("INVALID_BODY", "入力を確認してください。");
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    length += value.length;
    if (length > limit) { await reader.cancel(); fail("BODY_TOO_LARGE", "入力が長すぎます。", 413); }
    chunks.push(value);
  }
  try {
    const data: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!data || typeof data !== "object" || Array.isArray(data)) fail("INVALID_BODY", "入力を確認してください。");
    return data as Record<string, unknown>;
  } catch (error) {
    if (error instanceof LabError) throw error;
    return fail("INVALID_BODY", "入力を確認してください。");
  }
}

export const text = (value: unknown, max = 4000) => (typeof value === "string" ? value.slice(0, max) : "");
export function json(value: Record<string, unknown>, status = 200, cookies: string[] = []) {
  const headers = new Headers(noStore);
  for (const cookie of cookies) headers.append("Set-Cookie", cookie);
  return Response.json(value, { status, headers });
}
/** 例外を、画面に出せる同じ形の応答に変える */
export function errorResponse(error: unknown) {
  if (error instanceof LabError) return json({ error: { code: error.code, message: error.message } }, error.status);
  console.error("[lab-auth] 想定していないエラー", error instanceof Error ? error.message : error);
  return json({ error: { code: "INTERNAL_ERROR", message: "処理できませんでした。しばらくしてからお試しください。" } }, 500);
}

export function readCookie(request: Request, name: string) {
  return request.headers.get("cookie")?.split(";").map(v => v.trim()).find(v => v.startsWith(`${name}=`))?.slice(name.length + 1);
}
export function sessionCookie(userId: string, secret: Buffer, secure: boolean) {
  const token = signToken(secret, PURPOSE.session, { u: userId, exp: Date.now() + SESSION_MAX_AGE_SECONDS * 1000 });
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_MAX_AGE_SECONDS}${secure ? "; Secure" : ""}`;
}
export function clearedSessionCookie(secure: boolean) {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? "; Secure" : ""}`;
}

/** 設定が読めるときだけ、ログイン中のユーザーを返す */
export function currentUser(request: Request): { config: LabAuthConfig; user: LabUser } | null {
  const state = labAuth();
  if (!state.ok) return null;
  const payload = verifyToken<{ u?: unknown; exp?: number }>(state.config.sessionSecret, PURPOSE.session, readCookie(request, SESSION_COOKIE));
  if (!payload || typeof payload.u !== "string") return null;
  const user = state.config.users.get(payload.u);
  return user ? { config: state.config, user } : null;
}
/** ログインが必要な操作で使う */
export function requireUser(request: Request) {
  const state = labAuth();
  if (!state.ok) fail("LIVE_MODE_UNAVAILABLE", "実機モードは準備中です。模擬ターミナルで演習を続けてください。", 503);
  const current = currentUser(request);
  if (!current) fail("LOGIN_REQUIRED", "ログインしてください(セッションの有効期限は8時間です)。", 401);
  return current;
}
