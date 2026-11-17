// 実機ターミナルの接続(ブラウザ側)。ステージを切り替えても SSH が切れないように、
// 接続と xterm.js の画面は React の外で1つだけ持ち、表示するパネルへ付け替える。
import type { FitAddon } from "@xterm/addon-fit";
import type { Terminal } from "@xterm/xterm";
import { relayEndpoint, type RelaySource } from "./config";
import { chunkInput, encode, parseServerMessage } from "./protocol";

export type LiveStatus = "offline" | "connecting" | "online";
/** 画面に出す理由の種類。relay-unreachable / not-configured のときは「模擬ターミナルで続ける」を表示する */
export type LiveProblem = "relay-unreachable" | "not-configured" | "error" | null;
export interface LiveSnapshot { status: LiveStatus; message: string; problem: LiveProblem }

const OFFLINE: LiveSnapshot = { status: "offline", message: "", problem: null };
/** パネルが外れてから、この時間内に付け直されなければ切断する(ステージの切り替えでは切れない) */
const DETACH_GRACE_MS = 1500;

/** 中継サーバーの URL が設定されていないとき(公開版で実機モードの準備ができていないとき) */
export const NOT_CONFIGURED_MESSAGE = "実機モードは準備中です(中継サーバーのURLが設定されていません)。模擬ターミナルで演習を続けてください。";
/** 公開用のURLに届かないとき。ホストPC・トンネル・Kali のどれかが止まっている */
export const RELAY_OFFLINE_MESSAGE = "実機の環境が、いまは稼働していません。ホストPCの中継サーバー・トンネル・Kali のいずれかが動いていない可能性があります。模擬ターミナルで演習を続けられます。";

/** 中継サーバーに届かないときの説明。開いている画面のオリジンも示す(Origin が違うと 403 で拒否され、ブラウザからは区別できないため) */
export function relayUnreachableMessage(origin: string = typeof window === "undefined" ? "" : window.location.origin) {
  const current = origin ? `この画面は ${origin} で開いています。` : "";
  const hint = origin && origin !== "http://localhost:3000" ? `http://localhost:3000 で開き直すか、RELAY_ALLOWED_ORIGIN に ${origin} を追加して中継サーバーを起動し直してください。` : "この画面のURLが RELAY_ALLOWED_ORIGIN(既定: http://localhost:3000)と一致しているか確認してください。";
  return `中継サーバーに接続できませんでした。中継サーバーが起動していない可能性があります(別のターミナルで npm run relay を実行してください)。起動している場合: ${current}${hint}`;
}
/** 接続できなかったときの説明。公開用のURL(トンネル)とローカルで文を分ける */
export function unreachableMessage(source: RelaySource) {
  return source === "public" ? RELAY_OFFLINE_MESSAGE : relayUnreachableMessage();
}

/** 接続の直前に、画面から接続トークンをもらう(ログイン必須)。URL には入れない */
async function fetchRelayToken(): Promise<string> {
  let data: { token?: unknown; error?: { message?: string } } = {};
  const response = await fetch("/api/lab/relay-token", {
    method: "POST", cache: "no-store", credentials: "same-origin",
    headers: { "Content-Type": "application/json" }, body: "{}",
  });
  try { data = await response.json(); } catch { /* 本文がないときは既定の文言 */ }
  if (!response.ok || typeof data.token !== "string") {
    throw new Error(data.error?.message ?? "接続の準備ができませんでした。ログインし直してから、もう一度お試しください。");
  }
  return data.token;
}

function cssVar(name: string, fallback: string) {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return value || fallback;
}

class LiveTerminalSession {
  private snapshot: LiveSnapshot = OFFLINE;
  private listeners = new Set<() => void>();
  private ws: WebSocket | null = null;
  private term: Terminal | null = null;
  private fit: FitAddon | null = null;
  private host: HTMLDivElement | null = null;
  private loading: Promise<void> | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private detachTimer: ReturnType<typeof setTimeout> | undefined;
  private lastSize = { cols: 0, rows: 0 };
  private closingByUser = false;
  private lastStatusMessage = "";

  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  getSnapshot = () => this.snapshot;
  getServerSnapshot = () => OFFLINE;

  private set(next: Partial<LiveSnapshot>) {
    this.snapshot = { ...this.snapshot, ...next };
    this.listeners.forEach(l => l());
  }

  /** xterm.js は使うときだけ読み込む(模擬モードでは読み込まない) */
  private load() {
    this.loading ??= (async () => {
      const [{ Terminal }, { FitAddon }] = await Promise.all([import("@xterm/xterm"), import("@xterm/addon-fit")]);
      const host = document.createElement("div");
      host.className = "live-terminal-screen";
      const term = new Terminal({
        fontFamily: cssVar("--mono", "Consolas, monospace"),
        fontSize: 14,
        lineHeight: 1.2,
        cursorBlink: true,
        scrollback: 2000,
        disableStdin: true,
        theme: {
          background: cssVar("--term-bg", "#030712"),
          foreground: cssVar("--term-text", "#86efac"),
          cursor: cssVar("--accent", "#2dd4bf"),
          cursorAccent: cssVar("--term-bg", "#030712"),
          selectionBackground: "#31477a",
        },
      });
      const fit = new FitAddon();
      term.loadAddon(fit);
      term.open(host);
      term.onData(data => this.sendInput(data));
      term.onResize(({ cols, rows }) => this.sendResize(cols, rows));
      term.writeln("\x1b[2m「接続」を押すと、演習用Linux(Kali)の自分のアカウントのシェルに接続します。\x1b[0m");
      this.resizeObserver = new ResizeObserver(() => requestAnimationFrame(() => this.refit()));
      this.resizeObserver.observe(host);
      this.term = term; this.fit = fit; this.host = host;
      window.addEventListener("pagehide", () => this.disconnect());
    })();
    return this.loading;
  }

