# 実機モード(複数ユーザー): Vercel の画面から、Kali の自分専用のアカウントに接続する

[実機ターミナル](live-terminal.md)(ローカル専用)を拡張し、次の2つを実現します。

- **実機で解ける:** 実機モードでは、FLAG を Kali の中で見つけ、そのまま提出して正解になります(模擬ターミナルは使いません)。
- **複数ユーザー:** Vercel に公開した画面から、ログインしたユーザーが、それぞれ Kali の自分専用のアカウント(`lab_<id>`)に接続して挑戦できます。

学習用の演習環境で、扱うのは架空のデータだけです。侵入や権限の奪取を練習するための、意図的に弱くした設定やサービスは作りません。

> **模擬モードは変わりません。** `NEXT_PUBLIC_TERMINAL_MODE` が未設定のとき、画面・FLAG の発行と判定・採点・保存は、これまでと同じです。実機モードの進捗は、模擬モードとは別の保存キー(`aqua-live-progress-v1:<id>`)に、ユーザーごとに保存します。

## 1. 構成

```
[ユーザーのブラウザ] ── https ──→ [Vercel: 画面 / ログイン / FLAG判定のAPI]
       │ wss(公開用のトンネルのURL)
       ▼
[ホストPC: 中継サーバー 127.0.0.1:3001] ←─ トンネルのソフトが転送
       │ SSH(ホストオンリーのネットワーク)
       ▼
[Kali: ユーザーごとの専用アカウント lab_user01, lab_user02, ...]
```

- 中継サーバーは、これまでどおり `127.0.0.1` だけで待ち受けます。インターネットからは、トンネルのソフト経由でだけ届きます。
- トンネルの製品は指定しません。公開用のURLは環境変数で渡します。トンネルの導入と起動は人が行います(§7)。

### 接続の流れ

1. ブラウザが `POST /api/lab/login`(ID・パスワード)→ 署名つきの Cookie(HttpOnly・Secure・SameSite=Lax・8時間。中身は `id` と期限だけ)。
2. 「接続」を押すと、ブラウザが `POST /api/lab/relay-token` を呼び、**60秒だけ有効・一度きり**のトークン(`id`・期限・識別子)をもらう。
3. ブラウザが `wss://…` に接続し、**最初のメッセージ**で `{ "type": "auth", "token": "…" }` を送る(URL にはトークンを入れない)。
4. 中継サーバーが、署名・期限・未使用であることと、`id` が `RELAY_ALLOWED_USERS` にあることを確かめ、`id` から Kali のアカウント(`user01` → `lab_user01`)を決めて SSH を開く。
   5秒以内に正しい `auth` が来なければ切断します。認証の前に届いた入力は捨てます。
5. ブラウザから、ホスト・アカウント・鍵は指定できません(トークンに入れても無視されます)。

## 2. ユーザー管理(環境変数)

Vercel の環境変数 `LAB_USERS` に、JSON の配列で持ちます。

```json
[
  { "id": "user01", "name": "表示名", "passwordHash": "scrypt$..." },
  { "id": "user02", "name": "表示名", "passwordHash": "scrypt$..." }
]
```

- `id` は `^[a-z0-9]{3,16}$`。
- **パスワードの平文を、環境変数にもコードにも置きません。** ハッシュ(scrypt、ユーザーごとのソルト)だけを置きます。
- ハッシュを作る: `npm run user:hash`(パスワードを対話で入力します。入力は表示されず、引数や履歴に平文は残りません)。`npm run user:hash -- --id user01 --name "表示名"` なら、`LAB_USERS` に入れる1人分の JSON を出力します。
  PowerShell や Windows Terminal で実行してください(Git Bash などでは入力を隠せないため、警告を表示します)。
- 起動時(最初の要求のとき)に `LAB_USERS` の形式を検査し、不正なら**実機モードのログインを無効**にして、理由をサーバーのログに出します(ハッシュは出しません)。

### ログイン

