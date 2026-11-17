#!/usr/bin/env bash
# ICS LAB 演習用ファイルを初期状態に戻す(setup-lab.sh で配置したあとに使う)。
#   sudo bash reset-lab.sh              ローカル専用: 演習用ファイルを戻す / 複数ユーザー: 全員を戻す
#   sudo bash reset-lab.sh --user <id>  複数ユーザー: 指定したユーザーの演習用ファイルだけを戻す(ほかのユーザーには影響しない)
# 元のファイルは setup-lab.sh が /opt/icslab/source(root だけが読める)に写したものを使う。
set -euo pipefail
LAB_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=lib.sh
source "$LAB_DIR/lib.sh"
# shellcheck source=multiuser.sh
source "$LAB_DIR/multiuser.sh"

ONLY_USER=""
while [[ $# -gt 0 ]]; do
  case $1 in
    --user) [[ $# -ge 2 ]] || die "--user には値が必要です。"; ONLY_USER=$2; shift ;;
    -h | --help) sed -n '2,5p' "$0"; exit 0 ;;
    *) die "知らないオプションです: $1" ;;
  esac
  shift
done

require_root
require_tools install getent runuser sha256sum stat find sed grep awk
[[ -f $MARKER && -f $SOURCE_DIR/manifest.tsv ]] || die "配置されていません。先に sudo bash setup-lab.sh を実行してください。"
WITH_WEB=$(marker_value web 1)
CREATED_USER=$(marker_value created_user no)
MULTI=$(marker_value multi 0)
ADMIN_GROUP=$(marker_value admin_group "")

if [[ $MULTI == 0 ]]; then
  [[ -z $ONLY_USER ]] || die "--user は、複数ユーザーの配置(setup-lab.sh --users ...)でだけ使えます。"
  manifest_rows "$SOURCE_DIR/manifest.tsv" 1 >/dev/null
  ensure_system_user
  apply_manifest "$SOURCE_DIR"
  prune_unlisted "$SOURCE_DIR"
  hosts_install
  if [[ $WITH_WEB == 1 ]]; then web_install "$SOURCE_DIR"; fi
  write_marker
  verify "$SOURCE_DIR"
  say "初期状態に戻しました。"
  exit 0
fi

# ---- 複数ユーザー -----------------------------------------------------------
require_tools pkill ss
[[ -d $GEN_SOURCE && -f $GEN_SOURCE/evidence.env ]] || die "FLAG の元ファイル($GEN_SOURCE)がありません。setup-lab.sh を実行し直してください。"
read_evidence_env "$GEN_SOURCE/evidence.env"
USER_IDS=()
while IFS= read -r id; do USER_IDS+=("$id"); done < <(state_ids)
[[ ${#USER_IDS[@]} -gt 0 ]] || die "配置されているユーザーがありません。"
declare -A USER_PORT=()
for id in "${USER_IDS[@]}"; do USER_PORT[$id]=$(state_port "$id"); done
WITH_WEB=0

if [[ -n $ONLY_USER ]]; then
  [[ $ONLY_USER =~ $USER_ID_RE ]] || die "ユーザーID の形式が正しくありません: $ONLY_USER"
  found=0
  for id in "${USER_IDS[@]}"; do [[ $id == "$ONLY_USER" ]] && found=1; done
  [[ $found == 1 ]] || die "$ONLY_USER は配置されていません(配置されているユーザー: ${USER_IDS[*]})。"
  user=$(lab_account "$ONLY_USER")
  # そのユーザーのプロセスを終わらせ、一時領域を片付けてから、ファイルを置き直す(ほかのユーザーには触らない)
  kill_user_processes "$user"
  clean_user_tmp "$user"
  install_user_files "$ONLY_USER"
  install_user_web "$ONLY_USER" "${USER_PORT[$ONLY_USER]}"
  systemctl restart "icslab-web@$ONLY_USER.service" || warn "$ONLY_USER の Web ページを再起動できませんでした。"
  say "$user の演習用ファイルを初期状態に戻しました(ほかのユーザーには影響しません)。"
  exit 0
fi

for id in "${USER_IDS[@]}"; do
  user=$(lab_account "$id")
  kill_user_processes "$user"
  clean_user_tmp "$user"
done
ensure_system_user
apply_manifest "$SOURCE_DIR"
prune_unlisted "$SOURCE_DIR"
rm -rf -- /home/aquareader
hosts_install
for id in "${USER_IDS[@]}"; do
  install_user_files "$id"
  install_user_web "$id" "${USER_PORT[$id]}"
  systemctl restart "icslab-web@$id.service" || warn "$id の Web ページを再起動できませんでした。"
done
write_marker
LAB_USER=$(lab_account "${USER_IDS[0]}")
verify "$SOURCE_DIR"
verify_multi
say "初期状態に戻しました(${#USER_IDS[@]} 人)。"
