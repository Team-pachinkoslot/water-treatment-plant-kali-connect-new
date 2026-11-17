// 実機モードの進捗(ブラウザ側の保存)。模擬モードの保存キー(aqua-cloud-exercise-v1 /
// aqua-blue-practice-v1)とは別のキーに、ユーザーの id ごとに保存する。混ざらないように、
// 読み込むときは保存されている userId も確かめる。
// 中身は、サーバーが署名した正解の記録(レシート)と、調査レポートの下書きだけ。
import { FLAG_POINTS, LIVE_STAGE_IDS, REPORT_POINTS } from "./stage-ids";
import type { ReportFields } from "@/lib/scenarios/session-types";

export interface LiveProgress {
  version: 1;
  userId: string;
  /** サーバーが署名した正解の記録。次の提出でそのまま送り返す */
  receipts: string[];
  completedStages: string[];
  report: ReportFields | null;
  updatedAt: string;
}

export const liveStorageKey = (userId: string) => `aqua-live-progress-v1:${userId}`;
export const emptyLiveProgress = (userId: string): LiveProgress => ({ version: 1, userId, receipts: [], completedStages: [], report: null, updatedAt: new Date().toISOString() });

const strings = (value: unknown, max: number) => (Array.isArray(value) ? value.filter((v): v is string => typeof v === "string" && v.length <= 2048).slice(0, max) : []);
function reportOf(value: unknown): ReportFields | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  const text = (x: unknown) => (typeof x === "string" ? x.slice(0, 4000) : "");
  return { observations: text(v.observations), evidence: text(v.evidence), timeline: text(v.timeline), improvements: text(v.improvements) };
}

/** 保存されている進捗を読む。形式が違う・別のユーザーのものなら、空の進捗を返す */
export function parseLiveProgress(raw: string | null, userId: string): LiveProgress {
  if (!raw) return emptyLiveProgress(userId);
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return emptyLiveProgress(userId); }
  if (!value || typeof value !== "object" || Array.isArray(value)) return emptyLiveProgress(userId);
  const v = value as Record<string, unknown>;
  if (v.userId !== userId) return emptyLiveProgress(userId);
  const completed = strings(v.completedStages, 10).filter(id => LIVE_STAGE_IDS.includes(id));
  return {
    version: 1,
    userId,
    receipts: strings(v.receipts, 50),
    completedStages: LIVE_STAGE_IDS.filter(id => completed.includes(id)),
    report: reportOf(v.report),
    updatedAt: typeof v.updatedAt === "string" ? v.updatedAt : new Date().toISOString(),
  };
}

export function loadLiveProgress(userId: string): LiveProgress {
  try { return parseLiveProgress(window.localStorage.getItem(liveStorageKey(userId)), userId); }
  catch { return emptyLiveProgress(userId); }
}
/** 保存できないときは false(ブラウザの保存領域が使えない) */
export function saveLiveProgress(progress: LiveProgress): boolean {
  try {
    window.localStorage.setItem(liveStorageKey(progress.userId), JSON.stringify({ ...progress, updatedAt: new Date().toISOString() }));
    return true;
  } catch { return false; }
}
export function clearLiveProgress(userId: string) {
  try { window.localStorage.removeItem(liveStorageKey(userId)); } catch { /* 使えないときは何もしない */ }
}

/** 調査レポートの項目が埋まっているか(模擬モードと同じ条件: 10文字以上4000文字以内) */
export function liveReportComplete(report: ReportFields | null) {
  return !!report && [report.observations, report.evidence, report.timeline, report.improvements].every(v => v.trim().length >= 10 && v.length <= 4000);
}
/** 得点(配点は模擬モードと同じ。FLAG 1つ 8点、調査レポートの項目の充足 10点) */
export function liveScore(progress: LiveProgress) {
  const redFlags = progress.completedStages.length * FLAG_POINTS;
  const redReport = liveReportComplete(progress.report) ? REPORT_POINTS : 0;
  return { redFlags, redReport, red: redFlags + redReport, maxFlags: LIVE_STAGE_IDS.length * FLAG_POINTS, maxReport: REPORT_POINTS };
}
/** 次に進めるステージ(模擬モードと同じ順序の条件) */
export function liveNextStage(completed: readonly string[]) {
  return LIVE_STAGE_IDS.find(id => !completed.includes(id)) ?? null;
}
