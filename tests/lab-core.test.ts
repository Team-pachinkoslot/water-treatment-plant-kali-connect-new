// 実機モード(複数ユーザー): ユーザー定義の検査・パスワードのハッシュ・FLAG の計算と照合・署名つきトークン
import { describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { dummyPasswordHash, hashPassword, parseLabUsers, parsePasswordHash, verifyPassword } from "../src/lib/lab-core/users.mjs";
import { flagMatches, FLAG_PATTERN, labFlag, secretBytes } from "../src/lib/lab-core/flag.mjs";
import { signToken, verifyToken } from "../src/lib/lab-auth/tokens";
import { buildLabAuthConfig } from "../src/lib/lab-auth/config.server";

const FAST = { cost: 1024 };
const SECRET = "f".repeat(40);
const secrets = () => ({ LAB_SESSION_SECRET: "a".repeat(40), LAB_FLAG_SECRET: "b".repeat(40), RELAY_TOKEN_SECRET: "c".repeat(40) });

describe("パスワードのハッシュ(scrypt)", () => {
  it("ユーザーごとのソルトで作り、正しいパスワードだけが照合に通る", () => {
    const a = hashPassword("correct horse battery", FAST);
    const b = hashPassword("correct horse battery", FAST);
    expect(a).toMatch(/^scrypt\$1024\$8\$1\$[A-Za-z0-9_-]+\$[A-Za-z0-9_-]+$/);
    expect(a).not.toBe(b);
    expect(a).not.toContain("correct horse");
    expect(verifyPassword(a, "correct horse battery")).toBe(true);
    for (const wrong of ["correct horse batterY", "", " correct horse battery", "x".repeat(2000)]) expect(verifyPassword(a, wrong)).toBe(false);
    expect(verifyPassword("scrypt$bad", "correct horse battery")).toBe(false);
    expect(verifyPassword(undefined, "x")).toBe(false);
  });
  it("短いパスワードは作らない。大きすぎるパラメータのハッシュは読まない", () => {
    expect(() => hashPassword("short", FAST)).toThrow(/10 文字以上/);
    const huge = parsePasswordHash(`scrypt$4294967296$8$1$${"A".repeat(22)}$${"A".repeat(43)}`);
    expect(huge.ok).toBe(false);
  });
  it("知らない ID 用のダミーのハッシュでも、同じ形式で照合できる(常に不一致)", () => {
    const dummy = dummyPasswordHash(FAST);
    expect(parsePasswordHash(dummy).ok).toBe(true);
    expect(verifyPassword(dummy, "anything at all")).toBe(false);
  });
});

describe("LAB_USERS の検査", () => {
  const good = (id: string) => ({ id, name: `名前${id}`, passwordHash: hashPassword("password-0123", FAST) });
  it("正しい定義を読み込む", () => {
    const result = parseLabUsers(JSON.stringify([good("user01"), good("user02")]));
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.users.map(u => [u.id, u.name])).toEqual([["user01", "名前user01"], ["user02", "名前user02"]]);
  });
  it.each([
    ["未設定", undefined, /未設定/],
    ["JSON でない", "{", /JSON ではありません/],
    ["配列でない", "{}", /配列/],
    ["空の配列", "[]", /1人も/],
    ["平文のパスワード", JSON.stringify([{ id: "user01", name: "x", passwordHash: "plain-password" }]), /passwordHash の形式/],
    ["id に大文字", JSON.stringify([{ ...good("user01"), id: "User01" }]), /id は英小文字と数字/],
    ["id が短い", JSON.stringify([{ ...good("user01"), id: "ab" }]), /id は英小文字と数字/],
    ["id に記号", JSON.stringify([{ ...good("user01"), id: "user_01" }]), /id は英小文字と数字/],
    ["id が長い", JSON.stringify([{ ...good("user01"), id: "a".repeat(17) }]), /id は英小文字と数字/],
    ["id の重複", JSON.stringify([good("user01"), good("user01")]), /重複/],
  ])("%s を拒否する", (_label, raw, message) => {
    const result = parseLabUsers(raw);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.join("\n")).toMatch(message);
  });
  it("エラーの文に、ハッシュ・パスワードを含めない", () => {
    const hash = hashPassword("password-0123", FAST);
    const result = parseLabUsers(JSON.stringify([{ id: "BAD", name: "x", passwordHash: hash }]));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(JSON.stringify(result.errors)).not.toContain(hash.slice(10));
  });
  it("設定(環境変数)の検査: 不正なら無効にし、理由にハッシュを出さない。3つの秘密の値は別の値にする", () => {
    const hash = hashPassword("password-0123", FAST);
    const env = { LAB_USERS: JSON.stringify([{ id: "user01", name: "a", passwordHash: hash }]), ...secrets() };
    const ok = buildLabAuthConfig(env);
    expect(ok.ok).toBe(true);
    const bad = buildLabAuthConfig({ ...env, LAB_FLAG_SECRET: "short", RELAY_TOKEN_SECRET: undefined });
    expect(bad.ok).toBe(false);
    if (!bad.ok) { const text = bad.reasons.join("\n"); expect(text).toMatch(/LAB_FLAG_SECRET/); expect(text).toMatch(/RELAY_TOKEN_SECRET/); expect(text).not.toContain(hash); }
    const same = buildLabAuthConfig({ ...env, LAB_FLAG_SECRET: "a".repeat(40) });
    expect(same.ok).toBe(false);
    expect(buildLabAuthConfig({}).ok).toBe(false);
  });
});