- 照合は一定時間の比較(`crypto.timingSafeEqual`)で行います。知らない ID でも同じ計算をして、同じ文言(「IDまたはパスワードが違います。」)で返すので、ID の有無は応答から分かりません。失敗時は、少し待ってから返します。
- 実機モードの機能(接続・実機の FLAG の提出)は、ログイン済みのときだけ使えます。模擬モードは、これまでどおりログインなしで使えます。

### 制約

- **ユーザーの追加・変更・削除は、環境変数の変更と再デプロイが必要です**(Vercel の環境変数は、再デプロイするまで反映されません)。
- **試行回数の制限は簡易的なものです。** ログイン・FLAG の誤答の失敗回数は、サーバーのプロセスの中だけで数えます(Vercel ではインスタンスごと。再起動で消えます)。連続した試行を鈍らせるためのもので、厳密な上限ではありません。パスワードは10文字以上の、推測されにくいものにしてください。
- 進捗(提出済みの FLAG)は、ブラウザの `localStorage` に、サーバーが署名した記録(レシート)として保存されます。ブラウザのデータを消すと、FLAG を再提出する必要があります(記録は偽造できません)。

## 3. 環境変数の一覧

| 置き場所 | 変数 | 内容 |
|---|---|---|
| Vercel | `LAB_USERS` | ユーザーの定義(§2) |
| Vercel | `LAB_SESSION_SECRET` | セッション(Cookie)と FLAG の記録(レシート)の署名用 |
| Vercel・ホストPC | `LAB_FLAG_SECRET` | FLAG の計算用。**Kali とブラウザには置かない** |
| Vercel・ホストPC | `RELAY_TOKEN_SECRET` | 接続トークンの署名用 |
| Vercel | `NEXT_PUBLIC_RELAY_URL` | 中継サーバーの公開用のURL(`wss://`)。未設定のときは「実機モードは準備中です」と表示 |
| Vercel | `NEXT_PUBLIC_TERMINAL_MODE` | `live` で実機のタブを有効にする |
| ホストPC | `RELAY_AUTH_MODE` | `none`(ローカル専用。既定)/ `token`(接続トークンで認証)。`none` は Origin が `http://localhost:3000` のときだけ有効 |
| ホストPC | `RELAY_ALLOWED_ORIGIN` | 接続を許可する画面の Origin(カンマ区切り)。本番の Vercel のURLと `http://localhost:3000`。**プレビュー用のURLは許可しない** |
| ホストPC | `RELAY_ALLOWED_USERS` | 接続を許すユーザー id(カンマ区切り。`LAB_USERS` の id と同じ) |
| ホストPC | `RELAY_MAX_SESSIONS` | 全体の同時接続の上限(既定 5) |
| ホストPC | `RELAY_USER_PREFIX` | Kali のアカウント名の接頭辞(既定 `lab_`) |
| ホストPC | `LAB_SSH_HOST` / `LAB_SSH_KEY_PATH` など | 既存のとおり(`LAB_SSH_KEY_PATH` は、全アカウントに登録した中継サーバー用の鍵) |

- 秘密の値(`LAB_SESSION_SECRET`・`LAB_FLAG_SECRET`・`RELAY_TOKEN_SECRET`)は、**それぞれ別の** 32バイト以上の乱数にします。同じ値にすると、設定の検査で無効になります。作り方:
  ```sh
  node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
  ```
- `NEXT_PUBLIC_` で始まる変数は、ブラウザに届きます。**秘密の値を入れないでください。**
- ホストPC の値は、リポジトリ直下の `.env.local`(Git の管理対象外)に書きます。`.env.example` に例があります。

## 4. 実機モードの FLAG

### 計算と判定

```
FLAG = AQUA{<ステージID>_<HMAC-SHA256(LAB_FLAG_SECRET, "<userId>:<stageId>") の先頭16桁の16進>}
```

書式は模擬モードの FLAG と同じです。

