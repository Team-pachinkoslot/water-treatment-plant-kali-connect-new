// lab-files/(実機の Kali に置く読むためのファイル)が、模擬ターミナルの出力と一致することを確かめる。
// シナリオの教材を変えたら、このテストが失敗する。lab-files/files/ の該当ファイルを直すこと。
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { SimulatorScenarioRuntime } from "../src/lib/scenarios/simulator.server";
import { terminalLessons } from "../src/lib/scenarios/terminal-lessons";
import type { SessionAccess } from "../src/lib/scenarios/session-types";
import { commandFlows } from "./command-flows";

const LAB = join(process.cwd(), "lab-files");
const PLACEHOLDER = "[実機にはFLAGを置いていません。模擬ターミナルで同じコマンドを実行すると表示されます]";
const read = (path: string) => readFileSync(join(LAB, path), "utf8");
const allFiles = (dir: string): string[] => readdirSync(dir).flatMap(name => { const p = join(dir, name); return statSync(p).isDirectory() ? allFiles(p) : [p]; });

/** 模擬ターミナルのコマンド → lab-files のファイル */
const MATCHES: { stage: string; command: string; file: string }[] = [
  { stage: "S01", command: "curl http://aqua.lab.test:8080/training/discovery", file: "files/opt/icslab/www/training/discovery" },
  { stage: "S02", command: "curl http://aqua.lab.test:8080/", file: "files/opt/icslab/www/index.html" },
  { stage: "S02", command: "curl http://aqua.lab.test:8080/training/inspection", file: "files/opt/icslab/www/training/inspection" },
  { stage: "S03", command: "curl http://aqua.lab.test:8080/public/maintenance-note.txt", file: "files/opt/icslab/www/public/maintenance-note.txt" },
  { stage: "S04", command: "cat /home/aquareader/casefiles/README.txt", file: "files/home/aquareader/casefiles/README.txt" },
  { stage: "S05", command: "cat /srv/aqua-lab/readonly/logs/aqua-access.log", file: "files/srv/aqua-lab/readonly/logs/aqua-access.log" },
];

interface Row { kind: string; path: string; mode: string; owner: string; group: string; source: string; section: string }
const manifest = (): Row[] => read("manifest.tsv").split("\n").filter(l => l && !l.startsWith("#")).map(l => {
  const [kind, path, mode, owner, group, source, section] = l.split("\t");
  return { kind, path, mode, owner, group, source, section };
});
const symbolic = (mode: string) => [...mode.slice(1)].map(d => { const n = Number(d); return `${n & 4 ? "r" : "-"}${n & 2 ? "w" : "-"}${n & 1 ? "x" : "-"}`; }).join("");
/** ls -l の行のうち「種類と権限・所有者・グループ・名前」を確かめる(リンク数・サイズ・日付は比べない) */
function hasLsLine(output: string, type: string, row: Row, name: string) {
  return output.split("\n").some(line => {
    const parts = line.trim().split(/\s+/);
    return parts[0] === `${type}${symbolic(row.mode)}` && parts[2] === row.owner && parts[3] === row.group && parts.at(-1) === name;
  });
}

let runtime: SimulatorScenarioRuntime;
let access: SessionAccess;
const outputs: Record<string, string> = {};
let flags: string[] = [];

beforeEach(async () => {
  runtime = new SimulatorScenarioRuntime(":memory:");
  const s = await runtime.start("water-01");
  access = { sessionId: s.sessionId, token: s.token };
  flags = [];
  // 模擬ターミナルで、各ステージの教材コマンドと ls -l を実行して出力を集める
  for (const stage of ["S01", "S02", "S03", "S04", "S05"]) {
    const extra = stage === "S04" ? ["ls -l /home/aquareader", "ls -l /home/aquareader/casefiles/README.txt", "cat /home/aquareader/casefiles/README.txt"] : stage === "S05" ? ["ls -l /srv/aqua-lab/readonly/logs"] : [];
    for (const command of [...commandFlows[stage], ...terminalLessons[stage].steps.map(s => s.command), ...extra]) {
      const { result } = await runtime.executeCommand(access, stage, command);
      expect(result.exitCode, `${stage}: ${command}: ${result.output}`).toBe(0);
      outputs[command] = result.output;
    }
    if (stage === "S05") break;
    const flag = Object.values(outputs).join("\n").match(new RegExp(`AQUA\\{${stage}_[0-9a-f]+\\}`))![0];
    flags.push(flag);
    await runtime.submitFlag(access, stage, flag, { ports: "22,8080", risk: "公開メモから学習用アカウント情報が露出するリスク。", permission: "0444" });
  }
});
afterEach(() => runtime.dispose());

describe("lab-files", () => {
  it.each(MATCHES)("$file は模擬ターミナルの「$command」の出力と一致する(FLAG だけ案内文)", ({ command, file }) => {
    let expected = outputs[command];
    for (const flag of flags) expected = expected.split(flag).join(PLACEHOLDER);
    expect(expected).not.toMatch(/AQUA\{/);
    expect(read(file).replace(/\n$/, "")).toBe(expected);
  });

  it("FLAG を含まない。改行コードは LF", () => {
    for (const path of allFiles(LAB)) {
      const text = readFileSync(path, "utf8");
      expect(text, relative(LAB, path)).not.toMatch(/AQUA\{/);
      expect(text.includes("\r"), relative(LAB, path)).toBe(false);
    }
  });

  it("台帳の権限・所有者は、模擬ターミナルの ls -l の表示と同じ", () => {
    const rows = manifest();
    const row = (path: string) => rows.find(r => r.path === path)!;
    expect(hasLsLine(outputs["ls -l /home/aquareader/casefiles/README.txt"], "-", row("/home/aquareader/casefiles/README.txt"), "README.txt")).toBe(true);
    expect(hasLsLine(outputs["ls -l /home/aquareader"], "d", row("/home/aquareader/casefiles"), "casefiles")).toBe(true);
    expect(hasLsLine(outputs["ls -l /srv/aqua-lab/readonly/logs"], "-", row("/srv/aqua-lab/readonly/logs/aqua-access.log"), "aqua-access.log")).toBe(true);
  });

  it("台帳の元ファイルがすべてあり、lab-files/files/ に台帳にないファイルがない", () => {
    const sources = manifest().filter(r => r.kind === "file").map(r => r.source).sort();
    const present = allFiles(join(LAB, "files")).map(p => relative(LAB, p).split("\\").join("/")).sort();
    expect(present).toEqual(sources);
    for (const r of manifest().filter(r => r.kind === "file")) expect(r.source).toBe(`files${r.path}`);
  });

  it("演習用のファイルは、だれも書き込めない権限(0444 / 0555)", () => {
    for (const r of manifest()) {
      if (r.path === "/srv/aqua-lab") { expect(r.mode).toBe("0755"); expect(r.owner).toBe("root"); continue; }
      expect(r.mode, r.path).toBe(r.kind === "file" ? "0444" : "0555");
    }
  });
});
