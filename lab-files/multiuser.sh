# shellcheck shell=bash
# ICS LAB 複数ユーザーの実機モード用の共通部分(lib.sh のあとに読み込む)。
# setup-lab.sh --users ... --flags ... / reset-lab.sh [--user <id>] / remove-lab.sh から使う。
#
# 作るもの:
#   - ユーザーごとの Kali のアカウント lab_<id>(グループ icslab、sudo なし、鍵認証だけ)
#   - ユーザーごとの演習用ファイルと FLAG(本人だけが読めて、書き換えられない)
#   - ユーザーごとの Web ページ(127.0.0.1 の別々のポート。8080 への接続を、接続元のユーザーごとに振り分ける)
#   - 通信の制限(演習用ユーザーが始める通信は、ループバック宛て以外をすべて破棄する)
#   - SSH の設定(icslab グループ: 鍵認証のみ、転送はすべて無効)と、資源の上限
# 侵入や権限の奪取を練習するための、意図的に弱くした設定は作らない。
set -euo pipefail

readonly LAB_GROUP=icslab
readonly USER_PREFIX=lab_
readonly WEB_USER=icslab-web
readonly USERS_ROOT=/opt/icslab/users
readonly USERS_STATE=/opt/icslab/users.tsv
readonly WEB_ENV_DIR=/opt/icslab/web
readonly BIN_DIR=/opt/icslab/bin
readonly GEN_SOURCE=/opt/icslab/source/generated
readonly RELAY_KEY=/opt/icslab/relay_key.pub
readonly KEYS_DIR=/etc/ssh/icslab_keys
readonly SSHD_MAIN=/etc/ssh/sshd_config
readonly SSHD_DROPIN_DIR=/etc/ssh/sshd_config.d
readonly SSHD_DROPIN=/etc/ssh/sshd_config.d/00-icslab.conf
readonly SSH_UNIT_DROPIN_DIR=/etc/systemd/system/ssh.service.d
readonly SSH_UNIT_DROPIN=/etc/systemd/system/ssh.service.d/icslab.conf
readonly LIMITS_FILE=/etc/security/limits.d/icslab.conf
readonly NFT_DIR=/etc/icslab
readonly NFT_FILE=/etc/icslab/icslab.nft
readonly NFT_UNIT=icslab-nft.service
readonly REAP_UNIT=icslab-reap.service
readonly REAP_TIMER=icslab-reap.timer
readonly WEB_TEMPLATE=icslab-web@.service
readonly SYSTEMD_DIR=/etc/systemd/system
readonly WEB_PORT_BASE=18081
readonly WEB_PORT_MAX=18999
readonly USER_ID_RE='^[a-z0-9]{3,16}$'
readonly PUBKEY_RE='^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(256|384|521)|sk-ssh-ed25519@openssh\.com) [A-Za-z0-9+/=]+( .*)?$'
# 資源の上限(ユーザーごと)
readonly LIMIT_NPROC=96
readonly LIMIT_MEMORY=512M
readonly LIMIT_FSIZE_KB=20480
readonly LIMIT_AS_KB=1048576

lab_account() { printf '%s%s' "$USER_PREFIX" "$1"; }

# ---- 入力の検査 ------------------------------------------------------------

