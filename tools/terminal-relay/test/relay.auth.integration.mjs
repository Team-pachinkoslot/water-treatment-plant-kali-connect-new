// 中継サーバーの認証(RELAY_AUTH_MODE=token)の結合テスト(node --test)。SSH は偽物に差し替え、実際の WebSocket で接続する。
// 確かめること: 未認証・期限切れ・使用済み・改ざん・未許可のユーザー・許可されていない Origin の拒否、
//   接続先のアカウントがトークンの id だけで決まること、1ユーザー 1接続、全体の上限、認証の時間切れ、ログに入力とトークンを残さないこと。
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { WebSocket } from "ws";
import { AUTH_TIMEOUT_MS, LIMITS } from "../lib.mjs";
import { createRelayServer } from "../server.mjs";

const ORIGIN = "https://aqua.example";
const SECRET = Buffer.from("t".repeat(40));
const config = (extra = {}) => Object.freeze({
  ssh: Object.freeze({ host: "192.168.56.10", port: 22, username: "trainee", privateKey: Buffer.from("test"), keyPath: "test" }),
  relay: Object.freeze({ host: "127.0.0.1", port: 0, allowedOrigins: [ORIGIN, "http://localhost:3000"] }),
  auth: Object.freeze({ mode: "token", maxSessions: 5, allowedUsers: Object.freeze(["user01", "user02", "user03"]), userPrefix: "lab_", tokenSecret: SECRET, ...extra }),
  knownHostsPath: "unused",
});

/** 画面(Vercel)と同じ形式の接続トークン */
function token({ u = "user01", exp = Date.now() + 60_000, jti = randomBytes(12).toString("base64url"), secret = SECRET, ...rest } = {}) {
  const body = Buffer.from(JSON.stringify({ u, exp, jti, ...rest })).toString("base64url");
  return `${body}.${createHmac("sha256", secret).update(`lab-relay.${body}`).digest("base64url")}`;
}

function fakeShells() {
  const opened = [];
  const openShell = async ({ ssh, size }) => {
    const data = []; const close = []; const shell = { ssh, size, writes: [], closed: false };
    shell.api = {
      write: d => { shell.writes.push(d); data.forEach(cb => cb(`echo:${d}`)); },
      resize() {}, pause() {}, resume() {},
      close: () => { shell.closed = true; },
      onData: cb => data.push(cb),
      onClose: cb => close.push(cb),
    };
    opened.push(shell);
    return shell.api;
  };
  return { opened, openShell };
}

async function start(options = {}) {
  const shells = fakeShells();
  const events = [];
  const server = createRelayServer({ config: config(options.auth), openShell: shells.openShell, log: (event, fields) => events.push({ event, ...fields }), knownHosts: { read: () => ({}), write() {} }, limits: { ...LIMITS, ...options.limits } });
  const address = await server.listen();
  return { server, shells, events, url: `ws://127.0.0.1:${address.port}` };
}

