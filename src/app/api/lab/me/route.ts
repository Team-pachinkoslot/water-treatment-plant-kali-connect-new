// 実機モードの状態。configured が false のときは、実機モードのログインが使えない(設定されていない)。
// パスワード・ハッシュ・秘密の値は返さない。
import { checkRequest, currentUser, errorResponse, json } from "@/lib/lab-auth/api.server";
import { labAuth } from "@/lib/lab-auth/config.server";

export const runtime = "nodejs";

export async function GET(request: Request) {
  try {
    checkRequest(request, false);
    const configured = labAuth().ok;
    const current = currentUser(request);
    return json({ configured, user: current ? { id: current.user.id, name: current.user.name } : null });
  } catch (error) { return errorResponse(error); }
}
