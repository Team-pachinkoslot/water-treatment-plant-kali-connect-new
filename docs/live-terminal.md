# 実機ターミナル(ローカルの Kali に接続する)

Red Team の演習画面に「実機ターミナル」タブを足し、ローカルの VMware 上の Kali Linux のシェルで、教材のファイルやページを実際のコマンドで調べられるようにします。
学習用の閉じた環境(ホストオンリーのネットワーク、架空のデータ)で使います。

- **既定は今までどおり模擬ターミナルです。** `NEXT_PUBLIC_TERMINAL_MODE` が `live` のときだけ、実機ターミナルを表示します。Vercel の公開版には設定しません。
- **FLAG の取得と提出は、模擬ターミナルで行います(併用方式)。** FLAG は演習を開始したときにセッションごとに発行される乱数で、提出には模擬ターミナルでの調査の記録が必要です。実機のファイルには FLAG を置かず、案内文に置き換えています。実機で調べたら、同じコマンドを「模擬ターミナル」タブで実行して、FLAG を取得・提出してください。
- Blue Team は実機に接続しません。
- **複数ユーザー(Vercel に公開した画面から、ログインして Kali の自分専用のアカウントに接続し、FLAG を実機で見つけて提出する)は、[live-multiuser.md](live-multiuser.md) を参照してください。** この文書は、ローカル専用の使い方(併用方式)です。`RELAY_AUTH_MODE` が未設定(`none`)の中継サーバーと、`LAB_USERS` が未設定の画面は、これまでどおり動きます。

```
ブラウザ(xterm.js)
   │ WebSocket  ws://127.0.0.1:3001(このPCの中だけ)
   ▼
中継サーバー tools/terminal-relay(Node.js。ホストPCで動かす)
   │ SSH(接続先・ユーザー・鍵は環境変数で固定)
   ▼
Kali の trainee のシェル(PTY)
```

## 各ステージのコマンドの扱い

| 分類 | 意味 |
|---|---|
| (a) | ファイルを置けば実機で再現できる |
| (b) | Kali の中(ループバック)だけで完結する設定で再現できる |
| (c) | 実機では再現しない。模擬ターミナルで行う |

| Stage | コマンド | 分類 | 実機での動き |
|---|---|---|---|
| 01 | `nmap -sT -p 22,8080 aqua.lab.test` | (b) | `aqua.lab.test` を Kali 自身(127.0.0.1)に向ける。22 は Kali の sshd、8080 は 127.0.0.1 だけで待ち受ける静的なページ |
| 01 | `curl http://aqua.lab.test:8080/training/discovery` | (b) | 静的なページ(内容は模擬と同じ。FLAG だけ案内文) |
| 02 | `curl http://aqua.lab.test:8080/` / `.../training/inspection` | (b) | 同上 |
| 03 | `curl http://aqua.lab.test:8080/public/maintenance-note.txt` | (b) | 同上 |
| 04 | `ssh aquareader@aqua.lab.test` | **(c)** | 実機では再現しない。ログインできる `aquareader` のアカウントや認証情報を作ることになり、意図的に弱くした設定にあたるため。実機では trainee のまま `cd /home/aquareader/casefiles` で移動する |
| 04 | `pwd` `cd` `ls -l` `cat README.txt` | (a) | `/home/aquareader/casefiles/README.txt`(0444、所有者 aquareader。aquareader はログインできないシステムユーザー) |
| 05 | `cat` / `grep 401 ... \| head -n 3` | (a) | `/srv/aqua-lab/readonly/logs/aqua-access.log`(模擬と同じ10行) |
| 共通 | `whoami` `help` `exit` `clear` | — | 実機のシェルの動作になる(`whoami` は `trainee`、`help` は bash の help、`exit` でシェルを閉じる) |
| 共通 | **FLAG** | **(c)** | セッションごとの乱数のため、実機には置かない。模擬ターミナルで取得する |

