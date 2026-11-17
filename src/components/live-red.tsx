"use client";
// 実機モードの Red Team。実機ターミナル(Kali の自分のアカウント)で FLAG を探し、サーバーで判定して提出する。
// 進捗は、模擬モードとは別の保存キー(ユーザーの id ごと)に保存する。Blue Team と模擬の演習には影響しない。
import { useMemo, useState } from "react";
import dynamic from "next/dynamic";
import { CheckCircle2, Lock, LogOut, Play, RotateCcw } from "lucide-react";
import { aquaScenario } from "@/lib/scenarios/aqua";
import { clearLiveProgress, emptyLiveProgress, liveNextStage, liveReportComplete, liveScore, loadLiveProgress, saveLiveProgress, type LiveProgress } from "@/lib/live-flags/progress";
import { labLogout, type LabUserInfo } from "./lab-login";
import type { ReportFields } from "@/lib/scenarios/session-types";

const LiveTerminal = dynamic(() => import("./live-terminal"), { ssr: false, loading: () => <p className="live-terminal-loading" role="status">実機ターミナルを読み込んでいます…</p> });

const reportLabels: Record<keyof Omit<ReportFields, "impact">, string> = {
  observations: "観測結果・判断",
  evidence: "証拠・根拠",
  timeline: "UTCの時系列・実施手順",
  improvements: "改善案・復旧条件・残存リスク",
};
const reportKeys = Object.keys(reportLabels) as (keyof typeof reportLabels)[];
const emptyReport = (): ReportFields => ({ observations: "", evidence: "", timeline: "", improvements: "" });

