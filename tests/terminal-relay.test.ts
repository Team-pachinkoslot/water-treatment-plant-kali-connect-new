// 実機ターミナルの中継サーバー(tools/terminal-relay)の検査ロジックの単体テスト。
// WebSocket・SSH を使う結合テストは tools/terminal-relay/test/relay.integration.mjs(npm run relay:test)。
import { describe, expect, it, vi } from "vitest";
import {
  LIMITS, ConnectionLimiter, SessionTimers, describeSshError, hostKeyFingerprint, isOriginAllowed, loadConfig, parseAllowedOrigins, parseClientMessage, verifyHostKey,
} from "../tools/terminal-relay/lib.mjs";

const KEY = Buffer.from("-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----\n");
const deps = (files: Record<string, Buffer> = { "/keys/lab": KEY }) => ({
  readFile: (path: string) => { if (!(path in files)) throw Object.assign(new Error("missing"), { code: "ENOENT" }); return files[path]; },
  defaultKnownHostsPath: "/state/known_hosts.json",
});

describe("loadConfig", () => {
  it("既定値を補い、待ち受けは 127.0.0.1 に固定する", () => {
    const result = loadConfig({ LAB_SSH_HOST: "192.168.56.10", LAB_SSH_KEY_PATH: "/keys/lab" }, deps());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.config.ssh).toMatchObject({ host: "192.168.56.10", port: 22, username: "trainee" });
    expect(result.config.relay).toEqual({ host: "127.0.0.1", port: 3001, allowedOrigins: ["http://localhost:3000"] });
    expect(result.config.knownHostsPath).toBe("/state/known_hosts.json");
    expect(Object.isFrozen(result.config.ssh)).toBe(true);
  });
  it("不足・誤りを、分かりやすい文でまとめて返す", () => {
    const result = loadConfig({}, deps());
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.join("\n")).toMatch(/LAB_SSH_HOST が未設定/);
    expect(result.errors.join("\n")).toMatch(/LAB_SSH_KEY_PATH が未設定/);
  });
  it.each([
    [{ LAB_SSH_HOST: "kali.local" }, /IP アドレス/],
    [{ LAB_SSH_PORT: "70000" }, /LAB_SSH_PORT/],
    [{ RELAY_PORT: "abc" }, /RELAY_PORT/],
    [{ LAB_SSH_USER: "root" }, /root は指定できません/],
    [{ LAB_SSH_USER: "trainee; rm -rf /" }, /LAB_SSH_USER の形式/],
    [{ LAB_SSH_KEY_PATH: "/keys/missing" }, /秘密鍵を読めません/],
    [{ LAB_SSH_KEY_PATH: "/keys/lab.pub" }, /秘密鍵ではない/],
    [{ RELAY_ALLOWED_ORIGIN: "http://localhost:3000/labs" }, /RELAY_ALLOWED_ORIGIN/],
    [{ RELAY_ALLOWED_ORIGIN: "localhost:3000" }, /RELAY_ALLOWED_ORIGIN/],
  ])("%o を拒否する", (env, message) => {
    const result = loadConfig({ LAB_SSH_HOST: "192.168.56.10", LAB_SSH_KEY_PATH: "/keys/lab", ...env }, deps({ "/keys/lab": KEY, "/keys/lab.pub": Buffer.from("ssh-ed25519 AAAA trainee") }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.join("\n")).toMatch(message);
  });
  it("RELAY_ALLOWED_ORIGIN はカンマ区切りで複数指定できる", () => {
    expect(parseAllowedOrigins("http://localhost:3000, http://127.0.0.1:3000/")).toEqual(["http://localhost:3000", "http://127.0.0.1:3000"]);
  });
});

describe("isOriginAllowed", () => {
  const allowed = ["http://localhost:3000"];
  it("完全に一致するときだけ許可する", () => {
    expect(isOriginAllowed("http://localhost:3000", allowed)).toBe(true);
    for (const origin of ["http://localhost:3001", "https://localhost:3000", "http://localhost:3000.evil.example", "http://evil.example", "null", "", undefined]) {
      expect(isOriginAllowed(origin, allowed)).toBe(false);
    }
  });
});