S05 の根拠(送信元と最初の401の UTC 時刻)は、ログが同じなので実機で調べても同じ答えです。ただし FLAG を受け取るには、模擬ターミナルでもログを読み、`grep` で絞り込む必要があります。

**受入基準 3(実機ターミナルだけで最後まで進める)は、併用方式のため満たしません。** どのステージも、FLAG の取得と提出に模擬ターミナルが必要です。

## 準備

### 1. Kali(演習用ファイルの配置)

前提: Kali は VMware のホストオンリーのネットワークにあり、ホストPCから SSH で届きます。`trainee`(sudo なし)が鍵認証(ed25519)で SSH できます。

1. `lab-files/` を Kali へコピーします。sudo できる管理者のアカウントへコピーしてください(例: `scp -r lab-files kali@192.168.56.10:~/`)。
2. Kali で、管理者として実行します:
   ```sh
   sudo bash ~/lab-files/setup-lab.sh
   ```
   何度実行しても同じ結果になります。最後に、trainee が読めて書き換えられないことと、8080 が 127.0.0.1 だけで待ち受けていることを確認して表示します。
3. 演習のあとは、初期状態に戻せます: `sudo bash ~/lab-files/reset-lab.sh`
4. 取り除くとき: `sudo bash ~/lab-files/remove-lab.sh`

配置先:

| Kali のパス | 内容 | 権限 |
|---|---|---|
| `/home/aquareader/casefiles/README.txt` | S04 の README | 0444 aquareader:aquareader(フォルダは 0555) |
| `/srv/aqua-lab/readonly/logs/aqua-access.log` | S05 のアクセスログ | 0444 aquareader:aquareader(フォルダは 0555 root) |
| `/opt/icslab/www/` | S01〜S03 のページ(`index.html`、`training/discovery`、`training/inspection`、`public/maintenance-note.txt`) | 0444 root:root |
| `/opt/icslab/source/` | reset 用の元のファイル(root だけが読める) | 0700 root |
| `/etc/hosts` の `# BEGIN icslab` 〜 `# END icslab` | `127.0.0.1 aqua.lab.test` | — |
| `/etc/systemd/system/icslab-web.service` | `/opt/icslab/www` を **127.0.0.1:8080 だけ**で配信(python3 の http.server。権限を絞った一時ユーザーで動かす) | — |

Webページを置かずにファイルだけを配置するときは、`sudo bash setup-lab.sh --no-web` とします(S01〜S03 は模擬ターミナルで行います)。

### 2. ホストPC(Windows)

1. 中継サーバーの依存を入れます(初回だけ): `npm run relay:install`
2. リポジトリの直下に `.env.local` を作ります(Git の管理対象外です)。秘密鍵はリポジトリの外に置きます。
   ```sh
   LAB_SSH_HOST=192.168.56.10
   LAB_SSH_KEY_PATH=C:\Users\<ユーザー名>\.ssh\icslab_trainee_ed25519
   ```
3. 起動します:
   ```sh
   npm run dev:live
   ```
   画面(実機モード)と中継サーバーが一緒に起動します。どちらかが止まると、もう一方も止まります。
   別々に起動するときは、次の2つを別のターミナルで実行します:
   ```sh
   npm run relay
   # PowerShell の場合
   $env:NEXT_PUBLIC_TERMINAL_MODE="live"; npm run dev
   ```
   (`.env.local` に `NEXT_PUBLIC_TERMINAL_MODE=live` と書けば、`npm run dev` だけで実機モードになります。)
4. **http://localhost:3000/labs/water-treatment/practice** を開きます(`RELAY_ALLOWED_ORIGIN` と同じURLで開きます。`127.0.0.1:3000` で開くと、Origin が違うため接続できません)。
5. Red Team の「実機ターミナル」タブで「接続」を押します。自動では接続しません。

## 使い方(併用方式)

