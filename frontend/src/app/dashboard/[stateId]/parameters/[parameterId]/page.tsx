"use client";

import { useEffect, useState, useCallback } from "react";
import { useParams, useRouter } from "next/navigation";
import Link from "next/link";
import {
  getState, getParameters, deleteParameter, updateParameter, getSimulations, loadExternalValues, simulateState,
  type StateRead, type ParameterRead,
} from "@/lib/api";
import {
  getAccessToken, clearAccessToken, logoutSession, formatNumber, compactNumber, tokenizeOperation,
  useUnitSymbols, unitSymbol, axisSize, coordinates, coordinateLabel, sameCoordinate, valueAt, nestValues, componentsOf,
} from "@/lib/utils";
import { Shell, EditVariableModal, ConnectSourceModal, NoticeToast, InfoButton, AIChatWidget } from "@/lib/components";

/** A parameter over 8 × 10 has eighty trajectories. Averaging them would invent a number the model
 *  never produced and hide the spread the axes exist to express; drawing all eighty at once is
 *  unreadable. So the default is the band they span, and you can unfold the individual lines. */
function Sparkline({ name, series, color }: { name: string; series: number[][]; color: string }) {
  const [hover, setHover] = useState<number | null>(null);
  const [unfolded, setUnfolded] = useState(false);
  const n = series[0]?.length ?? 0;
  if (!series.length || n < 2) return null;

  const W = 200, H = 120, PL = 4, PR = 6, PT = 16, PB = 30;
  const iW = W - PL - PR, iH = H - PT - PB;
  const every = series.flat();
  const mn = Math.min(...every), mx = Math.max(...every);
  const rng = mx - mn || 1;
  // Nothing moves and nothing differs: one flat line is the whole truth, so the axis says one
  // number instead of the same number twice, and there is nothing to unfold.
  const flat = mx === mn;
  const identical = series.every(s => s.every((v, i) => v === series[0][i]));
  const gradId = `sg-${name.replace(/\W/g, "")}`;
  const px = (i: number) => PL + (i / (n - 1)) * iW;
  const py = (v: number) => PT + iH - ((v - mn) / rng) * iH;
  const atStep = (i: number) => series.map(s => s[i]);
  // The envelope: the lowest and highest any component reaches at each step.
  const lowerAt = (i: number) => Math.min(...atStep(i));
  const upperAt = (i: number) => Math.max(...atStep(i));
  const pts = series[0].map((v, i) => `${px(i).toFixed(1)},${py(v).toFixed(1)}`);
  const band = series.length > 1
    ? [
        ...Array.from({ length: n }, (_, i) => `${px(i).toFixed(1)},${py(upperAt(i)).toFixed(1)}`),
        ...Array.from({ length: n }, (_, i) => `${px(n - 1 - i).toFixed(1)},${py(lowerAt(n - 1 - i)).toFixed(1)}`),
      ].join(" ")
    : null;

  return (
    <div className="select-none flex" onMouseLeave={() => setHover(null)}>
      {/* Y-axis labels in HTML to avoid SVG stretch distortion */}
      <div className={`flex-none flex flex-col pr-1.5 ${flat ? "justify-end" : "justify-between"}`} style={{ width: 34, height: H, paddingTop: PT, paddingBottom: PB }}>
        {!flat && <span className="text-[7px] leading-none text-right block font-mono" style={{ color: "rgba(var(--fg-rgb),0.55)" }}>{formatNumber(mx)}</span>}
        <span className="text-[7px] leading-none text-right block font-mono" style={{ color: "rgba(var(--fg-rgb),0.55)" }}>{formatNumber(mn)}</span>
      </div>
      <div className="flex-1 relative">
        <svg
          style={{ display: "block", width: "100%", height: H }}
          viewBox={`0 0 ${W} ${H}`}
          preserveAspectRatio="none"
          onMouseMove={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            const i = Math.round(((e.clientX - r.left) / r.width * W - PL) / iW * (n - 1));
            setHover(Math.max(0, Math.min(n - 1, i)));
          }}
        >
          <defs>
            <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={color} stopOpacity="0.18" />
              <stop offset="100%" stopColor={color} stopOpacity="0.01" />
            </linearGradient>
          </defs>
          <line x1={PL} y1={py((mx + mn) / 2)} x2={PL + iW} y2={py((mx + mn) / 2)} stroke="rgba(var(--fg-rgb),0.05)" strokeWidth="0.5" />
          <line x1={PL} y1={PT} x2={PL} y2={PT + iH} stroke="rgba(var(--fg-rgb),0.10)" strokeWidth="0.8" />
          <line x1={PL} y1={PT + iH} x2={PL + iW} y2={PT + iH} stroke="rgba(var(--fg-rgb),0.10)" strokeWidth="0.8" />
          <text x={PL} y={H - 3} textAnchor="start" fontSize="6" fill="rgba(var(--fg-rgb),0.55)">step 0</text>
          <text x={PL + iW} y={H - 3} textAnchor="end" fontSize="6" fill="rgba(var(--fg-rgb),0.55)">step {n - 1}</text>
          {band
            ? <polygon points={band} fill={`url(#${gradId})`} />
            : <path d={`M${px(0).toFixed(1)},${PT + iH} ${pts.join(" ")} L${px(n - 1).toFixed(1)},${PT + iH} Z`} fill={`url(#${gradId})`} />}
          {/* Collapsed, a shaped parameter shows only the edges of its band; unfolded, every component. */}
          {(unfolded || series.length === 1
            ? series
            : [Array.from({ length: n }, (_, i) => lowerAt(i)), Array.from({ length: n }, (_, i) => upperAt(i))]
          ).map((s, k) => (
            <path
              key={k}
              d={`M${s.map((v, i) => `${px(i).toFixed(1)},${py(v).toFixed(1)}`).join("L")}`}
              fill="none"
              stroke={color}
              strokeWidth={unfolded && series.length > 1 ? 0.6 : 1.4}
              strokeOpacity={unfolded && series.length > 1 ? 0.35 : 0.95}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          ))}
          {hover !== null && (
            <>
              <line x1={px(hover)} y1={PT} x2={px(hover)} y2={PT + iH} stroke="rgba(var(--fg-rgb),0.18)" strokeWidth="0.8" strokeDasharray="2 2" />
              {series.length === 1 && (
                <>
                  <circle cx={px(hover)} cy={py(series[0][hover])} r="4" fill={color} opacity="0.15" />
                  <circle cx={px(hover)} cy={py(series[0][hover])} r="2.5" fill={color} opacity="0.9" />
                </>
              )}
            </>
          )}
        </svg>
        {hover !== null && (
          <div className="absolute top-0 right-0 pointer-events-none flex items-baseline gap-1">
            <span className="text-[8px] font-mono text-white/25">step {hover}</span>
            <span className="text-[9px] font-mono font-semibold tabular-nums" style={{ color }}>
              {series.length === 1
                ? formatNumber(series[0][hover])
                : `${formatNumber(lowerAt(hover))} – ${formatNumber(upperAt(hover))}`}
            </span>
          </div>
        )}
        {/* Only worth offering when the components actually differ — unfolding identical ones just
            redraws the same line eighty times. */}
        {series.length > 1 && !identical && (
          <button
            type="button"
            onClick={() => setUnfolded(u => !u)}
            className="absolute top-0 left-0 text-[8px] font-mono px-1.5 py-0.5 rounded transition-colors"
            style={{ color: "rgba(var(--fg-rgb),0.45)", background: "rgba(var(--fg-rgb),0.04)", border: "1px solid rgba(var(--fg-rgb),0.08)" }}
            title={unfolded ? "Show only the range the components span" : "Draw every component separately"}
          >
            {unfolded ? "▾ range" : `▸ ${series.length} components`}
          </button>
        )}
        {series.length > 1 && identical && (
          <span
            className="absolute top-0 left-0 text-[8px] font-mono px-1.5 py-0.5"
            style={{ color: "rgba(var(--fg-rgb),0.3)" }}
            title="Every component of this parameter follows the same trajectory"
          >
            {series.length} identical components
          </span>
        )}
      </div>
    </div>
  );
}