describe("parseClientMessage", () => {
  it("input と resize を受け付ける", () => {
    expect(parseClientMessage(JSON.stringify({ type: "input", data: "ls\r" }))).toEqual({ ok: true, message: { type: "input", data: "ls\r" } });
    expect(parseClientMessage(Buffer.from(JSON.stringify({ type: "resize", cols: 120, rows: 30 })))).toEqual({ ok: true, message: { type: "resize", cols: 120, rows: 30 } });
  });
  it("入力は 4KB(UTF-8 のバイト数)まで", () => {
    expect(parseClientMessage(JSON.stringify({ type: "input", data: "a".repeat(LIMITS.maxInputBytes) })).ok).toBe(true);
    expect(parseClientMessage(JSON.stringify({ type: "input", data: "a".repeat(LIMITS.maxInputBytes + 1) })).ok).toBe(false);
    // 「あ」は UTF-8 で 3 バイト。文字数ではなくバイト数で数える
    expect(parseClientMessage(JSON.stringify({ type: "input", data: "あ".repeat(1366) })).ok).toBe(false);
  });
  it.each([
    ["接続先の指定", { type: "connect", host: "10.0.0.1", username: "root" }],
    ["input に余分なキー", { type: "input", data: "ls", host: "10.0.0.1" }],
    ["resize に余分なキー", { type: "resize", cols: 80, rows: 24, command: "bash" }],
    ["空の入力", { type: "input", data: "" }],
    ["文字列でない入力", { type: "input", data: 42 }],
    ["小数の cols", { type: "resize", cols: 80.5, rows: 24 }],
    ["大きすぎる cols", { type: "resize", cols: 501, rows: 24 }],
    ["0 の rows", { type: "resize", cols: 80, rows: 0 }],
    ["配列", ["input", "ls"]],
    ["null", null],
  ])("%s を拒否する", (_label, value) => {
    expect(parseClientMessage(JSON.stringify(value)).ok).toBe(false);
  });
  it("JSON でないもの・バイナリ・大きすぎるフレームを拒否する", () => {
    expect(parseClientMessage("ls\r").ok).toBe(false);
    expect(parseClientMessage(Buffer.from("{}"), true).ok).toBe(false);
    expect(parseClientMessage(" ".repeat(LIMITS.maxFrameBytes + 1)).ok).toBe(false);
  });
});

describe("上限", () => {
  it("同時接続は3つまで", () => {
    expect(LIMITS.maxConnections).toBe(3);
    const limiter = new ConnectionLimiter();
    expect([1, 2, 3, 4].map(() => limiter.tryAcquire())).toEqual([true, true, true, false]);
    limiter.release();
    expect(limiter.tryAcquire()).toBe(true);
    expect(limiter.active).toBe(3);
  });
  it("無操作10分で切断、操作すると延長、1接続は最長60分", () => {
    vi.useFakeTimers();
    try {
      expect(LIMITS.idleMs).toBe(10 * 60_000);
      expect(LIMITS.maxSessionMs).toBe(60 * 60_000);
      const expired: string[] = [];
      const timers = new SessionTimers({ onExpire: (why: string) => expired.push(why) });
      for (let i = 0; i < 6; i++) { vi.advanceTimersByTime(9 * 60_000); timers.touch(); }
      expect(expired).toEqual([]);
      vi.advanceTimersByTime(6 * 60_000);
      expect(expired).toEqual(["max"]);
      const idle: string[] = [];
      new SessionTimers({ onExpire: (why: string) => idle.push(why) });
      vi.advanceTimersByTime(10 * 60_000);
      expect(idle).toEqual(["idle"]);
      vi.advanceTimersByTime(60 * 60_000);
      expect(idle).toEqual(["idle"]);
    } finally { vi.useRealTimers(); }
  });
});

describe("ホスト鍵", () => {
  it("初回に記録し、次回から一致を確認する。変わっていたら mismatch", () => {
    let saved: Record<string, string> = {};
    const store = { read: () => saved, write: (v: Record<string, string>) => { saved = v; } };
    const a = hostKeyFingerprint(Buffer.from("key-a"));
    expect(a).toMatch(/^SHA256:[A-Za-z0-9+/]+$/);
    expect(verifyHostKey(store, "[192.168.56.10]:22", a)).toBe("recorded");
    expect(verifyHostKey(store, "[192.168.56.10]:22", a)).toBe("trusted");
    expect(verifyHostKey(store, "[192.168.56.10]:22", hostKeyFingerprint(Buffer.from("key-b")))).toBe("mismatch");
    expect(saved["[192.168.56.10]:22"]).toBe(a);
  });
  it("SSH のエラーを、内部の詳細を含まない説明に置き換える", () => {
    const ssh = { host: "192.168.56.10", port: 22, username: "trainee" };
    expect(describeSshError({ code: "ECONNREFUSED" }, ssh)).toMatch(/接続を拒否/);
    expect(describeSshError({ code: "ETIMEDOUT" }, ssh)).toMatch(/届きません/);
    expect(describeSshError({ level: "client-authentication", message: "All configured authentication methods failed" }, ssh)).toMatch(/鍵認証に失敗/);
    expect(describeSshError(new Error("secret internal detail"), ssh)).not.toMatch(/secret/);
  });
});
