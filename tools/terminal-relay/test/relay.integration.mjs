// 中継サーバーの結合テスト(node --test)。SSH は偽物に差し替え、実際の WebSocket で接続する。
// 実行: npm run relay:test(ルート)または npm test(tools/terminal-relay)
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { WebSocket } from "ws";
import { LIMITS } from "../lib.mjs";
import { createRelayServer } from "../server.mjs";

const ORIGIN = "http://localhost:3000";
const config = Object.freeze({
  ssh: Object.freeze({ host: "192.168.56.10", port: 22, username: "trainee", privateKey: Buffer.from("test"), keyPath: "test" }),
  relay: Object.freeze({ host: "127.0.0.1", port: 0, allowedOrigins: [ORIGIN] }),
  knownHostsPath: "unused",
});

/** 偽のシェル。入力をそのまま返し、呼び出しを記録する */
function fakeShells() {
  const opened = [];
  const openShell = async ({ ssh, size }) => {
    const data = []; const close = []; const shell = { ssh, size, writes: [], resizes: [], closed: false };
    shell.api = {
      write: d => { shell.writes.push(d); data.forEach(cb => cb(`echo:${d}`)); },
      resize: (cols, rows) => shell.resizes.push([cols, rows]),
      pause() {}, resume() {},
      close: () => { shell.closed = true; },
      onData: cb => data.push(cb),
      onClose: cb => close.push(cb),
    };
    shell.exit = () => close.forEach(cb => cb());
    opened.push(shell);
    return shell.api;
  };
  return { opened, openShell };
}

async function start(options = {}) {
  const shells = fakeShells();
  const events = [];
  const server = createRelayServer({ config, openShell: options.openShell ?? shells.openShell, log: (event, fields) => events.push({ event, ...fields }), knownHosts: { read: () => ({}), write() {} }, limits: { ...LIMITS, ...options.limits } });
  const address = await server.listen();
  return { server, shells, events, address, url: `ws://127.0.0.1:${address.port}` };
}