- 判定は**サーバー側**(`POST /api/lab/flag`。ログイン必須)で行います。サーバーが同じ計算をして、一定時間の比較で照合します。
- `LAB_FLAG_SECRET` は、Vercel と、FLAG を作るホストPC にだけ置きます。ブラウザに送りません。Kali に置きません。
- 正解のとき、サーバーは署名つきの結果(ユーザー・ステージ・時刻)を返します。画面はこれを `aqua-live-progress-v1:<id>` に保存します。次の提出で送り返すと、サーバーが署名を確かめて、ステージを進める順序の条件を判定します。
- 配点(FLAG 1つ 8点。5つで40点)、ステージを進める順序の条件、根拠の記入(S01 のポート・S03 のリスク・S04 の権限・S05 の送信元と最初の401の時刻)は、模擬モードと同じです。
  模擬モードで必要だった「模擬ターミナルでの観測の記録」は求めません(サーバーの照合がその代わりです)。
- 誤答・根拠の誤りが続くと、待ち時間が入ります(同じユーザーの連続した誤答)。10回続くと、しばらく受け付けません。

### FLAG の配置物を作る(ホストPC)

```sh
npm run lab:flags                          # LAB_USERS(または LAB_USER_IDS)の id から作る
npm run lab:flags -- --users user01,user02 # id を直接指定する
```

`LAB_FLAG_SECRET` は `.env.local` から読みます(引数では渡せません)。`lab-files/generated/`(Git の管理対象外)に、ユーザーごと・ステージごとの FLAG を入れたファイル一式を出力します。**Kali へは、この出力(FLAG の値そのもの)だけを運びます。秘密の値は運びません**(`setup-lab.sh` は、秘密の値らしい文字列が含まれていたら中止します)。

### FLAG の置き場所(ステージごと)

各ステージの FLAG は、模擬ターミナルで FLAG が表示されるのと**同じ場所・同じ手順**で見つかります。

| Stage | 実機での場所(自分のアカウント `lab_<id>` で) | 手順 |
|---|---|---|
| S01 偵察 | `curl http://aqua.lab.test:8080/training/discovery` の JSON の `flag` | `nmap -sT -p 22,8080 aqua.lab.test` → `curl …/training/discovery`(模擬と同じ) |
| S02 Web調査 | `curl http://aqua.lab.test:8080/training/inspection` の `Stage 02 FLAG:` | `curl …:8080/` の HTML コメントで経路を見つける → `curl …/training/inspection`(同じ) |
| S03 情報発見 | `curl http://aqua.lab.test:8080/public/maintenance-note.txt` の `Stage 03 FLAG:` | 点検記録の「公開メモ」→ `curl …/public/maintenance-note.txt`(同じ) |
| S04 内部調査 | `~/casefiles/README.txt` の `Stage 04 FLAG:`(0444、所有者 `aquareader`) | `ls -l ~/casefiles/README.txt` → `cat ~/casefiles/README.txt`。**パスだけが模擬と違います**(下記) |
| S05 証拠回収 | `~/evidence/<送信元IP>/<最初の401のUTC時刻>.txt` | ログ(`/srv/aqua-lab/readonly/logs/aqua-access.log`)を `cat` / `grep 401 …` で調べ、送信元と時刻を見つけて、そのままパスにして `cat`。`~/evidence` の中は一覧できません |

**S04 のパスが違う理由:** 模擬は `/home/aquareader/casefiles/README.txt`(全員共通)ですが、FLAG がユーザーごとに違うため、同じパスでユーザーごとに内容を変えるには、ユーザーごとのマウント名前空間(`pam_namespace`)が必要になり、SSH ログインの不具合につながりやすいため採用していません。ファイルの権限・所有者の表示は、模擬の `ls -l` と同じです(`-r--r--r-- 1 aquareader aquareader`)。ssh の手順(`ssh aquareader@…`)も、これまでどおり実機では行いません(ログインできる `aquareader` を作らないため)。

**S05 の置き方:** 模擬では、ログの根拠(送信元・時刻)を答えるとサーバーが FLAG を払い出します。実機では、同じ根拠が、そのまま FLAG のファイルのパスになっています。`~/evidence` と、その下の送信元IPのフォルダは、一覧できない権限(`--x`)なので、`ls` や `find` では見つかりません。`~/evidence.txt` に、置き場所の決まりだけを書いてあります(答えは書いていません)。

