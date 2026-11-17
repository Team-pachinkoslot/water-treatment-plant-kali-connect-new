// 実機モードのログアウト。Cookie を消すだけで、ほかの保存データには触らない。
import { checkRequest, clearedSessionCookie, errorResponse, json } from "@/lib/lab-auth/api.server";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    const { secure } = checkRequest(request, true);
    return json({ user: null }, 200, [clearedSessionCookie(secure)]);
  } catch (error) { return errorResponse(error); }
}
