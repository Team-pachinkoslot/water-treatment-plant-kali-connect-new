// 実機モード(複数ユーザー)の API: ログイン・ログアウト・状態・接続トークン・FLAG の判定
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHmac } from "node:crypto";
import { POST as login } from "../src/app/api/lab/login/route";
import { POST as logout } from "../src/app/api/lab/logout/route";
import { GET as me } from "../src/app/api/lab/me/route";
import { POST as relayToken } from "../src/app/api/lab/relay-token/route";
import { POST as flagRoute } from "../src/app/api/lab/flag/route";
import { hashPassword } from "../src/lib/lab-core/users.mjs";
import { labFlag } from "../src/lib/lab-core/flag.mjs";
import { resetLabAuthCache } from "../src/lib/lab-auth/config.server";
import { resetRateLimits } from "../src/lib/lab-auth/rate-limit.server";
import { verifyToken } from "../src/lib/lab-auth/tokens";
import { verifyRelayToken } from "../tools/terminal-relay/lib.mjs";
import { stage5Answer } from "../src/lib/live-flags/stages.server";

const ORIGIN = "https://aqua.example";
const S = { session: "a".repeat(40), flag: "b".repeat(40), relay: "c".repeat(40) };
const PASSWORDS = { user01: "password-for-user01", user02: "password-for-user02" };

function req(path: string, body: unknown = {}, cookie = "", method = "POST", headers: Record<string, string> = {}) {
  return new Request(ORIGIN + path, {
    method, headers: { host: "aqua.example", origin: ORIGIN, "content-type": "application/json", ...(cookie ? { cookie } : {}), ...headers },
    ...(method === "POST" ? { body: JSON.stringify(body) } : {}),
  });
}
const cookieOf = (response: Response) => response.headers.getSetCookie().map(c => c.split(";")[0]).find(c => c.startsWith("lab_session=") && c !== "lab_session=") ?? "";
async function signIn(id: "user01" | "user02" = "user01") {
  const response = await login(req("/api/lab/login", { id, password: PASSWORDS[id] }));
  expect(response.status).toBe(200);
  return cookieOf(response);
}
const evidenceFor = (stage: string) => stage === "S01" ? { ports: "22,8080" } : stage === "S03" ? { risk: "公開メモから学習用の情報が露出する。" } : stage === "S04" ? { permission: "0444" } : stage === "S05" ? { sourceIp: stage5Answer().ip, firstEventTimestampUtc: stage5Answer().time } : {};
async function submit(cookie: string, userId: string, stage: string, receipts: string[], flag = labFlag(S.flag, userId, stage)) {
  const response = await flagRoute(req("/api/lab/flag", { stageId: stage, flag, evidence: evidenceFor(stage), receipts }, cookie));
  return { response, data: await response.json() };
}

beforeEach(() => {
  vi.stubEnv("LAB_USERS", JSON.stringify(Object.entries(PASSWORDS).map(([id, p]) => ({ id, name: `表示名${id}`, passwordHash: hashPassword(p, { cost: 1024 }) }))));
  vi.stubEnv("LAB_SESSION_SECRET", S.session);
  vi.stubEnv("LAB_FLAG_SECRET", S.flag);
  vi.stubEnv("RELAY_TOKEN_SECRET", S.relay);
  resetLabAuthCache(); resetRateLimits();
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); resetLabAuthCache(); resetRateLimits(); });

