// npm run lab:flags — 実機モードの、ユーザーごと・ステージごとの FLAG の配置物を作る(ホストPCで実行する)。
//
//   入力: ユーザーの id の一覧(LAB_USERS の JSON、または --users user01,user02 / LAB_USER_IDS)と、LAB_FLAG_SECRET
//   出力: lab-files/generated/(Git の管理対象外)。Kali へは、この出力(FLAG の値そのもの)だけを運ぶ。
//
// LAB_FLAG_SECRET は出力に含めない。画面にも表示しない。引数では受け取らない(コマンドの履歴に残るため)。
// 配置物の中身は、lab-files/files/(模擬ターミナルの出力と同じ内容)の案内文を、そのユーザーの FLAG に差し替えたもの。
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { labFlag } from "../src/lib/lab-core/flag.mjs";
import { parseLabUsers, USER_ID_PATTERN } from "../src/lib/lab-core/users.mjs";

const root = resolve(import.meta.dirname, "..");
const LAB = join(root, "lab-files");
export const PLACEHOLDER = "[実機にはFLAGを置いていません。模擬ターミナルで同じコマンドを実行すると表示されます]";
const MARKER = ".icslab-generated";

/** 配置物: 出力先(ユーザーのフォルダからの相対パス) ← 元ファイル(lab-files/ からの相対パス)。stage があるものは FLAG を入れる */
export const USER_FILES = Object.freeze([
  { to: "www/index.html", from: "files/opt/icslab/www/index.html" },
  { to: "www/training/discovery", from: "files/opt/icslab/www/training/discovery", stage: "S01" },
  { to: "www/training/inspection", from: "files/opt/icslab/www/training/inspection", stage: "S02" },
  { to: "www/public/maintenance-note.txt", from: "files/opt/icslab/www/public/maintenance-note.txt", stage: "S03" },
  { to: "casefiles/README.txt", from: "files/home/aquareader/casefiles/README.txt", stage: "S04" },
]);
const LOG = "files/srv/aqua-lab/readonly/logs/aqua-access.log";
/** 一覧を出さないフォルダ(ユーザーのフォルダからの相対パス) */
export const NO_LISTING_DIRS = Object.freeze(["www/training", "www/public"]);

/** S05 の正解(送信元と最初の401の UTC 時刻)。ログから求める(画面の判定と同じ求め方) */
export function stage5Answer(log) {
  const groups = new Map();
  for (const line of log.trim().split("\n")) {
    const [time, ip, , , status] = line.trim().split(/\s+/);
    if (status === "401") groups.set(ip, [...(groups.get(ip) ?? []), time]);
  }
  const matches = [...groups].filter(([, times]) => times.length >= 3 && Date.parse(times[2]) - Date.parse(times[0]) <= 60_000);
  if (matches.length !== 1) throw new Error("ログ教材から、S05 の正解を一意に決められません。");
  const [ip, times] = matches[0];
  if (!/^[0-9]{1,3}(\.[0-9]{1,3}){3}$/.test(ip) || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$/.test(times[0])) throw new Error("ログ教材の送信元・時刻の形式が想定と違います。");
  return { ip, time: times[0] };
}

/** 1人分の配置物を作る。戻り値: { 相対パス: 内容 } */
export function buildUserFiles({ secret, userId, read }) {
  const files = {};
  for (const item of USER_FILES) {
    let text = read(item.from).replace(/\r\n/g, "\n");
    if (item.stage) {
      const count = text.split(PLACEHOLDER).length - 1;
      if (count !== 1) throw new Error(`${item.from} に、FLAG の案内文がちょうど1つ必要です(現在 ${count} 個)。`);
      text = text.replace(PLACEHOLDER, () => labFlag(secret, userId, item.stage));
    }
    files[item.to] = text.endsWith("\n") ? text : `${text}\n`;
  }
  // フォルダの一覧を出さない(一覧が見えると、手掛かりを読まずに次のページへ進めてしまう)。
  // python3 の http.server は、index.html があるフォルダでは一覧の代わりにそれを返す。
  for (const dir of NO_LISTING_DIRS) files[`${dir}/index.html`] = "このフォルダの一覧は表示できません。\n";
  files["evidence/flag.txt"] = `ログの根拠(送信元と最初の401のUTC時刻)を確認できました。\nStage 05 FLAG: ${labFlag(secret, userId, "S05")}\n`;
  return files;
}

