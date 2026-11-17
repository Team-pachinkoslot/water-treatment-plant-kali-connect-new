// 実機ターミナル(画面側)の切り替えとメッセージ処理
import { describe, expect, it } from "vitest";
import { DEFAULT_RELAY_URL, resolveRelayUrl, resolveTerminalMode } from "../src/lib/live-terminal/config";
import { INPUT_CHUNK_UNITS, chunkInput, encode, parseServerMessage } from "../src/lib/live-terminal/protocol";
import { liveStageNotes, simCommandsFor } from "../src/lib/live-terminal/stage-notes";
import { simulateCommand } from "../src/lib/scenarios/terminal.server";
import { aquaScenario } from "../src/lib/scenarios/aqua";
import { initialTerminal, terminalLessons, type TerminalState } from "../src/lib/scenarios/terminal-lessons";
import { LIMITS, parseClientMessage } from "../tools/terminal-relay/lib.mjs";

describe("terminal mode", () => {
  it("live のときだけ実機。未設定・sim・その他は模擬(既定)", () => {
    expect(resolveTerminalMode("live")).toBe("live");
    for (const v of [undefined, "", "sim", "LIVE", "true"]) expect(resolveTerminalMode(v)).toBe("sim");
  });
  it("中継サーバーの URL はループバックの ws:// だけ。それ以外は既定値", () => {
    expect(resolveRelayUrl(undefined)).toBe(DEFAULT_RELAY_URL);
    expect(resolveRelayUrl("ws://127.0.0.1:3101")).toBe("ws://127.0.0.1:3101/");
    expect(resolveRelayUrl("ws://localhost:3001")).toBe("ws://localhost:3001/");
    for (const v of ["ws://192.168.56.10:3001", "wss://example.com", "http://127.0.0.1:3001", "ws://127.0.0.1:3001/?host=10.0.0.1", "not a url"]) expect(resolveRelayUrl(v)).toBe(DEFAULT_RELAY_URL);
  });
});

describe("protocol", () => {
  it("長い入力(貼り付け)を、中継サーバーの上限に収まる大きさに分ける", () => {
    const text = "あ".repeat(5000) + "😀".repeat(700) + "ls\r";
    const chunks = chunkInput(text);
    expect(chunks.join("")).toBe(text);
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(INPUT_CHUNK_UNITS);
      expect(Buffer.byteLength(chunk, "utf8")).toBeLessThanOrEqual(LIMITS.maxInputBytes);
      // 分けたあとも、中継サーバーの検査を通る
      expect(parseClientMessage(encode({ type: "input", data: chunk })).ok).toBe(true);
      // サロゲートペアを分けない
      expect(/[\ud800-\udbff]$/.test(chunk)).toBe(false);
    }
    expect(chunkInput("")).toEqual([]);
  });
  it("中継サーバーからのメッセージを検証する", () => {
    expect(parseServerMessage(JSON.stringify({ type: "output", data: "trainee\r\n" }))).toEqual({ type: "output", data: "trainee\r\n" });
    expect(parseServerMessage(JSON.stringify({ type: "status", state: "online", message: "ok" }))).toEqual({ type: "status", state: "online", message: "ok" });
    for (const bad of ["x", JSON.stringify({ type: "status", state: "hacked" }), JSON.stringify({ type: "output", data: 1 }), JSON.stringify(null)]) expect(parseServerMessage(bad)).toBeNull();
    expect(parseServerMessage(new ArrayBuffer(4))).toBeNull();
  });
  it("resize は中継サーバーの検査を通る", () => {
    expect(parseClientMessage(encode({ type: "resize", cols: 120, rows: 30 })).ok).toBe(true);
  });
});

describe("stage notes", () => {
  it("全ステージに、実機での扱いがある。模擬の教材コマンドをすべて扱う", () => {
    for (const stage of aquaScenario.redStages) {
      const notes = liveStageNotes[stage.id];
      expect(notes, stage.id).toBeDefined();
      const listed = notes.commands.map(c => c.command);
      for (const step of terminalLessons[stage.id].steps) {
        // S04 の ls -l / cat は、模擬と同じ絶対パスのコマンドで扱う
        expect(listed, `${stage.id}: ${step.command}`).toContain(step.command);
      }
    }
  });
  it("ssh は実機で再現しない(c)", () => {
    expect(liveStageNotes.S04.commands.find(c => c.command.startsWith("ssh "))?.cls).toBe("c");
  });
});

describe("模擬ターミナルで FLAG を取得するコマンド", () => {
  const read = (stageId: string) => ({ stageId, files: [{ path: "x", content: "2026 198.51.100.23 GET / 401" }, { path: "y", content: "y" }] });
  it.each([
    ["S01", "kali"], ["S02", "kali"], ["S03", "kali"], ["S04", "kali"], ["S05", "kali"], ["S05", "target"],
  ] as const)("%s(模擬の接続先: %s)は、一覧を上から実行すると、すべて通り「確認できたこと」がそろう", (stageId, host) => {
    let state: TerminalState = { ...initialTerminal(), host, cwd: host === "target" ? "/home/aquareader" : "/home/learner" };
    const list = simCommandsFor(stageId, state);
    for (const { command } of list) {
      const r = simulateCommand({ state, command, stageId, read });
      expect(r.exitCode, `${command}: ${r.output}`).toBe(0);
      state = r.terminal;
    }
    expect(terminalLessons[stageId].steps.every(s => state.observations.includes(s.observation))).toBe(true);
    expect(simCommandsFor(stageId, state).every(c => c.done)).toBe(true);
  });
  it("S04・S05 で模擬ターミナルが訓練サーバー側にいないときは、先に ssh を入れる", () => {
    expect(simCommandsFor("S05", initialTerminal())[0].command).toBe("ssh aquareader@aqua.lab.test");
    expect(simCommandsFor("S05", { ...initialTerminal(), host: "target" })[0].command).not.toMatch(/^ssh /);
    const exited = { ...initialTerminal(), observations: ["S04:connected"] };
    expect(simCommandsFor("S04", exited)[0]).toMatchObject({ command: "ssh aquareader@aqua.lab.test", done: false });
  });
});
