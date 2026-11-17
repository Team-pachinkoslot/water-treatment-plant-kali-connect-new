// ログインの失敗と FLAG の誤答に対する、簡易な回数制限と待ち時間。
// プロセスの中だけで数えるため(サーバーレスでは実行環境ごと)、厳密な上限ではなく連続試行を鈍らせるための仕組み。
const WINDOW_MS = 10 * 60_000;
const MAX_ENTRIES = 2000;
/** この回数を超えたら、しばらく受け付けない */
export const FAILURE_LIMIT = 10;
/** 待ち時間の上限(ミリ秒) */
export const MAX_DELAY_MS = 4000;

interface Bucket { count: number; since: number }
const buckets = new Map<string, Bucket>();

function bucket(key: string, now: number): Bucket {
  const current = buckets.get(key);
  if (current && now - current.since < WINDOW_MS) return current;
  const fresh = { count: 0, since: now };
  buckets.set(key, fresh);
  return fresh;
}
function prune(now: number) {
  if (buckets.size <= MAX_ENTRIES) return;
  for (const [key, value] of buckets) if (now - value.since >= WINDOW_MS) buckets.delete(key);
  if (buckets.size > MAX_ENTRIES) buckets.clear();
}

/** いまの失敗回数 */
export function failureCount(key: string, now = Date.now()) { return bucket(key, now).count; }
/** 上限を超えているか */
export function isBlocked(key: string, now = Date.now()) { return bucket(key, now).count >= FAILURE_LIMIT; }
/** 失敗を1回数え、次の応答までの待ち時間(ミリ秒)を返す */
export function recordFailure(key: string, now = Date.now()) {
  prune(now);
  const value = bucket(key, now);
  value.count++;
  return Math.min(MAX_DELAY_MS, 250 * 2 ** Math.min(value.count - 1, 8));
}
/** 成功したら数え直す */
export function clearFailures(key: string) { buckets.delete(key); }
/** テスト用 */
export function resetRateLimits() { buckets.clear(); }
export const wait = (ms: number) => new Promise<void>(resolve => { setTimeout(resolve, ms); });
