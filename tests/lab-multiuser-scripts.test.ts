// Kali に配置するスクリプト(複数ユーザー)の静的な検査。Kali がなくても確かめられることだけを確かめる:
// 構文・改行コード・安全でない設定が入っていないこと・必要な制限が書かれていること・秘密の値を運ばないこと。
// 実際の動作(アカウント・nftables・SSH)は Kali の実機で確認する(docs/live-multiuser.md の確認項目)。
import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const LAB = join(process.cwd(), "lab-files");
const read = (path: string) => readFileSync(join(LAB, path), "utf8");
const all = (dir: string): string[] => readdirSync(dir).flatMap(n => { const p = join(dir, n); return statSync(p).isDirectory() ? all(p) : [p]; });
const SCRIPTS = ["setup-lab.sh", "reset-lab.sh", "remove-lab.sh", "lib.sh", "multiuser.sh", "bin/icslab-reap"];
const multi = read("multiuser.sh");
const bash = spawnSync("bash", ["--version"], { encoding: "utf8" }).status === 0;

describe("配置スクリプト(複数ユーザー)", () => {
  it.skipIf(!bash).each(SCRIPTS)("%s は bash の構文として正しい", name => {
    const r = spawnSync("bash", ["-n", join(LAB, name)], { encoding: "utf8" });
    expect(r.status, r.stderr).toBe(0);
  });
  it("追加したファイルも、改行コードは LF(Kali でそのまま動く)", () => {
    for (const path of all(LAB)) expect(readFileSync(path, "utf8").includes("\r"), relative(LAB, path)).toBe(false);
  });
  it("lab-files/generated(FLAG の配置物)は、リポジトリに含まれない", () => {
    expect(existsSync(join(LAB, "generated"))).toBe(false);
    expect(readFileSync(join(process.cwd(), ".gitignore"), "utf8")).toMatch(/^lab-files\/generated\/$/m);
  });
  it("Kali に置くものに、秘密の値(FLAG の計算・署名の鍵)やパスワードの平文・ハッシュを使う処理がない。持ち込もうとしたら止める", () => {
    expect(multi).toMatch(/LAB_FLAG_SECRET\|RELAY_TOKEN_SECRET\|LAB_SESSION_SECRET\|passwordHash\|scrypt/);
    expect(multi).toMatch(/Kali には置けません/);
    expect(multi).toContain("秘密鍵は Kali に置きません");
  });
});

describe("アカウントと権限", () => {
  it("sudo のグループに入れない。所属は本人のグループと icslab だけ。パスワードでのログインはできない", () => {
    expect(multi).toContain('usermod --gid "$user" --groups "$LAB_GROUP" "$user"');
    expect(multi).toContain("usermod -p '*' \"$user\"");
    expect(multi).toMatch(/想定していないグループ/);
    expect(multi).not.toMatch(/sudoers|NOPASSWD|usermod[^\n]*-aG[^\n]*sudo|chpasswd|echo[^\n]*\| *passwd/);
  });
  it("ホームは本人のグループだけが読める(0750 root:lab_<id>)。演習用ファイルは書き換えられない(0444 / 0555)", () => {
    expect(multi).toContain('install -d -m 0750 -o root -g "$user" "$home"');
    expect(multi).toContain('install -m 0444 -o "$SYSTEM_USER" -g "$SYSTEM_USER" -- "$src/casefiles/README.txt"');
    expect(multi).toContain('install -d -m 0555 -o "$SYSTEM_USER" -g "$SYSTEM_USER" "$home/casefiles"');
  });
  it("S05 の記録のフォルダは一覧できない(--x)。S01〜S03 のページの元ファイルは、本人も直接は読めない", () => {
    expect(multi).toContain('install -d -m 0111 -o root -g root "$home/evidence" "$home/evidence/$S05_SOURCE_IP"');
    expect(multi).toContain('install -d -m 0750 -o root -g "$WEB_USER" "$www"');
  });
  it("確認の処理が、ほかのユーザーのファイル・Web・sudo・書き込みを検査している", () => {
    for (const text of ["のファイルを読めます", "の Web ページ", "sudo を使えます", "書き換えられます", "一覧できます"]) expect(multi).toContain(text);
  });
  it("Web ページは、ユーザーごとの別のポートで、127.0.0.1 だけで待ち受ける", () => {
    const unit = read("systemd/icslab-web@.service");
    expect(unit).toContain("--bind 127.0.0.1");
    expect(unit).toContain("IPAddressDeny=any");
    expect(unit).toContain("IPAddressAllow=localhost");
    expect(unit).toContain("User=icslab-web");
    expect(unit).not.toMatch(/--bind 0\.0\.0\.0|--bind ::/);
  });
});

