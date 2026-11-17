// 中継サーバーへの接続トークン。ログイン済みのときだけ発行する。
// 中身はユーザーの id・期限(60秒)・一度きりの識別子だけ。接続先のホスト・アカウント・鍵は含めない
// (接続先は、中継サーバーが認証済みの id から決める)。
import { checkRequest, errorResponse, json, requireUser } from "@/lib/lab-auth/api.server";
import { PURPOSE, RELAY_TOKEN_TTL_MS } from "@/lib/lab-auth/config.server";
import { newTokenId, signToken } from "@/lib/lab-auth/tokens";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    checkRequest(request, true);
    const { config, user } = requireUser(request);
    const expiresAt = Date.now() + RELAY_TOKEN_TTL_MS;
    const token = signToken(config.relayTokenSecret, PURPOSE.relay, { u: user.id, exp: expiresAt, jti: newTokenId() });
    return json({ token, expiresAt, ttlMs: RELAY_TOKEN_TTL_MS });
  } catch (error) { return errorResponse(error); }
}