1. 「実機ターミナル」で「接続」→ `ONLINE` になったら、Kali のシェルでコマンドを実行して調べます(例: `whoami` → `trainee`)。
2. FLAG の部分には「実機にはFLAGを置いていません…」と表示されます。
3. 「模擬ターミナル」タブに切り替え、FLAG を取得して、これまでどおり提出欄から提出します。ヒントと「確認できたこと」は、模擬ターミナルの操作に連動します。
   - 模擬ターミナルは決められた書き方だけを受け付けます。実機で使った書き方(`awk`、`grep -c`、`head -3`、`curl … | head` など)は、そのままでは書き方のエラーになることがあります。
   - S04・S05 は、先に模擬ターミナルで `ssh aquareader@aqua.lab.test` を実行します(実機では ssh を使わないため、実機と同じ `cd` や `cat` だけを模擬で実行すると `SSH_REQUIRED` のエラーになります)。
   - 実機パネルの下の「模擬ターミナルで FLAG を取得するコマンド」(答えの手掛かりを含むので、閉じた状態で表示)に、実行するコマンドを順に並べています。「模擬ターミナルに入力」を押すと、模擬ターミナルの入力欄に入ります(実行は Enter か実行ボタン)。
4. ステージを切り替えても、実機の接続は保たれます。Blue Team やほかのページへ移ると切断します。

パネルの右上に状態(`OFFLINE` / `CONNECTING` / `ONLINE`)を文字で表示します。中継サーバーに届かないときは、理由と「模擬ターミナルで続ける」を表示します。

## 環境変数

| 変数 | 使う側 | 既定 | 内容 |
|---|---|---|---|
| `NEXT_PUBLIC_TERMINAL_MODE` | 画面 | (未設定 = `sim`) | `live` のときだけ実機ターミナルを表示する。ビルド時・起動時に埋め込まれる |
| `NEXT_PUBLIC_TERMINAL_RELAY_URL` | 画面 | `ws://127.0.0.1:3001` | 中継サーバーの URL。`ws://127.0.0.1` か `ws://localhost` だけ有効(それ以外は既定値になる) |
| `LAB_SSH_HOST` | 中継 | (必須) | Kali の IP アドレス。ホスト名は使えない |
| `LAB_SSH_PORT` | 中継 | `22` | Kali の SSH のポート |
| `LAB_SSH_USER` | 中継 | `trainee` | Kali の演習用ユーザー。`root` は指定できない |
| `LAB_SSH_KEY_PATH` | 中継 | (必須) | 秘密鍵のパス(ed25519、パスフレーズなし) |
| `RELAY_PORT` | 中継 | `3001` | 待ち受けるポート。待ち受けは常に `127.0.0.1` |
| `RELAY_ALLOWED_ORIGIN` | 中継 | `http://localhost:3000` | 接続を許可する画面のオリジン(カンマ区切りで複数可) |
| `LAB_SSH_KNOWN_HOSTS_PATH` | 中継 | `.local/terminal-relay/known_hosts.json` | Kali のホスト鍵の記録先(任意) |

`npm run relay` と `npm run dev:live` は、`.env.local` があれば読み込みます。

## 中継サーバーの決まり

- 待ち受けは `127.0.0.1` だけです。ほかのPCからは接続できません。
- `Origin` ヘッダーが `RELAY_ALLOWED_ORIGIN` と一致しない接続(ヘッダーがないものを含む)は、HTTP 403 で拒否します。
- 接続先・ユーザー・鍵は環境変数だけで決まります。ブラウザから送れるのは `input`(入力)と `resize`(画面サイズ)だけです。決められたキー以外を含むメッセージや、ほかの種類のメッセージを受け取ると、接続を閉じます。
- 上限: 同時接続 3、無操作 10分で切断、1接続の最長 60分、1メッセージの入力 4KB(UTF-8)。画面側は、貼り付けた長い文字列を自動で分けて送ります。
- Kali のホスト鍵は、初回に記録し、次回から一致を確認します。変わっていたら接続せず、理由を表示します。
- ログには、接続・切断・エラーだけを1行の JSON で記録します。入力した内容と出力は記録しません。
- 認証は鍵だけです(パスワード・キーボード対話・エージェントは使いません)。

