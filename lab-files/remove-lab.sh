#!/usr/bin/env bash
# ICS LAB 演習用に配置したものを取り除く。Kali で: sudo bash remove-lab.sh
# 取り除くもの: /home/aquareader、/srv/aqua-lab、/opt/icslab、/etc/hosts の icslab の行、icslab-web.service、
# setup-lab.sh が作ったシステムユーザー aquareader。
# 複数ユーザーの配置のときは、さらに: アカウント lab_<id> とそのホーム、グループ icslab、icslab-web ユーザー、
# ユーザーごとの Web ページ(icslab-web@<id>)、通信の制限(nftables)、SSH の設定(00-icslab.conf と登録した鍵)、
# 資源の上限、定期的な掃除。
set -euo pipefail
LAB_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=lib.sh
source "$LAB_DIR/lib.sh"
# shellcheck source=multiuser.sh
source "$LAB_DIR/multiuser.sh"

require_root
[[ -f $MARKER ]] || die "配置の記録($MARKER)がありません。setup-lab.sh で配置したものではないため、何もしません。"
CREATED_USER=$(marker_value created_user no)
MULTI=$(marker_value multi 0)

if [[ $MULTI == 1 ]]; then
  ids=()
  while IFS= read -r id; do ids+=("$id"); done < <(state_ids)
  # 先に通信の制限と SSH の設定を外す(アカウントの削除でプロセスを止めるときに、邪魔をされないように)
  remove_services
  for id in "${ids[@]}"; do remove_lab_user "$id"; done
  remove_nft
  remove_sshd_config
  rm -f -- "$LIMITS_FILE"
  rm -rf -- "$SYSTEMD_DIR"/user-*.slice.d/50-icslab.conf
  if getent passwd "$WEB_USER" >/dev/null; then userdel "$WEB_USER" >/dev/null 2>&1 || warn "$WEB_USER を削除できませんでした。"; fi
  if getent group "$WEB_USER" >/dev/null; then groupdel "$WEB_USER" >/dev/null 2>&1 || true; fi
  if getent group "$LAB_GROUP" >/dev/null; then groupdel "$LAB_GROUP" >/dev/null 2>&1 || warn "グループ $LAB_GROUP を削除できませんでした(メンバーが残っていないか確認してください)。"; fi
  say "複数ユーザーの配置(アカウント・通信の制限・SSH の設定)を取り除きました。"
fi

web_remove
hosts_remove
for path in /home/aquareader /srv/aqua-lab "$INSTALL_ROOT"; do
  case $path in
    /home/aquareader | /srv/aqua-lab | /opt/icslab) rm -rf -- "$path" ;;
    *) die "想定していないパスです: $path" ;;
  esac
done
if [[ $CREATED_USER == yes ]] && getent passwd "$SYSTEM_USER" >/dev/null; then
  userdel "$SYSTEM_USER"
  getent group "$SYSTEM_USER" >/dev/null && groupdel "$SYSTEM_USER" 2>/dev/null || true
  say "システムユーザー $SYSTEM_USER を削除しました。"
fi
say "取り除きました。"
