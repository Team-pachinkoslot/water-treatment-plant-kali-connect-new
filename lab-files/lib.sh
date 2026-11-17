# shellcheck shell=bash
# ICS LAB 演習用ファイルの配置スクリプトの共通部分(setup-lab.sh / reset-lab.sh / remove-lab.sh から読み込む)。
# 置き場所は、下の決まったパスだけ。演習用のファイルは trainee が読めて、書き換えられないようにする。
set -euo pipefail

readonly INSTALL_ROOT=/opt/icslab
readonly SOURCE_DIR=/opt/icslab/source
readonly MARKER=/opt/icslab/.icslab-managed
readonly WEB_ROOT=/opt/icslab/www
readonly UNIT_NAME=icslab-web.service
readonly UNIT_PATH=/etc/systemd/system/icslab-web.service
readonly HOSTS_FILE=/etc/hosts
readonly HOSTS_BEGIN="# BEGIN icslab"
readonly HOSTS_END="# END icslab"
readonly LAB_HOST=aqua.lab.test
readonly SYSTEM_USER=aquareader
# 配置してよい場所(台帳のパスはこの下だけを許す)
readonly ALLOWED_ROOTS=(/home/aquareader /srv/aqua-lab /opt/icslab/www)
# 演習用のユーザー(読めるが書き換えられないことを確認する)
LAB_USER=${LAB_USER:-trainee}

say() { printf '[icslab] %s\n' "$*"; }
warn() { printf '[icslab] 注意: %s\n' "$*" >&2; }
die() { printf '[icslab] エラー: %s\n' "$*" >&2; exit 1; }

require_root() {
  [[ ${EUID:-$(id -u)} -eq 0 ]] || die "管理者として実行してください(例: sudo bash $0)。"
}

require_tools() {
  local tool
  for tool in "$@"; do command -v "$tool" >/dev/null 2>&1 || die "$tool が見つかりません。"; done
}

# Windows で編集・コピーして改行コードが CRLF になっていないか
require_lf() {
  local file
  for file in "$@"; do
    if grep -q $'\r' "$file"; then die "$file の改行コードが CRLF です。sed -i 's/\\r\$//' で LF に直してから実行してください。"; fi
  done
}

is_allowed_path() {
  local path=$1 root
  [[ $path == /* && $path != *..* && $path != *//* ]] || return 1
  for root in "${ALLOWED_ROOTS[@]}"; do
    [[ $path == "$root" || $path == "$root"/* ]] && return 0
  done
  return 1
}

# 台帳(manifest.tsv)を読み、検査して1行ずつ出す: 種類 パス 権限 所有者 グループ 元ファイル 区分
# 引数: 台帳のパス、web を含めるか(1/0)
manifest_rows() {
  local manifest=$1 with_web=$2 kind path mode owner group src section
  while IFS=$'\t' read -r kind path mode owner group src section; do
    [[ -z $kind || $kind == \#* ]] && continue
    [[ $kind == dir || $kind == file ]] || die "台帳の種類が正しくありません: $kind"
    is_allowed_path "$path" || die "台帳に、配置してよい場所の外のパスがあります: $path"
    [[ $mode =~ ^0[0-7]{3}$ ]] || die "台帳の権限が正しくありません: $path $mode"
    [[ $owner == root || $owner == "$SYSTEM_USER" ]] || die "台帳の所有者が正しくありません: $path $owner"
    [[ $group == root || $group == "$SYSTEM_USER" ]] || die "台帳のグループが正しくありません: $path $group"
    [[ $section == files || $section == web ]] || die "台帳の区分が正しくありません: $path $section"
    if [[ $kind == file ]]; then [[ $src == files/* && $src != *..* ]] || die "台帳の元ファイルが正しくありません: $src"; fi
    [[ $section == web && $with_web != 1 ]] && continue
    # 複数ユーザーのとき(MULTI=1): 共有の /home/aquareader は置かない(S04 のファイルは、ユーザーごとのホームに置く)
    [[ ${MULTI:-0} == 1 && ( $path == /home/aquareader || $path == /home/aquareader/* ) ]] && continue
    printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\n' "$kind" "$path" "$mode" "$owner" "$group" "$src" "$section"
  done <"$manifest"
}

# ログインできないシステムユーザー aquareader(ファイルの所有者として使うだけ)
ensure_system_user() {
  local entry shell
  if entry=$(getent passwd "$SYSTEM_USER"); then
    shell=${entry##*:}
    case $shell in
      */nologin | */false) ;;
      *) die "$SYSTEM_USER というログインできるユーザーがすでにあります(シェル: $shell)。演習用の設定では使えないため、中止します。" ;;
    esac
    CREATED_USER=$(marker_value created_user no)
  else
    useradd --system --user-group --no-create-home --home-dir /home/"$SYSTEM_USER" --shell /usr/sbin/nologin "$SYSTEM_USER"
    CREATED_USER=yes
    say "ログインできないシステムユーザー $SYSTEM_USER を作りました。"
  fi
  passwd -l "$SYSTEM_USER" >/dev/null 2>&1 || true
}

