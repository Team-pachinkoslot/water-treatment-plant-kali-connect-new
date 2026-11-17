// ターミナルの切り替え。NEXT_PUBLIC_ の値はビルド時に埋め込まれる(未設定・sim は模擬ターミナルだけ)。
export type TerminalMode = "sim" | "live";
export const DEFAULT_RELAY_URL = "ws://127.0.0.1:3001";

export function resolveTerminalMode(value: string | undefined): TerminalMode {
  return value === "live" ? "live" : "sim";
}

/** 中継サーバーは、このPCの中(ループバック)だけにある。それ以外の URL は使わない */
export function resolveRelayUrl(value: string | undefined): string {
  if (!value) return DEFAULT_RELAY_URL;
  try {
    const url = new URL(value);
    if (url.protocol === "ws:" && (url.hostname === "127.0.0.1" || url.hostname === "localhost") && url.pathname === "/" && !url.search && !url.username && !url.password) return url.href;
  } catch { /* 既定値を使う */ }
  return DEFAULT_RELAY_URL;
}

/**
 * 公開用の中継サーバーの URL(NEXT_PUBLIC_RELAY_URL)。トンネルのソフトが転送する `wss://` を想定する。
 * ループバックの `ws://` も使える(ローカルで試すとき)。それ以外は使わない(null)。
 */
export function resolvePublicRelayUrl(value: string | undefined): string | null {
  if (!value?.trim()) return null;
  try {
    const url = new URL(value.trim());
    const loopback = url.hostname === "127.0.0.1" || url.hostname === "localhost";
    const scheme = url.protocol === "wss:" || (url.protocol === "ws:" && loopback);
    if (scheme && (url.pathname === "/" || url.pathname === "/terminal") && !url.search && !url.hash && !url.username && !url.password) return url.href;
  } catch { /* 使わない */ }
  return null;
}

export type RelaySource = "public" | "loopback" | "none";
export interface RelayEndpoint { url: string | null; source: RelaySource }

/**
 * 画面が接続する中継サーバーの URL を決める。
 * 1) NEXT_PUBLIC_RELAY_URL(公開用。`wss://`) 2) NEXT_PUBLIC_TERMINAL_RELAY_URL(ローカル)
 * 3) localhost / 127.0.0.1 で開いているときは、既定のループバック
 * どれにも当てはまらないとき(公開URLで開いているのに設定がない)は null を返し、画面は「準備中」と表示する。
 */
export function relayEndpoint(hostname: string, publicValue = process.env.NEXT_PUBLIC_RELAY_URL, loopbackValue = process.env.NEXT_PUBLIC_TERMINAL_RELAY_URL): RelayEndpoint {
  const published = resolvePublicRelayUrl(publicValue);
  if (published) return { url: published, source: "public" };
  if (loopbackValue?.trim()) return { url: resolveRelayUrl(loopbackValue), source: "loopback" };
  if (hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]") return { url: DEFAULT_RELAY_URL, source: "loopback" };
  return { url: null, source: "none" };
}

export const terminalMode: TerminalMode = resolveTerminalMode(process.env.NEXT_PUBLIC_TERMINAL_MODE);
export const relayUrl: string = resolveRelayUrl(process.env.NEXT_PUBLIC_TERMINAL_RELAY_URL);
