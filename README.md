# ICS Lab / PROJECT AQUA

七王子市の架空施設を舞台にしたブラウザ演習です。添付シナリオの5段階Red Team調査とBlue Teamの異常確認・隔離・模擬復旧を、**Linux・VM・外部DBを使わずVercel上で実行**できます。

`/labs/water-treatment`の「演習を開始」を押すと、新規演習を開始するか、このブラウザに保存された進捗を再開します。公開しているシナリオはLAB 01(浄水場)のみです。ID・slug・名称を維持し、市名は従来の指定に合わせて七王子市へ統一しています。所要時間はRed 30分 + Blue 20分 = 合計50分です。

## Vercelへの反映

通常のNext.jsアプリとしてこのリポジトリを再デプロイしてください。

- Install Command：`npm ci`
- Build Command：`npm run build`
- Node.js：24.xを推奨（22.13以降の22系も対応）。
- 外部DB、Linuxサーバー、SSH、ストレージサービスの設定は不要です。
- `LAB_RUNTIME_MODE`未指定で演習が有効になります。以前`disabled`を登録した場合は削除するか、`simulator`へ変更して再デプロイしてください。

ビルド前に`scripts/prepare-session-key.mjs`が秘密鍵を生成し、`.aqua/session-key.json`へ保存します。`.aqua/`はGit対象外です。Next.jsの`outputFileTracingIncludes`により鍵と固定教材をサーバーFunctionだけへ同梱します。秘密鍵・FLAG一覧・管理者回答はブラウザ用JSや公開HTMLへ含めません。

既定の鍵はデプロイごとに変わります。アップデート（再デプロイ）後も受講者の回答データを引き継ぐには、Vercelの環境変数`AQUA_SESSION_KEY`へ暗号学的乱数の64桁16進文字列（例: `openssl rand -hex 32`）を登録してください。`NEXT_PUBLIC_`は付けません。鍵を交換するときは旧鍵を`AQUA_SESSION_KEY_PREVIOUS`へ移せば、保存済み演習をそのまま再開できます。旧鍵を残さずに変更・削除すると、それまでの保存済み演習は再開できなくなります。仕様変更時のデータ移行は[docs/aqua-runtime.md](docs/aqua-runtime.md)を参照してください。

この作業環境にはVercel CLIの認証・対象プロジェクト設定がないため、今回の変更の公開反映は未実施です。

## ローカルで確認

Node.js 24を推奨します。

```sh
npm ci
npm run dev
```