describe("ログイン", () => {
  it("正しい ID とパスワードで、HttpOnly・SameSite=Lax・8時間の署名つき Cookie を発行する(中身は id と期限だけ)", async () => {
    const response = await login(req("/api/lab/login", { id: "user01", password: PASSWORDS.user01 }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ user: { id: "user01", name: "表示名user01" } });
    const set = response.headers.getSetCookie().find(c => c.startsWith("lab_session=") && !c.startsWith("lab_session=;"))!;
    expect(set).toMatch(/HttpOnly/);
    expect(set).toMatch(/SameSite=Lax/);
    expect(set).toMatch(/Max-Age=28800/);
    expect(set).toMatch(/Secure/);
    const payload = verifyToken<{ u: string; exp: number }>(Buffer.from(S.session), "lab-session", cookieOf(response).split("=")[1]);
    expect(Object.keys(payload!).sort()).toEqual(["exp", "u"]);
    expect(payload!.u).toBe("user01");
    expect(payload!.exp - Date.now()).toBeGreaterThan(7.9 * 3600_000);
    expect(payload!.exp - Date.now()).toBeLessThanOrEqual(8 * 3600_000);
  });
  it("間違いは、ID の有無によらず同じ状態・同じ文言(ID の存在が分からない)", async () => {
    const a = await login(req("/api/lab/login", { id: "user01", password: "wrong-password-1" }));
    const b = await login(req("/api/lab/login", { id: "nobody", password: "wrong-password-1" }));
    const c = await login(req("/api/lab/login", { id: "Bad ID!", password: "wrong-password-1" }));
    expect([a.status, b.status, c.status]).toEqual([401, 401, 401]);
    const bodies = await Promise.all([a.json(), b.json(), c.json()]);
    expect(bodies[1]).toEqual(bodies[0]);
    expect(bodies[2]).toEqual(bodies[0]);
    expect(bodies[0].error.code).toBe("LOGIN_FAILED");
    for (const r of [a, b, c]) expect(cookieOf(r)).toBe("");
  });
  it("失敗が続くと待たされ、上限を超えると 429", async () => {
    vi.useFakeTimers();
    const attempt = async () => { const p = login(req("/api/lab/login", { id: "user01", password: "wrong-password-1" })); await vi.runAllTimersAsync(); return p; };
    for (let i = 0; i < 10; i++) expect((await attempt()).status).toBe(401);
    expect((await attempt()).status).toBe(429);
    // 正しいパスワードでも、上限の間は通さない(総当たりを鈍らせる)
    const p = login(req("/api/lab/login", { id: "user01", password: PASSWORDS.user01 })); await vi.runAllTimersAsync();
    expect((await p).status).toBe(429);
  });
  it("別のサイトからの要求・JSON でない要求を拒否する", async () => {
    expect((await login(req("/api/lab/login", { id: "user01", password: PASSWORDS.user01 }, "", "POST", { origin: "https://evil.example" }))).status).toBe(403);
    expect((await login(req("/api/lab/login", {}, "", "POST", { "content-type": "text/plain" }))).status).toBe(415);
  });
  it("設定が正しくないときは、ログインを無効にする(503。ハッシュ・秘密の値は返さない)", async () => {
    vi.stubEnv("LAB_USERS", JSON.stringify([{ id: "user01", name: "x", passwordHash: "plain" }]));
    resetLabAuthCache();
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await login(req("/api/lab/login", { id: "user01", password: "plain" }));
    expect(response.status).toBe(503);
    expect(JSON.stringify(await response.json())).not.toContain("plain");
    const logged = spy.mock.calls.flat().join("\n");
    expect(logged).toMatch(/無効にしました/);
    expect(logged).not.toMatch(/scrypt\$\d+\$/); // 実際のハッシュの文字列は出さない(「scrypt$...」という説明文は可)
    expect(logged).not.toContain("plain");
    spy.mockRestore();
    const state = await me(req("/api/lab/me", undefined, "", "GET"));
    expect((await state.json()).configured).toBe(false);
  });
});