export default function ParameterDetailPage() {
  const params = useParams();
  const router = useRouter();
  const stateId = Number(params.stateId);
  const variableId = Number(params.parameterId);

  const [state, setState] = useState<StateRead | null>(null);
  const [variable, setVariable] = useState<ParameterRead | null>(null);
  const [allParameters, setAllParameters] = useState<ParameterRead[]>([]);
  const unitSymbols = useUnitSymbols();
  const [simHistory, setSimHistory] = useState<Record<string, unknown[]> | null>(null);
  const [editing, setEditing] = useState(false);
  const [connectingSource, setConnectingSource] = useState(false);
  const [connectingSourceCoordinate, setConnectingSourceCoordinate] = useState<number[] | undefined>(undefined);
  const [showSourceInfo, setShowSourceInfo] = useState(false);
  const [syncBusy, setSyncBusy] = useState(false);
  const [syncToast, setSyncToast] = useState<{ tone: "success" | "error"; message: string } | null>(null);
  const [openFormulaId, setOpenFormulaId] = useState<number | null>(null);
  // Edits in flight, keyed by coordinate ("0,1"). Empty means nothing has been touched.
  const [dimValues, setDimValues] = useState<Record<string, string>>({});
  const [dimValuesBusy, setDimValuesBusy] = useState(false);
  // Held briefly after a successful write, so a save that happens on blur still reports itself.
  const [justSaved, setJustSaved] = useState(false);
  const [dimValuesOpen, setDimValuesOpen] = useState(false);
  // Which branches of the axis tree are expanded, keyed by the coordinate prefix ("0" , "0,1").
  const [openBranches, setOpenBranches] = useState<Set<string>>(new Set());
  const [trajectory, setTrajectory] = useState<number[][] | null>(null);
  const [trajectoryError, setTrajectoryError] = useState<string | null>(null);

  const handleAuthError = useCallback(async () => {
    clearAccessToken();
    try { if (typeof logoutSession === "function") await logoutSession(); } catch {}
    router.replace("/");
  }, [router]);

  const load = useCallback(async () => {
    if (!getAccessToken()) { await handleAuthError(); return; }
    const [sRes, paramsRes, simRes] = await Promise.all([
      getState({ path: { state_id: stateId } }),
      getParameters({ query: { state_id: stateId } }),
      getSimulations({ query: { state_id: stateId } }),
    ]);
    if ([sRes, paramsRes].some(r => r.response?.status === 401 || r.response?.status === 403)) {
      await handleAuthError(); return;
    }
    setState(sRes.data ?? null);
    const parameters = paramsRes.data ?? [];
    setAllParameters(parameters);
    setVariable(parameters.find(p => p.id === variableId) ?? null);
    const sims = (simRes.data ?? []) as Array<{ results?: { history?: Record<string, unknown[]> } }>;
    const lastSim = sims.filter(s => s.results?.history).at(-1);
    if (lastSim?.results?.history) setSimHistory(lastSim.results.history); else setSimHistory(null);
  }, [stateId, variableId, handleAuthError]);

  useEffect(() => { void load(); }, [load]);

  // Trajectory for the mini-chart: reuse this parameter's history from the latest run if present,
  // otherwise a default 21-step projection (ephemeral — not persisted). n-dim values collapse to a mean.
  useEffect(() => {
    const name = variable?.name;
    if (!name) return;
    let cancelled = false;
    // A step's value nests one level per axis. Transpose the history into one series per component,
    // in the flat order the engine lays them out, so every trajectory is kept.
    const toSeries = (history: unknown[]): number[][] => {
      const perStep = history.map(componentsOf);
      const width = Math.max(...perStep.map(s => s.length));
      return Array.from({ length: width }, (_, k) => perStep.map(step => step[k] ?? step[0]));
    };
    (async () => {
      if (!cancelled) setTrajectoryError(null);
      const existing = simHistory?.[name];
      if (existing && existing.length >= 2) { if (!cancelled) setTrajectory(toSeries(existing)); return; }
      try {
        const res = await simulateState({ body: { state_id: stateId, steps: 21, save: false } });
        if (cancelled) return;
        if (res.error) { setTrajectory(null); setTrajectoryError((res.error as { detail?: string })?.detail ?? "the model couldn't simulate"); return; }
        const projected = res.data?.history?.[name] as unknown[] | undefined;
        if (projected && projected.length >= 2) { setTrajectory(toSeries(projected)); }
        else { setTrajectory(null); setTrajectoryError("no trajectory returned"); }
      } catch { if (!cancelled) { setTrajectory(null); setTrajectoryError("the model couldn't simulate"); } }
    })();
    return () => { cancelled = true; };
  }, [variable?.name, simHistory, stateId]);

  if (!state || !variable) return (
    <Shell><div className="py-20 text-center text-white/40 text-sm">Loading…</div></Shell>
  );

  // Axes multiply: a model over 3 regions and 4 products gives every parameter 12 components.
  const axes = state.axes ?? [];
  const flatDim = axes.reduce((total, axis) => total * (axis.size ?? 1), 1);
  const isComputed = !!variable.operation;
  // Whether the value you set is the value the run uses. A formula that does not name this
  // parameter overwrites it on the first step, so there is nothing to set; anything else — no
  // formula at all, or one that reads its own past — keeps it.
  const valueIsOwn = !isComputed || variable.stateful;
  // Reads through however many axes the value nests over. Taking `value[0]` handled one level and
  // gave NaN on two — a nested row is not a number — so a shaped parameter showed no value at all.
  const scalarValue = valueAt(variable.value, []);
  const scalarDeviation = typeof variable.deviation === "number" ? variable.deviation : 0;
  const scalarDataSource = Array.isArray(variable.data_source) ? null : (variable.data_source ?? null);
  const hasAnyDataSource = Array.isArray(variable.data_source) ? variable.data_source.length > 0 : !!variable.data_source;
  const referencedParameters = isComputed
    ? allParameters.filter(p => p.id !== variableId && new RegExp(`(?<![a-zA-Z0-9_])${p.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![a-zA-Z0-9_])`).test(variable.operation!))
    : [];

  return (
    <Shell crumbs={[{ label: "Master Panel", href: "/os" }, { label: "Models", href: "/dashboard" }, { label: state.name, href: `/dashboard/${stateId}` }, { label: "Parameters", href: `/dashboard/${stateId}/parameters` }, { label: variable.name }]}>
      <NoticeToast
        message={syncToast?.message ?? null}
        tone={syncToast?.tone ?? "success"}
        onClose={() => setSyncToast(null)}
        autoCloseMs={syncToast?.tone === "success" ? 5000 : 20000}
      />
      <div className="h-full overflow-y-auto">
        <div className="mx-auto max-w-2xl px-4 sm:px-8 pt-8 pb-24">

          {/* Header */}
          <div className="flex items-start justify-between mb-6">
            <div>
              <div className="flex items-center gap-2 mb-1.5">
                <span className="text-[9px] font-bold uppercase tracking-widest px-1.5 py-0.5 rounded" style={{ background: "rgba(var(--c-amber-rgb),0.08)", color: "rgba(var(--c-amber-rgb),0.75)", border: "1px solid rgba(var(--c-amber-rgb),0.18)" }}>
                  Parameter
                </span>
                {variable.stateful && (
                  <span className="text-[11px] leading-none font-mono" style={{ color: "rgba(var(--c-amber-rgb),0.9)" }} title="Its formula names it, so each step builds on the one before">↻</span>
                )}
              </div>
              <h1 className="text-2xl font-bold text-white tracking-tight">
                {variable.name}
                {unitSymbol(variable.unit, unitSymbols) && (
                  <span className="ml-1.5 text-base font-normal text-white/30">({unitSymbol(variable.unit, unitSymbols)})</span>
                )}
              </h1>
            </div>
            <div className="flex items-center gap-1.5 shrink-0 mt-1">
              {valueIsOwn && flatDim === 1 && (
                <button
                  onClick={() => setConnectingSource(true)}
                  title="Connect data source"
                  className={`h-7 w-7 flex items-center justify-center rounded-lg border transition-all ${hasAnyDataSource ? "" : "border-white/10 text-white/40 hover:text-white hover:border-white/25"}`}
                  style={hasAnyDataSource ? { border: "1px solid rgba(var(--c-teal-rgb),0.45)", color: "rgba(var(--c-teal-rgb),0.9)", background: "rgba(var(--c-teal-rgb),0.08)" } : undefined}
                >
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/>
                    <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>
                  </svg>
                </button>
              )}
              <button
                onClick={() => setEditing(true)}
                className="h-7 w-7 flex items-center justify-center rounded-lg border border-white/10 text-white/40 hover:text-white hover:border-white/25 transition-all"
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
              </button>
              <button
                onClick={async () => {
                  await deleteParameter({ path: { parameter_id: variable.id } });
                  router.push(`/dashboard/${stateId}/parameters`);
                }}
                className="h-7 w-7 flex items-center justify-center rounded-lg border border-red-500/[0.12] text-red-400/40 hover:text-red-400 hover:border-red-500/30 transition-all"
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>
              </button>
            </div>
          </div>

          {/* The value — shown when it is the parameter's own */}
          {valueIsOwn && (
            <div className="flex items-center gap-6 mb-6 pb-6 border-b border-white/[0.06]">
              <div>
                {/* What this number IS depends on the formula, so the label says which. A parameter
                    that names itself builds on this one; one with no formula holds it at every
                    step. "Default" said neither. */}
                <p className="text-[8px] font-bold uppercase tracking-widest mb-0.5" style={{ color: "rgba(var(--c-amber-rgb),0.7)" }}>
                  {variable.stateful ? "Initial value" : "Value"}
                </p>
                {/* One number when every component agrees — which is the normal case, since a
                    single value broadcasts across the whole shape until someone edits a cell — and
                    the range when they do not, because there is no one number to name. */}
                <p className="text-[18px] font-bold font-mono tabular-nums" style={{ color: "rgba(var(--c-amber-rgb),1)" }}>
                  {(() => {
                    const components = componentsOf(variable.value);
                    const low = Math.min(...components), high = Math.max(...components);
                    return low === high ? compactNumber(low) : `${compactNumber(low)} – ${compactNumber(high)}`;
                  })()}
                </p>
                {hasAnyDataSource && flatDim === 1 && (
                  <div className="relative inline-flex items-center gap-1.5 mt-1">
                    {showSourceInfo && scalarDataSource && (
                      <>
                        <div className="fixed inset-0 z-40" onClick={() => setShowSourceInfo(false)} />
                        <div className="absolute left-0 top-full mt-1.5 z-50 w-64 rounded-xl px-3.5 py-3 space-y-2" style={{ background: "var(--bg-overlay)", border: "1px solid rgba(var(--fg-rgb),0.1)", boxShadow: "0 8px 32px rgba(0,0,0,0.5)" }}>
                          <p className="text-[9px] font-bold uppercase tracking-widest" style={{ color: "rgba(var(--fg-rgb),0.4)" }}>Data source</p>
                          <div className="space-y-1.5">
                            <div>
                              <p className="text-[9px] font-semibold uppercase tracking-widest mb-0.5" style={{ color: "rgba(var(--fg-rgb),0.35)" }}>URL</p>
                              <p className="text-[11px] font-mono break-all" style={{ color: "rgba(var(--fg-rgb),0.75)" }}>{scalarDataSource.url}</p>
                            </div>
                            {scalarDataSource.json_path && (
                              <div>
                                <p className="text-[9px] font-semibold uppercase tracking-widest mb-0.5" style={{ color: "rgba(var(--fg-rgb),0.35)" }}>JSON path</p>
                                <p className="text-[11px] font-mono" style={{ color: "rgba(var(--fg-rgb),0.75)" }}>{scalarDataSource.json_path}</p>
                              </div>
                            )}
                          </div>
                        </div>
                      </>
                    )}
                    <button
                      type="button"
                      onClick={() => setShowSourceInfo(v => !v)}
                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[9px] font-semibold transition-opacity hover:opacity-80"
                      style={{ background: "rgba(var(--c-teal-rgb),0.12)", border: "1px solid rgba(var(--c-teal-rgb),0.35)", color: "rgba(var(--c-teal-rgb),1)" }}
                    >
                      <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/>
                        <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>
                      </svg>
                      {Array.isArray(variable.data_source)
                        ? `${variable.data_source.length} sources`
                        : (() => { try { const h = new URL(scalarDataSource?.url ?? "").hostname; return h.split(".").at(-2) ?? h; } catch { return "live"; } })()}
                    </button>
                    <button
                      type="button"
                      title="Fetch latest value from data source"
                      disabled={syncBusy}
                      onClick={async () => {
                        setSyncBusy(true); setSyncToast(null);
                        const { data } = await loadExternalValues({ path: { state_id: stateId } });
                        const hit = data?.find(r => r.name === variable.name);
                        if (hit?.status === "error") {
                          setSyncToast({ tone: "error", message: hit.error ?? "Fetch failed" });
                        } else if (hit?.status === "ok" && hit.value != null) {
                          setVariable(prev => prev ? { ...prev, value: hit.value! } : prev);
                          setSyncToast({ tone: "success", message: `Fetched ${hit.value}` });
                        } else {
                          setSyncToast({ tone: "error", message: "No data returned from source" });
                        }
                        setSyncBusy(false);
                      }}
                      className="h-5 w-5 flex items-center justify-center rounded transition-all disabled:opacity-40"
                      style={{ color: "rgba(var(--c-teal-rgb),0.6)" }}
                      onMouseEnter={(e) => (e.currentTarget.style.color = "rgba(var(--c-teal-rgb),1)")}
                      onMouseLeave={(e) => (e.currentTarget.style.color = "rgba(var(--c-teal-rgb),0.6)")}
                    >
                      {syncBusy ? (
                        <svg className="animate-spin h-3 w-3" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none" /><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" /></svg>
                      ) : (
                        <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/></svg>
                      )}
                    </button>
                  </div>
                )}
              </div>
              <div className="w-px h-7 bg-white/[0.06]" />
              <div>
                <p className="text-[8px] font-bold uppercase tracking-widest text-white/50 mb-0.5">Deviation</p>
                <p className="text-[18px] font-bold font-mono text-white/55 tabular-nums">±{Math.round(scalarDeviation * 100)}%</p>
              </div>
            </div>
          )}

          {/* Projection — how this parameter evolves over a default 21-step run */}
          {trajectory && (trajectory[0]?.length ?? 0) >= 2 ? (
            <div className="mb-6 pb-6 border-b border-white/[0.06]">
              <p className="text-[8px] font-bold uppercase tracking-widest mb-2 ml-8" style={{ color: "rgba(var(--fg-rgb),0.5)" }}>
                Projection <span className="font-normal opacity-60">· {trajectory[0].length - 1} steps</span>
              </p>
              <div className="max-w-[300px] ml-8">
                <Sparkline name={variable.name} series={trajectory} color="rgba(var(--c-amber-rgb),0.9)" />
              </div>
            </div>
          ) : trajectoryError ? (
            <div className="mb-6 pb-6 border-b border-white/[0.06]">
              <p className="text-[8px] font-bold uppercase tracking-widest mb-1" style={{ color: "rgba(var(--fg-rgb),0.5)" }}>Projection</p>
              <p className="text-[10px] font-mono" style={{ color: "rgba(var(--c-neg-rgb),0.7)" }}>Unavailable — {trajectoryError}</p>
            </div>
          ) : null}

          {/* Per-component values — one per coordinate of the model's axes. Shown whenever the value
              survives the first step: with no formula it is held throughout, and with one that names
              this parameter it is what each component starts from. A formula that does not name it
              overwrites the value immediately, so there is nothing to set. */}
          {flatDim > 1 && valueIsOwn && (() => {
            const v = variable!;
            const cells = coordinates(axes);
            const baseScalar = valueAt(v.value, []);

            const key = (coordinate: number[]) => coordinate.join(",");
            const getVal = (coordinate: number[]) =>
              dimValues[key(coordinate)] ?? String(valueAt(v.value, coordinate));

            const allSameAsScalar = cells.every(c => parseFloat(getVal(c)) === baseScalar);

            // What a cell is worth once typed. `|| baseScalar` was wrong: zero is falsy, so typing
            // 0 into a component silently reverted it to the parameter's own value.
            const numberAt = (coordinate: number[]) => {
              const typed = parseFloat(getVal(coordinate));
              return Number.isFinite(typed) ? typed : baseScalar;
            };

            async function saveDimValues() {
              // Called on every blur, including blurs that changed nothing — leaving a field you
              // only looked at must not write to the model.
              if (Object.keys(dimValues).length === 0 || dimValuesBusy) return;
              setDimValuesBusy(true);
              // All components equal collapses back to a single number: the engine repeats one
              // value across every component, so storing the grid would be noise.
              const allSame = cells.every(c => numberAt(c) === numberAt(cells[0]));
              const resolved = nestValues(axes, numberAt);
              const { error } = await updateParameter({
                path: { parameter_id: v.id },
                body: { value: allSame ? numberAt(cells[0]) : (resolved as number[]) },
              });
              setDimValuesBusy(false);
              // Clearing the edits on a failed save is how a value appeared to revert with nothing
              // said: the typing was thrown away and the reload put the old number back.
              if (error) {
                setSyncToast({ tone: "error", message: (error as { detail?: string })?.detail ?? "Could not save these values." });
                return;
              }
              setDimValues({});
              setJustSaved(true);
              window.setTimeout(() => setJustSaved(false), 1600);
              await load();
            }

            const isDirty = Object.keys(dimValues).length > 0;

            return (
              <div className="mb-6" style={{ border: `1px solid ${isDirty ? "rgba(var(--c-amber-rgb),0.35)" : "rgba(var(--fg-rgb),0.08)"}`, borderRadius: "10px", overflow: "hidden", transition: "border-color 150ms" }}>
                {/* The header carries the save, not the foot of the tree. With eight regimes open
                    the foot is hundreds of pixels below the cell being edited, so a reader typed a
                    value, saw it accepted, scrolled away and lost it — the edit was never sent
                    because the button that sends it was off screen. Here it is beside the thing
                    being edited, and it says how many cells are waiting. */}
                <div className="w-full flex items-center gap-2 px-3 py-2"
                     style={{ background: isDirty ? "rgba(var(--c-amber-rgb),0.06)" : "rgba(var(--fg-rgb),0.02)" }}>
                  <button
                    type="button"
                    onClick={() => setDimValuesOpen(v => !v)}
                    className="flex-1 flex items-center justify-between text-[11px] font-semibold uppercase tracking-widest transition-colors duration-150"
                    style={{ color: "rgba(var(--fg-rgb),0.5)" }}
                  >
                    <span className="flex items-center gap-2">
                      Per-component values
                      {/* The model's shape, so you can see what this parameter spans without opening it. */}
                      <span className="font-mono normal-case tracking-normal text-[10px]" style={{ color: "rgba(var(--fg-rgb),0.35)" }}>
                        {axes.map(a => `${a.name} ${axisSize(a)}`).join(" × ")}
                      </span>
                      {!allSameAsScalar && <span title="Some components differ from the default" style={{ color: "rgba(var(--c-amber-rgb),0.8)" }}>·</span>}
                    </span>
                    <span style={{ opacity: 0.4 }}>{dimValuesOpen ? "▲" : "▼"}</span>
                  </button>
                  {/* Editing a cell IS the instruction to change it, so there is nothing to confirm
                      — the value commits when the reader leaves the field. All this says is which
                      of the three states the block is in, so a save is never silent either way. */}
                  {(dimValuesBusy || isDirty || justSaved) && (
                    <span className="text-[10px] whitespace-nowrap shrink-0"
                          style={{ color: dimValuesBusy || isDirty ? "rgba(var(--c-amber-rgb),0.8)" : "rgba(var(--c-pos-rgb),0.85)" }}>
                      {dimValuesBusy ? "Saving…" : isDirty ? "Unsaved" : "Saved"}
                    </span>
                  )}
                </div>
                {dimValuesOpen && (() => {
                  // One level per axis: the last carries the inputs, the rest expand into the next.
                  const under = (prefix: number[]) =>
                    cells.filter(c => prefix.every((index, depth) => c[depth] === index));
                  const summarise = (prefix: number[]) => {
                    const values = under(prefix).map(c => parseFloat(getVal(c)) || baseScalar);
                    const min = Math.min(...values), max = Math.max(...values);
                    return min === max ? compactNumber(min) : `${compactNumber(min)} – ${compactNumber(max)}`;
                  };

                  const renderAxis = (prefix: number[]): React.ReactNode => {
                    const depth = prefix.length;
                    const axis = axes[depth];
                    const isLeafAxis = depth === axes.length - 1;
                    return (
                      <div style={depth === 0 ? undefined : { marginLeft: 10, paddingLeft: 8, borderLeft: "1px solid rgba(var(--fg-rgb),0.07)" }}>
                        <p className="text-[8px] font-bold uppercase tracking-widest pt-1.5 pb-0.5" style={{ color: "rgba(var(--fg-rgb),0.3)" }}>
                          {axis.name}
                        </p>
                        {Array.from({ length: axisSize(axis) }, (_, index) => {
                          const cell = [...prefix, index];
                          const branchKey = key(cell);
                          const label = axis.labels?.[index] ?? `${index + 1}`;

                          if (!isLeafAxis) {
                            const isOpen = openBranches.has(branchKey);
                            return (
                              <div key={branchKey}>
                                <button
                                  type="button"
                                  onClick={() => setOpenBranches(prev => {
                                    const next = new Set(prev);
                                    if (next.has(branchKey)) next.delete(branchKey); else next.add(branchKey);
                                    return next;
                                  })}
                                  className="w-full flex items-center justify-between gap-2 py-1 text-left"
                                >
                                  <span className="flex items-center gap-1.5 min-w-0">
                                    <span className="text-[9px] shrink-0" style={{ color: "rgba(var(--fg-rgb),0.35)" }}>{isOpen ? "▾" : "▸"}</span>
                                    <span className="text-[12px] truncate" style={{ color: "rgba(var(--fg-rgb),0.7)" }}>{label}</span>
                                  </span>
                                  <span className="text-[11px] font-mono shrink-0" style={{ color: "rgba(var(--c-amber-rgb),0.7)" }}>{summarise(cell)}</span>
                                </button>
                                {isOpen && renderAxis(cell)}
                              </div>
                            );
                          }

                          const isConnected = Array.isArray(v.data_source) && v.data_source.some(ds => sameCoordinate(ds.coordinate, cell));
                          return (
                            <div key={branchKey} className="flex items-center justify-between gap-2 py-1">
                              <span className="text-[12px] truncate" style={{ color: "rgba(var(--fg-rgb),0.55)" }}>{label}</span>
                              <div className="flex items-center gap-1.5 shrink-0">
                                <button
                                  type="button"
                                  title="Connect data source"
                                  onClick={() => { setConnectingSource(true); setConnectingSourceCoordinate(cell); }}
                                  className="h-[22px] w-[22px] flex items-center justify-center rounded transition-all"
                                  style={isConnected
                                    ? { border: "1px solid rgba(var(--c-teal-rgb),0.45)", color: "rgba(var(--c-teal-rgb),0.9)", background: "rgba(var(--c-teal-rgb),0.10)" }
                                    : { border: "1px solid rgba(var(--fg-rgb),0.08)", color: "rgba(var(--fg-rgb),0.25)" }}
                                >
                                  <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                                    <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/>
                                    <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>
                                  </svg>
                                </button>
                                <input
                                  type="number"
                                  step="any"
                                  value={getVal(cell)}
                                  onChange={(e) => setDimValues(prev => ({ ...prev, [branchKey]: e.target.value }))}
                                  // Leaving the field is the commit. Enter commits too, for a
                                  // reader typing through several cells without reaching for the
                                  // mouse; Escape puts the cell back the way it was.
                                  onBlur={() => { void saveDimValues(); }}
                                  onKeyDown={(e) => {
                                    if (e.key === "Enter") e.currentTarget.blur();
                                    if (e.key === "Escape") {
                                      setDimValues(prev => { const next = { ...prev }; delete next[branchKey]; return next; });
                                      e.currentTarget.blur();
                                    }
                                  }}
                                  className="w-24 h-[26px] rounded-lg px-2 text-[12px] font-mono text-right"
                                  // A typed cell reads as changed until it is saved, so nothing
                                  // edited can quietly look like it is already stored.
                                  style={dimValues[branchKey] !== undefined
                                    ? { background: "rgba(var(--c-amber-rgb),0.10)", border: "1px solid rgba(var(--c-amber-rgb),0.45)", color: "rgba(var(--c-amber-rgb),0.95)" }
                                    : { background: "rgba(var(--fg-rgb),0.04)", border: "1px solid rgba(var(--fg-rgb),0.08)", color: "rgba(var(--fg-rgb),0.9)" }}
                                />
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    );
                  };

                  return (
                    <div className="px-3 py-2 space-y-0">
                      <p className="text-[10px] leading-relaxed mb-1" style={{ color: "rgba(var(--fg-rgb),0.4)" }}>
                        {variable.stateful
                          ? <>The initial value of each component. The formula above is the same for all of them — what differs per coordinate is the value it builds from. Set only the ones that differ; each saves as you leave it.</>
                          : <>Every component takes the parameter&apos;s own value. Set only the ones that differ; each saves as you leave it.</>}
                      </p>
                      {renderAxis([])}
                    </div>
                  );
                })()}
              </div>
            );
          })()}

          {/* Operation — computed only */}
          {isComputed && (
            <div className="mb-6 rounded-xl px-4 py-3" style={{ background: "transparent", border: "1px solid rgba(var(--c-amber-rgb),0.20)" }}>
              <p className="text-[8px] font-bold uppercase tracking-widest mb-2" style={{ color: "rgba(var(--c-amber-rgb),0.55)" }}>Operation</p>
              <code className="text-[12px] font-mono leading-relaxed whitespace-pre-wrap break-all" style={{ color: "rgba(var(--c-amber-rgb),0.92)" }}>
                {tokenizeOperation(variable.operation!, allParameters).map((t: { text: string; color?: string }, i: number) => (
                  <span key={i} style={t.color ? { color: t.color } : undefined}>{t.text}</span>
                ))}
              </code>
            </div>
          )}

          {/* Description */}
          {variable.description && (
            <div className="mb-6">
              <p className="text-[9px] font-bold uppercase tracking-widest mb-2" style={{ color: "rgba(var(--fg-rgb),0.45)" }}>Description</p>
              <p className="text-[13px] leading-relaxed" style={{ color: "rgba(var(--fg-rgb),0.75)" }}>{variable.description}</p>
            </div>
          )}

          {/* Simulation trends */}
          {simHistory && referencedParameters.length > 0 && (
            <div className="mb-6">
              <div className="flex items-center gap-1.5 mb-3">
                <p className="text-[9px] font-bold uppercase tracking-widest text-white/45">Simulation trends</p>
                <InfoButton text="Each chart shows how a referenced parameter evolved across time steps in the last simulation run." />
              </div>
              <div className="grid grid-cols-2 gap-2">
                {referencedParameters.map(p => {
                  const isStateful = p.stateful;
                  const color = "rgba(var(--c-amber-rgb),0.8)";
                  const bg = "rgba(var(--c-amber-rgb),0.04)";
                  const border = "rgba(var(--c-amber-rgb),0.10)";
                  const raw = simHistory[p.name] ?? [];
                  if (!raw.length) return null;
                  // One series per component, same as the main chart — never collapsed to a mean.
                  const perStep = raw.map(componentsOf);
                  const width = Math.max(...perStep.map(s => s.length));
                  const refSeries = Array.from({ length: width }, (_, k) => perStep.map(step => step[k] ?? step[0]));
                  const last = perStep[perStep.length - 1][0];
                  return (
                    <div key={p.name} className="rounded-xl px-3 pt-2 pb-2.5" style={{ background: bg, border: `1px solid ${border}` }}>
                      <div className="flex items-center justify-between mb-1.5">
                        <span className="text-[9px] font-mono text-white/40 truncate">{p.name}</span>
                        <span className="text-[9px] font-mono tabular-nums shrink-0 ml-1" style={{ color }}>{formatNumber(last)}</span>
                      </div>
                      <Sparkline name={p.name} series={refSeries} color={color} />
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* References */}
          {referencedParameters.length > 0 && (
            <div>
              <p className="text-[9px] font-bold uppercase tracking-widest text-white/45 mb-2">References</p>
              <div className="rounded-xl border border-white/[0.06]">
                {referencedParameters.map((p, index) => {
                  const accentRgb = "var(--c-amber-rgb)";
                  const pValue = Array.isArray(p.value) ? Number(p.value[0] ?? 0) : Number(p.value ?? 0);
                  return (
                    <Link
                      key={p.id}
                      href={`/dashboard/${stateId}/parameters/${p.id}`}
                      className={`flex items-center justify-between px-4 py-2.5 transition-colors group ${index > 0 ? "border-t border-white/[0.04]" : ""} ${index === 0 ? "rounded-t-xl" : ""} ${index === referencedParameters.length - 1 ? "rounded-b-xl" : ""}`}
                      onMouseEnter={e => (e.currentTarget as HTMLAnchorElement).style.background = `rgba(${accentRgb},0.04)`}
                      onMouseLeave={e => (e.currentTarget as HTMLAnchorElement).style.background = ""}
                    >
                      <div className="flex items-center gap-2 min-w-0 shrink">
                        {p.stateful && <span className="text-[11px] leading-none font-mono shrink-0" style={{ color: `rgba(${accentRgb},0.9)` }} title="Builds on its own previous value">↻</span>}
                        <span className="text-[13px] font-medium text-white/65 group-hover:text-white transition-colors truncate">{p.name}</span>
                      </div>
                      {p.operation ? (
                        <div className="relative shrink-0 ml-4 max-w-[45%]">
                          <code
                            className="text-[10px] font-mono transition-colors truncate block cursor-pointer"
                            style={{ color: `rgba(${accentRgb},0.7)` }}
                            onClick={(e) => { e.preventDefault(); e.stopPropagation(); setOpenFormulaId(openFormulaId === p.id ? null : p.id); }}
                          >{p.operation}</code>
                          {openFormulaId === p.id && (
                            <div className="absolute right-0 top-full mt-1.5 z-[100]">
                              <div className="fixed inset-0 z-[-1]" onClick={(e) => { e.stopPropagation(); setOpenFormulaId(null); }} />
                              <div className="px-3 py-2.5 rounded-xl shadow-2xl shadow-black/60 max-w-[280px]" style={{ background: "var(--bg-overlay)", border: `1px solid rgba(${accentRgb},0.25)` }}>
                                <p className="text-[8px] font-bold uppercase tracking-widest mb-1.5" style={{ color: `rgba(${accentRgb},0.7)` }}>Operation</p>
                                <code className="text-[11px] font-mono whitespace-pre-wrap break-all leading-relaxed" style={{ color: `rgba(${accentRgb},0.9)` }}>
                                  {tokenizeOperation(p.operation!, allParameters).map((t: { text: string; color?: string }, i: number) => (
                                    <span key={i} style={t.color ? { color: t.color } : undefined}>{t.text}</span>
                                  ))}
                                </code>
                              </div>
                            </div>
                          )}
                        </div>
                      ) : (
                        <code className="text-[10px] font-mono shrink-0 ml-4" style={{ color: `rgba(${accentRgb},0.65)` }}>{formatNumber(pValue)}</code>
                      )}
                    </Link>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>

      {editing && (
        <EditVariableModal
          mode="edit"
          variable={variable}
          parameters={allParameters}
          onClose={() => setEditing(false)}
          onSaved={() => { setEditing(false); load(); }}
        />
      )}
      {connectingSource && valueIsOwn && (
        <ConnectSourceModal
          entityId={variable.id}
          entityName={variable.name}
          stateId={stateId}
          coordinate={connectingSourceCoordinate}
          coordinateLabel={connectingSourceCoordinate !== undefined ? coordinateLabel(axes, connectingSourceCoordinate) : undefined}
          existingSources={Array.isArray(variable.data_source) ? variable.data_source : undefined}
          currentSource={connectingSourceCoordinate !== undefined
            ? (Array.isArray(variable.data_source) ? (variable.data_source.find(s => sameCoordinate(s.coordinate, connectingSourceCoordinate)) ?? null) : null)
            : scalarDataSource}
          onSaved={(src, value) => {
            setVariable(prev => prev ? { ...prev, data_source: src, ...(value !== undefined && connectingSourceCoordinate === undefined ? { value: value } : {}) } : prev);
            if (value !== undefined && connectingSourceCoordinate !== undefined) load();
            setConnectingSource(false);
            setConnectingSourceCoordinate(undefined);
          }}
          onClose={() => { setConnectingSource(false); setConnectingSourceCoordinate(undefined); }}
        />
      )}
      <AIChatWidget showChatManager stateId={stateId} sessionId={`state-${stateId}-params`} />
    </Shell>
  );
}
