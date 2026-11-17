// 実機ターミナル(Kali)での各ステージの扱い。分類は docs/live-terminal.md の表と同じ。
//   a: ファイルを置けば実機で再現できる
//   b: Kali の中(ループバック)だけで完結する設定で再現できる
//   c: 実機では再現しない(模擬ターミナルで行う)
import { terminalLessons, type TerminalState } from "../scenarios/terminal-lessons";

export type LiveClass = "a" | "b" | "c";
export interface LiveCommandNote { command: string; cls: LiveClass; note?: string }
export interface LiveStageNote { commands: LiveCommandNote[]; tip?: string }

export const LIVE_CLASS_LABEL: Record<LiveClass, string> = {
  a: "実機で再現",
  b: "実機で再現(Kali内のみ)",
  c: "模擬ターミナルで行う",
};

export const liveStageNotes: Record<string, LiveStageNote> = {
  S01: { commands: [
    { command: "nmap -sT -p 22,8080 aqua.lab.test", cls: "b", note: "aqua.lab.test は Kali 自身(127.0.0.1)を指します。" },
    { command: "curl http://aqua.lab.test:8080/training/discovery", cls: "b", note: "Kali の中だけで配信している静的なページです。" },
  ] },
  S02: { commands: [
    { command: "curl http://aqua.lab.test:8080/", cls: "b" },
    { command: "curl http://aqua.lab.test:8080/training/inspection", cls: "b" },
  ] },
  S03: { commands: [
    { command: "curl http://aqua.lab.test:8080/public/maintenance-note.txt", cls: "b" },
  ] },
  S04: {
    commands: [
      { command: "ssh aquareader@aqua.lab.test", cls: "c", note: "実機には、ログインできる aquareader のアカウントを作りません。" },
      { command: "cd /home/aquareader/casefiles", cls: "a", note: "ssh の代わりに、trainee のまま読み取り専用のフォルダへ移動します。" },
      { command: "ls -l /home/aquareader/casefiles/README.txt", cls: "a" },
      { command: "cat /home/aquareader/casefiles/README.txt", cls: "a" },
    ],
    tip: "模擬ターミナルの「確認できたこと」を進めるには、模擬ターミナルで ssh から順に実行します。",
  },
  S05: {
    commands: [
      { command: "cat /srv/aqua-lab/readonly/logs/aqua-access.log", cls: "a" },
      { command: "grep 401 /srv/aqua-lab/readonly/logs/aqua-access.log | head -n 3", cls: "a" },
    ],
    tip: "ログは模擬と同じ内容なので、送信元と最初の401の時刻は実機で調べても同じ答えになります。FLAG の払い出しには、模擬ターミナルでもログを読み、grep で絞り込む必要があります。",
  },
};

// ---- 複数ユーザーの実機モードで、自分のアカウントで FLAG を見つける場所 ----
// FLAG はユーザーごとに違い、Kali の中の「自分だけが読める場所」にある(docs/live-multiuser.md の表と同じ)。

export interface LiveUserCommand { command: string; note?: string }

export const liveUserCommands: Record<string, LiveUserCommand[]> = {
  S01: [
    { command: "nmap -sT -p 22,8080 aqua.lab.test", note: "aqua.lab.test は Kali 自身(127.0.0.1)を指します。" },
    { command: "curl http://aqua.lab.test:8080/training/discovery", note: "8080 のページは、接続してきたアカウントごとに内容が変わります(自分の FLAG が入っています)。" },
  ],
  S02: [
    { command: "curl http://aqua.lab.test:8080/", note: "HTMLコメントに、次に見るパスがあります。" },
    { command: "curl http://aqua.lab.test:8080/training/inspection" },
  ],
  S03: [
    { command: "curl http://aqua.lab.test:8080/public/maintenance-note.txt" },
  ],
  S04: [
    { command: "ls -l ~/casefiles/README.txt", note: "自分のホームにある読み取り専用(0444)のファイルです。権限の表示を提出欄に記録します。" },
    { command: "cat ~/casefiles/README.txt" },
  ],
  S05: [
    { command: "cat /srv/aqua-lab/readonly/logs/aqua-access.log", note: "ログは全員で同じ内容です。" },
    { command: "grep 401 /srv/aqua-lab/readonly/logs/aqua-access.log | head -n 3" },
    { command: "cat ~/evidence.txt", note: "FLAG のある場所の決まりを書いたメモです(答えは書いてありません)。" },
    { command: "cat ~/evidence/<送信元IP>/<最初の401のUTC時刻>.txt", note: "ログから分かった送信元と時刻が、そのままパスになっています。ディレクトリの一覧はできません。" },
  ],
};

// ---- 模擬ターミナルで実行するコマンド(FLAG の取得・「確認できたこと」用) ----

export interface SimCommand { command: string; done: boolean; note?: string }

/**
 * このステージで、模擬ターミナルに入力するコマンドの一覧。シナリオの教材の定義(terminalLessons)から作る。
 * 模擬ターミナルは決められた書き方だけを受け付け、S04・S05 の調査は ssh で訓練サーバー側へ移ってから行う。
 */
export function simCommandsFor(stageId: string, terminal: TerminalState): SimCommand[] {
  const steps = terminalLessons[stageId]?.steps ?? [];
  const list: SimCommand[] = steps.map(step => ({ command: step.command, done: terminal.observations.includes(step.observation) }));
  const needsTarget = stageId === "S04" || stageId === "S05";
  const ssh = terminalLessons.S04.steps[0].command;
  if (needsTarget && terminal.host !== "target" && !list.some(c => c.command === ssh)) {
    list.unshift({ command: ssh, done: false, note: "先に、模擬の訓練サーバー側へ移ります。" });
  }
  if (stageId === "S04") {
    const first = list.find(c => c.command === ssh);
    // 「確認できたこと」は接続済みでも、exit したあとは入り直す必要がある
    if (first && terminal.host !== "target") first.done = false;
  }
  return list;
}