describe("状態・ログアウト", () => {
  it("ログイン前は user が null、ログイン後は id と表示名だけを返す", async () => {
    expect(await (await me(req("/api/lab/me", undefined, "", "GET"))).json()).toEqual({ configured: true, user: null });
    const cookie = await signIn();
    expect(await (await me(req("/api/lab/me", undefined, cookie, "GET"))).json()).toEqual({ configured: true, user: { id: "user01", name: "表示名user01" } });
  });
  it("改ざんした Cookie・期限切れの Cookie は未ログインとして扱う", async () => {
    const cookie = await signIn();
    const [name, value] = cookie.split("=");
    const [body, sig] = value.split(".");
    const forged = Buffer.from(JSON.stringify({ u: "user02", exp: Date.now() + 3600_000 })).toString("base64url");
    for (const bad of [`${name}=${forged}.${sig}`, `${name}=${body}.${"A".repeat(43)}`, `${name}=garbage`]) {
      expect((await (await me(req("/api/lab/me", undefined, bad, "GET"))).json()).user).toBeNull();
    }
    const expired = Buffer.from(JSON.stringify({ u: "user01", exp: Date.now() - 1000 })).toString("base64url");
    const sigExpired = createHmac("sha256", Buffer.from(S.session)).update(`lab-session.${expired}`).digest("base64url");
    expect((await (await me(req("/api/lab/me", undefined, `${name}=${expired}.${sigExpired}`, "GET"))).json()).user).toBeNull();
  });
  it("ログアウトで Cookie を消す", async () => {
    const response = await logout(req("/api/lab/logout"));
    expect(response.status).toBe(200);
    expect(response.headers.getSetCookie().join("\n")).toMatch(/lab_session=;[^\n]*Max-Age=0/);
  });
});

describe("接続トークン(/api/lab/relay-token)", () => {
  it("未ログインは 401。ログイン中は、id・60秒の期限・一度きりの識別子だけのトークンを返す", async () => {
    expect((await relayToken(req("/api/lab/relay-token"))).status).toBe(401);
    const cookie = await signIn("user02");
    const response = await relayToken(req("/api/lab/relay-token", {}, cookie));
    expect(response.status).toBe(200);
    const data = await response.json();
    const payload = verifyToken<Record<string, unknown>>(Buffer.from(S.relay), "lab-relay", data.token)!;
    expect(Object.keys(payload).sort()).toEqual(["exp", "jti", "u"]);
    expect(payload.u).toBe("user02");
    expect(payload.exp as number - Date.now()).toBeLessThanOrEqual(60_000);
    expect(payload.exp as number - Date.now()).toBeGreaterThan(55_000);
    // 中継サーバー側の検証関数(別の実装)でも通る
    expect(verifyRelayToken(Buffer.from(S.relay), data.token)).toMatchObject({ ok: true, userId: "user02" });
    // 発行のたびに識別子が変わる
    const again = await (await relayToken(req("/api/lab/relay-token", {}, cookie))).json();
    expect(verifyRelayToken(Buffer.from(S.relay), again.token)).toMatchObject({ ok: true });
    expect(again.token).not.toBe(data.token);
    // 接続先・鍵などは含まない
    expect(JSON.stringify(data)).not.toMatch(/lab_user|ssh|host|key/i);
  });
});