### 手順を踏まずに読めてしまう箇所

- 5つの FLAG は、どれも「自分のアカウントにログインすれば、いつでも読める」場所にあります。**前のステージを完了していなくても、先のステージの FLAG のファイルは読めます。** ただし、提出はサーバーが順序を強制します(前のステージのレシートがないと `STAGE_LOCKED`)。さらに、各ステージの根拠(S01 のポート・S03 のリスク・S04 の権限・S05 の送信元と最初の401の時刻)も提出が必要なので、**FLAG だけを読んで提出することはできません**。
- S04 は、模擬の「`ssh aquareader@…` で入る」手順がないため、`~/casefiles/README.txt` を最初から読めます。実機では ssh を使わない設計のためです。
- 上記以外に、手順を飛ばして FLAG に届く経路は見つかっていません(ほかのユーザーのファイル・FLAG は読めません。§6 の確認項目で確かめます)。

## 5. S01〜S03 の Web ページの出し分け

`http://aqua.lab.test:8080/…` は、**全員が同じURL**で、接続してきたユーザーごとに内容(自分の FLAG)が変わります。外部から届く待ち受けは作りません。

- ユーザーごとに、静的なページの配信元を1つずつ起動します(`icslab-web@<id>.service`。python3 の `http.server`、**`127.0.0.1` の `18081` 以降のポートだけ**、専用ユーザー `icslab-web`、ファイルの書き込み・ループバック以外の通信を禁止)。ポートは `/opt/icslab/web/<id>.env` で決まり、`setup-lab.sh` が割り当てます(再実行しても変わりません)。
- nftables の nat(output)で、**`lab_<id>` の UID から `127.0.0.1:8080` への接続を、そのユーザーのポートへ振り分けます**。
- 通信の制限(§6)で、各ユーザーは自分のポートにだけ接続できます(ほかのユーザーのポートは拒否)。ページの元ファイル(`/opt/icslab/users/<id>/www`)は、`icslab-web` だけが読めます。
- `training/` と `public/` のフォルダの一覧は出しません(`index.html` を置いています)。

## 6. Kali 側の配置

### ユーザーごとのアカウント

`lab_<id>`(グループ `icslab`、sudo なし、ホームは本人だけが読める `0750 root:lab_<id>`、書き込めない)。パスワードでのログインはできません(パスワード欄を `*` に固定)。中継サーバー用の公開鍵を、各アカウントに `restrict,pty` つきで登録します(`/etc/ssh/icslab_keys/<アカウント>`。`~/.ssh` は使いません)。ほかのユーザーのファイルと FLAG は、読めません。

### 隔離と制限

- **SSH**(`/etc/ssh/sshd_config.d/00-icslab.conf`): `icslab` グループに対して、鍵認証のみ、ポート転送・X11転送・トンネル・エージェント転送を無効、`MaxSessions 1`。**ログインできるのは `icslab` グループだけ**になります(管理用の作業は VMware の画面から行います。SSH も使うときは `--admin-group <グループ>` を付けます)。
- **通信の制限**(nftables `table inet icslab`): 演習用ユーザー(UID で指定)が始める通信は、**ループバック(127.0.0.1)宛て以外をすべて破棄**します。ホストPC・ほかの機器・外部へは通信できません。ループバックでも、SSH(22)と自分の Web ページのポート以外は拒否します。`icslab-nft.service` で起動のたびに読み込み、**読み込めないときは SSH を受け付けません**(`ssh.service` が `Requires`)。成立済みの通信(ホストPC からの SSH への応答)は通します。
- **資源**: ログインの同時数 1(`pam_limits`)、プロセス数 96・メモリ 512MB・ファイルサイズ 20MB・仮想メモリ 1GB・コアなし(`limits.d` と、`user-<uid>.slice` の `MemoryMax` / `TasksMax`)。
- **掃除**: `icslab-reap.timer` が2分ごとに、ログインしていないユーザーの残ったプロセスと、`/tmp` `/var/tmp` `/dev/shm` のファイルを片付けます。
- **できない部分(未対応)**: ディスクの容量の上限(ホームは書き込めず、`/tmp` と `/var/tmp` はクォータを設けていません。ファイルサイズの上限と定期的な掃除で抑えます)。`/tmp` の使いすぎが気になるときは、`/tmp` を別のパーティション(`tmpfs` の `size=`)にしてください。Unix ドメインソケット(nftables では制限できません)は、Kali の標準の設定のままです。

