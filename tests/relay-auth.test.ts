// 中継サーバーの認証(接続トークン)・使用済みの識別子・待ち時間・設定の検査
import { describe, expect, it } from "vitest";
import {
  AuthBackoff, UsedTokenStore, labUsername, loadConfig, parseAllowedUsers, parseClientMessage, verifyRelayToken,
} from "../tools/terminal-relay/lib.mjs";
import { signToken, newTokenId } from "../src/lib/lab-auth/tokens";

const SECRET = Buffer.from("r".repeat(40));
const KEY = Buffer.from("-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----\n");
const deps = { readFile: () => KEY, defaultKnownHostsPath: "/state/known_hosts.json" };
const base = { LAB_SSH_HOST: "192.168.56.10", LAB_SSH_KEY_PATH: "/keys/relay" };
const make = (payload: Record<string, unknown>, secret = SECRET) => signToken(secret, "lab-relay", payload);
const valid = (now = Date.now(), extra: Record<string, unknown> = {}) => make({ u: "user01", exp: now + 60_000, jti: newTokenId(), ...extra });

describe("接続トークンの検証", () => {
  it("画面(Vercel)が発行したトークンを、署名・期限・形式まで確かめて受け付ける", () => {
    const now = Date.now();
    const result = verifyRelayToken(SECRET, valid(now), now);
    expect(result).toMatchObject({ ok: true, userId: "user01" });
  });
  it.each([
    ["期限切れ", (now: number) => make({ u: "user01", exp: now - 1, jti: newTokenId() }), "expired"],
    ["期限が長すぎる", (now: number) => make({ u: "user01", exp: now + 3600_000, jti: newTokenId() }), "expired"],
    ["期限なし", () => make({ u: "user01", jti: newTokenId() }), "expired"],
    ["別の鍵で署名", (now: number) => make({ u: "user01", exp: now + 60_000, jti: newTokenId() }, Buffer.from("x".repeat(40))), "signature"],
    ["ユーザー id の形式が違う", (now: number) => make({ u: "User_01", exp: now + 60_000, jti: newTokenId() }), "user"],
    ["識別子がない", (now: number) => make({ u: "user01", exp: now + 60_000 }), "jti"],
    ["形式が違う", () => "abc.def", "format"],
  ])("%s を拒否する", (_label, build, reason) => {
    const now = Date.now();
    const result = verifyRelayToken(SECRET, build(now), now);
    expect(result).toMatchObject({ ok: false, reason });
  });
  it("本文を書き換えた(別のユーザーにした)トークンを拒否する", () => {
    const now = Date.now();
    const token = valid(now);
    const sig = token.split(".")[1];
    const forged = Buffer.from(JSON.stringify({ u: "user02", exp: now + 60_000, jti: "abcdefgh12345678" })).toString("base64url");
    expect(verifyRelayToken(SECRET, `${forged}.${sig}`, now)).toMatchObject({ ok: false, reason: "signature" });
    expect(verifyRelayToken(SECRET, token.slice(0, -2), now).ok).toBe(false);
    for (const bad of [undefined, null, 5, "", "x".repeat(2000), "a.b.c"]) expect(verifyRelayToken(SECRET, bad, now).ok).toBe(false);
    expect(verifyRelayToken(Buffer.from("short"), token, now)).toMatchObject({ ok: false });
  });
  it("接続先を指定する項目(ホスト・アカウント・鍵)があっても、読み取るのは id だけ", () => {
    const now = Date.now();
    const result = verifyRelayToken(SECRET, valid(now, { host: "10.0.0.1", user: "root", key: "/etc/shadow" }), now);
    expect(result).toEqual({ ok: true, userId: "user01", jti: expect.any(String), exp: expect.any(Number) });
  });
});

describe("使用済みの識別子", () => {
  it("一度だけ使え、期限までは再利用を拒否し、期限が過ぎたら忘れる", () => {
    const store = new UsedTokenStore();
    const now = 1_000_000;
    expect(store.tryUse("jti-aaaaaaaa", now + 60_000, now)).toBe(true);
    expect(store.tryUse("jti-aaaaaaaa", now + 60_000, now + 1000)).toBe(false);
    expect(store.tryUse("jti-bbbbbbbb", now + 60_000, now)).toBe(true);
    expect(store.size).toBe(2);
    expect(store.tryUse("jti-cccccccc", now + 200_000, now + 61_000)).toBe(true);
    expect(store.size).toBe(1);
  });
  it("覚えておく数に上限がある(上限に達したら新しいトークンは受け付けない)", () => {
    const store = new UsedTokenStore(2);
    expect(store.tryUse("jti-aaaaaaaa", 10_000, 0)).toBe(true);
    expect(store.tryUse("jti-bbbbbbbb", 10_000, 0)).toBe(true);
    expect(store.tryUse("jti-cccccccc", 10_000, 0)).toBe(false);
  });
});