  private refit() {
    if (!this.host?.isConnected || !this.fit) return;
    try { this.fit.fit(); } catch { /* 非表示のときは寸法が取れない */ }
  }

  /** パネルに画面を表示する。戻り値を呼ぶと外す */
  attach(container: HTMLElement) {
    clearTimeout(this.detachTimer);
    let active = true;
    void this.load().then(() => {
      if (!active || !this.host) return;
      container.appendChild(this.host);
      requestAnimationFrame(() => this.refit());
    });
    return () => {
      active = false;
      if (this.host?.parentElement === container) container.removeChild(this.host);
      clearTimeout(this.detachTimer);
      this.detachTimer = setTimeout(() => { if (!this.host?.isConnected) this.disconnect(); }, DETACH_GRACE_MS);
    };
  }

  focus() { this.term?.focus(); }
  refresh() { requestAnimationFrame(() => this.refit()); }

  /**
   * 中継サーバーへつなぐ。auth が true のときは、つなぐ直前に画面から接続トークンをもらい、
   * つながった直後の最初のメッセージとして送る(URL には入れない)。
   */
  async connect({ auth = false }: { auth?: boolean } = {}) {
    if (this.snapshot.status !== "offline") return;
    const endpoint = relayEndpoint(window.location.hostname);
    if (!endpoint.url) { this.set({ status: "offline", message: NOT_CONFIGURED_MESSAGE, problem: "not-configured" }); return; }
    this.set({ status: "connecting", message: "", problem: null });
    await this.load();
    let token: string | null = null;
    if (auth) {
      try { token = await fetchRelayToken(); }
      catch (error) {
        this.set({ status: "offline", message: error instanceof Error ? error.message : "接続の準備ができませんでした。", problem: "error" });
        return;
      }
    }
    this.closingByUser = false;
    this.lastStatusMessage = "";
    let opened = false;
    let ws: WebSocket;
    try { ws = new WebSocket(endpoint.url); }
    catch { this.set({ status: "offline", message: unreachableMessage(endpoint.source), problem: "relay-unreachable" }); return; }
    this.ws = ws;
    ws.onopen = () => {
      opened = true;
      // 認証が必要なときは、ほかのメッセージより先にトークンを送る
      if (token) ws.send(encode({ type: "auth", token }));
      this.refit();
      if (this.term) this.sendResize(this.term.cols, this.term.rows, true);
    };
    ws.onmessage = event => {
      const message = parseServerMessage(event.data);
      if (!message || ws !== this.ws) return;
      if (message.type === "output") { this.term?.write(message.data); return; }
      if (message.state === "online") {
        if (this.term) this.term.options.disableStdin = false;
        this.term?.writeln(`\r\n\x1b[2m[接続] ${message.message ?? "接続しました。"}\x1b[0m`);
        this.set({ status: "online", message: "", problem: null });
        this.term?.focus();
      } else {
        this.lastStatusMessage = message.message ?? "";
        if (message.state === "error") this.set({ problem: "error", message: this.lastStatusMessage });
      }
    };
    ws.onclose = () => {
      if (ws !== this.ws) return;
      this.ws = null;
      if (this.term) { this.term.options.disableStdin = true; }
      if (!opened) { this.set({ status: "offline", message: unreachableMessage(endpoint.source), problem: "relay-unreachable" }); return; }
      const text = this.closingByUser ? "切断しました。" : this.lastStatusMessage || "接続が切れました。続けるときは「接続」を押してください。";
      this.term?.writeln(`\r\n\x1b[2m[切断] ${text}\x1b[0m`);
      this.set({ status: "offline", message: text, problem: this.snapshot.problem === "error" ? "error" : null });
    };
  }

  disconnect() {
    if (!this.ws) return;
    this.closingByUser = true;
    this.ws.close(1000, "user");
  }

  private sendInput(data: string) {
    if (this.snapshot.status !== "online" || this.ws?.readyState !== WebSocket.OPEN) return;
    for (const chunk of chunkInput(data)) this.ws.send(encode({ type: "input", data: chunk }));
  }

  private sendResize(rawCols: number, rawRows: number, force = false) {
    if (this.ws?.readyState !== WebSocket.OPEN) return;
    // 中継サーバーが受け付ける範囲(cols 2〜500、rows 1〜200)に収める
    const cols = Math.min(500, Math.max(2, Math.floor(rawCols) || 80));
    const rows = Math.min(200, Math.max(1, Math.floor(rawRows) || 24));
    if (!force && cols === this.lastSize.cols && rows === this.lastSize.rows) return;
    this.lastSize = { cols, rows };
    this.ws.send(encode({ type: "resize", cols, rows }));
  }
}

let session: LiveTerminalSession | null = null;
/** ブラウザで1つだけの接続 */
export function liveTerminalSession() { return (session ??= new LiveTerminalSession()); }