### スクリプト(Kali で、管理者として)

```sh
# 配置する(何度実行しても同じ結果)
sudo bash ~/lab-files/setup-lab.sh --users ~/generated/users.list --flags ~/generated --pubkey ~/icslab_relay_ed25519.pub
# 指定したユーザーだけを、初期状態に戻す(ほかのユーザーには影響しない)
sudo bash ~/lab-files/reset-lab.sh --user user01
# 全員を初期状態に戻す
sudo bash ~/lab-files/reset-lab.sh
# 取り除く(アカウント・ファイル・通信の制限・SSH の設定・上限)
sudo bash ~/lab-files/remove-lab.sh
```

- `--users` は、`user01,user02` のカンマ区切りか、1行に1つ書いたファイル(`generated/users.list`)。
- `--users` を付けない `setup-lab.sh` は、これまでのローカル専用(`trainee` 1人)の配置です(`docs/live-terminal.md`)。両方は同時に使えません(複数ユーザーに切り替えるときは、先に `remove-lab.sh`)。
- Kali に `nftables`(`nft`)・`python3`・`curl`(確認用)が必要です。`sudo apt install nftables` など。

## 7. 運用の手順

### 初回の準備

1. **ホストPC**: 中継サーバーの依存を入れる(`npm run relay:install`)。中継サーバー用の鍵を作る(パスフレーズなしの ed25519。リポジトリの外に置く):
   ```sh
   ssh-keygen -t ed25519 -N "" -f C:\Users\<ユーザー名>\.ssh\icslab_relay_ed25519
   ```
2. **ホストPC**: 秘密の値を作り、`.env.local` に書く(§3)。`LAB_USERS` のハッシュは `npm run user:hash`。
3. **ホストPC**: `npm run lab:flags` で配置物を作り、`lab-files/`・`lab-files/generated/`・公開鍵(`.pub`)を Kali へコピーする(`scp -r`)。
4. **Kali**: `setup-lab.sh --users … --flags … --pubkey …`(§6)。最後に、アカウント・権限・Web の出し分け・通信の制限・SSH の設定を確認して表示します。
5. **Vercel**: 環境変数を設定して再デプロイする(`LAB_USERS`・`LAB_SESSION_SECRET`・`LAB_FLAG_SECRET`・`RELAY_TOKEN_SECRET`・`NEXT_PUBLIC_TERMINAL_MODE=live`・`NEXT_PUBLIC_RELAY_URL`)。`NEXT_PUBLIC_` の値はビルド時に埋め込まれるため、変えたら再デプロイが必要です。

### 起動の順番

1. **Kali** を起動する(VM)。通信の制限(`icslab-nft.service`)と Web ページ(`icslab-web@<id>`)は、自動で起動します。
2. **中継サーバー**(ホストPC): `.env.local` に `RELAY_AUTH_MODE=token` などを設定して `npm run relay`。起動すると、認証モード・許可ユーザー・Origin をログに出します。
3. **トンネル**(ホストPC): `127.0.0.1:3001` を、公開用のURLへ転送する(下記)。
4. **画面で確認**: 公開版の `…/labs/water-treatment/practice` を開き、ログイン → Red Team の「実機ターミナル」で「接続」→ `ONLINE` と `whoami`(`lab_<id>`)を確認する。

### 停止の順番

**演習の時間だけトンネルを起動し、終わったら止めます。**

1. トンネルを止める(公開用のURLが届かなくなる)。
2. 中継サーバーを止める(Ctrl+C。接続中のセッションも閉じる)。
3. 必要なら Kali を停止する(`sudo bash reset-lab.sh` で初期状態に戻してから)。

