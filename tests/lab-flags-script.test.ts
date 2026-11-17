// npm run lab:flags(scripts/lab-flags.mjs)の配置物: FLAG の置き場所・秘密の値を含まないこと
import { describe, expect, it } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PLACEHOLDER, buildUserFiles, resolveUserIds, stage5Answer, USER_FILES } from "../scripts/lab-flags.mjs";
import { labFlag } from "../src/lib/lab-core/flag.mjs";
import { hashPassword } from "../src/lib/lab-core/users.mjs";
import { stage5Answer as serverStage5Answer } from "../src/lib/live-flags/stages.server";

const SECRET = "s".repeat(40);
const LAB = join(process.cwd(), "lab-files");
const read = (path: string) => readFileSync(join(LAB, path), "utf8");
const all = (dir: string): string[] => readdirSync(dir).flatMap(n => { const p = join(dir, n); return statSync(p).isDirectory() ? all(p) : [p]; });

describe("FLAG の配置物", () => {
  it("各ステージの FLAG は、模擬ターミナルで FLAG が表示される場所(S01〜S04)と同じファイルの、案内文の位置に入る", () => {
    const files = buildUserFiles({ secret: SECRET, userId: "user01", read });
    const where = (stage: string) => Object.entries(files).filter(([, text]) => text.includes(labFlag(SECRET, "user01", stage))).map(([path]) => path);
    expect(where("S01")).toEqual(["www/training/discovery"]);
    expect(where("S02")).toEqual(["www/training/inspection"]);
    expect(where("S03")).toEqual(["www/public/maintenance-note.txt"]);
    expect(where("S04")).toEqual(["casefiles/README.txt"]);
    expect(where("S05")).toEqual(["evidence/flag.txt"]);
    // 案内文は残らない。FLAG 以外の本文は、lab-files/files の元ファイルと同じ
    for (const [path, text] of Object.entries(files)) expect(text, path).not.toContain(PLACEHOLDER);
    for (const item of USER_FILES) {
      const expected = read(item.from).replace(PLACEHOLDER, item.stage ? labFlag(SECRET, "user01", item.stage) : PLACEHOLDER);
      expect(files[item.to].trimEnd()).toBe(expected.trimEnd());
    }
  });
  it("S01 の FLAG は discovery の flag の値(JSON として読める)", () => {
    const files = buildUserFiles({ secret: SECRET, userId: "user02", read });
    expect(JSON.parse(files["www/training/discovery"]).flag).toBe(labFlag(SECRET, "user02", "S01"));
  });
  it("ユーザーごとに FLAG が違い、同じ入力なら同じ(作り直しても変わらない)", () => {
    const a = buildUserFiles({ secret: SECRET, userId: "user01", read });
    const b = buildUserFiles({ secret: SECRET, userId: "user02", read });
    expect(buildUserFiles({ secret: SECRET, userId: "user01", read })).toEqual(a);
    for (const path of ["www/training/discovery", "www/training/inspection", "www/public/maintenance-note.txt", "casefiles/README.txt", "evidence/flag.txt"]) expect(a[path]).not.toBe(b[path]);
  });
  it("フォルダの一覧を出さない(training・public に index.html)", () => {
    const files = buildUserFiles({ secret: SECRET, userId: "user01", read });
    expect(files["www/training/index.html"]).toBeDefined();
    expect(files["www/public/index.html"]).toBeDefined();
    expect(files["www/training/index.html"]).not.toMatch(/inspection|discovery/);
  });
  it("S05 の置き場所(送信元・時刻)は、画面の判定と同じ求め方で、ログから決まる", () => {
    const answer = stage5Answer(read("files/srv/aqua-lab/readonly/logs/aqua-access.log"));
    expect(answer).toEqual(serverStage5Answer());
    expect(answer.ip).toBe("198.51.100.23");
    expect(answer.time).toBe("2026-11-02T00:03:00Z");
  });
  it("案内文が欠けた・重複した元ファイルは、黙って出力せず失敗する", () => {
    expect(() => buildUserFiles({ secret: SECRET, userId: "user01", read: () => "FLAG なし" })).toThrow(/案内文/);
  });
});

