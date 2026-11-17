// 実機モード(複数ユーザー)の画面側: 中継サーバーの URL の決め方・進捗の保存(模擬モードと混ざらないこと)
import { describe, expect, it } from "vitest";
import { relayEndpoint, resolvePublicRelayUrl, DEFAULT_RELAY_URL } from "../src/lib/live-terminal/config";
import { encode } from "../src/lib/live-terminal/protocol";
import { parseClientMessage } from "../tools/terminal-relay/lib.mjs";
import { emptyLiveProgress, liveNextStage, liveReportComplete, liveScore, liveStorageKey, parseLiveProgress } from "../src/lib/live-flags/progress";
import { NOT_CONFIGURED_MESSAGE, RELAY_OFFLINE_MESSAGE, unreachableMessage } from "../src/lib/live-terminal/session";
import { liveUserCommands } from "../src/lib/live-terminal/stage-notes";
import { aquaScenario } from "../src/lib/scenarios/aqua";

describe("中継サーバーの URL(NEXT_PUBLIC_RELAY_URL)", () => {
  it("公開用は wss:// だけ(ローカルの試験では、ループバックの ws:// も可)。それ以外は使わない", () => {
    expect(resolvePublicRelayUrl("wss://relay.example.com")).toBe("wss://relay.example.com/");
    expect(resolvePublicRelayUrl("wss://relay.example.com/terminal")).toBe("wss://relay.example.com/terminal");
    expect(resolvePublicRelayUrl("ws://127.0.0.1:3001")).toBe("ws://127.0.0.1:3001/");
    for (const bad of [undefined, "", "ws://relay.example.com", "https://relay.example.com", "wss://relay.example.com/?host=10.0.0.1", "wss://user:pw@relay.example.com", "wss://relay.example.com/other", "not a url"]) expect(resolvePublicRelayUrl(bad)).toBeNull();
  });
  it("未設定で公開URL(localhost 以外)から開いたときは、準備中(null)。localhost では、これまでどおりループバック", () => {
    expect(relayEndpoint("aqua.vercel.app", undefined, undefined)).toEqual({ url: null, source: "none" });
    expect(relayEndpoint("localhost", undefined, undefined)).toEqual({ url: DEFAULT_RELAY_URL, source: "loopback" });
    expect(relayEndpoint("aqua.vercel.app", "wss://relay.example.com", undefined)).toEqual({ url: "wss://relay.example.com/", source: "public" });
    expect(relayEndpoint("aqua.vercel.app", "ws://evil.example", undefined)).toEqual({ url: null, source: "none" });
    expect(relayEndpoint("localhost", "wss://relay.example.com", "ws://127.0.0.1:3101").source).toBe("public");
  });
  it("接続できないときの文言: 公開用のURLでは「実機の環境が、いまは稼働していません」と模擬モードを案内する", () => {
    expect(RELAY_OFFLINE_MESSAGE).toContain("実機の環境が、いまは稼働していません");
    expect(RELAY_OFFLINE_MESSAGE).toContain("模擬ターミナル");
    expect(NOT_CONFIGURED_MESSAGE).toContain("実機モードは準備中です");
    expect(NOT_CONFIGURED_MESSAGE).toContain("模擬ターミナル");
    expect(unreachableMessage("public")).toBe(RELAY_OFFLINE_MESSAGE);
  });
  it("auth メッセージ(最初に送る。トークンは URL に入れない)は、中継サーバーの検査を通る", () => {
    const token = "a".repeat(20) + "." + "b".repeat(43);
    expect(parseClientMessage(encode({ type: "auth", token }))).toEqual({ ok: true, message: { type: "auth", token } });
  });
});

describe("実機モードの進捗の保存", () => {
  it("保存キーは、模擬モードの aqua-cloud-exercise-v1 / aqua-blue-practice-v1 とは別で、ユーザーの id を含む", () => {
    expect(liveStorageKey("user01")).toBe("aqua-live-progress-v1:user01");
    expect(liveStorageKey("user01")).not.toBe(liveStorageKey("user02"));
    for (const sim of ["aqua-cloud-exercise-v1", "aqua-blue-practice-v1"]) expect(liveStorageKey("user01")).not.toContain(sim);
  });
  it("別のユーザーの保存データ・壊れたデータ・模擬モードの形式は読まない(空の進捗になる)", () => {
    const mine = JSON.stringify({ version: 1, userId: "user01", receipts: ["r1"], completedStages: ["S01", "S02"], report: null, updatedAt: "2026-11-02T00:00:00Z" });
    expect(parseLiveProgress(mine, "user01").completedStages).toEqual(["S01", "S02"]);
    expect(parseLiveProgress(mine, "user02")).toMatchObject({ userId: "user02", completedStages: [], receipts: [] });
    for (const bad of [null, "", "{", "[]", "null", JSON.stringify({ id: "x", ownerHash: "y", expiresAt: "z" })]) expect(parseLiveProgress(bad, "user01").completedStages).toEqual([]);
  });
  it("知らないステージ・形式の違う項目は取り込まない", () => {
    const raw = JSON.stringify({ userId: "user01", receipts: ["a", 5, null], completedStages: ["S03", "S99", 7], report: { observations: 1 } });
    const p = parseLiveProgress(raw, "user01");
    expect(p.completedStages).toEqual(["S03"]);
    expect(p.receipts).toEqual(["a"]);
    expect(p.report).toMatchObject({ observations: "" });
  });
  it("配点は既存と同じ(FLAG 1つ 8点で40点、調査レポートの項目の充足 10点)。ステージの順序も同じ", () => {
    const p = { ...emptyLiveProgress("user01"), completedStages: ["S01", "S02", "S03", "S04", "S05"] };
    expect(liveScore(p)).toMatchObject({ redFlags: 40, redReport: 0, maxFlags: 40, maxReport: 10 });
    const full = { ...p, report: { observations: "x".repeat(10), evidence: "x".repeat(10), timeline: "x".repeat(10), improvements: "x".repeat(10) } };
    expect(liveReportComplete(full.report)).toBe(true);
    expect(liveScore(full).red).toBe(50);
    expect(liveReportComplete({ ...full.report, timeline: "短い" })).toBe(false);
    expect(liveNextStage([])).toBe("S01");
    expect(liveNextStage(["S01", "S02"])).toBe("S03");
    expect(liveNextStage(["S01", "S02", "S03", "S04", "S05"])).toBeNull();
  });
});

describe("実機のステージ案内", () => {
  it("全ステージに、自分のアカウントで調べる場所の案内がある。FLAG の値・答え(S05 の IP と時刻)は書かない", () => {
    for (const stage of aquaScenario.redStages) expect(liveUserCommands[stage.id]?.length, stage.id).toBeGreaterThan(0);
    const text = JSON.stringify(liveUserCommands);
    expect(text).not.toMatch(/AQUA\{/);
    expect(text).not.toContain("198.51.100.23");
    expect(text).not.toContain("2026-11-02T00:03:00Z");
  });
});