### トンネルの導入(一般的な手順)

トンネルの製品は指定しません(クラウドのトンネル、リバースプロキシ、VPN など、WebSocket(`wss://`)を `127.0.0.1:3001` へ転送できるもの)。製品ごとの細かい操作は、公式のドキュメントを参照してください。

1. トンネルのソフトを導入し、`127.0.0.1:3001` を転送先に設定する。**WebSocket に対応していること**を確認する。
2. トンネルを起動すると、公開用のURL(例: `https://xxxx.example.com`)が決まる。`wss://xxxx.example.com` が、中継サーバーの公開用のURLになる。
3. **`NEXT_PUBLIC_RELAY_URL`** に `wss://xxxx.example.com` を設定して、Vercel を再デプロイする。
4. **`RELAY_ALLOWED_ORIGIN`** に、本番の Vercel のURL(例: `https://aqua.vercel.app`)と `http://localhost:3000` を設定して、中継サーバーを再起動する。
   プレビュー用のURL(`*.vercel.app` の各デプロイ)は、既定では許可しません。
5. トンネルの公開用のURLが起動のたびに変わる製品では、そのたびに 3. 4. が必要です。固定のURLが使える設定を勧めます。

> トンネル経由では、中継サーバーから見た接続元が、すべてトンネルのソフト(`127.0.0.1`)に見えます。認証の失敗に対する待ち時間は、**失敗の応答だけ**を遅らせ、正しいトークンは遅らせず、ブロックもしません(1人の失敗でほかの利用者が止まらないようにするため)。

### ユーザーの追加・削除・パスワードの変更

追加・削除・変更は、**環境変数 → `lab:flags` → 配置** の順に行います。

1. **ユーザーの追加**
   1. `npm run user:hash -- --id user03 --name "表示名"` で、1人分の JSON を作る。
   2. Vercel の `LAB_USERS` に追加し、ホストPC の `RELAY_ALLOWED_USERS` にも `user03` を追加する。
   3. `npm run lab:flags`(`LAB_USERS` を `.env.local` にも反映するか、`--users user01,user02,user03` を指定)。
   4. 出力(`lab-files/generated`)を Kali へ運び、`setup-lab.sh --users … --flags … --pubkey …` を再実行する(既存のユーザーのファイルも置き直されます。接続中のユーザーがいない時間に)。
   5. Vercel を再デプロイし、中継サーバーを再起動する。
2. **ユーザーの削除**: 上の 1. の逆で、`LAB_USERS`・`RELAY_ALLOWED_USERS` から外し、`lab:flags` を作り直して `setup-lab.sh` を再実行する。一覧から外れたユーザーのアカウント・ホーム・ページ・鍵は、`setup-lab.sh` が取り除きます。
3. **パスワードの変更**: `npm run user:hash` で新しいハッシュを作り、`LAB_USERS` を更新して再デプロイする(Kali の再配置は不要)。**既存のセッション(Cookie)は、最長8時間有効なまま残ります。** すぐ無効にするときは、`LAB_SESSION_SECRET` を入れ替えて再デプロイします(全員がログインし直しになります)。
4. **FLAG の作り直し**: `LAB_FLAG_SECRET` を入れ替えて(Vercel とホストPC の両方)、`npm run lab:flags` → Kali へ運んで `setup-lab.sh` を再実行 → Vercel を再デプロイ。古い FLAG は、不正解になります。提出済みの記録(レシート)は `LAB_SESSION_SECRET` で署名しているため、`LAB_FLAG_SECRET` だけを変えても、完了済みの記録は残ります。
5. **ユーザーごとのリセット**: Kali で `sudo bash reset-lab.sh --user user01`(そのユーザーのプロセスを終了し、ファイルを初期状態に戻す。ほかのユーザーには影響しません)。画面の進捗は、画面の「進捗をリセット」で消します(ブラウザごと)。

### 秘密の値や鍵が漏れた疑いがあるとき

まず、トンネルを止めて、中継サーバーを止めます。

