// 実機モードで使う、ステージの並びと配点(画面とサーバーの両方から読む。Node.js の機能は使わない)。
// 配点は模擬モードと同じ: FLAG 1つ 8点(5つで40点)、調査レポートの項目の充足 10点。
import { aquaScenario } from "@/lib/scenarios/aqua";

export const LIVE_STAGE_IDS: readonly string[] = aquaScenario.redStages.map(stage => stage.id);
export const FLAG_POINTS = 8;
export const REPORT_POINTS = 10;
