"use client";
// 実機ターミナル(xterm.js)。NEXT_PUBLIC_TERMINAL_MODE=live のときだけ、next/dynamic で読み込む。
import "@xterm/xterm/css/xterm.css";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { CheckCircle2, Circle, Plug, PlugZap, Terminal, UserCheck } from "lucide-react";
import { liveTerminalSession } from "@/lib/live-terminal/session";
import { LIVE_CLASS_LABEL, liveStageNotes, liveUserCommands, simCommandsFor } from "@/lib/live-terminal/stage-notes";
import { initialTerminal, type TerminalState } from "@/lib/scenarios/terminal-lessons";

const STATUS_LABEL = { offline: "OFFLINE", connecting: "CONNECTING", online: "ONLINE" } as const;

/**
 * simTerminal は模擬ターミナルの状態(接続先・確認できたこと)。onUseInSimulator はコマンドを模擬ターミナルの入力欄に入れる(実行はしない)。
 * auth を渡したとき(複数ユーザーの実機モード)は、接続の直前に接続トークンをもらい、FLAG は実機の中で見つける。
 */
export default function LiveTerminal({ stageId, visible, onUseSimulator, simTerminal = initialTerminal(), onUseInSimulator, auth }: {
  stageId: string; visible: boolean; onUseSimulator: () => void;
  simTerminal?: TerminalState; onUseInSimulator?: (command: string) => void;
  auth?: { userName: string };
}) {
  const session = liveTerminalSession();
  const snapshot = useSyncExternalStore(session.subscribe, session.getSnapshot, session.getServerSnapshot);
  const screen = useRef<HTMLDivElement>(null);
  const notes = liveStageNotes[stageId];
  const multiuser = !!auth;
  const simCommands = multiuser || !onUseInSimulator ? [] : simCommandsFor(stageId, simTerminal);
  const userCommands = multiuser ? liveUserCommands[stageId] ?? [] : [];

  useEffect(() => {
    if (!screen.current) return;
    return session.attach(screen.current);
  }, [session]);
  // 非表示の間は寸法が取れないので、表示したときに合わせ直す
  useEffect(() => { if (visible) session.refresh(); }, [session, visible]);

  const { status, message, problem } = snapshot;
  return <section className="training-terminal live-terminal" aria-label="実機ターミナル(演習用Linux)">
    <header className="terminal-titlebar">
      <span className="terminal-window-dots"><i/><i/><i/></span>
      <span><Terminal size={14}/> KALI TERMINAL</span>
      {auth && <span className="live-user"><UserCheck size={14} aria-hidden="true"/>{auth.userName}</span>}
      <strong className="live-status" data-state={status} role="status" aria-live="polite"><span aria-hidden="true" className="live-status-dot"/>{STATUS_LABEL[status]}</strong>
      <span className="live-actions">
        <button type="button" className="live-connect" disabled={status !== "offline"} onClick={() => void session.connect({ auth: multiuser })}><PlugZap size={14} aria-hidden="true"/>接続</button>
        <button type="button" className="live-disconnect" disabled={status === "offline"} onClick={() => session.disconnect()}><Plug size={14} aria-hidden="true"/>切断</button>
      </span>
    </header>
    <p className="live-terminal-notice">{multiuser
      ? "演習用Linux(Kali)の、自分専用のアカウントに接続します。ほかのユーザーのファイルは読めません。外部のネットワーク・実設備には接続しません。"
      : "ローカルの演習用Linux(Kali)に接続します。外部には接続しません。"}</p>
    {message && <div className={problem ? "live-terminal-problem" : "live-terminal-info"} role={problem ? "alert" : "status"}>
      <p>{message}</p>
      {(problem === "relay-unreachable" || problem === "not-configured") && <button type="button" className="button secondary" onClick={onUseSimulator}>模擬ターミナルで続ける</button>}
    </div>}
    <div className="live-terminal-screen-wrap" ref={screen} onClick={() => session.focus()}/>
    <footer className="live-terminal-footer">
      {multiuser
        ? <p><strong>FLAG は、この Kali の中にあります。</strong>自分のアカウントで調べて見つけた FLAG を、下の提出欄から提出してください(判定はサーバーが行います)。ほかのユーザーの FLAG を提出しても正解になりません。</p>
        : <p><strong>FLAG は実機のファイルにはありません。</strong>FLAG はセッションごとに発行されるため、実機で調べたあと「模擬ターミナル」タブで取得して提出します。模擬ターミナルは決められた書き方だけを受け付けます。実機で使った書き方(awk や grep -c など)はそのまま使えないことがあり、S04・S05 は先に模擬ターミナルで ssh を実行する必要があります。ヒントと「確認できたこと」は模擬ターミナルの操作に連動します。</p>}
      {simCommands.length > 0 && onUseInSimulator && <details className="live-stage-notes live-sim-commands">
        <summary>模擬ターミナルで FLAG を取得するコマンド(答えの手掛かりを含みます)</summary>
        <ol>{simCommands.map(c => <li key={c.command} className={c.done ? "is-done" : ""}>
          {c.done ? <CheckCircle2 size={14} aria-label="実行済み"/> : <Circle size={14} aria-label="未実行"/>}
          <code>{c.command}</code>
          <button type="button" className="text-link" onClick={() => onUseInSimulator(c.command)}>模擬ターミナルに入力</button>
          {c.note && <small>{c.note}</small>}
        </li>)}</ol>
        <p>上から順に実行します。「模擬ターミナルに入力」はコマンドを入力欄に入れるだけで、実行は模擬ターミナルの Enter か実行ボタンで行います。</p>
      </details>}
      {userCommands.length > 0 && <details className="live-stage-notes">
        <summary>このステージで、自分のアカウントで調べる場所</summary>
        <ul>{userCommands.map(c => <li key={c.command}><code>{c.command}</code>{c.note && <small>{c.note}</small>}</li>)}</ul>
      </details>}
      {notes && <details className="live-stage-notes">
        <summary>このステージのコマンドの、実機での扱い</summary>
        <ul>{notes.commands.map(c => <li key={c.command} data-class={c.cls}><code>{c.command}</code><span className="live-class">({c.cls}) {LIVE_CLASS_LABEL[c.cls]}</span>{c.note && <small>{c.note}</small>}</li>)}</ul>
        {notes.tip && <p>{notes.tip}</p>}
      </details>}
    </footer>
  </section>;
}