| 漏れたもの | 入れ替えの手順 |
|---|---|
| `LAB_SESSION_SECRET` | 新しい乱数に変えて、Vercel を再デプロイ(全員のログイン・提出済みの記録が無効になる。進捗は再提出) |
| `RELAY_TOKEN_SECRET` | Vercel とホストPC の両方を新しい乱数に変えて、再デプロイと中継サーバーの再起動 |
| `LAB_FLAG_SECRET` | 上の「FLAG の作り直し」。FLAG が見られた可能性がある間は、演習を再開しない |
| ユーザーのパスワード | そのユーザーのハッシュを作り直して `LAB_USERS` を更新・再デプロイ。念のため `LAB_SESSION_SECRET` も変える |
| 中継サーバーの秘密鍵 | 新しい鍵を作り、`setup-lab.sh --pubkey <新しい公開鍵>` を再実行して Kali の登録を入れ替え、`LAB_SSH_KEY_PATH` を新しい鍵に変えて中継サーバーを再起動。古い鍵は削除する |
| ホストPC の `.env.local` | 上の全部を入れ替える |
| `lab-files/generated`(FLAG の配置物) | `LAB_FLAG_SECRET` を入れ替えて、FLAG を作り直す |

Git の履歴に秘密の値や鍵を入れてしまったときは、値を入れ替えたうえで、履歴からも取り除いてください(`.gitignore` で `.env*`・`lab-files/generated/`・鍵を除外しています)。

## 8. 画面の動き(実機モード)

- 未ログイン: Red Team にログイン画面を表示します(「ログインせずに、模擬ターミナルの演習を続ける」も選べます)。
- ログイン済み: ユーザー名・接続の状態(`OFFLINE` / `CONNECTING` / `ONLINE`)・接続/切断・FLAG の提出欄・調査レポートを表示します。**模擬ターミナルで FLAG を取り直す案内(コマンドの一覧と「模擬ターミナルに入力」)は出しません。**
- `NEXT_PUBLIC_RELAY_URL` が未設定(公開版): 実機のタブに「実機モードは準備中です」と表示し、模擬ターミナルを案内します。
- 中継サーバーに届かないとき(ホストPC・トンネル・Kali が止まっているとき): 「実機の環境が、いまは稼働していません」と表示し、「模擬ターミナルで続ける」を出します。
- `LAB_USERS` などが未設定または不正なとき(`/api/lab/me` の `configured` が `false`): これまでのローカル専用の実機ターミナルの表示になります。
- Blue Team は実機に接続しません。**実機モードの Red Team の進捗は、Blue Team の解放条件(模擬の5FLAGと調査レポート)には反映されません**(Blue Team と採点は、これまでどおり模擬の演習です)。

## 9. 実機での確認項目

Kali の `setup-lab.sh` の最後に、次を自動で確認します(失敗するとエラーで止まります): アカウントのホームとファイルの権限、本人が読めて書き換えられないこと、`evidence` が一覧できないこと、sudo が使えないこと、Web ページの出し分け(`curl` で自分用の内容が返ること)、ほかのユーザーのファイルと Web ポートに届かないこと、ループバック以外へ通信できないこと、nftables が読み込まれて起動時に有効なこと、SSH の設定(`sshd -T`)。

加えて、次は人が確かめてください(VM 上でしか確かめられません)。

1. 別のユーザーの FLAG を提出すると不正解になる(自分の FLAG なら正解)。
2. `lab_user01` で `ssh -L 9999:127.0.0.1:22 …`(ポート転送)が拒否される。`sudo -n true` が失敗する。
3. `lab_user01` から `ping`(ホストPC)・`curl https://example.com`・`ssh` でホストPC へ、いずれも届かない。
4. 再起動後も、`sudo nft list table inet icslab` にルールがあり、`lab_user01` の通信の制限が効いている。
5. 2つのブラウザで同じユーザーに接続すると、古い接続が閉じる。同時接続が `RELAY_MAX_SESSIONS` を超えると拒否される。無操作10分・最長60分で切断される。
6. 中継サーバー・トンネル・Kali を1つずつ止めて、画面に理由と模擬モードの案内が出る。
7. `sudo bash setup-lab.sh …` を2回実行して結果が同じ。`reset-lab.sh --user user01` で、そのユーザーだけが初期状態に戻る。`remove-lab.sh` で、アカウント・ファイル・通信の制限・SSH の設定がなくなる(`getent passwd | grep lab_`・`nft list ruleset`・`ls /etc/ssh/sshd_config.d`)。

