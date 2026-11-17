// 実機モードの FLAG 提出で使う、ステージの順序と根拠(証拠)の確認。
// 条件と文言は模擬モード(simulator.server.ts)と同じにしてある。模擬モードの実装には手を入れない。
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LabError } from "@/lib/scenarios/errors.server";
import { FLAG_POINTS, LIVE_STAGE_IDS, REPORT_POINTS } from "./stage-ids";

export { FLAG_POINTS, LIVE_STAGE_IDS, REPORT_POINTS };

function fail(code: string, message: string, status = 400): never { throw new LabError(code, message, status); }

export function isStageId(value: unknown): value is string {
  return typeof value === "string" && LIVE_STAGE_IDS.includes(value);
}
export function requireStageId(value: unknown): string {
  if (!isStageId(value)) fail("INVALID_STAGE", "ステージが見つかりません。");
  return value;
}
/** 次に進めるステージ(完了済みを除いた最初のステージ) */
export function nextStage(completed: readonly string[]): string | null {
  return LIVE_STAGE_IDS.find(id => !completed.includes(id)) ?? null;
}
/** 模擬モードと同じ解放条件: 完了済み、または次のステージだけを操作できる */
export function requireStageOrder(completed: readonly string[], stageId: string) {
  if (completed.includes(stageId)) return;
  if (stageId !== nextStage(completed)) fail("STAGE_LOCKED", "前のステージを完了してください。", 409);
}

// S05 の正解(送信元と最初の401の UTC 時刻)。教材のログから求める。模擬モードと同じ固定教材を読む。
let cachedAnswer: { ip: string; time: string } | undefined;
export function stage5Answer() {
  if (cachedAnswer) return cachedAnswer;
  const log = readFileSync(join(process.cwd(), "fixtures/red/logs/aqua-access.log"), "utf8").trim();
  const groups = new Map<string, string[]>();
  for (const line of log.split("\n")) {
    const [time, ip, , , status] = line.trim().split(/\s+/);
    if (status === "401") groups.set(ip, [...(groups.get(ip) ?? []), time]);
  }
  const matches = [...groups].filter(([, times]) => times.length >= 3 && Date.parse(times[2]) - Date.parse(times[0]) <= 60_000);
  if (matches.length !== 1) fail("FIXTURE_INVALID", "ログ教材の正解を一意に決定できません。", 500);
  return (cachedAnswer = { ip: matches[0][0], time: matches[0][1][0] });
}

/** FLAG と一緒に提出する根拠の確認(模擬モードと同じ条件・同じ文言) */
export function checkEvidence(stageId: string, evidence: Record<string, string>) {
  if (stageId === "S01" && evidence.ports?.split(/[,、\s]+/).filter(Boolean).sort().join(",") !== "22,8080") {
    fail("EVIDENCE_REQUIRED", "公開ポートを2つ記録してください。");
  }
  if (stageId === "S03" && (!evidence.risk || evidence.risk.trim().length < 10)) {
    fail("EVIDENCE_REQUIRED", "情報公開のリスクを10文字以上で記述してください。");
  }
  if (stageId === "S04" && !["0444", "444", "-r--r--r--", "r--r--r--"].includes(evidence.permission)) {
    fail("EVIDENCE_REQUIRED", "読み取り専用ファイルの権限を記録してください。");
  }
  if (stageId === "S05") {
    const expected = stage5Answer();
    if (evidence.sourceIp?.trim() !== expected.ip || evidence.firstEventTimestampUtc?.trim() !== expected.time) {
      fail("EVIDENCE_INCORRECT", "送信元と最初のUTC時刻をログで確認してください。");
    }
  }
}