describe("FLAG の判定(/api/lab/flag)", () => {
  it("未ログインは 401", async () => {
    const response = await flagRoute(req("/api/lab/flag", { stageId: "S01", flag: labFlag(S.flag, "user01", "S01") }));
    expect(response.status).toBe(401);
  });
  it("自分の FLAG で正解になり、署名つきの記録(ユーザー・ステージ・時刻)を返す", async () => {
    const cookie = await signIn();
    const { response, data } = await submit(cookie, "user01", "S01", []);
    expect(response.status).toBe(200);
    expect(data).toMatchObject({ ok: true, stageId: "S01", completedStages: ["S01"], nextStage: "S02" });
    const receipt = verifyToken<{ u: string; s: string; at: string }>(Buffer.from(S.session), "lab-flag-receipt", data.receipts[0])!;
    expect(receipt).toMatchObject({ u: "user01", s: "S01" });
    expect(Date.parse(receipt.at)).not.toBeNaN();
  });
  it("別のユーザーの FLAG・誤った FLAG は不正解", async () => {
    const cookie = await signIn("user01");
    vi.useFakeTimers();
    const run = async (flag: string) => { const p = submit(cookie, "user01", "S01", [], flag); await vi.runAllTimersAsync(); return p; };
    const other = await run(labFlag(S.flag, "user02", "S01"));
    expect(other.response.status).toBe(400);
    expect(other.data.error.code).toBe("FLAG_INCORRECT");
    expect((await run("AQUA{S01_0000000000000000}")).data.error.code).toBe("FLAG_INCORRECT");
    // 模擬モードの形式のFLAG(ランダム)・ほかのステージの FLAG も不正解
    expect((await run("AQUA{S01_" + "ab".repeat(24) + "}")).data.error.code).toBe("FLAG_INCORRECT");
    expect((await run(labFlag(S.flag, "user01", "S02"))).data.error.code).toBe("FLAG_INCORRECT");
  });
  it("ステージの順序: 前のステージを完了するまで、先のステージは受け付けない。偽造した記録は使えない", async () => {
    const cookie = await signIn("user01");
    const skipped = await submit(cookie, "user01", "S02", []);
    expect(skipped.response.status).toBe(409);
    expect(skipped.data.error.code).toBe("STAGE_LOCKED");
    const forged = await submit(cookie, "user01", "S02", ["x.y", Buffer.from("{}").toString("base64url") + "." + "A".repeat(43)]);
    expect(forged.data.error.code).toBe("STAGE_LOCKED");
    // 別のユーザーの記録も使えない
    const other = await signIn("user02");
    const o1 = await submit(other, "user02", "S01", []);
    const stolen = await submit(cookie, "user01", "S02", o1.data.receipts);
    expect(stolen.data.error.code).toBe("STAGE_LOCKED");
  });
  it("S01〜S05 を順に提出して、5つとも正解になる(配点は既存と同じ 8点 × 5)", async () => {
    const cookie = await signIn("user02");
    let receipts: string[] = [];
    for (const stage of ["S01", "S02", "S03", "S04", "S05"]) {
      const { response, data } = await submit(cookie, "user02", stage, receipts);
      expect(response.status, JSON.stringify(data)).toBe(200);
      receipts = data.receipts;
      expect(data.completedStages).toHaveLength(["S01", "S02", "S03", "S04", "S05"].indexOf(stage) + 1);
    }
    const { liveScore } = await import("../src/lib/live-flags/progress");
    expect(liveScore({ version: 1, userId: "user02", receipts, completedStages: ["S01", "S02", "S03", "S04", "S05"], report: null, updatedAt: "" }).redFlags).toBe(40);
  });
  it("根拠の確認は模擬モードと同じ条件(S01 のポート・S03 のリスク・S04 の権限・S05 の送信元と時刻)", async () => {
    const cookie = await signIn("user01");
    const bad = async (stage: string, evidence: Record<string, string>, receipts: string[]) => {
      const response = await flagRoute(req("/api/lab/flag", { stageId: stage, flag: labFlag(S.flag, "user01", stage), evidence, receipts }, cookie));
      return (await response.json()).error?.code;
    };
    vi.useFakeTimers();
    const run = async (...args: Parameters<typeof bad>) => { const p = bad(...args); await vi.runAllTimersAsync(); return p; };
    expect(await run("S01", { ports: "22" }, [])).toBe("EVIDENCE_REQUIRED");
    let receipts: string[] = [];
    for (const stage of ["S01", "S02"]) receipts = (await (async () => { const p = submit(cookie, "user01", stage, receipts); await vi.runAllTimersAsync(); return (await p).data; })()).receipts;
    expect(await run("S03", { risk: "短い" }, receipts)).toBe("EVIDENCE_REQUIRED");
  });
  it("誤答が続くと待ち時間が入り、上限を超えると 429(正解でも通さない)", async () => {
    const cookie = await signIn("user01");
    vi.useFakeTimers();
    const run = async (flag: string) => { const p = submit(cookie, "user01", "S01", [], flag); await vi.runAllTimersAsync(); return p; };
    for (let i = 0; i < 10; i++) expect((await run("AQUA{S01_0000000000000000}")).response.status).toBe(400);
    const blocked = await run(labFlag(S.flag, "user01", "S01"));
    expect(blocked.response.status).toBe(429);
  });
  it("応答に、秘密の値・計算した正解の FLAG を含めない", async () => {
    const cookie = await signIn("user01");
    vi.useFakeTimers();
    const p = submit(cookie, "user01", "S01", [], "AQUA{S01_0000000000000000}"); await vi.runAllTimersAsync();
    const text = JSON.stringify((await p).data);
    expect(text).not.toContain(S.flag);
    expect(text).not.toContain(labFlag(S.flag, "user01", "S01"));
  });
});