/** ユーザーの id の一覧を決める: --users / LAB_USER_IDS(カンマ区切り)、なければ LAB_USERS(JSON) */
export function resolveUserIds({ argument, env }) {
  const list = argument ?? env.LAB_USER_IDS;
  if (list !== undefined && list.trim() !== "") {
    const ids = [...new Set(list.split(",").map(s => s.trim()).filter(Boolean))];
    const bad = ids.find(id => !USER_ID_PATTERN.test(id));
    if (bad) throw new Error(`ユーザーID「${bad}」は、英小文字と数字の3〜16文字にしてください。`);
    if (!ids.length) throw new Error("ユーザーID が1つもありません。");
    return ids;
  }
  const parsed = parseLabUsers(env.LAB_USERS);
  if (!parsed.ok) throw new Error(`ユーザーの一覧を読めません。--users user01,user02 で指定するか、LAB_USERS を設定してください。\n${parsed.errors.map(e => `  - ${e}`).join("\n")}`);
  return parsed.users.map(u => u.id);
}

function option(name) {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
}

function main() {
  if (process.argv.some(arg => /^--?(secret|flag-secret)(=|$)/i.test(arg))) {
    throw new Error("秘密の値は引数で渡せません。環境変数 LAB_FLAG_SECRET(.env.local など)に設定してください。");
  }
  const secret = (process.env.LAB_FLAG_SECRET ?? "").trim();
  if (!secret) throw new Error("LAB_FLAG_SECRET が未設定です。Vercel に設定したものと同じ値を、ホストPCの .env.local に設定してください。");
  const ids = resolveUserIds({ argument: option("--users"), env: process.env });
  const out = resolve(root, option("--out") ?? "lab-files/generated");
  // 関係のないフォルダを消さないように、空か、このスクリプトが作ったフォルダだけを作り直す
  if (existsSync(out) && readdirSync(out).length > 0 && !existsSync(join(out, MARKER))) {
    throw new Error(`${out} は空ではなく、このスクリプトが作ったフォルダでもありません。別の場所を --out で指定してください。`);
  }
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const read = path => readFileSync(join(LAB, path), "utf8");
  const write = (path, text) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text, { encoding: "utf8", mode: 0o600 }); };
  const answer = stage5Answer(read(LOG));
  for (const id of ids) {
    const files = buildUserFiles({ secret, userId: id, read });
    for (const [path, text] of Object.entries(files)) write(join(out, "users", id, path), text);
  }
  write(join(out, MARKER), "scripts/lab-flags.mjs が作ったフォルダです。Git の管理対象に入れないでください。\n");
  write(join(out, "users.list"), `${ids.join("\n")}\n`);
  // S05 の FLAG の置き場所(~/evidence/<送信元IP>/<最初の401のUTC時刻>.txt)を決めるための値
  write(join(out, "evidence.env"), `S05_SOURCE_IP=${answer.ip}\nS05_FIRST_TIME=${answer.time}\n`);
  write(join(out, "README.txt"), [
    "ICS LAB 実機モードの FLAG の配置物(npm run lab:flags が作成)。",
    "- FLAG の値そのものが入っています。Git の管理対象に入れず、演習に関係のない人に渡さないでください。",
    "- 秘密の値(FLAG の計算に使うもの)は入っていません。Kali へは、このフォルダと lab-files/ だけを運びます。",
    "- 配置: Kali で sudo bash lab-files/setup-lab.sh --users <このフォルダ>/users.list --flags <このフォルダ> --pubkey <中継サーバーの公開鍵>",
    "- 手順の全体: docs/live-multiuser.md",
    "",
  ].join("\n"));
  console.log(`FLAG の配置物を作りました: ${out}`);
  console.log(`  ユーザー: ${ids.length} 人(${ids.join(", ")})`);
  console.log("  FLAG の値と秘密の値は表示していません。このフォルダを Kali へ運び、setup-lab.sh で配置してください(docs/live-multiuser.md)。");
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  try { main(); }
  catch (error) { console.error(`lab:flags: ${error instanceof Error ? error.message : String(error)}`); process.exit(1); }
}