# ユーザーの一覧を読む: カンマ区切り(user01,user02)か、1行に1つずつ書いたファイル(generated/users.list)
# 結果は USER_IDS(配列)に入れる
read_user_list() {
  local spec=$1 id
  local -a raw=()
  USER_IDS=()
  if [[ -f $spec ]]; then
    mapfile -t raw < <(sed 's/\r$//; s/#.*$//; s/[[:space:]]//g' "$spec" | grep -v '^$' || true)
  else
    IFS=',' read -r -a raw <<<"$spec"
  fi
  declare -A seen=()
  for id in "${raw[@]}"; do
    id=${id//[[:space:]]/}
    [[ -n $id ]] || continue
    [[ $id =~ $USER_ID_RE ]] || die "ユーザーID の形式が正しくありません(英小文字と数字の3〜16文字): $id"
    [[ -z ${seen[$id]:-} ]] || continue
    seen[$id]=1
    USER_IDS+=("$id")
  done
  [[ ${#USER_IDS[@]} -gt 0 ]] || die "ユーザーが1人も指定されていません。--users user01,user02 のように指定してください。"
  [[ ${#USER_IDS[@]} -le 100 ]] || die "ユーザーは 100 人までです。"
}

# FLAG の配置物(npm run lab:flags の出力)の検査。引数: フォルダ
readonly -a GEN_USER_FILES=(
  www/index.html
  www/training/index.html
  www/training/discovery
  www/training/inspection
  www/public/index.html
  www/public/maintenance-note.txt
  casefiles/README.txt
  evidence/flag.txt
)
check_generated() {
  local dir=$1 id file
  [[ -d $dir && ! -L $dir ]] || die "FLAG の配置物のフォルダがありません: $dir(ホストPCで npm run lab:flags を実行し、できた lab-files/generated を運んでください)"
  [[ -f $dir/evidence.env ]] || die "$dir/evidence.env がありません。npm run lab:flags で作り直してください。"
  for id in "${USER_IDS[@]}"; do
    for file in "${GEN_USER_FILES[@]}"; do
      [[ -f $dir/users/$id/$file && ! -L $dir/users/$id/$file ]] || die "FLAG の配置物に、$id の $file がありません。ユーザーの一覧を変えたら、npm run lab:flags で作り直してください。"
    done
  done
  # 秘密の値(LAB_FLAG_SECRET など)が紛れ込んでいないこと
  if grep -rIlE 'LAB_FLAG_SECRET|RELAY_TOKEN_SECRET|LAB_SESSION_SECRET|passwordHash|scrypt\$' "$dir" >/dev/null 2>&1; then
    die "FLAG の配置物に、秘密の値やパスワードのハッシュらしい文字列が含まれています。Kali には置けません。npm run lab:flags の出力だけを運んでください。"
  fi
}

# S05 の FLAG の置き場所を決める値(送信元IP・最初の401のUTC時刻)を読む。パスの一部に使うので、形式を厳しく確かめる
read_evidence_env() {
  local file=$1 line
  S05_SOURCE_IP=""; S05_FIRST_TIME=""
  while IFS= read -r line; do
    line=${line%$'\r'}
    case $line in
      S05_SOURCE_IP=*) S05_SOURCE_IP=${line#S05_SOURCE_IP=} ;;
      S05_FIRST_TIME=*) S05_FIRST_TIME=${line#S05_FIRST_TIME=} ;;
    esac
  done <"$file"
  [[ $S05_SOURCE_IP =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]] || die "evidence.env の S05_SOURCE_IP の形式が正しくありません。"
  [[ $S05_FIRST_TIME =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$ ]] || die "evidence.env の S05_FIRST_TIME の形式が正しくありません。"
}

# 中継サーバー用の公開鍵(1行)を確かめて、/opt/icslab/relay_key.pub に置く。引数: 公開鍵のファイル(省略時は、前回のものを使う)
install_relay_key() {
  local file=${1:-} line
  if [[ -n $file ]]; then
    [[ -f $file && ! -L $file ]] || die "公開鍵のファイルがありません: $file"
    line=$(grep -v '^[[:space:]]*#' "$file" | sed 's/\r$//' | grep -v '^[[:space:]]*$' | head -n 2)
    [[ $(printf '%s\n' "$line" | wc -l) -eq 1 ]] || die "公開鍵のファイルには、鍵を1行だけ書いてください: $file"
    if [[ $line == *PRIVATE* || ! $line =~ $PUBKEY_RE ]]; then die "公開鍵(.pub)ではないようです: $file(秘密鍵は Kali に置きません)"; fi
    install -d -m 0755 -o root -g root "$INSTALL_ROOT"
    printf '%s\n' "$line" >"$RELAY_KEY"
    chown root:root "$RELAY_KEY"; chmod 0644 "$RELAY_KEY"
  fi
  [[ -f $RELAY_KEY ]] || die "中継サーバーの公開鍵がありません。--pubkey <公開鍵のファイル> を指定してください(例: icslab_relay_ed25519.pub)。"
}

# reset 用に、配置物と部品を root だけが読める場所へ写す。引数: lab-files のフォルダ、FLAG の配置物のフォルダ
install_source_multi() {
  local from=$1 flags=$2
  install -d -m 0700 -o root -g root "$SOURCE_DIR"
  rm -rf -- "$GEN_SOURCE" "$SOURCE_DIR/user-template" "$SOURCE_DIR/systemd" "$SOURCE_DIR/bin"
  cp -R -- "$flags" "$GEN_SOURCE"
  cp -R -- "$from/user-template" "$from/systemd" "$from/bin" "$SOURCE_DIR/"
  chown -R root:root "$SOURCE_DIR"
  chmod -R go-rwx "$SOURCE_DIR"
}

# ---- 状態(ユーザーID とポートの対応) --------------------------------------

state_port() {
  local id=$1 sid sport
  [[ -f $USERS_STATE ]] || return 0
  while IFS=$'\t' read -r sid sport; do
    if [[ $sid == "$id" ]]; then printf '%s' "$sport"; return 0; fi
  done <"$USERS_STATE"
}
state_ids() {
  [[ -f $USERS_STATE ]] || return 0
  local sid sport
  while IFS=$'\t' read -r sid sport; do
    if [[ $sid =~ $USER_ID_RE ]]; then printf '%s\n' "$sid"; fi
  done <"$USERS_STATE"
}
# 既にあるユーザーのポートは変えず、新しいユーザーに空いているポートを割り当てる。結果は USER_PORT(連想配列)
assign_ports() {
  local id port next
  declare -gA USER_PORT=()
  declare -A taken=()
  for id in "${USER_IDS[@]}"; do
    port=$(state_port "$id")
    if [[ $port =~ ^[0-9]+$ && $port -ge $WEB_PORT_BASE && $port -le $WEB_PORT_MAX && -z ${taken[$port]:-} ]]; then
      USER_PORT[$id]=$port; taken[$port]=1
    fi
  done
  next=$WEB_PORT_BASE
  for id in "${USER_IDS[@]}"; do
    [[ -z ${USER_PORT[$id]:-} ]] || continue
    # 割り当て済みでなく、ほかのサービスも使っていないポートを探す
    while :; do
      [[ $next -le $WEB_PORT_MAX ]] || die "Web ページ用のポートが足りません。"
      if [[ -z ${taken[$next]:-} && -z $(ss -ltnH "sport = :$next" 2>/dev/null | head -n 1) ]]; then break; fi
      next=$((next + 1))
    done
    USER_PORT[$id]=$next; taken[$next]=1
  done
}
write_state() {
  local id tmp
  tmp=$(mktemp)
  for id in "${USER_IDS[@]}"; do printf '%s\t%s\n' "$id" "${USER_PORT[$id]}" >>"$tmp"; done
  install -m 0600 -o root -g root -- "$tmp" "$USERS_STATE"
  rm -f -- "$tmp"
}

# ---- アカウント ------------------------------------------------------------

ensure_groups_and_web_user() {
  getent group "$LAB_GROUP" >/dev/null || groupadd "$LAB_GROUP"
  if ! getent passwd "$WEB_USER" >/dev/null; then
    useradd --system --user-group --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin "$WEB_USER"
  fi
  usermod -p '*' "$WEB_USER"
}

# ユーザーごとのアカウント lab_<id>。パスワードでのログインはできない(パスワードの欄を「*」にする)。sudo のグループには入れない。
ensure_lab_user() {
  local id=$1 user entry shell groups g
  user=$(lab_account "$id")
  if entry=$(getent passwd "$user"); then
    getent group "$user" >/dev/null || groupadd "$user"
    shell=${entry##*:}
    [[ $shell == /bin/bash ]] || usermod --shell /bin/bash "$user"
    usermod --home "/home/$user" "$user" 2>/dev/null || true
  else
    useradd --user-group --no-create-home --home-dir "/home/$user" --shell /bin/bash --comment "ICS LAB $id" "$user"
  fi
  # 所属するグループは、本人のグループと icslab だけにする(sudo などに入っていたら外す)
  usermod --gid "$user" --groups "$LAB_GROUP" "$user"
  usermod -p '*' "$user"
  groups=$(id -nG "$user")
  for g in $groups; do
    case $g in
      "$user" | "$LAB_GROUP") ;;
      *) die "$user が、想定していないグループ($g)に入っています。" ;;
    esac
  done
}

kill_user_processes() {
  local user=$1
  id "$user" >/dev/null 2>&1 || return 0
  pkill -KILL -u "$user" >/dev/null 2>&1 || true
  # 終了を少し待つ(ファイルの入れ替えや、アカウントの削除の前)
  local i
  for i in 1 2 3 4 5 6 7 8 9 10; do
    pgrep -u "$user" >/dev/null 2>&1 || return 0
    sleep 0.2
  done
  return 0
}

clean_user_tmp() {
  local user=$1 dir
  id "$user" >/dev/null 2>&1 || return 0
  for dir in /tmp /var/tmp /dev/shm; do
    [[ -d $dir ]] || continue
    find "$dir" -xdev -mindepth 1 -user "$user" -delete 2>/dev/null || true
  done
}

# ---- ユーザーごとのファイル -------------------------------------------------

# 1人分の演習用ファイルと FLAG を、初期状態で置き直す。引数: ユーザーID
#   /home/lab_<id>            0750 root:lab_<id>  本人だけが読める。書き込めない
#     casefiles/README.txt    0444 aquareader     S04(模擬ターミナルの ls -l の表示と同じ権限・所有者)
#     evidence.txt            0444 root           S05 の FLAG の置き場所の決まり(答えは書かない)
#     evidence/<IP>/<時刻>.txt                    S05 の FLAG。途中のフォルダは一覧できない(--x)
#   /opt/icslab/users/<id>/www   0750 root:icslab-web  S01〜S03 のページ(Web サーバーだけが読める)
install_user_files() {
  local id=$1 user home src www tpl
  user=$(lab_account "$id")
  home=/home/$user
  src=$GEN_SOURCE/users/$id
  tpl=$SOURCE_DIR/user-template
  [[ -d $src ]] || die "$id の配置物が $GEN_SOURCE にありません。setup-lab.sh を --users と --flags を付けて実行し直してください。"
  [[ $home == /home/"$USER_PREFIX"* && $home != *..* ]] || die "想定していないホームです: $home"

  # ホーム(作り直す。本人は書き込めないので、残っているのは配置したものだけ)
  rm -rf -- "$home"
  install -d -m 0750 -o root -g "$user" "$home"
  install -m 0444 -o root -g root -- "$tpl/bashrc" "$home/.bashrc"
  install -m 0444 -o root -g root -- "$tpl/profile" "$home/.profile"
  install -m 0444 -o root -g root -- "$tpl/evidence.txt" "$home/evidence.txt"
  install -d -m 0555 -o "$SYSTEM_USER" -g "$SYSTEM_USER" "$home/casefiles"
  install -m 0444 -o "$SYSTEM_USER" -g "$SYSTEM_USER" -- "$src/casefiles/README.txt" "$home/casefiles/README.txt"
  # S05: ログから分かる送信元と時刻が、そのままパスになる。フォルダは一覧できない(実行だけ)ので、答えを知らないと読めない
  install -d -m 0111 -o root -g root "$home/evidence" "$home/evidence/$S05_SOURCE_IP"
  install -m 0444 -o root -g root -- "$src/evidence/flag.txt" "$home/evidence/$S05_SOURCE_IP/$S05_FIRST_TIME.txt"

  # Web ページ(本人も、ほかのユーザーも、ファイルとしては読めない。Web サーバー経由でだけ届く)
  www=$USERS_ROOT/$id
  [[ $www == "$USERS_ROOT"/* && $www != *..* ]] || die "想定していないパスです: $www"
  install -d -m 0750 -o root -g "$WEB_USER" "$USERS_ROOT"
  rm -rf -- "$www"
  install -d -m 0750 -o root -g "$WEB_USER" "$www" "$www/www" "$www/www/training" "$www/www/public"
  local file
  for file in index.html training/index.html training/discovery training/inspection public/index.html public/maintenance-note.txt; do
    install -m 0640 -o root -g "$WEB_USER" -- "$src/www/$file" "$www/www/$file"
  done
}

install_user_key() {
  local id=$1 user
  user=$(lab_account "$id")
  install -d -m 0755 -o root -g root "$KEYS_DIR"
  # 転送などを鍵の側でも禁止し、端末(PTY)だけを許す
  printf 'restrict,pty %s\n' "$(cat "$RELAY_KEY")" >"$KEYS_DIR/$user"
  chown root:root "$KEYS_DIR/$user"; chmod 0644 "$KEYS_DIR/$user"
}

# ユーザーごとのメモリ・プロセス数の上限(systemd の user-<uid>.slice)
install_user_slice() {
  local id=$1 user uid dir
  user=$(lab_account "$id")
  uid=$(id -u "$user")
  dir=$SYSTEMD_DIR/user-$uid.slice.d
  install -d -m 0755 -o root -g root "$dir"
  printf '# ICS LAB: %s の資源の上限(setup-lab.sh が作成)\n[Slice]\nMemoryMax=%s\nMemorySwapMax=0\nTasksMax=%s\nCPUQuota=100%%\n' "$user" "$LIMIT_MEMORY" "$LIMIT_NPROC" >"$dir/50-icslab.conf"
  chmod 0644 "$dir/50-icslab.conf"
}

install_user_web() {
  local id=$1 port=$2
  install -d -m 0755 -o root -g root "$WEB_ENV_DIR"
  printf 'PORT=%s\n' "$port" >"$WEB_ENV_DIR/$id.env"
  chmod 0644 "$WEB_ENV_DIR/$id.env"
}

# 一覧から外れたユーザーを取り除く(アカウント・ファイル・鍵・上限・Web)
remove_lab_user() {
  local id=$1 user uid
  [[ $id =~ $USER_ID_RE ]] || die "ユーザーID の形式が正しくありません: $id"
  user=$(lab_account "$id")
  if has_systemd; then systemctl disable --now "icslab-web@$id.service" >/dev/null 2>&1 || true; fi
  rm -f -- "$WEB_ENV_DIR/$id.env" "$KEYS_DIR/$user"
  rm -rf -- "${USERS_ROOT:?}/$id"
  if getent passwd "$user" >/dev/null; then
    uid=$(id -u "$user")
    kill_user_processes "$user"
    clean_user_tmp "$user"
    rm -rf -- "$SYSTEMD_DIR/user-$uid.slice.d/50-icslab.conf"
    rmdir -- "$SYSTEMD_DIR/user-$uid.slice.d" 2>/dev/null || true
    userdel "$user" >/dev/null 2>&1 || die "$user を削除できません(ログイン中のプロセスが残っていないか確認してください)。"
    getent group "$user" >/dev/null && groupdel "$user" 2>/dev/null || true
  fi
  case /home/$user in
    /home/"$USER_PREFIX"?*) rm -rf -- "/home/$user" ;;
    *) die "想定していないホームです: /home/$user" ;;
  esac
  say "ユーザー $user を取り除きました。"
}

# ---- 上限・SSH・通信の制限 --------------------------------------------------

install_limits() {
  cat >"$LIMITS_FILE" <<EOF
# ICS LAB: 演習用ユーザー(icslab グループ)の上限(setup-lab.sh が作成。remove-lab.sh が削除)
@$LAB_GROUP hard maxlogins 1
@$LAB_GROUP hard nproc $LIMIT_NPROC
@$LAB_GROUP soft nproc $LIMIT_NPROC
@$LAB_GROUP hard fsize $LIMIT_FSIZE_KB
@$LAB_GROUP hard as $LIMIT_AS_KB
@$LAB_GROUP hard nofile 1024
@$LAB_GROUP hard core 0
EOF
  chown root:root "$LIMITS_FILE"; chmod 0644 "$LIMITS_FILE"
}

# SSH: ログインできるのは icslab グループだけ。鍵認証のみ。転送はすべて無効。
# 引数: 併せて SSH を許す管理用のグループ(省略可。省略すると、管理用の作業は VMware の画面からだけになる)
install_sshd_config() {
  local admin_group=${1:-} allow=$LAB_GROUP sshd_bin check
  sshd_bin=$(command -v sshd || true)
  [[ -n $sshd_bin ]] || sshd_bin=/usr/sbin/sshd
  [[ -x $sshd_bin ]] || die "sshd が見つかりません。"
  [[ -d $SSHD_DROPIN_DIR ]] || die "$SSHD_DROPIN_DIR がありません。$SSHD_MAIN の先頭に「Include $SSHD_DROPIN_DIR/*.conf」があるか確認してください。"
  grep -Eiq "^[[:space:]]*Include[[:space:]]+($SSHD_DROPIN_DIR/|sshd_config\.d/)\*\.conf" "$SSHD_MAIN" || die "$SSHD_MAIN に「Include $SSHD_DROPIN_DIR/*.conf」がありません。追加してから実行してください。"
  if [[ -n $admin_group ]]; then
    [[ $admin_group =~ ^[a-z_][a-z0-9_-]{0,31}$ ]] || die "--admin-group の形式が正しくありません: $admin_group"
    getent group "$admin_group" >/dev/null || die "グループ $admin_group がありません。"
    allow="$LAB_GROUP $admin_group"
  fi
  cat >"$SSHD_DROPIN" <<EOF
# ICS LAB: 演習用ユーザーの SSH の設定(setup-lab.sh が作成。remove-lab.sh が削除)
# ログインできるのは、次のグループだけ。
AllowGroups $allow

Match Group $LAB_GROUP
    AuthenticationMethods publickey
    PubkeyAuthentication yes
    PasswordAuthentication no
    KbdInteractiveAuthentication no
    AuthorizedKeysFile $KEYS_DIR/%u
    AllowTcpForwarding no
    AllowStreamLocalForwarding no
    AllowAgentForwarding no
    X11Forwarding no
    PermitTunnel no
    GatewayPorts no
    PermitUserRC no
    PermitTTY yes
    MaxSessions 1
    ClientAliveInterval 60
    ClientAliveCountMax 3

# ここから下は、すべての接続に対する設定に戻す
Match all
EOF
  chown root:root "$SSHD_DROPIN"; chmod 0644 "$SSHD_DROPIN"
  if ! check=$("$sshd_bin" -t 2>&1); then
    warn "$check"
    rm -f -- "$SSHD_DROPIN"
    die "SSH の設定の検査(sshd -t)に失敗したため、$SSHD_DROPIN を取り除きました。SSH の設定は変更していません。"
  fi
  if has_systemd; then systemctl reload ssh >/dev/null 2>&1 || systemctl reload sshd >/dev/null 2>&1 || warn "sshd を再読み込みできませんでした(systemctl reload ssh を実行してください)。"; fi
  if [[ -z $admin_group ]]; then
    warn "SSH でログインできるのは $LAB_GROUP グループだけになりました。管理用の作業は VMware の画面から行ってください(SSH も使うときは --admin-group <グループ> を付けます)。"
  fi
}

remove_sshd_config() {
  rm -f -- "$SSHD_DROPIN"
  rm -rf -- "$KEYS_DIR"
  if has_systemd; then systemctl reload ssh >/dev/null 2>&1 || systemctl reload sshd >/dev/null 2>&1 || true; fi
}

# 通信の制限(nftables)。演習用ユーザーが始める通信は、ループバック宛て以外をすべて破棄する。
# ループバックで届くのは、SSH(22)と、自分用の Web ページのポートだけ。8080 への接続は、自分用のポートへ振り分ける。
# UID は数値で書く(起動の早い段階でも読めるように)。
write_nft_rules() {
  local id user uid port uids="" tmp
  for id in "${USER_IDS[@]}"; do
    uid=$(id -u "$(lab_account "$id")")
    uids+="${uids:+, }$uid"
  done
  tmp=$(mktemp)
  {
    printf '#!/usr/sbin/nft -f\n'
    printf '# ICS LAB: 演習用ユーザーの通信の制限(setup-lab.sh が作成。手で編集しない。remove-lab.sh が削除)\n'
    printf 'table inet icslab\ndelete table inet icslab\ntable ip icslab_nat\ndelete table ip icslab_nat\n\n'
    printf 'table inet icslab {\n  chain output {\n    type filter hook output priority filter; policy accept;\n'
    printf '    # 演習用ユーザー以外が始めた通信には関与しない\n'
    printf '    meta skuid != { %s } accept\n' "$uids"
    # SSH のセッションのプロセスは演習用ユーザーの権限で動くため、ホストPC からの SSH への応答のパケットも
    # 「演習用ユーザーの通信」に見える。すでに成立している通信は通す(新しい通信は、最初のパケットを下で止める)。
    printf '    ct state established,related accept\n'
    printf '    # ここから下は、演習用ユーザーが始めた(新しい)通信だけ\n'
    printf '    ip daddr 127.0.0.0/8 tcp dport 22 accept\n'
    for id in "${USER_IDS[@]}"; do
      uid=$(id -u "$(lab_account "$id")"); port=${USER_PORT[$id]}
      printf '    meta skuid %s ip daddr 127.0.0.0/8 tcp dport %s accept\n' "$uid" "$port"
    done
    printf '    # ループバックのほかのポート(ほかのユーザーの Web ページを含む)は拒否する\n'
    printf '    ip daddr 127.0.0.0/8 meta l4proto tcp reject with tcp reset\n'
    printf '    ip daddr 127.0.0.0/8 reject\n'
    printf '    # ループバック宛て以外は、すべて破棄する(ホストPC・ほかの機器・外部へは届かない)\n'
    printf '    counter drop\n  }\n}\n\n'
    printf 'table ip icslab_nat {\n  chain output {\n    type nat hook output priority -100; policy accept;\n'
    printf '    # http://aqua.lab.test:8080/ への接続を、接続してきたユーザー用のページへ振り分ける\n'
    for id in "${USER_IDS[@]}"; do
      uid=$(id -u "$(lab_account "$id")"); port=${USER_PORT[$id]}
      printf '    meta skuid %s ip daddr 127.0.0.1 tcp dport 8080 redirect to :%s\n' "$uid" "$port"
    done
    printf '  }\n}\n'
  } >"$tmp"
  install -d -m 0755 -o root -g root "$NFT_DIR"
  install -m 0644 -o root -g root -- "$tmp" "$NFT_FILE"
  rm -f -- "$tmp"
}

install_nft() {
  local nft_bin
  nft_bin=$(command -v nft || true)
  [[ -n $nft_bin ]] || die "nft が見つかりません。sudo apt install nftables を実行してから、やり直してください。"
  has_systemd || die "systemd が見つかりません。通信の制限を、再起動後も有効にできません。"
  write_nft_rules
  "$nft_bin" -c -f "$NFT_FILE" || die "通信の制限のルール($NFT_FILE)に誤りがあります。配置を中止しました。"
  install -m 0644 -o root -g root -- "$SOURCE_DIR/systemd/$NFT_UNIT" "$SYSTEMD_DIR/$NFT_UNIT"
  # 通信の制限を読み込めなかったときは、SSH を受け付けない(制限のない状態でログインさせない)
  if systemctl cat ssh.service >/dev/null 2>&1; then
    install -d -m 0755 -o root -g root "$SSH_UNIT_DROPIN_DIR"
    printf '# ICS LAB: 通信の制限が有効なときだけ、SSH を受け付ける(setup-lab.sh が作成)\n[Unit]\nRequires=%s\nAfter=%s\n' "$NFT_UNIT" "$NFT_UNIT" >"$SSH_UNIT_DROPIN"
    chmod 0644 "$SSH_UNIT_DROPIN"
  fi
  systemctl daemon-reload
  systemctl enable "$NFT_UNIT" >/dev/null 2>&1
  systemctl restart "$NFT_UNIT" || die "通信の制限を有効にできませんでした(systemctl status $NFT_UNIT で確認してください)。"
}

remove_nft() {
  local nft_bin
  if has_systemd; then systemctl disable --now "$NFT_UNIT" >/dev/null 2>&1 || true; fi
  nft_bin=$(command -v nft || true)
  if [[ -n $nft_bin ]]; then
    "$nft_bin" delete table inet icslab >/dev/null 2>&1 || true
    "$nft_bin" delete table ip icslab_nat >/dev/null 2>&1 || true
  fi
  rm -f -- "$SYSTEMD_DIR/$NFT_UNIT" "$SSH_UNIT_DROPIN" "$NFT_FILE"
  rmdir -- "$SSH_UNIT_DROPIN_DIR" "$NFT_DIR" 2>/dev/null || true
  if has_systemd; then systemctl daemon-reload; fi
}

# Web ページ(ユーザーごと)と、切断後に残ったプロセスの掃除
install_services() {
  local id
  require_tools python3
  has_systemd || die "systemd が見つかりません。"
  install -m 0644 -o root -g root -- "$SOURCE_DIR/systemd/$WEB_TEMPLATE" "$SYSTEMD_DIR/$WEB_TEMPLATE"
  install -m 0644 -o root -g root -- "$SOURCE_DIR/systemd/$REAP_UNIT" "$SYSTEMD_DIR/$REAP_UNIT"
  install -m 0644 -o root -g root -- "$SOURCE_DIR/systemd/$REAP_TIMER" "$SYSTEMD_DIR/$REAP_TIMER"
  install -d -m 0755 -o root -g root "$BIN_DIR"
  install -m 0755 -o root -g root -- "$SOURCE_DIR/bin/icslab-reap" "$BIN_DIR/icslab-reap"
  systemctl daemon-reload
  for id in "${USER_IDS[@]}"; do
    systemctl enable "icslab-web@$id.service" >/dev/null 2>&1
    systemctl restart "icslab-web@$id.service" || die "$id の Web ページを起動できません(systemctl status icslab-web@$id で確認してください)。"
  done
  systemctl enable --now "$REAP_TIMER" >/dev/null 2>&1
}

remove_services() {
  local id
  if has_systemd; then
    for id in $(state_ids); do systemctl disable --now "icslab-web@$id.service" >/dev/null 2>&1 || true; done
    systemctl disable --now "$REAP_TIMER" >/dev/null 2>&1 || true
    systemctl stop "$REAP_UNIT" >/dev/null 2>&1 || true
  fi
  rm -f -- "$SYSTEMD_DIR/$WEB_TEMPLATE" "$SYSTEMD_DIR/$REAP_UNIT" "$SYSTEMD_DIR/$REAP_TIMER"
  if has_systemd; then systemctl daemon-reload; fi
}

# ---- 確認 ------------------------------------------------------------------

# 配置の確認。ほかのユーザーのファイル・FLAG が読めないこと、通信の制限、SSH の設定を確かめる
verify_multi() {
  local failed=0 id other user uid port home got want first second own_ip sshd_bin
  local -a ids=("${USER_IDS[@]}")
  first=${ids[0]}
  second=${ids[1]:-}
  for id in "${ids[@]}"; do
    user=$(lab_account "$id"); home=/home/$user; port=${USER_PORT[$id]}
    if [[ $(stat -c '%a %U %G' -- "$home") != "750 root $user" ]]; then warn "ホームの権限が想定と違います: $home"; failed=1; fi
    if [[ $(stat -c '%a %U' -- "$home/casefiles/README.txt") != "444 $SYSTEM_USER" ]]; then warn "README.txt の権限が想定と違います: $home/casefiles/README.txt"; failed=1; fi
    runuser -u "$user" -- test -r "$home/casefiles/README.txt" || { warn "$user が自分の README.txt を読めません。"; failed=1; }
    runuser -u "$user" -- test -r "$home/evidence/$S05_SOURCE_IP/$S05_FIRST_TIME.txt" || { warn "$user が自分の S05 の FLAG を読めません。"; failed=1; }
    runuser -u "$user" -- test -r /srv/aqua-lab/readonly/logs/aqua-access.log || { warn "$user がアクセスログを読めません。"; failed=1; }
    if runuser -u "$user" -- test -w "$home" || runuser -u "$user" -- test -w "$home/casefiles/README.txt"; then warn "$user が演習用のファイルを書き換えられます。"; failed=1; fi
    # S05: 途中のフォルダは一覧できない(答えを知らないと、FLAG のファイルにたどり着けない)
    if runuser -u "$user" -- ls "$home/evidence" >/dev/null 2>&1 || runuser -u "$user" -- ls "$home/evidence/$S05_SOURCE_IP" >/dev/null 2>&1; then warn "$user が evidence フォルダを一覧できます。"; failed=1; fi
    if runuser -u "$user" -- test -r "$USERS_ROOT/$id/www/training/discovery"; then warn "$user が Web ページの元ファイルを直接読めます。"; failed=1; fi
    if command -v sudo >/dev/null 2>&1 && runuser -u "$user" -- sudo -n true >/dev/null 2>&1; then warn "$user が sudo を使えます。"; failed=1; fi
    # Web ページ: 同じ URL で、自分用の内容が返る
    if command -v curl >/dev/null 2>&1; then
      want=$(sha256sum <"$GEN_SOURCE/users/$id/www/training/discovery")
      got=""
      for _ in 1 2 3 4 5 6 7 8 9 10; do
        got=$(runuser -u "$user" -- curl -fsS --max-time 5 "http://$LAB_HOST:8080/training/discovery" 2>/dev/null | sha256sum || true)
        [[ $got == "$want" ]] && break
        sleep 0.5
      done
      [[ $got == "$want" ]] || { warn "$user が http://$LAB_HOST:8080/training/discovery から、自分用の内容を取得できません(systemctl status icslab-web@$id / $NFT_UNIT)。"; failed=1; }
    fi
    if [[ $(ss -ltnH "sport = :$port" 2>/dev/null | awk '{print $4}' | head -n 1) != "127.0.0.1:$port" ]]; then warn "$id の Web ページが 127.0.0.1:$port だけで待ち受けていません。"; failed=1; fi
  done
  command -v curl >/dev/null 2>&1 || warn "curl がないため、Web ページの出し分けの確認を省きました。"
  # ほかのユーザーのファイル・FLAG・Web ページが読めないこと
  if [[ -n $second ]]; then
    user=$(lab_account "$first"); other=$(lab_account "$second")
    if runuser -u "$user" -- ls "/home/$other" >/dev/null 2>&1 || runuser -u "$user" -- test -r "/home/$other/casefiles/README.txt"; then warn "$user が $other のファイルを読めます。"; failed=1; fi
    if command -v curl >/dev/null 2>&1 && runuser -u "$user" -- curl -fsS --max-time 3 "http://127.0.0.1:${USER_PORT[$second]}/training/discovery" >/dev/null 2>&1; then warn "$user が $other の Web ページ(ポート ${USER_PORT[$second]})に接続できます。"; failed=1; fi
  else
    warn "ユーザーが1人のため、ほかのユーザーのファイルが読めないことの確認を省きました。"
  fi
  # 通信の制限: ループバック以外(この Kali 自身の、ループバックでないアドレスを含む)へは届かない
  user=$(lab_account "$first")
  own_ip=$(hostname -I 2>/dev/null | awk '{print $1}')
  if [[ -n $own_ip ]]; then
    if runuser -u "$user" -- timeout 3 bash -c "exec 3<>/dev/tcp/$own_ip/22" >/dev/null 2>&1; then warn "$user が、ループバック以外($own_ip)へ通信できます。通信の制限が効いていません。"; failed=1; fi
  else
    warn "この Kali のアドレスが分からないため、ループバック以外への通信の確認を省きました。"
  fi
  nft list table inet icslab >/dev/null 2>&1 || { warn "通信の制限(table inet icslab)が読み込まれていません。"; failed=1; }
  if has_systemd && [[ $(systemctl is-enabled "$NFT_UNIT" 2>/dev/null) != enabled ]]; then warn "$NFT_UNIT が、再起動後に有効になる設定になっていません。"; failed=1; fi
  # SSH: 演習用ユーザーに対して実際に効く設定
  sshd_bin=$(command -v sshd || echo /usr/sbin/sshd)
  got=$("$sshd_bin" -T -C "user=$user,host=localhost,addr=127.0.0.1" 2>/dev/null || true)
  for want in "passwordauthentication no" "kbdinteractiveauthentication no" "allowtcpforwarding no" "allowagentforwarding no" "allowstreamlocalforwarding no" "x11forwarding no" "permittunnel no"; do
    grep -qix "$want" <<<"$got" || { warn "SSH の設定が効いていません($user): $want"; failed=1; }
  done
  [[ $failed == 0 ]] || die "確認で問題が見つかりました。上の注意を確認してください。"
  say "確認しました: ${#ids[@]} 人のアカウント、ファイルの権限、Web ページの出し分け、通信の制限、SSH の設定。"
}