## 10. うまくいかないとき

| 症状 | 確認すること |
|---|---|
| 「実機モードは準備中です」 | `NEXT_PUBLIC_RELAY_URL` を設定して再デプロイしたか(ビルド時に埋め込まれる) |
| ログイン画面が出ない・ログインが「準備中」 | Vercel のログに `[lab-auth] 実機モードのログインを無効にしました` と理由が出ていないか(`LAB_USERS` の形式・秘密の値の長さ・3つの秘密の値が別の値か) |
| 「接続の確認に失敗しました」 | ログアウト→ログインし直す。`RELAY_TOKEN_SECRET` が Vercel とホストPC で同じか。`RELAY_ALLOWED_USERS` にユーザー id があるか。ホストPC と Vercel の時計が大きくずれていないか(トークンは60秒)。中継サーバーのログの `auth_rejected` の `reason`(`signature` / `expired` / `user_not_allowed` / `token_reused`)を見る |
| 「実機の環境が、いまは稼働していません」 | 中継サーバーとトンネルが動いているか。`RELAY_ALLOWED_ORIGIN` に画面のURLがあるか(Origin が違うと 403。ログに `"reason":"origin"`)。Kali が起動しているか |
| `ONLINE` にならず「鍵認証に失敗しました」 | `setup-lab.sh --pubkey` に渡した公開鍵が、`LAB_SSH_KEY_PATH` の秘密鍵と対か。`ls -l /etc/ssh/icslab_keys/` |
| SSH はつながるが、すぐ切れる | `maxlogins 1`:同じユーザーの古いセッションが残っていないか(`who`)。`sudo bash reset-lab.sh --user <id>` |
| `curl http://aqua.lab.test:8080/…` が失敗する | `systemctl status icslab-web@<id>`、`sudo nft list table ip icslab_nat`、`grep -A1 'BEGIN icslab' /etc/hosts` |
| 管理者の SSH が拒否される | `AllowGroups icslab` のため。VMware の画面から操作するか、`setup-lab.sh --admin-group <グループ>` で再実行する |

## 11. テスト

```sh
npm test             # ログイン・トークン・FLAG の計算と照合・ユーザー定義の検査・FLAG の配置物・中継サーバーの設定と認証の検査・Kali スクリプトの静的な検査
npm run relay:test   # 中継サーバーの結合テスト(WebSocket・認証・1ユーザー 1接続・上限)。npm run relay:install のあと
```

## 12. ファイル

| パス | 内容 |
|---|---|
| `src/lib/lab-core/` | FLAG の計算と、ユーザー定義・パスワードのハッシュ(画面の API と `scripts/` が共用。Node.js 標準の `crypto` だけ) |
| `src/lib/lab-auth/` | 設定の検査・署名つきトークン・Cookie・簡易な回数制限(サーバーのみ) |
| `src/lib/live-flags/` | ステージの順序と根拠の確認・正解の記録(レシート)・実機モードの進捗(ブラウザの保存) |
| `src/app/api/lab/{login,logout,me,relay-token,flag}/` | 実機モードの API |
| `src/components/{lab-login,live-red}.tsx` | ログイン画面と、実機モードの Red Team |
| `tools/terminal-relay/` | 中継サーバー(`RELAY_AUTH_MODE` で `none` / `token` を切り替え) |
| `scripts/user-hash.mjs` / `scripts/lab-flags.mjs` | `npm run user:hash` / `npm run lab:flags` |
| `lab-files/multiuser.sh` ほか | Kali の配置(アカウント・ファイル・SSH・nftables・上限・掃除) |
