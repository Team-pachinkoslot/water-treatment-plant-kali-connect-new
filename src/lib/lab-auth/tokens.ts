// 署名つきの短い文字列(Cookie のセッション・中継サーバーの接続トークン・FLAG のレシート)。
// 形式: <base64url(JSON)>.<base64url(HMAC-SHA256)>。HMAC の対象に用途(purpose)を含めるので、
// 用途の違うトークンを取り違えて受け付けることはない。中身は暗号化しないため、秘密は入れない。
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const TOKEN_MAX_LENGTH = 1024;

function mac(secret: Buffer, purpose: string, body: string) {
  return createHmac("sha256", secret).update(`${purpose}.${body}`, "utf8").digest("base64url");
}

/** 一度きりの識別子(接続トークンの jti) */
export function newTokenId() { return randomBytes(16).toString("base64url"); }

export function signToken(secret: Buffer, purpose: string, payload: Record<string, unknown>): string {
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  return `${body}.${mac(secret, purpose, body)}`;
}

/**
 * 署名と(あれば)期限を確かめて中身を返す。壊れている・期限切れのときは null。
 * 期限は payload.exp(ミリ秒)で表す(なければ期限なし)。
 */
export function verifyToken<T extends object>(secret: Buffer, purpose: string, token: unknown, now = Date.now()): T | null {
  if (typeof token !== "string" || token.length === 0 || token.length > TOKEN_MAX_LENGTH) return null;
  const dot = token.indexOf(".");
  if (dot <= 0 || token.indexOf(".", dot + 1) !== -1) return null;
  const body = token.slice(0, dot);
  const signature = token.slice(dot + 1);
  if (!/^[A-Za-z0-9_-]+$/.test(body) || !/^[A-Za-z0-9_-]{43}$/.test(signature)) return null;
  const expected = mac(secret, purpose, body);
  if (expected.length !== signature.length || !timingSafeEqual(Buffer.from(expected), Buffer.from(signature))) return null;
  let value: unknown;
  try { value = JSON.parse(Buffer.from(body, "base64url").toString("utf8")); } catch { return null; }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const payload = value as T;
  const exp = (payload as { exp?: unknown }).exp;
  if (exp !== undefined && (typeof exp !== "number" || !Number.isFinite(exp) || exp <= now)) return null;
  return payload;
}
