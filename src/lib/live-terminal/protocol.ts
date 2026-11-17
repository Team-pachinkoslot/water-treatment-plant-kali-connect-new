// 中継サーバー(tools/terminal-relay)とのメッセージ形式。
// ブラウザから送れるのは input・resize と、つながった直後の1回だけの auth(接続トークン)。
// 接続先のホスト・アカウント・鍵は送れない(中継サーバーが決める)。
export type RelayState = "online" | "offline" | "error";
export type ServerMessage = { type: "output"; data: string } | { type: "status"; state: RelayState; message?: string };
export type ClientMessage = { type: "input"; data: string } | { type: "resize"; cols: number; rows: number } | { type: "auth"; token: string };

/** 1回の input は中継サーバー側で 4KB(UTF-8)まで。UTF-16 の1単位は UTF-8 で最大3バイトなので、1024単位ずつ送る */
export const INPUT_CHUNK_UNITS = 1024;

export function chunkInput(data: string, size = INPUT_CHUNK_UNITS): string[] {
  const chunks: string[] = [];
  let i = 0;
  while (i < data.length) {
    let end = Math.min(i + size, data.length);
    // サロゲートペアを分けない
    const last = data.charCodeAt(end - 1);
    if (end < data.length && last >= 0xd800 && last <= 0xdbff) end--;
    chunks.push(data.slice(i, end));
    i = end;
  }
  return chunks;
}

export function parseServerMessage(raw: unknown): ServerMessage | null {
  if (typeof raw !== "string") return null;
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return null; }
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  if (v.type === "output" && typeof v.data === "string") return { type: "output", data: v.data };
  if (v.type === "status" && (v.state === "online" || v.state === "offline" || v.state === "error")) {
    return { type: "status", state: v.state, ...(typeof v.message === "string" ? { message: v.message.slice(0, 500) } : {}) };
  }
  return null;
}

export const encode = (message: ClientMessage) => JSON.stringify(message);
