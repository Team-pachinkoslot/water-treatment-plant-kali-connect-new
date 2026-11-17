// npm run dev:live — 画面(実機モード)と中継サーバーを、まとめて起動する(新しい依存を使わない)。
// どちらかが終了したら、もう一方も止める。Ctrl+C で両方を止める。
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const node = process.execPath;
const envFile = [".env.local"].filter(f => existsSync(resolve(root, f))).map(f => `--env-file=${f}`);

if (!existsSync(resolve(root, "tools/terminal-relay/node_modules/ws")) || !existsSync(resolve(root, "tools/terminal-relay/node_modules/ssh2"))) {
  console.error("中継サーバーの依存が入っていません。先に次を実行してください:\n  npm run relay:install");
  process.exit(1);
}
const prepared = spawnSync(node, ["scripts/prepare-session-key.mjs"], { cwd: root, stdio: "inherit" });
if (prepared.status !== 0) process.exit(prepared.status ?? 1);

const children = [];
let stopping = false;
function run(name, args, env) {
  const child = spawn(node, args, { cwd: root, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, ...env } });
  const prefix = line => `[${name}] ${line}`;
  for (const [stream, out] of [[child.stdout, process.stdout], [child.stderr, process.stderr]]) {
    let rest = "";
    stream.setEncoding("utf8");
    stream.on("data", chunk => { const lines = (rest + chunk).split(/\r?\n/); rest = lines.pop() ?? ""; for (const l of lines) out.write(prefix(l) + "\n"); });
    stream.on("end", () => { if (rest) out.write(prefix(rest) + "\n"); });
  }
  child.on("exit", code => {
    if (stopping) return;
    console.error(`[dev:live] ${name} が終了しました(コード ${code})。もう一方も停止します。`);
    stop(code ?? 1);
  });
  children.push(child);
}
function stop(code = 0) {
  stopping = true;
  for (const child of children) if (child.exitCode === null) child.kill();
  setTimeout(() => process.exit(code), 500);
}
process.on("SIGINT", () => stop(0));
process.on("SIGTERM", () => stop(0));

run("relay", [...envFile, "tools/terminal-relay/server.mjs"], {});
run("web", ["node_modules/next/dist/bin/next", "dev", "--hostname", "127.0.0.1"], { NEXT_PUBLIC_TERMINAL_MODE: "live" });
console.log("[dev:live] 画面: http://localhost:3000/labs/water-treatment/practice(RELAY_ALLOWED_ORIGIN と同じURLで開いてください)");
