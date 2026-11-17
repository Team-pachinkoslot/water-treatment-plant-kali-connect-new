// 実機モードのログイン。ID とパスワードを照合し、署名つきの Cookie(8時間)を発行する。
// ID の有無が応答から分からないように、知らない ID でもダミーのハッシュで同じだけ計算し、同じ文言で返す。
import { checkRequest, clearedSessionCookie, errorResponse, fail, json, readJson, sessionCookie, text } from "@/lib/lab-auth/api.server";
import { labAuth } from "@/lib/lab-auth/config.server";
import { clearFailures, isBlocked, recordFailure, wait } from "@/lib/lab-auth/rate-limit.server";
import { dummyPasswordHash, USER_ID_PATTERN, verifyPassword } from "@/lib/lab-core/users.mjs";

export const runtime = "nodejs";

const SAME_MESSAGE = "IDまたはパスワードが違います。";

function clientKey(request: Request) {
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return (forwarded || request.headers.get("x-real-ip") || "local").slice(0, 60);
}

export async function POST(request: Request) {
  try {
    const { secure } = checkRequest(request, true);
    const state = labAuth();
    if (!state.ok) fail("LIVE_MODE_UNAVAILABLE", "実機モードは準備中です。模擬ターミナルで演習を続けてください。", 503);
    const data = await readJson(request, 8000);
    const id = text(data.id, 64).trim();
    const password = text(data.password, 1024);
    const ipKey = `login-ip:${clientKey(request)}`;
    const idKey = `login:${USER_ID_PATTERN.test(id) ? id : "-"}`;
    if (isBlocked(ipKey) || isBlocked(idKey)) {
      await wait(1000);
      fail("RATE_LIMITED", "ログインの試行が続いています。しばらく待ってから、もう一度お試しください。", 429);
    }
    const user = USER_ID_PATTERN.test(id) ? state.config.users.get(id) : undefined;
    const ok = verifyPassword(user?.passwordHash ?? dummyPasswordHash(), password) && user !== undefined;
    if (!ok) {
      const delay = Math.max(recordFailure(ipKey), recordFailure(idKey));
      await wait(delay);
      return json({ error: { code: "LOGIN_FAILED", message: SAME_MESSAGE } }, 401, [clearedSessionCookie(secure)]);
    }
    clearFailures(ipKey); clearFailures(idKey);
    return json({ user: { id: user.id, name: user.name } }, 200, [sessionCookie(user.id, state.config.sessionSecret, secure)]);
  } catch (error) { return errorResponse(error); }
}