describe("FLAG の計算と照合", () => {
  it("既存の書式で、ユーザーとステージごとに決まる(同じ入力は同じ値)", () => {
    const flag = labFlag(SECRET, "user01", "S01");
    expect(flag).toMatch(FLAG_PATTERN);
    expect(flag).toMatch(/^AQUA\{S01_[0-9a-f]{16}\}$/);
    expect(labFlag(SECRET, "user01", "S01")).toBe(flag);
    expect(labFlag(SECRET, "user02", "S01")).not.toBe(flag);
    expect(labFlag(SECRET, "user01", "S02")).not.toBe(flag);
    expect(labFlag("g".repeat(40), "user01", "S01")).not.toBe(flag);
  });
  it("HMAC-SHA256(secret, \"<userId>:<stageId>\") の先頭16桁", async () => {
    const { createHmac } = await import("node:crypto");
    const hex = createHmac("sha256", Buffer.from(SECRET)).update("user01:S03").digest("hex").slice(0, 16);
    expect(labFlag(SECRET, "user01", "S03")).toBe(`AQUA{S03_${hex}}`);
  });
  it("短い秘密の値・不正な id / ステージは受け付けない", () => {
    expect(() => labFlag("short", "user01", "S01")).toThrow(/32/);
    expect(() => labFlag(SECRET, "User 01", "S01")).toThrow();
    expect(() => labFlag(SECRET, "user01", "s1;")).toThrow();
    expect(() => secretBytes(randomBytes(16))).toThrow();
  });
  it("別のユーザーの FLAG・違うステージの FLAG・長すぎる入力は不一致", () => {
    const mine = labFlag(SECRET, "user01", "S02");
    expect(flagMatches(mine, mine)).toBe(true);
    expect(flagMatches(mine, labFlag(SECRET, "user02", "S02"))).toBe(false);
    expect(flagMatches(mine, labFlag(SECRET, "user01", "S03"))).toBe(false);
    expect(flagMatches(mine, mine + "x")).toBe(false);
    expect(flagMatches(mine, mine.slice(0, -1))).toBe(false);
    expect(flagMatches(mine, "x".repeat(1000))).toBe(false);
    expect(flagMatches(mine, undefined)).toBe(false);
    expect(flagMatches(mine, 123)).toBe(false);
  });
});

describe("署名つきトークン", () => {
  const key = Buffer.from(SECRET);
  it("署名と期限を確かめる。用途・鍵・本文の改ざんは拒否する", () => {
    const now = Date.now();
    const token = signToken(key, "purpose-a", { u: "user01", exp: now + 60_000 });
    expect(verifyToken(key, "purpose-a", token, now)).toMatchObject({ u: "user01" });
    expect(verifyToken(key, "purpose-b", token, now)).toBeNull();
    expect(verifyToken(Buffer.from("z".repeat(40)), "purpose-a", token, now)).toBeNull();
    expect(verifyToken(key, "purpose-a", token, now + 61_000)).toBeNull();
    const [body, sig] = token.split(".");
    const forged = Buffer.from(JSON.stringify({ u: "user02", exp: now + 60_000 })).toString("base64url");
    expect(verifyToken(key, "purpose-a", `${forged}.${sig}`, now)).toBeNull();
    expect(verifyToken(key, "purpose-a", `${body}.${sig.slice(0, -1)}A`, now)).toBeNull();
    for (const bad of ["", "abc", "a.b.c", undefined, 12, "x".repeat(2000)]) expect(verifyToken(key, "purpose-a", bad, now)).toBeNull();
  });
});