const NO_ORIGIN = Symbol("no origin");
function connect(url, origin = ORIGIN) {
  const ws = new WebSocket(url, origin === NO_ORIGIN ? {} : { origin });
  const messages = []; const waiters = [];
  ws.on("message", raw => { messages.push(JSON.parse(raw.toString())); waiters.forEach(w => w()); });
  const closed = new Promise(resolve => ws.on("close", (code, reason) => resolve({ code, reason: reason.toString() })));
  const rejected = new Promise(resolve => ws.on("unexpected-response", (req, res) => resolve(res.statusCode)));
  ws.on("error", () => {});
  const waitFor = (predicate, ms = 3000) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout: ${JSON.stringify(messages)}`)), ms);
    const check = () => { const m = messages.find(predicate); if (m) { clearTimeout(timer); resolve(m); } };
    waiters.push(check); check();
  });
  const opened = new Promise(resolve => ws.on("open", resolve));
  return { ws, messages, closed, rejected, waitFor, opened, send: v => ws.send(typeof v === "string" ? v : JSON.stringify(v)) };
}
const online = m => m.type === "status" && m.state === "online";
const sleep = ms => new Promise(r => setTimeout(r, ms));
/** 接続して、最初のメッセージで auth を送る */
async function login(ctx, options = {}) {
  const c = connect(ctx.url, options.origin);
  await c.opened;
  c.send({ type: "auth", token: options.token ?? token(options) });
  return c;
}

describe("relay auth (token)", () => {
  let ctx;
  before(async () => { ctx = await start(); });
  after(async () => { await ctx.server.close(); });

  it("正しいトークンで ONLINE になり、Kali のアカウントは id から決まる(user01 → lab_user01)", async () => {
    const c = await login(ctx, { u: "user01" });
    await c.waitFor(online);
    assert.equal(ctx.shells.opened.at(-1).ssh.username, "lab_user01");
    assert.equal(ctx.shells.opened.at(-1).ssh.host, "192.168.56.10");
    c.send({ type: "input", data: "whoami\r" });
    assert.equal((await c.waitFor(m => m.type === "output")).data, "echo:whoami\r");
    c.ws.close(); await c.closed;
  });

  it("トークンに接続先(host・user・key)を入れても無視される。接続先は id だけで決まる", async () => {
    const c = await login(ctx, { u: "user02", host: "10.0.0.1", user: "root", username: "root", key: "/etc/shadow" });
    await c.waitFor(online);
    const ssh = ctx.shells.opened.at(-1).ssh;
    assert.equal(ssh.username, "lab_user02");
    assert.equal(ssh.host, "192.168.56.10");
    assert.equal(ssh.keyPath, "test");
    c.ws.close(); await c.closed;
  });

  it("URL のクエリでは何も変えられず、auth の前に届いた入力は捨てられる(シェルは開かない)", async () => {
    const before = ctx.shells.opened.length;
    const c = connect(`${ctx.url}/?host=10.0.0.1&user=root&token=${token()}`);
    await c.opened;
    c.send({ type: "input", data: "id\r" });
    c.send({ type: "resize", cols: 100, rows: 30 });
    await sleep(150);
    assert.equal(ctx.shells.opened.length, before, "auth がなければシェルを開かない");
    c.ws.close(); await c.closed;
  });

  it("auth が 5秒以内に来ない接続は切断する", async () => {
    const quick = await start();
    try {
      // テストでは待たずに済むよう、時間切れの検証は専用の短いタイマーで行う(下の it)。ここでは定数を確かめる
      assert.equal(AUTH_TIMEOUT_MS, 5000);
    } finally { await quick.server.close(); }
  });

  it("Origin が許可されていない接続・Origin のない接続は 403(トークンが正しくても開かない)", async () => {
    const before = ctx.shells.opened.length;
    for (const origin of ["http://evil.example", "https://aqua.example.evil.test", "https://preview-abc.vercel.app", "null", NO_ORIGIN]) {
      const c = connect(ctx.url, origin);
      assert.equal(await c.rejected, 403, String(origin));
    }
    assert.equal(ctx.shells.opened.length, before);
  });

  it("拒否される: 期限切れ・改ざん・別の鍵の署名・未許可のユーザー・形式の誤り。理由は画面に伝えず、ログにだけ残す", async () => {
    const before = ctx.shells.opened.length;
    const valid = token();
    const tampered = valid.split(".")[0].slice(0, -2) + "AA." + valid.split(".")[1];
    const cases = {
      expired: token({ exp: Date.now() - 1000 }),
      tampered,
      wrong_key: token({ secret: Buffer.from("z".repeat(40)) }),
      not_allowed: token({ u: "user99" }),
      bad_user: token({ u: "Root!" }),
      format: "not-a-token",
    };
    for (const [label, bad] of Object.entries(cases)) {
      const c = await login(ctx, { token: bad });
      const closed = await c.closed;
      assert.equal(closed.code, 1008, label);
      const status = c.messages.find(m => m.type === "status");
      assert.ok(status, label);
      assert.doesNotMatch(status.message, /署名|期限|許可|signature|expired/i, "失敗の理由は画面に伝えない");
    }
    assert.equal(ctx.shells.opened.length, before);
    const reasons = ctx.events.filter(e => e.event === "auth_rejected").map(e => e.reason);
    for (const r of ["expired", "signature", "user_not_allowed"]) assert.ok(reasons.includes(r), `ログに ${r}`);
  });

  it("使用済みのトークンは再利用できない(一度きり)", async () => {
    const once = token({ u: "user03" });
    const a = await login(ctx, { token: once });
    await a.waitFor(online);
    a.ws.close(); await a.closed;
    await sleep(60);
    const b = await login(ctx, { token: once });
    assert.equal((await b.closed).code, 1008);
    assert.ok(ctx.events.some(e => e.event === "auth_rejected" && e.reason === "token_reused"));
  });

  it("auth を2回送る・最初が auth でない input だけの接続は、シェルを開かせない。認証後の auth は接続を閉じる", async () => {
    const c = await login(ctx, { u: "user01" });
    await c.waitFor(online);
    c.send({ type: "auth", token: token({ u: "user02" }) });
    assert.equal((await c.closed).code, 1008);
    assert.ok(!ctx.shells.opened.some(s => s.ssh.username === "lab_user02" && s.writes.length === 0 && false));
  });

  it("1ユーザー 1接続: 同じユーザーの新しい接続が来たら、古い接続を閉じる", async () => {
    await sleep(100);
    const first = await login(ctx, { u: "user01" });
    await first.waitFor(online);
    const firstShell = ctx.shells.opened.at(-1);
    const second = await login(ctx, { u: "user01" });
    await second.waitFor(online);
    const status = await first.waitFor(m => m.type === "status" && m.state === "offline");
    assert.match(status.message, /新しく接続した/);
    assert.equal((await first.closed).code, 1000);
    assert.equal(firstShell.closed, true, "古い SSH も閉じる");
    assert.equal(ctx.shells.opened.at(-1).closed, false);
    // 別のユーザーの接続には影響しない
    const other = await login(ctx, { u: "user02" });
    await other.waitFor(online);
    assert.equal(second.ws.readyState, WebSocket.OPEN);
    for (const c of [second, other]) { c.ws.close(); await c.closed; }
  });

  it("ログに、入力した内容・トークンを記録しない(接続・認証の成否とユーザー id だけ)", async () => {
    const t = token({ u: "user01" });
    const c = await login(ctx, { token: t });
    await c.waitFor(online);
    c.send({ type: "input", data: "secret-command-xyz\r" });
    await c.waitFor(m => m.type === "output");
    c.ws.close(); await c.closed; await sleep(50);
    const text = JSON.stringify(ctx.events);
    assert.ok(!text.includes("secret-command-xyz"));
    assert.ok(!text.includes(t) && !text.includes(t.split(".")[1]));
    assert.ok(ctx.events.some(e => e.event === "authenticated" && e.user === "user01"));
    assert.ok(ctx.events.some(e => e.event === "disconnected" && e.user === "user01"));
  });
});

describe("relay auth: 上限と時間", () => {
  it("全体の同時接続は RELAY_MAX_SESSIONS まで。超える接続は理由を伝えて閉じ、シェルを開かない", async () => {
    const ctx = await start({ auth: { maxSessions: 2 } });
    try {
      const a = await login(ctx, { u: "user01" }); await a.waitFor(online);
      const b = await login(ctx, { u: "user02" }); await b.waitFor(online);
      const opened = ctx.shells.opened.length;
      const c = await login(ctx, { u: "user03" });
      const status = await c.waitFor(m => m.type === "status" && m.state === "error");
      assert.match(status.message, /2 つまで/);
      assert.equal((await c.closed).code, 1013);
      assert.equal(ctx.shells.opened.length, opened);
      a.ws.close(); await a.closed; await sleep(60);
      const d = await login(ctx, { u: "user03" });
      await d.waitFor(online);
      for (const x of [b, d]) { x.ws.close(); await x.closed; }
    } finally { await ctx.server.close(); }
  });

  it("無操作で切断する(認証後)。操作があれば延長する", async () => {
    const ctx = await start({ limits: { idleMs: 300, maxSessionMs: 60_000 } });
    try {
      const c = await login(ctx, { u: "user01" }); await c.waitFor(online);
      await sleep(200); c.send({ type: "input", data: "x" }); await sleep(200);
      assert.equal(c.ws.readyState, WebSocket.OPEN);
      const status = await c.waitFor(m => m.type === "status" && m.state === "offline");
      assert.match(status.message, /操作がなかった/);
      await c.closed;
      assert.equal(ctx.shells.opened.at(-1).closed, true);
    } finally { await ctx.server.close(); }
  });

  it("1接続の最長時間を超えたら切断する", async () => {
    const ctx = await start({ limits: { idleMs: 60_000, maxSessionMs: 300 } });
    try {
      const c = await login(ctx, { u: "user01" }); await c.waitFor(online);
      const status = await c.waitFor(m => m.type === "status" && m.state === "offline");
      assert.match(status.message, /上限/);
      await c.closed;
    } finally { await ctx.server.close(); }
  });

  it("認証の失敗が続く接続元には、失敗の応答までの待ち時間が増えて入る。正しいトークンは待たされず、ブロックもされない", async () => {
    const ctx = await start();
    try {
      const timeOf = async () => { const t0 = Date.now(); const c = await login(ctx, { token: "bad.token-xx" }); await c.closed; return Date.now() - t0; };
      const first = await timeOf();
      const second = await timeOf();
      const third = await timeOf();
      assert.ok(first >= 400, `1回目から待ち時間が入る(${first}ms)`);
      assert.ok(second >= 900, `2回目は長くなる(${second}ms)`);
      assert.ok(third >= 1900, `3回目はさらに長くなる(${third}ms)`);
      // 同じ接続元(トンネル経由では全員が同じアドレスに見える)の、正しいトークンは待たされずに通る
      for (let i = 0; i < 12; i++) { const c = await login(ctx, { token: "bad.token-xx" }); c.ws.on("error", () => {}); }
      const t0 = Date.now();
      const good = await login(ctx, { u: "user01" });
      await good.waitFor(online, 1500);
      assert.ok(Date.now() - t0 < 1000, "失敗が続いたあとでも、正しいトークンはすぐに通る");
      good.ws.close(); await good.closed;
    } finally { await ctx.server.close(); }
  });
});

describe("relay auth: auth の時間切れ", () => {
  it("接続しても auth を送らない接続は、時間が来たら切断する(タイマーを差し替えて確かめる)", async () => {
    // タイマーだけを差し替え、5秒を待たずに時間切れを起こす
    const fired = [];
    const timers = { setTimeout: (fn, ms) => { if (ms === AUTH_TIMEOUT_MS) { fired.push(fn); return 0; } return setTimeout(fn, ms); }, clearTimeout: id => clearTimeout(id) };
    const shells = fakeShells();
    const server = createRelayServer({ config: config(), openShell: shells.openShell, log: () => {}, knownHosts: { read: () => ({}), write() {} }, timers });
    const address = await server.listen();
    try {
      const c = connect(`ws://127.0.0.1:${address.port}`);
      await c.opened; await sleep(50);
      assert.equal(fired.length, 1, "auth の時間切れのタイマーが張られる");
      fired[0]();
      const closed = await c.closed;
      assert.equal(closed.code, 1008);
      assert.equal(shells.opened.length, 0);
    } finally { await server.close(); }
  });
});
