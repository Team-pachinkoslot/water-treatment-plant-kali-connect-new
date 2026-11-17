// 実機モードの FLAG の判定。サーバーが FLAG を計算し、一定時間の比較で照合する。
// LAB_FLAG_SECRET はここから外に出ない(応答にも、エラーの文にも含めない)。
import { checkRequest, errorResponse, fail, json, readJson, requireUser, text } from "@/lib/lab-auth/api.server";
import { clearFailures, isBlocked, recordFailure, wait } from "@/lib/lab-auth/rate-limit.server";
import { flagMatches, labFlag } from "@/lib/lab-core/flag.mjs";
import { issueReceipt, verifiedStages } from "@/lib/live-flags/receipts.server";
import { checkEvidence, LIVE_STAGE_IDS, nextStage, requireStageId, requireStageOrder } from "@/lib/live-flags/stages.server";

export const runtime = "nodejs";

function evidenceFields(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).filter(([, v]) => typeof v === "string").map(([k, v]) => [k, (v as string).slice(0, 4000)]));
}

export async function POST(request: Request) {
  try {
    checkRequest(request, true);
    const { config, user } = requireUser(request);
    const data = await readJson(request);
    const stageId = requireStageId(data.stageId);
    const limitKey = `flag:${user.id}`;
    if (isBlocked(limitKey)) {
      await wait(1000);
      fail("RATE_LIMITED", "試行回数の上限です。しばらく待ってから、もう一度お試しください。", 429);
    }
    const { stages: completed, valid } = verifiedStages(config.sessionSecret, user.id, data.receipts);
    const done = (receipts: string[], stages: string[]) => json({
      ok: true, stageId, receipts, completedStages: stages, nextStage: nextStage(stages), total: LIVE_STAGE_IDS.length,
    });
    if (completed.includes(stageId)) return done(valid, completed);
    requireStageOrder(completed, stageId);
    const expected = labFlag(config.flagSecret, user.id, stageId);
    if (!flagMatches(expected, text(data.flag, 200))) {
      await wait(recordFailure(limitKey));
      fail("FLAG_INCORRECT", "FLAGが一致しません。教材を確認してください。");
    }
    try { checkEvidence(stageId, evidenceFields(data.evidence)); }
    catch (error) { await wait(recordFailure(limitKey)); throw error; }
    clearFailures(limitKey);
    const receipt = issueReceipt(config.sessionSecret, user.id, stageId);
    const stages = LIVE_STAGE_IDS.filter(id => id === stageId || completed.includes(id));
    return done([...valid, receipt], stages);
  } catch (error) { return errorResponse(error); }
}
