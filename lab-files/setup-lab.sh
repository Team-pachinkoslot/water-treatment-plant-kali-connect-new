#!/usr/bin/env bash
# ICS LAB 演習用ファイルを Kali に配置する。Kali で管理者として実行する:
#   sudo bash setup-lab.sh [--no-web]                                   ローカル専用(これまでの使い方。trainee 1人)
#   sudo bash setup-lab.sh --users <一覧> --flags <generated のフォルダ> --pubkey <中継サーバーの公開鍵> [--admin-group <グループ>]
#                                                                       複数ユーザーの実機モード(ユーザーごとに lab_<id> を作る)
#   --users        ユーザーの id(user01,user02 のカンマ区切り、または1行に1つ書いたファイル。generated/users.list)
#   --flags        ホストPCで npm run lab:flags が作った出力フォルダ(FLAG の値そのもの。秘密の値は含まれない)
#   --pubkey       中継サーバーの公開鍵(.pub)。各アカウントに登録する(パスワードでのログインはできない)
#   --admin-group  SSH でのログインも許す管理用のグループ(省略すると、管理用の作業は VMware の画面から行う)
# 何度実行しても同じ結果になる。配置するもの・権限は manifest.tsv のとおり。
set -euo pipefail
LAB_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=lib.sh
source "$LAB_DIR/lib.sh"
# shellcheck source=multiuser.sh
source "$LAB_DIR/multiuser.sh"

WITH_WEB=1
MULTI=0
USERS_SPEC=""
FLAGS_DIR=""
PUBKEY_FILE=""
ADMIN_GROUP=""
while [[ $# -gt 0 ]]; do
  case $1 in
    --no-web) WITH_WEB=0 ;;
    --users) [[ $# -ge 2 ]] || die "--users には値が必要です。"; USERS_SPEC=$2; MULTI=1; shift ;;
    --flags) [[ $# -ge 2 ]] || die "--flags には値が必要です。"; FLAGS_DIR=$2; shift ;;
    --pubkey) [[ $# -ge 2 ]] || die "--pubkey には値が必要です。"; PUBKEY_FILE=$2; shift ;;
    --admin-group) [[ $# -ge 2 ]] || die "--admin-group には値が必要です。"; ADMIN_GROUP=$2; shift ;;
    -h | --help) sed -n '2,12p' "$0"; exit 0 ;;
    *) die "知らないオプションです: $1" ;;
  esac
  shift
done

require_root
require_tools install useradd getent runuser sha256sum stat find sed grep awk

if [[ $MULTI == 0 ]]; then
  [[ -z $FLAGS_DIR && -z $PUBKEY_FILE && -z $ADMIN_GROUP ]] || die "--flags / --pubkey / --admin-group は、--users と一緒に指定します。"
  require_lf "$LAB_DIR/manifest.tsv" "$LAB_DIR/lib.sh" "$LAB_DIR/icslab-web.service"
  manifest_rows "$LAB_DIR/manifest.tsv" 1 >/dev/null

  ensure_system_user
  install_source "$LAB_DIR"
  apply_manifest "$SOURCE_DIR"
  prune_unlisted "$SOURCE_DIR"
  hosts_install
  if [[ $WITH_WEB == 1 ]]; then web_install "$SOURCE_DIR"; else web_remove; fi
  write_marker
  verify "$SOURCE_DIR"
  say "配置しました。初期状態に戻す: sudo bash reset-lab.sh / 取り除く: sudo bash remove-lab.sh"
  exit 0
fi

# ---- 複数ユーザー -----------------------------------------------------------
[[ $WITH_WEB == 1 ]] || die "複数ユーザーでは、Web ページ(S01〜S03)をユーザーごとに配信します。--no-web は使えません。"
[[ -n $FLAGS_DIR ]] || die "--flags <generated のフォルダ> を指定してください(ホストPCで npm run lab:flags を実行して作ります)。"
require_tools usermod groupadd userdel pkill nft systemctl ss python3 mktemp
[[ -f $MARKER ]] && [[ $(marker_value multi 0) == 0 ]] && die "ローカル専用(trainee 1人)の配置が残っています。sudo bash remove-lab.sh で取り除いてから、複数ユーザーの配置をしてください。"
require_lf "$LAB_DIR/manifest.tsv" "$LAB_DIR/lib.sh" "$LAB_DIR/multiuser.sh" "$LAB_DIR"/user-template/* "$LAB_DIR"/systemd/* "$LAB_DIR"/bin/*
read_user_list "$USERS_SPEC"
FLAGS_DIR=$(cd -- "$FLAGS_DIR" 2>/dev/null && pwd) || die "--flags のフォルダがありません。"
check_generated "$FLAGS_DIR"
read_evidence_env "$FLAGS_DIR/evidence.env"
[[ -z $PUBKEY_FILE ]] || PUBKEY_FILE=$(readlink -f -- "$PUBKEY_FILE")
manifest_rows "$LAB_DIR/manifest.tsv" 0 >/dev/null

WITH_WEB=0   # 共有の Web ページ(旧 icslab-web.service)は置かない。ユーザーごとのページを別に配信する
CREATED_USER=no
ensure_system_user
install_relay_key "$PUBKEY_FILE"
install_source "$LAB_DIR"
install_source_multi "$LAB_DIR" "$FLAGS_DIR"
ensure_groups_and_web_user
for id in "${USER_IDS[@]}"; do ensure_lab_user "$id"; done
# 一覧から外れたユーザーを取り除く
for old in $(state_ids); do
  keep=0
  for id in "${USER_IDS[@]}"; do [[ $id == "$old" ]] && keep=1; done
  [[ $keep == 1 ]] || remove_lab_user "$old"
done
assign_ports
apply_manifest "$SOURCE_DIR"
prune_unlisted "$SOURCE_DIR"
rm -rf -- /home/aquareader
hosts_install
web_remove
for id in "${USER_IDS[@]}"; do
  install_user_files "$id"
  install_user_key "$id"
  install_user_slice "$id"
  install_user_web "$id" "${USER_PORT[$id]}"
done
write_state
install_limits
install_sshd_config "$ADMIN_GROUP"
install_nft
install_services
write_marker
LAB_USER=$(lab_account "${USER_IDS[0]}")
verify "$SOURCE_DIR"
verify_multi
say "配置しました(${#USER_IDS[@]} 人)。ユーザー別に戻す: sudo bash reset-lab.sh --user <id> / 取り除く: sudo bash remove-lab.sh"