describe("ユーザーの一覧", () => {
  it("--users / LAB_USER_IDS / LAB_USERS の順に決める。形式を検査する", () => {
    expect(resolveUserIds({ argument: "user01, user02,user01", env: {} })).toEqual(["user01", "user02"]);
    expect(resolveUserIds({ argument: undefined, env: { LAB_USER_IDS: "user03" } })).toEqual(["user03"]);
    const hash = hashPassword("password-0123", { cost: 1024 });
    expect(resolveUserIds({ argument: undefined, env: { LAB_USERS: JSON.stringify([{ id: "user09", name: "n", passwordHash: hash }]) } })).toEqual(["user09"]);
    expect(() => resolveUserIds({ argument: "User01", env: {} })).toThrow(/3〜16/);
    expect(() => resolveUserIds({ argument: undefined, env: {} })).toThrow(/ユーザーの一覧/);
  });
});

describe("コマンド(実際に出力する)", () => {
  const run = (args: string[], env: Record<string, string> = {}) => spawnSync(process.execPath, ["scripts/lab-flags.mjs", ...args], { cwd: process.cwd(), env: { PATH: process.env.PATH ?? "", ...env } as unknown as NodeJS.ProcessEnv, encoding: "utf8" });
  it("出力は指定したフォルダだけに作り、秘密の値を含まない。標準出力にも FLAG・秘密を出さない", () => {
    const out = mkdtempSync(join(tmpdir(), "lab-flags-"));
    const dir = join(out, "generated");
    try {
      const r = run(["--users", "user01,user02", "--out", dir], { LAB_FLAG_SECRET: SECRET });
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout + r.stderr).not.toContain(SECRET);
      expect(r.stdout + r.stderr).not.toMatch(/AQUA\{/);
      const files = all(dir);
      for (const f of files) {
        const text = readFileSync(f, "utf8");
        expect(text, f).not.toContain(SECRET);
        expect(text, f).not.toMatch(/LAB_FLAG_SECRET|passwordHash|scrypt\$/);
      }
      expect(readFileSync(join(dir, "users.list"), "utf8")).toBe("user01\nuser02\n");
      expect(readFileSync(join(dir, "evidence.env"), "utf8")).toBe("S05_SOURCE_IP=198.51.100.23\nS05_FIRST_TIME=2026-11-02T00:03:00Z\n");
      expect(readFileSync(join(dir, "users/user02/casefiles/README.txt"), "utf8")).toContain(labFlag(SECRET, "user02", "S04"));
      expect(existsSync(join(dir, "users/user01/evidence/flag.txt"))).toBe(true);
      // 作り直しても、同じ秘密の値・同じユーザーなら同じ内容
      const again = run(["--users", "user01,user02", "--out", dir], { LAB_FLAG_SECRET: SECRET });
      expect(again.status).toBe(0);
      expect(readFileSync(join(dir, "users/user02/casefiles/README.txt"), "utf8")).toContain(labFlag(SECRET, "user02", "S04"));
    } finally { rmSync(out, { recursive: true, force: true }); }
  });
  it("秘密の値を引数で渡すこと・未設定・空でないほかのフォルダへの出力を拒否する", () => {
    expect(run(["--users", "user01", "--secret", SECRET]).status).not.toBe(0);
    const none = run(["--users", "user01"]);
    expect(none.status).not.toBe(0);
    expect(none.stderr).toMatch(/LAB_FLAG_SECRET/);
    const out = mkdtempSync(join(tmpdir(), "lab-flags-"));
    try {
      execFileSync(process.execPath, ["-e", `require("fs").writeFileSync(${JSON.stringify(join(out, "keep.txt"))}, "x")`]);
      const r = run(["--users", "user01", "--out", out], { LAB_FLAG_SECRET: SECRET });
      expect(r.status).not.toBe(0);
      expect(existsSync(join(out, "keep.txt"))).toBe(true);
    } finally { rmSync(out, { recursive: true, force: true }); }
  });
});