export function LiveRed({ user, onLoggedOut, onUseSimulator }: { user: LabUserInfo; onLoggedOut: () => void; onUseSimulator: () => void }) {
  // このパネルはログインを確かめたあと、ブラウザでだけ表示する(親が key={user.id} で作り直す)ので、最初に保存済みの進捗を読む
  const [progress, setProgress] = useState<LiveProgress>(() => loadLiveProgress(user.id));
  const [selectedStage, setSelectedStage] = useState<string | null>(null);
  const [flag, setFlag] = useState("");
  const [ports, setPorts] = useState("");
  const [risk, setRisk] = useState("");
  const [permission, setPermission] = useState("");
  const [sourceIp, setSourceIp] = useState("");
  const [firstTime, setFirstTime] = useState("");
  const [report, setReport] = useState<ReportFields>(() => progress.report ?? emptyReport());
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const completed = progress.completedStages;
  const next = liveNextStage(completed);
  const selectedId = selectedStage && (completed.includes(selectedStage) || next === selectedStage) ? selectedStage : next ?? aquaScenario.redStages.at(-1)!.id;
  const stage = aquaScenario.redStages.find(s => s.id === selectedId)!;
  const activeStage = next === selectedId;
  const score = useMemo(() => liveScore(progress), [progress]);
  const flagsDone = completed.length;

  function store(nextProgress: LiveProgress) {
    setProgress(nextProgress);
    if (!saveLiveProgress(nextProgress)) setError("進捗をブラウザに保存できませんでした。サイトデータの保存を許可してください(提出そのものは受け付けられています)。");
  }

  async function submitFlag() {
    setBusy(true); setError(""); setMessage("");
    try {
      const evidence: Record<string, string> = { ports, risk, permission, sourceIp, firstEventTimestampUtc: firstTime };
      const response = await fetch("/api/lab/flag", {
        method: "POST", cache: "no-store", credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ stageId: selectedId, flag, evidence, receipts: progress.receipts }),
      });
      const data: { ok?: boolean; receipts?: string[]; completedStages?: string[]; error?: { code?: string; message?: string } } = await response.json().catch(() => ({}));
      if (!response.ok || !data.ok) throw new Error(`${data.error?.message ?? "提出できませんでした。"}${data.error?.code ? ` (${data.error.code})` : ""}`);
      store({ ...progress, receipts: data.receipts ?? progress.receipts, completedStages: data.completedStages ?? completed, report: progress.report });
      setFlag(""); setSelectedStage(null);
      setMessage(`${stage.title}を完了しました(FLAG ${(data.completedStages ?? completed).length} / 5)。`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "提出できませんでした。");
    } finally { setBusy(false); }
  }

  function saveReport() {
    store({ ...progress, report });
    setMessage("調査レポートを保存しました(このブラウザに保存されます)。");
  }

  async function logout() {
    setBusy(true);
    try { await labLogout(); onLoggedOut(); }
    finally { setBusy(false); }
  }

  return <div className="live-red">
    <section className="panel practice-progress live-red-header">
      <div>
        <strong>実機モード / {user.name}</strong>
        <p>FLAG {flagsDone} / 5 · Red Team {score.red} / {score.maxFlags + score.maxReport}点(FLAG {score.redFlags}/{score.maxFlags}・レポート {score.redReport}/{score.maxReport})</p>
        <small>ID: {user.id} · 進捗はこのブラウザに、ユーザーごとに保存されます(模擬モードの進捗とは別です)。</small>
      </div>
      <span className="live-red-actions">
        <button type="button" className="button secondary" disabled={busy} onClick={() => { if (window.confirm("実機モードの進捗(提出済みのFLAGとレポート)をこのブラウザから消します。FLAG はもう一度提出できます。よろしいですか?")) { clearLiveProgress(user.id); const fresh = emptyLiveProgress(user.id); setProgress(fresh); setReport(emptyReport()); setSelectedStage(null); setMessage("実機モードの進捗を初期化しました。"); } }}><RotateCcw size={14} aria-hidden="true"/>進捗をリセット</button>
        <button type="button" className="button secondary" disabled={busy} onClick={() => void logout()}><LogOut size={14} aria-hidden="true"/>ログアウト</button>
      </span>
    </section>
    <div className="practice-feedback" aria-live="polite">{message && <p role="status">{message}</p>}{error && <p role="alert" className="practice-error">{error}</p>}</div>
    <div className="lab-columns is-red">
      <aside className="lab-aside" aria-label="調査の進み具合">
        <div className="lab-aside-missions">
          <section className="panel mission-panel" aria-labelledby="live-missions-title">
            <h2 id="live-missions-title" className="mission-title">調査ステージ(実機)</h2>
            <p className="mission-summary">クリア {flagsDone}/5 <span aria-hidden="true">|</span> 得点 {score.redFlags}/{score.maxFlags}</p>
            <ol className="mission-list" aria-label="調査ステージを選択">{aquaScenario.redStages.map((item, i) => {
              const done = completed.includes(item.id);
              const unlocked = done || next === item.id;
              const status = done ? "done" : unlocked ? "active" : "locked";
              const Icon = done ? CheckCircle2 : unlocked ? Play : Lock;
              return <li key={item.id} className={`mission-row is-${status}`}><button type="button" disabled={!unlocked || busy} aria-pressed={selectedId === item.id} className={done ? "is-complete" : ""} onClick={() => { setSelectedStage(item.id); setFlag(""); setMessage(""); setError(""); }}>
                <span className="mission-num">0{i + 1}</span>
                <span className="mission-body"><strong>{item.title}</strong><small className="mission-sub">{item.skill}</small></span>
                <span className="mission-state"><Icon size={15} aria-hidden="true"/><small>{done ? "提出済み" : unlocked ? "調査中" : "未解放"}</small></span>
              </button></li>;
            })}</ol>
          </section>
        </div>
        <div className="lab-aside-status">
          <section className="panel terminal-observations">
            <div className="eyebrow">HINTS</div>
            <h3>ヒント</h3>
            <div className="aqua-hints">{stage.hints.map((hint, n) => <details key={hint}><summary>ヒント {n + 1}</summary><p>{hint}</p></details>)}</div>
            <p>実機モードでは、Kali の中で FLAG を見つけて提出します。模擬ターミナルは使いません。</p>
          </section>
        </div>
      </aside>
      <div className="lab-work">
        <section className="panel terminal-panel" aria-label="作業パネル">
          <section className="terminal-mission">
            <div><div className="eyebrow">STAGE {selectedId.slice(1)} / {stage.skill}</div><h2>{stage.title}：Kali のコマンドで手掛かりを探す</h2><p>{stage.studentTask}</p></div>
            <span className="terminal-mission-rule">読み取り調査 / 実機(自分のアカウント)</span>
          </section>
          <LiveTerminal stageId={selectedId} visible auth={{ userName: user.name }} onUseSimulator={onUseSimulator} />
        </section>
        <section className="panel aqua-report terminal-evidence-panel">
          <div className="eyebrow">EVIDENCE SUBMISSION</div>
          <h2>見つけた FLAG と証拠を提出する</h2>
          <p>記録する証拠：{stage.report}</p>
          {!activeStage && <p>このステージは提出済みです。実機ターミナルで再調査するか、左のステージを切り替えてください。</p>}
          {activeStage && <form className="practice-flag" onSubmit={e => { e.preventDefault(); if (!busy) void submitFlag(); }}><fieldset disabled={busy}><legend>FLAGと証拠を提出</legend>
            {stage.id === "S01" && <label htmlFor="live-ports">公開ポート（カンマ区切り）<input id="live-ports" value={ports} onChange={e => setPorts(e.target.value)} required /></label>}
            {stage.id === "S03" && <label htmlFor="live-risk">情報公開のリスク（10文字以上）<textarea id="live-risk" value={risk} minLength={10} maxLength={4000} onChange={e => setRisk(e.target.value)} required /></label>}
            {stage.id === "S04" && <label htmlFor="live-permission">ファイル権限（数値または権限表示）<input id="live-permission" value={permission} onChange={e => setPermission(e.target.value)} required /></label>}
            {stage.id === "S05" && <>
              <label htmlFor="live-source-ip">不審な送信元IP<input id="live-source-ip" value={sourceIp} onChange={e => setSourceIp(e.target.value)} required /></label>
              <label htmlFor="live-first-time">最初の401のUTC時刻（ISO 8601）<input id="live-first-time" value={firstTime} placeholder="YYYY-MM-DDTHH:mm:ssZ" onChange={e => setFirstTime(e.target.value)} required /></label>
            </>}
            <label htmlFor={`live-flag-${stage.id}`}>実機で見つけた FLAG<input id={`live-flag-${stage.id}`} value={flag} onChange={e => setFlag(e.target.value)} required autoComplete="off" maxLength={160} /></label>
            <button className="button primary" type="submit" disabled={busy || !flag.trim()}>FLAGを提出</button>
          </fieldset></form>}
        </section>
        <div className="lab-below">
          <form className="panel aqua-report practice-report" onSubmit={e => { e.preventDefault(); saveReport(); }}>
            <h2>調査レポート / Red Team(実機)</h2>
            <p>{liveReportComplete(progress.report) ? "✓ 保存済みです。内容を更新して保存し直せます。" : "各項目10文字以上で記録してください。保存ボタンを押した時点で、このブラウザに保存します。"}</p>
            {flagsDone < 5 && <p className="judgment-lock-reason" role="note">🔒 5つのFLAGを提出すると入力できます。項目は先に確認できます。</p>}
            <fieldset disabled={flagsDone < 5 || busy}>
              {reportKeys.map(key => <label key={key} htmlFor={`live-report-${key}`}>{reportLabels[key]}<textarea id={`live-report-${key}`} value={report[key] ?? ""} minLength={10} maxLength={4000} required rows={3} onChange={e => setReport({ ...report, [key]: e.target.value })} /><small className="blue-help">{(report[key] ?? "").trim().length} 文字{(report[key] ?? "").trim().length < 10 ? "(10文字以上)" : " ✓"}</small></label>)}
              <button className="button primary" type="submit" disabled={flagsDone < 5 || busy}>調査レポートを保存</button>
            </fieldset>
          </form>
          <section className="panel aqua-report">
            <h2>Blue Team と模擬の演習</h2>
            <p>Blue Team(防御)は実機に接続しません。これまでどおり、上の「Blue Team」タブのブラウザ演習で行います。Blue Team の解放条件(模擬の5FLAGと調査レポート)は変わりません。</p>
            <button type="button" className="button secondary" onClick={onUseSimulator}>模擬ターミナルの演習に切り替える</button>
          </section>
        </div>
      </div>
    </div>
  </div>;
}