marker_value() {
  local key=$1 fallback=$2 value
  if [[ -f $MARKER ]] && value=$(grep -m1 "^$key=" "$MARKER"); then printf '%s' "${value#*=}"; else printf '%s' "$fallback"; fi
}

write_marker() {
  install -d -m 0755 -o root -g root "$INSTALL_ROOT"
  # multi: 複数ユーザーの配置か(1/0)。admin_group: 併せて SSH を許した管理用のグループ(なければ空)
  printf 'created_user=%s\nweb=%s\nmulti=%s\nadmin_group=%s\n' "$CREATED_USER" "$WITH_WEB" "${MULTI:-0}" "${ADMIN_GROUP:-}" >"$MARKER"
  chmod 0644 "$MARKER"
}

# reset 用に、元のファイルを root だけが読める場所へ写す
install_source() {
  local from=$1
  [[ $from != "$SOURCE_DIR" ]] || return 0
  install -d -m 0755 -o root -g root "$INSTALL_ROOT"
  rm -rf -- "$SOURCE_DIR"
  install -d -m 0700 -o root -g root "$SOURCE_DIR"
  cp -R -- "$from/files" "$from/manifest.tsv" "$from/icslab-web.service" "$SOURCE_DIR/"
  chown -R root:root "$SOURCE_DIR"
  chmod -R go-rwx "$SOURCE_DIR"
}

# 台帳どおりに配置する(何度実行しても同じ結果)。引数: 元ファイルのフォルダ
apply_manifest() {
  local from=$1 kind path mode owner group src section
  while IFS=$'\t' read -r kind path mode owner group src section; do
    if [[ $kind == dir ]]; then
      mkdir -p -- "$path"
      chown -h "$owner:$group" "$path"
      chmod "$mode" "$path"
    else
      [[ -f $from/$src && ! -L $from/$src ]] || die "元ファイルがありません: $from/$src"
      rm -f -- "$path"
      install -m "$mode" -o "$owner" -g "$group" -- "$from/$src" "$path"
    fi
  done < <(manifest_rows "$from/manifest.tsv" "$WITH_WEB")
}

# 台帳にないファイル・リンク・空のフォルダを、配置してよい場所の中から取り除く
prune_unlisted() {
  local from=$1 root item
  declare -A listed=()
  while IFS=$'\t' read -r _ path _; do listed[$path]=1; done < <(manifest_rows "$from/manifest.tsv" "$WITH_WEB")
  for root in "${ALLOWED_ROOTS[@]}"; do
    [[ -d $root && ! -L $root ]] || continue
    while IFS= read -r -d '' item; do
      [[ -n ${listed[$item]:-} ]] && continue
      if [[ -d $item && ! -L $item ]]; then rmdir -- "$item" 2>/dev/null || true; else rm -f -- "$item"; fi
    done < <(find "$root" -mindepth 1 -depth -print0)
  done
}

