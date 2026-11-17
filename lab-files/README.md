# lab-files(実機ターミナル用の演習ファイル)

Kali に置く、読むためのファイルと、配置・初期化・削除のスクリプトです。手順の全体は [docs/live-terminal.md](../docs/live-terminal.md) を参照してください。

- `files/` の中身は、模擬ターミナルの出力と同じです。FLAG だけは、セッションごとに発行される乱数のため置かず、案内文に置き換えています。FLAG は模擬ターミナルで取得します。
- 模擬ターミナルの教材を変えたら、`files/` の該当ファイルも直してください。`npm test`(`tests/lab-files.test.ts`)が、内容と権限の一致を確かめます。
- 配置先・権限・所有者は `manifest.tsv` のとおりです(模擬ターミナルの `ls -l` の表示に合わせています)。

複数ユーザー(ユーザーごとのアカウント `lab_<id>`・ユーザーごとの FLAG・通信の制限)の配置は、[docs/live-multiuser.md](../docs/live-multiuser.md) を参照してください(`setup-lab.sh --users … --flags … --pubkey …`、`reset-lab.sh --user <id>`)。`multiuser.sh`・`user-template/`・`systemd/`・`bin/` がその部品です。`generated/`(`npm run lab:flags` の出力。FLAG の値そのもの)は Git に入れません。

```sh
# Kali で、管理者として
sudo bash setup-lab.sh            # 配置する(何度実行しても同じ結果)。--no-web で Webページを置かない
sudo bash reset-lab.sh            # 初期状態に戻す
sudo bash remove-lab.sh           # 取り除く
```

演習用ユーザーの名前が `trainee` でないときは、`sudo LAB_USER=<名前> bash setup-lab.sh` とします(読めて書き換えられないことの確認に使います)。
