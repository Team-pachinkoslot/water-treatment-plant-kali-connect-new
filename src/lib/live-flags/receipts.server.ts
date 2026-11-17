// 実機モードの正解の記録(レシート)。サーバーは演習の進捗を保存しないため、
// 正解のたびに「ユーザー・ステージ・時刻」に署名した短い文字列を返し、画面がそれを保存する。
// 次の提出でまとめて送り返してもらい、署名を確かめてから、ステージの順序の条件を判定する。
import { PURPOSE } from "@/lib/lab-auth/config.server";
import { signToken, verifyToken } from "@/lib/lab-auth/tokens";
import { isStageId, LIVE_STAGE_IDS } from "./stages.server";

export interface Receipt { u: string; s: string; at: string; exp?: number }

export function issueReceipt(secret: Buffer, userId: string, stageId: string) {
  return signToken(secret, PURPOSE.receipt, { u: userId, s: stageId, at: new Date().toISOString() });
}

/** 署名が正しく、このユーザーのものであるレシートだけを採用して、完了したステージを求める */
export function verifiedStages(secret: Buffer, userId: string, receipts: unknown): { stages: string[]; valid: string[] } {
  const list = Array.isArray(receipts) ? receipts.slice(0, 50) : [];
  const stages = new Set<string>();
  const valid: string[] = [];
  for (const item of list) {
    const payload = verifyToken<Receipt>(secret, PURPOSE.receipt, item);
    if (!payload || payload.u !== userId || !isStageId(payload.s) || stages.has(payload.s)) continue;
    stages.add(payload.s);
    valid.push(item as string);
  }
  return { stages: LIVE_STAGE_IDS.filter(id => stages.has(id)), valid };
}