# /etc/hosts は置き換えず(sed -i は使わず)、同じファイルへ書き戻す(所有者・権限・リンクを保つ)
hosts_remove() {
  local tmp
  tmp=$(mktemp)
  sed "/^$HOSTS_BEGIN\$/,/^$HOSTS_END\$/d" "$HOSTS_FILE" >"$tmp"
  cat "$tmp" >"$HOSTS_FILE"
  rm -f -- "$tmp"
}

# aqua.lab.test を Kali 自身(127.0.0.1)に向ける
hosts_install() {
  hosts_remove
  if grep -Eq "^[^#]*[[:space:]]$LAB_HOST([[:space:]]|\$)" "$HOSTS_FILE"; then die "$HOSTS_FILE に $LAB_HOST の行がほかにもあります。削除してから実行してください。"; fi
  printf '%s\n127.0.0.1\t%s\n%s\n' "$HOSTS_BEGIN" "$LAB_HOST" "$HOSTS_END" >>"$HOSTS_FILE"
}

has_systemd() { command -v systemctl >/dev/null 2>&1 && [[ -d /run/systemd/system ]]; }

web_install() {
  local from=$1
  require_tools python3
  has_systemd || die "systemd が見つかりません。--no-web でファイルだけを配置してください。"
  install -m 0644 -o root -g root -- "$from/icslab-web.service" "$UNIT_PATH"
  systemctl daemon-reload
  systemctl enable "$UNIT_NAME" >/dev/null 2>&1
  systemctl restart "$UNIT_NAME"
}

web_remove() {
  if has_systemd && [[ -f $UNIT_PATH ]]; then
    systemctl disable --now "$UNIT_NAME" >/dev/null 2>&1 || true
    rm -f -- "$UNIT_PATH"
    systemctl daemon-reload
  fi
  rm -rf -- "$WEB_ROOT"
}

# trainee が読めて、書き換えられないこと。内容が元ファイルと同じであること
verify() {
  local from=$1 kind path mode owner group src section failed=0 sum_a sum_b listen
  if ! id "$LAB_USER" >/dev/null 2>&1; then
    warn "演習用ユーザー $LAB_USER が見つからないため、読み書きの確認を省きます(LAB_USER=<名前> で指定できます)。"
  fi
  while IFS=$'\t' read -r kind path mode owner group src section; do
    if [[ $(stat -c '%a %U %G' -- "$path") != "${mode#0} $owner $group" ]]; then warn "権限・所有者が台帳と違います: $path"; failed=1; fi
    if [[ $kind == file ]]; then
      sum_a=$(sha256sum <"$path"); sum_b=$(sha256sum <"$from/$src")
      [[ $sum_a == "$sum_b" ]] || { warn "内容が元ファイルと違います: $path"; failed=1; }
    fi
    if id "$LAB_USER" >/dev/null 2>&1; then
      runuser -u "$LAB_USER" -- test -r "$path" || { warn "$LAB_USER が読めません: $path"; failed=1; }
      if runuser -u "$LAB_USER" -- test -w "$path"; then warn "$LAB_USER が書き換えられます: $path"; failed=1; fi
    fi
  done < <(manifest_rows "$from/manifest.tsv" "$WITH_WEB")
  if [[ $WITH_WEB == 1 ]]; then
    for _ in 1 2 3 4 5 6 7 8 9 10; do
      listen=$(ss -ltnH 'sport = :8080' 2>/dev/null | awk '{print $4}')
      [[ -n $listen ]] && break
      sleep 0.5
    done
    if [[ -z $listen ]]; then warn "8080 で待ち受けていません(systemctl status $UNIT_NAME で確認してください)。"; failed=1
    elif grep -qv '^127\.0\.0\.1:8080$' <<<"$listen"; then warn "8080 が 127.0.0.1 以外でも待ち受けています: $listen"; failed=1
    else say "Webページ: http://$LAB_HOST:8080/(127.0.0.1 だけで待ち受け)"; fi
  fi
  [[ $failed == 0 ]] || die "確認で問題が見つかりました。上の注意を確認してください。"
  say "確認しました: $LAB_USER は演習用のファイルを読めて、書き換えられません。"
}
