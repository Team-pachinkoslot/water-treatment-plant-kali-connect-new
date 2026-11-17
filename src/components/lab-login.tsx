"use client";
// 実機モードのログイン(ID とパスワード)。パスワードは送るだけで、画面には保存しない。
import { useCallback, useEffect, useState } from "react";
import { KeyRound, LogIn } from "lucide-react";

export interface LabUserInfo { id: string; name: string }
export interface LabIdentity {
  /** 確認中 */
  loading: boolean;
  /** 実機モードのログインが使える設定になっているか */
  configured: boolean;
  user: LabUserInfo | null;
  error: string;
  refresh: () => void;
  setUser: (user: LabUserInfo | null) => void;
}

/** ログインの状態を確かめる(実機モードのときだけ呼ぶ) */
export function useLabIdentity(enabled: boolean): LabIdentity {
  const [state, setState] = useState<{ loading: boolean; configured: boolean; user: LabUserInfo | null; error: string }>({ loading: enabled, configured: false, user: null, error: "" });
  // 状態の更新は、応答が届いたあと(非同期)にだけ行う
  const load = useCallback(() => {
    if (!enabled) return;
    fetch("/api/lab/me", { cache: "no-store", credentials: "same-origin" })
      .then(response => response.json())
      .then((data: { configured?: boolean; user?: LabUserInfo | null }) => {
        setState({ loading: false, configured: data?.configured === true, user: data?.user ?? null, error: "" });
      })
      .catch(() => setState({ loading: false, configured: false, user: null, error: "ログインの状態を確認できませんでした。再読込してください。" }));
  }, [enabled]);
  useEffect(() => { load(); }, [load]);
  const refresh = useCallback(() => { setState(current => ({ ...current, loading: enabled })); load(); }, [enabled, load]);
  return { ...state, refresh, setUser: user => setState(current => ({ ...current, user })) };
}

export async function labLogout() {
  await fetch("/api/lab/logout", { method: "POST", cache: "no-store", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: "{}" });
}

export function LabLogin({ onLoggedIn, onUseSimulator }: { onLoggedIn: (user: LabUserInfo) => void; onUseSimulator?: () => void }) {
  const [id, setId] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit() {
    setBusy(true); setError("");
    try {
      const response = await fetch("/api/lab/login", {
        method: "POST", cache: "no-store", credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: id.trim(), password }),
      });
      const data: { user?: LabUserInfo; error?: { message?: string } } = await response.json().catch(() => ({}));
      if (!response.ok || !data.user) throw new Error(data.error?.message ?? "ログインできませんでした。");
      setPassword("");
      onLoggedIn(data.user);
    } catch (e) {
      setError(e instanceof Error ? e.message : "ログインできませんでした。");
      setPassword("");
    } finally { setBusy(false); }
  }

  return <section className="panel lab-login" aria-labelledby="lab-login-title">
    <div className="eyebrow">LIVE MODE / LOGIN</div>
    <h2 id="lab-login-title">実機モードにログインする</h2>
    <p>配布された ID とパスワードでログインすると、演習用Linux(Kali)の自分専用のアカウントに接続して、FLAG を探せます。ログインの有効期限は8時間です。</p>
    <form onSubmit={e => { e.preventDefault(); if (!busy) void submit(); }}>
      <fieldset disabled={busy}>
        <label htmlFor="lab-login-id">ID<input id="lab-login-id" value={id} onChange={e => setId(e.target.value)} autoComplete="username" required maxLength={16} autoCapitalize="none" spellCheck={false} /></label>
        <label htmlFor="lab-login-password"><KeyRound size={14} aria-hidden="true"/> パスワード<input id="lab-login-password" type="password" value={password} onChange={e => setPassword(e.target.value)} autoComplete="current-password" required maxLength={256} /></label>
        <button className="button primary" type="submit" disabled={busy || !id.trim() || !password}><LogIn size={15} aria-hidden="true"/>{busy ? "確認しています…" : "ログイン"}</button>
      </fieldset>
    </form>
    {error && <p role="alert" className="practice-error">{error}</p>}
    {onUseSimulator && <p><button type="button" className="text-link" onClick={onUseSimulator}>ログインせずに、模擬ターミナルの演習を続ける</button></p>}
  </section>;
}