/** 接続して、届いたメッセージを集める */
function connect(url, origin = ORIGIN) {
  const ws = new WebSocket(url, origin === NO_ORIGIN ? {} : { origin });
  const messages = [];
  const waiters = [];
  ws.on("message", raw => { const m = JSON.parse(raw.toString()); messages.push(m); waiters.forEach(w => w()); });
  const closed = new Promise(resolve => ws.on("close", (code, reason) => resolve({ code, reason: reason.toString() })));
  const rejected = new Promise(resolve => ws.on("unexpected-response", (req, res) => resolve(res.statusCode)));
  ws.on("error", () => {});
  const waitFor = predicate => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout: ${JSON.stringify(messages)}`)), 2000);
    const check = () => { const m = messages.find(predicate); if (m) { clearTimeout(timer); resolve(m); } };
    waiters.push(check); check();
  });
  return { ws, messages, closed, rejected, waitFor, send: v => ws.send(typeof v === "string" ? v : JSON.stringify(v)) };
}
const NO_ORIGIN = Symbol("no origin");
const online = m => m.type === "status" && m.state === "online";

describe("terminal relay", () => {
  let ctx;
  before(async () => { ctx = await start(); });
  after(async () => { await ctx.server.close(); });

  it("127.0.0.1 だけで待ち受ける", () => {
    assert.equal(ctx.address.address, "127.0.0.1");
    assert.equal(ctx.address.family, "IPv4");
  });

  it("Origin が違う接続・Origin のない接続を 403 で拒否し、シェルを開かない", async () => {
    const before = ctx.shells.opened.length;
    for (const origin of ["http://evil.example", "http://127.0.0.1:3000", "null", NO_ORIGIN]) {
      const c = connect(ctx.url, origin);
      assert.equal(await c.rejected, 403, `origin=${String(origin)}`);
    }
    assert.equal(ctx.shells.opened.length, before);
  });

  it("許可された Origin なら ONLINE になり、入力と画面サイズを中継する", async () => {
    const c = connect(ctx.url);
    await c.waitFor(online);
    c.send({ type: "resize", cols: 120, rows: 30 });
    c.send({ type: "input", data: "whoami\r" });
    const out = await c.waitFor(m => m.type === "output");
    assert.equal(out.data, "echo:whoami\r");
    const shell = ctx.shells.opened.at(-1);
    assert.deepEqual(shell.resizes.at(-1), [120, 30]);
    c.ws.close();
    await c.closed;
    await new Promise(r => setTimeout(r, 50));
    assert.equal(shell.closed, true, "WebSocket を閉じたら SSH も閉じる");
  });

  it("接続先は環境変数の設定だけで決まり、URL のクエリやメッセージでは変えられない", async () => {
    const c = connect(`${ctx.url}/?host=10.0.0.1&user=root&key=/etc/shadow`);
    await c.waitFor(online);
    const shell = ctx.shells.opened.at(-1);
    assert.deepEqual(shell.ssh, config.ssh);
    c.send({ type: "connect", host: "10.0.0.1", username: "root" });
    const closed = await c.closed;
    assert.equal(closed.code, 1008);
    assert.equal(shell.closed, true);
  });

  it("決められたキー以外を含むメッセージ・4KBを超える入力・テキスト以外を拒否する", async () => {
    for (const bad of [
      { type: "input", data: "ls\r", host: "10.0.0.1" },
      { type: "input", data: "a".repeat(LIMITS.maxInputBytes + 1) },
      { type: "resize", cols: 9999, rows: 30 },
      "not json",
    ]) {
      const c = connect(ctx.url);
      await c.waitFor(online);
      c.send(bad);
      const status = await c.waitFor(m => m.type === "status" && m.state === "error");
      assert.match(status.message, /接続を閉じました/);
      assert.equal((await c.closed).code, 1008);
    }
    const c = connect(ctx.url);
    await c.waitFor(online);
    c.ws.send(Buffer.from([1, 2, 3]), { binary: true });
    assert.equal((await c.closed).code, 1008);
  });

  it("4KB ちょうどの入力は受け付ける", async () => {
    const c = connect(ctx.url);
    await c.waitFor(online);
    c.send({ type: "input", data: "a".repeat(LIMITS.maxInputBytes) });
    await c.waitFor(m => m.type === "output");
    c.ws.close(); await c.closed;
  });

  it("同時接続は3つまで。4つ目は理由を伝えて閉じ、シェルを開かない", async () => {
    await new Promise(r => setTimeout(r, 50));
    const open = [connect(ctx.url), connect(ctx.url), connect(ctx.url)];
    await Promise.all(open.map(c => c.waitFor(online)));
    const opened = ctx.shells.opened.length;
    const fourth = connect(ctx.url);
    const status = await fourth.waitFor(m => m.type === "status" && m.state === "error");
    assert.match(status.message, /3 つまで/);
    assert.equal((await fourth.closed).code, 1013);
    assert.equal(ctx.shells.opened.length, opened);
    open[0].ws.close(); await open[0].closed;
    await new Promise(r => setTimeout(r, 50));
    const again = connect(ctx.url);
    await again.waitFor(online);
    for (const c of [again, open[1], open[2]]) { c.ws.close(); await c.closed; }
  });

  it("シェルが終了したら OFFLINE を伝えて閉じる", async () => {
    const c = connect(ctx.url);
    await c.waitFor(online);
    ctx.shells.opened.at(-1).exit();
    const status = await c.waitFor(m => m.type === "status" && m.state === "offline");
    assert.match(status.message, /シェルが終了/);
    assert.equal((await c.closed).code, 1000);
  });

  it("ログに入力した内容を記録しない", () => {
    assert.ok(ctx.events.some(e => e.event === "connected"));
    assert.ok(ctx.events.some(e => e.event === "disconnected"));
    assert.ok(!JSON.stringify(ctx.events).includes("whoami"));
  });
});

describe("terminal relay limits", () => {
  it("無操作の時間が上限を超えたら切断する。入力があれば延長する", async () => {
    const ctx = await start({ limits: { idleMs: 300, maxSessionMs: 60_000 } });
    try {
      const c = connect(ctx.url);
      await c.waitFor(online);
      await new Promise(r => setTimeout(r, 200));
      c.send({ type: "input", data: "x" });
      await new Promise(r => setTimeout(r, 200));
      assert.equal(c.ws.readyState, WebSocket.OPEN, "入力で無操作の時間がリセットされる");
      const status = await c.waitFor(m => m.type === "status" && m.state === "offline");
      assert.match(status.message, /操作がなかった/);
      await c.closed;
      assert.equal(ctx.shells.opened.at(-1).closed, true);
    } finally { await ctx.server.close(); }
  });

  it("1接続の最長時間を超えたら、操作中でも切断する", async () => {
    const ctx = await start({ limits: { idleMs: 60_000, maxSessionMs: 300 } });
    try {
      const c = connect(ctx.url);
      await c.waitFor(online);
      const timer = setInterval(() => { if (c.ws.readyState === WebSocket.OPEN) c.send({ type: "input", data: "x" }); }, 50);
      const status = await c.waitFor(m => m.type === "status" && m.state === "offline");
      clearInterval(timer);
      assert.match(status.message, /上限/);
      await c.closed;
    } finally { await ctx.server.close(); }
  });

  it("ホスト鍵が変わっていたら接続せず、理由を表示する", async () => {
    const ctx = await start({ openShell: async () => { throw Object.assign(new Error("x"), { code: "HOST_KEY_MISMATCH" }); } });
    try {
      const c = connect(ctx.url);
      const status = await c.waitFor(m => m.type === "status" && m.state === "error");
      assert.match(status.message, /ホスト鍵/);
      assert.equal((await c.closed).code, 1011);
    } finally { await ctx.server.close(); }
  });

  it("Kali に届かないときは、原因の説明を返す", async () => {
    const ctx = await start({ openShell: async () => { throw Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }); } });
    try {
      const c = connect(ctx.url);
      const status = await c.waitFor(m => m.type === "status" && m.state === "error");
      assert.match(status.message, /接続を拒否/);
      assert.ok(!status.message.includes("ECONNREFUSED"), "内部のエラーをそのまま送らない");
    } finally { await ctx.server.close(); }
  });
});

// 実際の ssh2 の経路(鍵認証・ホスト鍵の記録と照合・PTY・画面サイズ)を、テスト内の SSH サーバーで確かめる。
describe("openSshShell (ssh2)", () => {
  /** trainee の公開鍵だけを受け付け、PTY の要求と入力を記録する SSH サーバー */
  async function sshServer(hostKey, clientPublic) {
    const { Server, utils } = (await import("ssh2")).default;
    const allowed = utils.parseKey(clientPublic);
    const seen = { methods: [], pty: null, windows: [], input: "" };
    const server = new Server({ hostKeys: [hostKey] }, client => {
      client.on("authentication", ctx => {
        seen.methods.push(ctx.method);
        if (ctx.method !== "publickey" || ctx.username !== "trainee" || ctx.key.algo !== allowed.type || !ctx.key.data.equals(allowed.getPublicSSH())) return ctx.reject(["publickey"]);
        if (ctx.signature && allowed.verify(ctx.blob, ctx.signature, ctx.hashAlgo) !== true) return ctx.reject(["publickey"]);
        ctx.accept();
      }).on("ready", () => {
        client.on("session", accept => {
          const session = accept();
          session.on("pty", (ok, _no, info) => { seen.pty = info; ok?.(); });
          session.on("window-change", (ok, _no, info) => { seen.windows.push([info.cols, info.rows]); ok?.(); });
          session.on("shell", ok => {
            const stream = ok();
            stream.write("trainee@kali:~$ ");
            stream.on("data", d => { seen.input += d; stream.write(`ok ${d}`); if (String(d).includes("exit")) { stream.exit(0); stream.end(); } });
          });
        });
      }).on("error", () => {});
    });
    await new Promise(r => server.listen(0, "127.0.0.1", r));
    return { server, seen, port: server.address().port };
  }
  const memoryStore = () => { let v = {}; return { read: () => v, write: x => { v = x; }, get value() { return v; } }; };

  it("鍵認証だけで接続し、PTY を開き、ホスト鍵を初回に記録して次回は照合する", async () => {
    const { openSshShell } = await import("../server.mjs");
    const { utils } = (await import("ssh2")).default;
    const host = utils.generateKeyPairSync("ed25519"); const user = utils.generateKeyPairSync("ed25519");
    const { server, seen, port } = await sshServer(host.private, user.public);
    const store = memoryStore(); const events = [];
    const log = (event, fields) => events.push({ event, ...fields });
    try {
      const ssh = { host: "127.0.0.1", port, username: "trainee", privateKey: Buffer.from(user.private) };
      const shell = await openSshShell({ ssh, size: { cols: 100, rows: 40 }, knownHosts: store, log, connectionId: "t1" });
      let out = ""; shell.onData(d => { out += d; });
      const closed = new Promise(r => shell.onClose(r));
      shell.resize(120, 30);
      shell.write("whoami\r");
      await new Promise(r => setTimeout(r, 200));
      assert.match(out, /trainee@kali/);
      assert.match(out, /ok whoami/);
      assert.equal(seen.pty.cols, 100); assert.equal(seen.pty.rows, 40); assert.equal(seen.pty.term, "xterm-256color");
      assert.deepEqual(seen.windows.at(-1), [120, 30]);
      assert.ok(!seen.methods.includes("password") && !seen.methods.includes("keyboard-interactive"), `methods: ${seen.methods}`);
      shell.write("exit\r");
      await closed;
      assert.ok(events.some(e => e.event === "host_key_recorded"));
      assert.match(Object.values(store.value)[0], /^SHA256:/);
      // 2回目: 記録と一致するので接続できる
      const again = await openSshShell({ ssh, size: { cols: 80, rows: 24 }, knownHosts: store, log, connectionId: "t2" });
      again.close();
    } finally { server.close(); }
  });

  it("ホスト鍵が記録と違うときは接続しない", async () => {
    const { openSshShell } = await import("../server.mjs");
    const { utils } = (await import("ssh2")).default;
    const user = utils.generateKeyPairSync("ed25519");
    const { server, port } = await sshServer(utils.generateKeyPairSync("ed25519").private, user.public);
    const store = memoryStore();
    store.write({ [`[127.0.0.1]:${port}`]: "SHA256:previous-host-key" });
    try {
      await assert.rejects(openSshShell({ ssh: { host: "127.0.0.1", port, username: "trainee", privateKey: Buffer.from(user.private) }, size: { cols: 80, rows: 24 }, knownHosts: store, log: () => {}, connectionId: "t3" }), { code: "HOST_KEY_MISMATCH" });
      assert.equal(store.value[`[127.0.0.1]:${port}`], "SHA256:previous-host-key", "記録を上書きしない");
    } finally { server.close(); }
  });

  it("登録されていない鍵では、鍵認証の失敗として扱う", async () => {
    const { openSshShell } = await import("../server.mjs");
    const { describeSshError } = await import("../lib.mjs");
    const { utils } = (await import("ssh2")).default;
    const { server, port } = await sshServer(utils.generateKeyPairSync("ed25519").private, utils.generateKeyPairSync("ed25519").public);
    const ssh = { host: "127.0.0.1", port, username: "trainee", privateKey: Buffer.from(utils.generateKeyPairSync("ed25519").private) };
    try {
      const error = await openSshShell({ ssh, size: { cols: 80, rows: 24 }, knownHosts: memoryStore(), log: () => {}, connectionId: "t4" }).then(() => null, e => e);
      assert.ok(error);
      assert.match(describeSshError(error, ssh), /鍵認証に失敗/);
    } finally { server.close(); }
  });
});