### メッセージ形式(JSON)

| 方向 | 形式 |
|---|---|
| ブラウザ → 中継 | `{ "type": "input", "data": "ls\r" }` / `{ "type": "resize", "cols": 120, "rows": 30 }` |
| 中継 → ブラウザ | `{ "type": "output", "data": "..." }` / `{ "type": "status", "state": "online" \| "offline" \| "error", "message": "..." }` |

## うまくいかないとき

| 症状 | 確認すること |
|---|---|
| 「中継サーバーに接続できませんでした」 | `npm run relay`(または `npm run dev:live`)が動いているか。画面を `http://localhost:3000` で開いているか(`RELAY_ALLOWED_ORIGIN` と一致しないと、中継サーバーのログに `"reason":"origin"` が出る)。`RELAY_PORT` を変えたなら `NEXT_PUBLIC_TERMINAL_RELAY_URL` も合わせたか |
| 起動時に「設定を確認してください」 | 表示された変数を `.env.local` に設定する。鍵は公開鍵(`.pub`)ではなく秘密鍵を指定する。パスフレーズ付きの鍵は使えない |
| 「ポート 3001 は使用中です」 | 別の中継サーバーが動いていないか。`RELAY_PORT` を変える |
| 「Kali に届きません」 | VM が起動しているか。ホストオンリーのアダプターの IP と `LAB_SSH_HOST` が合っているか(`ping`、`ssh -i <鍵> trainee@<IP>` で確認) |
| 「接続を拒否されました」 | Kali で sshd が動いているか(`sudo systemctl status ssh`) |
| 「鍵認証に失敗しました」 | `~trainee/.ssh/authorized_keys` に公開鍵があるか。権限(`.ssh` は 700、`authorized_keys` は 600)。`LAB_SSH_USER` が合っているか |
| 「ホスト鍵が、前回記録したものと違います」 | Kali を作り直した場合は、管理者が鍵を確認したうえで `.local/terminal-relay/known_hosts.json` の該当行を削除する。心当たりがなければ接続しない |
| 「同時に接続できるのは 3 つまで」 | ほかのタブの実機ターミナルを切断する |
| `curl http://aqua.lab.test:8080/...` が失敗する | Kali で `systemctl status icslab-web`、`grep -A1 'BEGIN icslab' /etc/hosts`。`--no-web` で配置していないか |
| `cat` で Permission denied | `sudo bash reset-lab.sh` で権限を戻す |
| 実機タブが表示されない | `NEXT_PUBLIC_TERMINAL_MODE=live` で起動したか(`npm run dev:live`)。値は起動時に埋め込まれるので、変えたら起動し直す |

## テスト

```sh
npm test            # 中継サーバーの検査ロジック(tests/terminal-relay.test.ts)と画面側(tests/live-terminal.test.ts)を含む
npm run relay:test  # 中継サーバーの結合テスト。WebSocket と ssh2 の実際の経路を、テスト内の SSH サーバーで確かめる(npm run relay:install のあと)
```

## ファイル

| パス | 内容 |
|---|---|
| `tools/terminal-relay/` | 中継サーバー(Next.js のビルドとデプロイに含めない。依存は `ws` と `ssh2` だけ) |
| `src/components/live-terminal.tsx` | 実機ターミナルのパネル(実機モードのときだけ読み込む) |
| `src/lib/live-terminal/` | 切り替え・メッセージ形式・接続の管理・ステージごとの扱い |
| `scripts/dev-live.mjs` | `npm run dev:live` |
| `lab-files/` | Kali に置く演習用ファイルと、配置・初期化・削除のスクリプト |