describe("認証の失敗への待ち時間", () => {
  it("失敗が続くほど待ち時間が増え(上限あり)、上限回数でブロックする。成功すると戻る", () => {
    const b = new AuthBackoff({ baseMs: 100, maxMs: 1000, limit: 3 });
    expect(b.penalty("1.2.3.4", 0)).toBe(0);
    expect(b.fail("1.2.3.4", 0)).toBe(100);
    expect(b.fail("1.2.3.4", 0)).toBe(200);
    expect(b.penalty("1.2.3.4", 0)).toBe(200);
    expect(b.blocked("1.2.3.4", 0)).toBe(false);
    expect(b.fail("1.2.3.4", 0)).toBe(400);
    expect(b.blocked("1.2.3.4", 0)).toBe(true);
    for (let i = 0; i < 10; i++) b.fail("1.2.3.4", 0);
    expect(b.penalty("1.2.3.4", 0)).toBe(1000);
    expect(b.penalty("5.6.7.8", 0)).toBe(0);
    b.reset("1.2.3.4");
    expect(b.blocked("1.2.3.4", 0)).toBe(false);
    // 時間が経つと忘れる
    b.fail("9.9.9.9", 0); b.fail("9.9.9.9", 0); b.fail("9.9.9.9", 0);
    expect(b.blocked("9.9.9.9", 11 * 60_000)).toBe(false);
  });
});

describe("接続先の決め方", () => {
  it("Kali のアカウントは、認証済みのユーザー id だけから決まる(user01 → lab_user01)", () => {
    expect(labUsername("lab_", "user01")).toBe("lab_user01");
    for (const bad of ["User01", "ab", "user 01", "../root", "root;id", "a".repeat(17), ""]) expect(labUsername("lab_", bad)).toBeNull();
  });
  it("許可するユーザーの一覧(RELAY_ALLOWED_USERS)を検査する", () => {
    expect(parseAllowedUsers("user01, user02,user01")).toEqual(["user01", "user02"]);
    for (const bad of ["", "User01", "user01,root!", "ab"]) { const errors: string[] = []; parseAllowedUsers(bad, errors); expect(errors.length, bad).toBeGreaterThan(0); }
  });
});

describe("中継サーバーの設定(RELAY_AUTH_MODE)", () => {
  const token = { RELAY_AUTH_MODE: "token", RELAY_TOKEN_SECRET: "r".repeat(40), RELAY_ALLOWED_USERS: "user01,user02", RELAY_ALLOWED_ORIGIN: "https://aqua.vercel.app,http://localhost:3000" };
  it("既定は none(ローカル専用)。これまでの設定のまま起動できる", () => {
    const result = loadConfig(base, deps);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.config.auth).toMatchObject({ mode: "none", maxSessions: 5 });
  });
  it("token: 複数の Origin・許可ユーザー・上限を読み込む。待ち受けは 127.0.0.1 のまま", () => {
    const result = loadConfig({ ...base, ...token, RELAY_MAX_SESSIONS: "8" }, deps);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.config.relay).toMatchObject({ host: "127.0.0.1", allowedOrigins: ["https://aqua.vercel.app", "http://localhost:3000"] });
    expect(result.config.auth).toMatchObject({ mode: "token", maxSessions: 8, allowedUsers: ["user01", "user02"], userPrefix: "lab_" });
  });
  it.each([
    [{ RELAY_TOKEN_SECRET: undefined }, /RELAY_TOKEN_SECRET が未設定/],
    [{ RELAY_TOKEN_SECRET: "short" }, /32 文字以上/],
    [{ RELAY_ALLOWED_USERS: undefined }, /RELAY_ALLOWED_USERS/],
    [{ RELAY_ALLOWED_USERS: "root;id" }, /RELAY_ALLOWED_USERS/],
    [{ RELAY_MAX_SESSIONS: "0" }, /RELAY_MAX_SESSIONS/],
    [{ RELAY_MAX_SESSIONS: "abc" }, /RELAY_MAX_SESSIONS/],
    [{ RELAY_AUTH_MODE: "anonymous" }, /RELAY_AUTH_MODE/],
  ])("token の設定の誤り %o を拒否する", (override, message) => {
    const result = loadConfig({ ...base, ...token, ...override }, deps);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.join("\n")).toMatch(message);
  });
  it("none は http://localhost:3000 のときだけ有効。公開用の Origin を許可するなら token が必要", () => {
    expect(loadConfig({ ...base, RELAY_AUTH_MODE: "none", RELAY_ALLOWED_ORIGIN: "http://localhost:3000" }, deps).ok).toBe(true);
    const bad = loadConfig({ ...base, RELAY_AUTH_MODE: "none", RELAY_ALLOWED_ORIGIN: "http://localhost:3000,https://aqua.vercel.app" }, deps);
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.errors.join("\n")).toMatch(/RELAY_AUTH_MODE=token/);
    const preview = loadConfig({ ...base, RELAY_AUTH_MODE: "none", RELAY_ALLOWED_ORIGIN: "http://127.0.0.1:3000" }, deps);
    expect(preview.ok).toBe(false);
  });
});

describe("auth メッセージ", () => {
  it("auth は type と token だけを受け付ける。余分なキー(ホスト・ユーザー・鍵)は拒否する", () => {
    const t = valid();
    expect(parseClientMessage(JSON.stringify({ type: "auth", token: t }))).toEqual({ ok: true, message: { type: "auth", token: t } });
    for (const extra of [{ host: "10.0.0.1" }, { username: "root" }, { key: "/etc/shadow" }]) {
      expect(parseClientMessage(JSON.stringify({ type: "auth", token: t, ...extra })).ok).toBe(false);
    }
    for (const token of ["", "short", 5, "has space.x", "x".repeat(2000)]) expect(parseClientMessage(JSON.stringify({ type: "auth", token })).ok).toBe(false);
  });
});
