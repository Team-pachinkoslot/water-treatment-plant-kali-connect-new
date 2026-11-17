// npm run user:hash — 実機モードのユーザーのパスワードから、LAB_USERS に書く passwordHash を作る。
// パスワードは対話で入力する(引数・環境変数・コマンドの履歴に平文を残さない)。入力は画面に表示しない。
// 使い方: npm run user:hash            → passwordHash だけを表示
//         npm run user:hash -- --id user01 --name "表示名"   → LAB_USERS に入れる1人分の JSON を表示
import { hashPassword, PASSWORD_MIN_LENGTH, USER_ID_PATTERN } from "../src/lib/lab-core/users.mjs";

function option(name) {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
}
const forbidden = process.argv.slice(2).find(arg => /^--?(p|pass|password)(=|$)/i.test(arg));
if (forbidden) {
  console.error("パスワードは引数で渡せません(コマンドの履歴に残るため)。何も付けずに実行し、表示に従って入力してください。");
  process.exit(2);
}
const id = option("--id");
const name = option("--name");
if (id !== undefined && !USER_ID_PATTERN.test(id)) {
  console.error("--id は英小文字と数字の3〜16文字にしてください(例: user01)。");
  process.exit(2);
}

/** 画面に表示せずに1行読む。端末でないとき(パイプ)は、そのまま1行読む */
function readSecret(prompt) {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    process.stderr.write(prompt);
    if (!stdin.isTTY) {
      let buffer = "";
      stdin.setEncoding("utf8");
      const onData = chunk => {
        buffer += chunk;
        const index = buffer.indexOf("\n");
        if (index === -1) return;
        stdin.off("data", onData); stdin.pause();
        const rest = buffer.slice(index + 1);
        if (rest) stdin.unshift(rest);
        process.stderr.write("\n");
        resolve(buffer.slice(0, index).replace(/\r$/, ""));
      };
      stdin.on("data", onData);
      stdin.on("end", () => resolve(buffer.replace(/\r?\n$/, "")));
      stdin.resume();
      return;
    }
    let value = "";
    stdin.setRawMode(true); stdin.resume(); stdin.setEncoding("utf8");
    const done = (error, result) => {
      stdin.setRawMode(false); stdin.pause(); stdin.off("data", onKey);
      process.stderr.write("\n");
      if (error) reject(error); else resolve(result);
    };
    const onKey = chunk => {
      for (const ch of chunk) {
        if (ch === "\r" || ch === "\n") return done(null, value);
        if (ch === "\u0003") return done(new Error("中止しました。"));
        if (ch === "\u007f" || ch === "\b") { value = value.slice(0, -1); continue; }
        if (ch >= " ") value += ch;
      }
    };
    stdin.on("data", onKey);
  });
}

try {
  if (!process.stdin.isTTY) {
    process.stderr.write("注意: この端末では入力を隠せません(Git Bash など)。PowerShell か Windows Terminal で実行すると、入力は表示されません。\n");
  }
  const password = await readSecret(`パスワード(${PASSWORD_MIN_LENGTH}文字以上。入力は表示されません): `);
  if (password.length < PASSWORD_MIN_LENGTH) throw new Error(`パスワードは ${PASSWORD_MIN_LENGTH} 文字以上にしてください。`);
  const again = await readSecret("確認のため、もう一度: ");
  if (password !== again) throw new Error("2回の入力が一致しません。やり直してください。");
  const passwordHash = hashPassword(password);
  // 標準出力にはハッシュだけを出す(平文は出さない)。
  if (id) console.log(JSON.stringify({ id, name: name ?? id, passwordHash }));
  else console.log(passwordHash);
  process.stderr.write("上の値を、Vercel の環境変数 LAB_USERS(JSON の配列)の passwordHash に設定してください。平文のパスワードは、どこにも保存されていません。\n");
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