[LAB 01](http://127.0.0.1:3000/labs/water-treatment)から「演習を開始」を押してください。特別な環境変数の設定なしで動きます。教材閲覧だけに制限する場合は`LAB_RUNTIME_MODE=disabled`で起動します。未知のモードも無効です。

```sh
npm run build
npm run start
```

## 実機ターミナル(任意・ローカル専用)

Red Team のターミナルを、ローカルの VMware 上の Kali Linux に接続して調べることもできます。`NEXT_PUBLIC_TERMINAL_MODE=live` のときだけ有効で、未設定(Vercel の公開版を含む)は今までどおり模擬ターミナルです。FLAG の取得と提出は、実機モードでも模擬ターミナルで行います。手順は [docs/live-terminal.md](docs/live-terminal.md) を参照してください。

```sh
npm run relay:install   # 初回だけ
npm run dev:live        # 画面(実機モード)と中継サーバーを起動
```

## Dockerで起動

Docker Desktop（Docker EngineとCompose）を用意し、リポジトリのルートで実行します。

```sh
docker compose up --build
```

ブラウザで [http://localhost:3000](http://localhost:3000) を開きます。停止は `Ctrl+C`、バックグラウンド起動後の停止は `docker compose down` です。演習は既定で有効です。

暗号鍵はイメージのビルド時に生成されるため、同じイメージの再起動では演習を再開できますが、イメージを再ビルドすると鍵が変わり、既存の演習を再開できなくなります。再ビルド後も継続する場合は、`.env` に `AQUA_SESSION_KEY` を設定してください（例: `openssl rand -hex 32` で生成した64桁の値）。鍵は公開せず、`NEXT_PUBLIC_` も付けないでください。

## 実装した演習

1. 24時間有効のセッションを開始。
2. 偵察 → Web調査 → 情報発見 → 内部調査 → 証拠回収の順に、模擬ターミナルでコマンドを入力し、出力から教材の内容を調査。
3. 各ステージのFLAGと必要な根拠を提出。Stage 05は模擬ログの送信元・最初の401のUTC時刻が正答した場合だけFLAGを取得。
4. 5FLAG後に調査レポートを提出。
5. Blue Team(塩素消毒設備)で、各STEPの資料を読み、16の判断をそれぞれ「判定する」で確かめる。STEP内の判断がすべて正解になったときだけ遷移ボタンが有効になり、次の状態へ進む: 異常確認(14:03〜14:05の3回連続) → 原因の切り分けと表示用入力の隔離 → 安全モード(MAN) → 3回連続の正常確認(14:11〜14:13)と現場手分析 → AUTOへ復旧。
   Red Team を終えていなくても、Blueタブの「Blueだけ練習する」(または `?practice=1`)で Blue だけを練習できます。練習の得点は別枠で、合計100点と完了判定には加算しません。保存先(localStorage・Cookie)も通常の演習と分けています。
6. 防御レポートを提出し、得点・履歴・レポートを確認。結果はJSONで保存可能。
7. 同じブラウザで再開、またはリセットして新規セッションへ移行。

HTML・Linuxファイル・アクセスログ・センサー値は教材です。入力は演習用の模擬コマンドとして解釈し、実シェル・実SSH・設備制御は実行しません。教材のイベント日時は2026-11-02の固定された架空イベント（UTC）。防御パートの残留塩素は、監視表示と独立モデル推定の差が0.20 mg/Lを超える状態が3連続した場合を異常とみなす、教材用に簡略化した仮の判定値です（実在の水道事業の運用基準ではありません）。

## ターミナル・コマンドヒント・図解

「教材を開く」は模擬ターミナルへ置き換えました。実行結果を読んでFLAGと証拠を探します。未解放のステージは操作できず、必要なコマンドによる観測を終えてからFLAGを提出します。教材を直接取得する従来の`materials` APIは`COMMAND_REQUIRED`で拒否します。

| Stage | 調査すること | 使うコマンドの例 |
| --- | --- | --- |
| 01 | 公開サービスとWebの入口 | `nmap -sT -p 22,8080 aqua.lab.test` → `curl http://aqua.lab.test:8080/training/discovery` |
| 02 | HTMLコメントと点検資料 | `curl http://aqua.lab.test:8080/` → 手掛かりのURLを`curl` |
| 03 | 公開メモの情報露出 | `curl http://aqua.lab.test:8080/public/maintenance-note.txt` |
| 04 | 一般ユーザーのファイル・権限 | `ssh aquareader@aqua.lab.test` → `pwd` → `cd casefiles` → `ls -l` → `cat README.txt` |
| 05 | ログの読み取り・絞り込み | `cat /srv/aqua-lab/readonly/logs/aqua-access.log` → `grep 401 /srv/aqua-lab/readonly/logs/aqua-access.log \| head -n 3` |

`help`、`whoami`、`exit`、`clear`も利用できます。↑↓で入力履歴、Enterで実行します。相対パス・`~`・引用符・`cat/grep`から`grep/head`へのパイプに対応します。これは必要な操作だけを再現する演習用インタープリターで、Linuxシェルそのものではありません。許可外ホスト、任意のOSファイル、シェル展開、コマンド連結、書き込み、権限昇格は実行しません。コマンド操作は1分60回までです。

ヒントは「考え方 → 書き方 → 実行例」の3段階です。**観測済み項目・現在の模擬接続先・入力エラー**に応じて、サーバーが次の手順を生成します。外部LLM APIやAPIキーは使いません。「入力欄に入れる」はコマンドを入力するだけで、実行にはEnterまたは実行ボタンを使います。

操作図解は、調査端末・仮想サービス・浄水場モデルのSVG CGと通信のアニメーションで構成しています。コマンドに応じて偵察、Web取得、公開メモの調査、模擬SSH、ファイル権限、ログ解析の説明を切り替えます。要素を選んで詳細を確認でき、「動きを止める」「図解を再生」に対応します。OSの動きを抑える設定も尊重します。Blue Teamは隔離による入力経路の遮断、安全モード、正常確認、模擬復旧を別の図解で表示します。

接続先・作業ディレクトリ・観測済み項目・実行数は暗号化状態に保存します。画面の端末出力と↑↓入力履歴はメモリ内だけで、ページ再読込やステージ切替時に消えます。監査履歴にはコマンドの種類・成否を記録し、入力したコマンド文字列や出力のFLAGを保存しません。

## 保存方式

進捗はサーバーがAES-256-GCMで暗号化・認証し、ブラウザのlocalStorageへ保存します。HttpOnly / SameSite=Strict Cookieが所有者と最新チェックポイントを保持し、HTTPSではSecureも付与します。FLAG検証・証拠検証・採点は毎回サーバーで行います。

各Functionは暗号化状態から**メモリ内SQLite**を復元し、処理結果を新しい暗号化状態として返します。実行時のSQLiteファイルへの書き込みや、特定Functionのメモリの継続利用はありません。ローカルSQLiteファイル版は内部アダプターの検証用として残していますが、Web APIは常にブラウザ保存方式を使います。

- 再読込・別Functionからの処理でも、同じCookieと保存データで継続できます。
- ブラウザデータ／Cookieの削除、別ブラウザ・別ドメインへの移動で進捗は引き継げません。
- 未提出の入力中テキストは保存しません。
- 改変された暗号化状態や、現在のCookieに対応しない古い状態は拒否します。失敗した提出も新しい状態として保存し、試行回数を保持します。
- 中央データストアはありません。講師による一括集計・複数端末同期・厳密な不正対策・過去のCookieと状態を丸ごとコピーした履歴の一括失効は対象外です。学習用の自己確認方式です。

FLAGとStage 05根拠回答は各セッションの課題ごとに1分10回、開始はブラウザのCookieごとに1分10回に制限します。Cookieを消去した利用者を追跡する全体レート制限ではありません。

## 採点

Red FLAG 40点、調査レポート項目の充足10点、Blue対応42点(16の判断ごとに配点。STEP 01 8点・02 12点・03 6点・04 10点・05 6点。誤答1回ごとに−1点・下限は配点の50%切り上げ、ヒントの「実行例」を見た判断は配点の50%が上限)、検知根拠と防御レポート項目の充足8点、合計100点です。調査レポート4項目・防御レポート5項目を各10〜4000文字で記入したかを評価します。文章の妥当性や証拠品質は講師の確認が必要です。

## 画面

| パス | 内容 |
| --- | --- |
| `/` | 概要(浄水場シナリオのカードと「演習を始める」) |
| `/labs` | `/labs/water-treatment`へ一時リダイレクト(307) |
| `/labs/power-substation`、`/labs/railway-operations` | 非公開。`/labs/water-treatment`へ一時リダイレクト(307) |
| `/labs/water-treatment` | 有効な「演習を開始」ボタン、ストーリー、安全ルール |
| `/labs/water-treatment/practice?start=1` | 新規開始または再開 |
| `/labs/water-treatment/red`、`/blue` | 固定教材のプレビュー。演習画面へのリンクを表示 |
| `/labs/water-treatment/results` | 保存済み演習の結果画面へ移動 |
| `/dashboard`、`/guide` | 既存の固定モック監視と学習ガイド |
| `GET /api/health` | VM未接続とブラウザ演習モードを分けて表示 |

API・実行契約は[docs/aqua-runtime.md](docs/aqua-runtime.md)を参照してください。

## 主な変更ファイル

- `src/components/aqua-terminal.tsx`、`attack-visualization.tsx`、`aqua-practice.tsx`：ターミナル、ヒント、CG図解、提出画面。
- `src/lib/scenarios/terminal.server.ts`、`terminal-lessons.ts`：模擬コマンドの解釈、教材・進捗に基づくヒント生成。
- `src/components/lab-detail.tsx`、`src/app/labs/[slug]/page.tsx`：開始ボタンと公開状態。
- `src/components/{aqua-practice,aqua-frame,lab-card}.tsx`、`src/lib/labs.ts`：自動開始・再開、ブラウザ保存、利用可能表示。
- `src/lib/scenarios/{http.server,cloud-state.server,simulator.server,runtime.server}.ts`：HTTPS対応、暗号化チェックポイント、メモリ内実行、既定有効化。
- `src/app/labs/water-treatment/{practice,red,blue,results}/page.tsx`：演習・教材・結果の導線。
- `scripts/prepare-session-key.mjs`、`next.config.ts`、`package.json`、`.env.example`、`.gitignore`：Vercelビルドと鍵のサーバー同梱。
- `tests/terminal.test.ts`、`tests/command-flows.ts`、`tests/cloud-session.test.ts`、既存テスト、`scripts/smoke-simulator.mjs`：模擬コマンド、ヒント、許可範囲と全演習フローの検証。

## 検証

以下は今回成功しました。

```sh
npm run lint
npm run typecheck
npm test                         # 84件成功
npm run build
npm run test:smoke -- http://127.0.0.1:3010
npm run test:smoke -- http://127.0.0.1:3012 --disabled
```

スモークテストは、既定有効／明示disabledの本番サーバーを別々のポートで起動して実施しています。模擬コマンド入力から5FLAG、2種類のレポート、順序・根拠検証、100点到達、進捗再開、リセットを確認しました。単体テストではHTTPSのVercelドメイン、Cookie、Origin、暗号化状態の改変・旧チェックポイント拒否、試行制限、リクエストサイズ制限も確認しています。

Functionのファイルトレースで秘密鍵と教材の同梱を確認しています。ネイティブChromeで演習の自動開始、模擬ターミナル・コマンドヒント・CG図解の画面表示を確認しました。ユーザーのブラウザ操作に切り替わったため、それ以上のクリック検証は行っていません。アニメーションの見た目・モバイル表示・一連の実画面操作は未検証です。Vercel上での公開デプロイ・実URLでの受入確認も未実施です。
# water-treatment-plant-kali-connect-new