describe("SSH の設定", () => {
  const sshd = multi.slice(multi.indexOf("install_sshd_config()"), multi.indexOf("remove_sshd_config()"));
  it("icslab グループに対して、鍵認証のみ。転送・X11・トンネル・エージェント転送をすべて無効にする", () => {
    for (const line of [
      "Match Group $LAB_GROUP", "AuthenticationMethods publickey", "PasswordAuthentication no", "KbdInteractiveAuthentication no",
      "AllowTcpForwarding no", "AllowStreamLocalForwarding no", "AllowAgentForwarding no", "X11Forwarding no", "PermitTunnel no", "GatewayPorts no", "MaxSessions 1",
    ]) expect(sshd, line).toContain(line);
    expect(sshd).not.toMatch(/PasswordAuthentication yes|AllowTcpForwarding (yes|local|remote|all)|PermitEmptyPasswords yes/);
  });
  it("ログインできるのは icslab グループだけ(管理用のグループは明示したときだけ追加)。設定の検査に失敗したら取り除く", () => {
    expect(sshd).toContain("AllowGroups $allow");
    expect(sshd).toContain('allow=$LAB_GROUP');
    expect(sshd).toContain('allow="$LAB_GROUP $admin_group"');
    expect(sshd).toMatch(/sshd_bin" -t/);
    expect(sshd).toMatch(/rm -f -- "\$SSHD_DROPIN"/);
  });
  it("鍵は転送などを禁止した形(restrict,pty)で登録し、公開鍵以外(秘密鍵)は受け付けない", () => {
    expect(multi).toContain("restrict,pty");
    expect(multi).toMatch(/PUBKEY_RE=.*ssh-ed25519/);
    expect(multi).toMatch(/\*PRIVATE\*/);
  });
});

describe("通信の制限(nftables)", () => {
  const nft = multi.slice(multi.indexOf("write_nft_rules()"), multi.indexOf("install_nft()"));
  /** スクリプト自身のルール生成の関数を、id と install を差し替えて実行し、できあがるルールを得る */
  function render() {
    const script = [
      'source ./lib.sh; source ./multiuser.sh',
      'id() { if [[ $1 == -u ]]; then case $2 in lab_user01) echo 1001;; lab_user02) echo 1002;; esac; fi; }',
      'install() { if [[ " $* " == *" -d "* ]]; then return 0; fi; cat "${@: -2:1}"; }',
      'USER_IDS=(user01 user02); declare -A USER_PORT=([user01]=18081 [user02]=18082)',
      'write_nft_rules',
    ].join("\n");
    const r = spawnSync("bash", ["-c", script], { cwd: LAB, encoding: "utf8" });
    expect(r.status, r.stderr).toBe(0);
    return r.stdout;
  }
  it.skipIf(!bash)("演習用ユーザー(UID で指定)が始める通信は、ループバック以外をすべて破棄する", () => {
    const rules = render();
    expect(rules).toContain("meta skuid != { 1001, 1002 } accept");
    const filter = rules.slice(rules.indexOf("table inet icslab {"), rules.indexOf("table ip icslab_nat {"));
    const lines = filter.split("\n").map(l => l.trim()).filter(l => l && !l.startsWith("#"));
    const drop = lines.indexOf("counter drop");
    expect(drop).toBeGreaterThan(0);
    expect(lines.at(-3)).toBe("counter drop"); // 最後のルール(あとは } が2つ)
    // drop より前の accept は、演習用ユーザー以外・成立済みの通信・ループバック宛て(SSH と自分のページのポート)だけ
    for (const line of lines.slice(0, drop).filter(l => l.endsWith(" accept") && !l.startsWith("type "))) {
      expect(line, line).toMatch(/^(meta skuid != \{ [0-9, ]+ \} accept|ct state established,related accept|ip daddr 127\.0\.0\.0\/8 tcp dport 22 accept|meta skuid (1001|1002) ip daddr 127\.0\.0\.0\/8 tcp dport 1808[12] accept)$/);
    }
    // 自分のポートは、自分の UID だけに許す(ほかのユーザーのポートへは届かない)
    expect(lines).toContain("meta skuid 1001 ip daddr 127.0.0.0/8 tcp dport 18081 accept");
    expect(lines).not.toContain("meta skuid 1001 ip daddr 127.0.0.0/8 tcp dport 18082 accept");
    expect(rules).toContain("meta skuid 1002 ip daddr 127.0.0.1 tcp dport 8080 redirect to :18082");
  });
  it("SSH への応答のパケットを落とさない(成立済みの通信を通す)。ほかのユーザーのポートは拒否する", () => {
    expect(nft).toContain("ct state established,related accept");
    expect(nft).toMatch(/reject with tcp reset/);
  });
  it("8080 への接続は、接続元のユーザーのポートへ振り分ける(nat の output)", () => {
    expect(nft).toContain("type nat hook output priority -100");
    expect(nft).toMatch(/meta skuid %s ip daddr 127\.0\.0\.1 tcp dport 8080 redirect to :%s/);
  });
  it("再起動後も有効(systemd の起動時に読み込み、読み込めないときは SSH を受け付けない)", () => {
    const unit = read("systemd/icslab-nft.service");
    expect(unit).toContain("WantedBy=multi-user.target");
    expect(unit).toContain("Before=ssh.service sshd.service");
    expect(multi).toContain('Requires=%s\\nAfter=%s');
    expect(multi).toContain('systemctl enable "$NFT_UNIT"');
    expect(multi).toMatch(/nft_bin" -c -f/);
  });
});

describe("資源の上限と掃除", () => {
  it("ログインの同時数 1・プロセス数・メモリ・ファイルサイズの上限を設ける", () => {
    expect(multi).toContain("maxlogins 1");
    expect(multi).toMatch(/hard nproc \$LIMIT_NPROC/);
    expect(multi).toContain("MemoryMax=%s");
    expect(multi).toContain("TasksMax=%s");
    expect(multi).toMatch(/hard fsize/);
  });
  it("切断後に残ったプロセスを、定期的に終了する(ログイン中は何もしない)", () => {
    expect(read("systemd/icslab-reap.timer")).toContain("OnUnitActiveSec=2min");
    const reap = read("bin/icslab-reap");
    expect(reap).toContain("pkill -KILL");
    expect(reap).toMatch(/ログイン中/);
  });
});

describe("setup / reset / remove", () => {
  it("setup-lab.sh は --users / --flags / --pubkey を受け取り、FLAG の配置物がなければ中止する。--users なしは従来どおり", () => {
    const setup = read("setup-lab.sh");
    for (const opt of ["--users", "--flags", "--pubkey", "--admin-group"]) expect(setup).toContain(opt);
    expect(setup).toContain("if [[ $MULTI == 0 ]]; then");
    expect(setup).toMatch(/--flags <generated のフォルダ> を指定してください/);
  });
  it("reset-lab.sh は --user で、指定したユーザーだけを戻す", () => {
    const reset = read("reset-lab.sh");
    expect(reset).toContain("--user");
    expect(reset).toMatch(/ほかのユーザーには影響しません/);
    const only = reset.slice(reset.indexOf('if [[ -n $ONLY_USER ]]'), reset.indexOf("for id in \"${USER_IDS[@]}\"; do\n  user=$(lab_account"));
    expect(only).toContain('install_user_files "$ONLY_USER"');
    expect(only).not.toMatch(/install_nft|install_sshd_config|write_state/);
    expect(only).toContain("exit 0");
  });
  it("remove-lab.sh は、アカウント・通信の制限・SSH の設定・上限・サービスを取り除く", () => {
    const remove = read("remove-lab.sh");
    for (const call of ["remove_services", "remove_lab_user", "remove_nft", "remove_sshd_config", 'LIMITS_FILE', "groupdel"]) expect(remove).toContain(call);
  });
});
