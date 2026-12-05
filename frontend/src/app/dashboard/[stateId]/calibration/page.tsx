"use client";

import { useEffect, useState, useCallback, useRef, useId } from "react";
import { createPortal } from "react-dom";
import { useParams, useRouter } from "next/navigation";
import {
  getState,
  getSimulation,
  getSimulations,
  getParameters,
  calibrateFromSimulation,
  applyCalibration,
  type StateRead,
  type SimulationRead,
  type ParameterRead,
  type CalibrationResponse,
} from "@/lib/api";
import { getAccessToken, clearAccessToken, logoutSession, formatNumber } from "@/lib/utils";
import { Shell, NoticeToast, InfoButton, AIChatWidget, CalibrationAnalyzeAnimation, CalibrationHistoryPanel } from "@/lib/components";

// ── helpers ───────────────────────────────────────────────────────────────────

type ObservedEntry = { id: string; varName: string; value: string; step: string };
// step: empty string = last simulation step (default); numeric string = 1-indexed step (UI) → sent as 0-indexed to API

type ParsedObserved = Record<string, { value: number; step: number | null }>;

function parseEntries(entries: ObservedEntry[], maxSteps?: number): ParsedObserved | string {
  if (entries.length === 0) return "Add at least one observed variable";
  const result: ParsedObserved = {};
  for (const entry of entries) {
    if (!entry.varName) return "All rows must have a variable selected";
    const value = parseFloat(entry.value.trim());
    if (isNaN(value)) return `Enter a numeric value for "${entry.varName}"`;
    let step: number | null = null;
    if (entry.step.trim() !== "") {
      const s = parseInt(entry.step.trim(), 10);
      if (isNaN(s) || s < 1) return `Step for "${entry.varName}" must be a positive integer (1 = first step)`;
      if (maxSteps !== undefined && s > maxSteps) return `Step ${s} exceeds simulation length (${maxSteps} steps)`;
      step = s - 1; // convert 1-indexed UI to 0-indexed API
    }
    result[entry.varName] = { value, step };
  }
  if (Object.keys(result).length === 0) return "No valid entries found";
  return result;
}

function driftColor(pct: number): string {
  if (pct <= 5) return "#4ade80";
  if (pct <= 15) return "#d97706";
  return "#f87171";
}


function driftLabel(pct: number): string {
  if (pct <= 5) return "On track";
  if (pct <= 15) return "Moderate drift";
  return "Significant drift";
}

function toScalar(v: unknown): number {
  if (typeof v === "number") return v;
  if (Array.isArray(v)) {
    if (v.length === 0) return NaN;
    const vals = v.map(toScalar).filter((x) => !isNaN(x));
    return vals.length > 0 ? vals.reduce((a, b) => a + b, 0) / vals.length : NaN;
  }
  return Number(v);
}

function flattenHistory(raw: unknown[]): number[] {
  return raw.map(toScalar).filter((v) => !isNaN(v));
}

function fmtDate(iso?: string | null): string {
  if (!iso) return "";
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

function Sparkline({ values, highlightIdx, width = 88, height = 18 }: {
  values: number[]; highlightIdx?: number; width?: number; height?: number;
}) {
  if (values.length < 2) return null;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const range = max - min || 1;
  const pad = 2;
  const w = width - pad * 2;
  const h = height - pad * 2;

  // Downsample to at most 60 points for performance
  const N = Math.min(values.length, 60);
  const sampled = Array.from({ length: N }, (_, i) =>
    values[Math.round(i * (values.length - 1) / (N - 1))]
  );
  const pts = sampled.map((v, i) => {
    const x = pad + (i / (N - 1)) * w;
    const y = pad + h - ((v - min) / range) * h;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(" ");

  // Map highlightIdx to sampled index
  let hx: number | null = null;
  let hy: number | null = null;
  if (highlightIdx !== undefined && highlightIdx >= 0 && highlightIdx < values.length) {
    const si = Math.round(highlightIdx * (N - 1) / (values.length - 1));
    hx = pad + (si / (N - 1)) * w;
    hy = pad + h - ((sampled[si] - min) / range) * h;
  }

  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} style={{ overflow: "visible" }}>
      <polyline points={pts} fill="none" stroke="rgba(var(--fg-rgb),0.25)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      {hx !== null && hy !== null && (
        <>
          <line x1={hx} y1={pad} x2={hx} y2={pad + h} stroke="rgba(var(--c-amber-rgb),0.4)" strokeWidth="1" strokeDasharray="2,2" />
          <circle cx={hx} cy={hy} r="2.5" fill="rgba(var(--c-amber-rgb),0.9)" />
        </>
      )}
    </svg>
  );
}

function fmtPair(current: number, suggested: number): [string, string] {
  const fmt = (v: number, dp: number) =>
    v.toLocaleString("en-US", { minimumFractionDigits: dp, maximumFractionDigits: dp });
  for (let dp = 3; dp <= 9; dp++) {
    const a = fmt(current, dp);
    const b = fmt(suggested, dp);
    if (a !== b) return [a, b];
  }
  return [current.toPrecision(6), suggested.toPrecision(6)];
}

function DriftChart({
  values,
  observedFinal,
  color,
  width = 150,
  height = 46,
  id,
}: {
  values: number[];
  observedFinal: number;
  color: string;
  width?: number;
  height?: number;
  id: string;
}) {
  if (values.length < 2) return <div style={{ width, height }} />;

  const rightCol = 24;
  const padT = 5, padB = 5, padL = 3;
  const trackW = width - rightCol;
  const drawW = trackW - padL;
  const drawH = height - padT - padB;

  const allVals = [...values, observedFinal];
  let vmin = Math.min(...allVals);
  let vmax = Math.max(...allVals);
  const vrange = vmax - vmin;
  const expand = vrange > 0 ? vrange * 0.28 : Math.abs(vmax) * 0.2 || 1;
  vmin -= expand;
  vmax += expand;
  const span = vmax - vmin;

  const toY = (v: number) => padT + drawH - ((v - vmin) / span) * drawH;
  const toX = (i: number) => padL + (i / (values.length - 1)) * drawW;

  const ptObjs = values.map((v, i) => ({ x: toX(i), y: toY(v) }));
  const polyPoints = ptObjs.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");

  const lineEndX = padL + drawW;
  const markerX = trackW + rightCol / 2;
  const predictedY = toY(values[values.length - 1]);
  const observedY = toY(observedFinal);
  const gapTop = Math.min(predictedY, observedY);
  const gapBot = Math.max(predictedY, observedY);
  const bottomY = padT + drawH;
  const hasGap = Math.abs(predictedY - observedY) > 2;

  const areaPath = `M${padL.toFixed(1)},${bottomY.toFixed(1)} ${ptObjs.map((p) => `L${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ")} L${lineEndX.toFixed(1)},${bottomY.toFixed(1)} Z`;
  const gradId = `dg-${id.replace(/[^a-z0-9]/gi, "").slice(0, 14)}`;

  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} style={{ overflow: "visible", display: "block" }}>
      <defs>
        <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity="0.22" />
          <stop offset="100%" stopColor={color} stopOpacity="0.01" />
        </linearGradient>
      </defs>
      {/* Area under predicted curve */}
      <path d={areaPath} fill={`url(#${gradId})`} />
      {/* Predicted trajectory */}
      <polyline points={polyPoints} fill="none" stroke="rgba(255,255,255,0.28)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      {/* Gap zone between predicted endpoint and observed value */}
      {hasGap && (
        <rect x={lineEndX - 2} y={gapTop} width={markerX - lineEndX + 6} height={gapBot - gapTop}
          fill={color} fillOpacity="0.14" rx="2" />
      )}
      {/* Dashed connector */}
      {hasGap && (
        <line x1={markerX} y1={predictedY} x2={markerX} y2={observedY}
          stroke={color} strokeWidth="1.5" strokeDasharray="2,2" opacity="0.6" />
      )}
      {/* Predicted endpoint — filled dot */}
      <circle cx={lineEndX} cy={predictedY} r="3" fill={color} opacity="0.9" />
      {/* Observed value — ring with center dot */}
      <circle cx={markerX} cy={observedY} r="3.5" fill="none" stroke={color} strokeWidth="1.5" opacity="0.9" />
      <circle cx={markerX} cy={observedY} r="1.2" fill={color} />
    </svg>
  );
}

function LargeAdjWarning() {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; right: number } | null>(null);
  const btnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) { setPos(null); return; }
    if (btnRef.current) {
      const r = btnRef.current.getBoundingClientRect();
      setPos({ top: r.bottom + 6, right: window.innerWidth - r.right });
    }
    function handler(e: MouseEvent) {
      if (btnRef.current && !btnRef.current.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [open]);

  const panel = pos && createPortal(
    <div
      style={{
        position: "fixed", top: pos.top, right: pos.right, width: 240, zIndex: 9999,
        background: "var(--bg-overlay)", border: "1px solid rgba(var(--fg-rgb),0.1)",
        boxShadow: "0 8px 32px rgba(0,0,0,0.5)", borderRadius: 12,
      }}
    >
      <div style={{ padding: "12px 14px" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 8 }}>
          <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="#fbbf24" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
            <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/>
            <line x1="12" y1="9" x2="12" y2="13"/>
            <line x1="12" y1="17" x2="12.01" y2="17"/>
          </svg>
          <span style={{ fontSize: 10, fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.1em", color: "#fbbf24" }}>Large adjustment</span>
        </div>
        <p style={{ fontSize: 11, lineHeight: 1.6, color: "rgba(var(--fg-rgb),0.6)", margin: "0 0 6px" }}>
          This variable has limited leverage on the observed drift. Closing the gap through it alone would require a large change — which may not be realistic.
        </p>
        <p style={{ fontSize: 11, lineHeight: 1.6, color: "rgba(var(--fg-rgb),0.4)", margin: 0 }}>
          Prioritise variables with higher influence — they need a smaller change to produce the same effect.
        </p>
      </div>
    </div>,
    document.body,
  );

  return (
    <div className="relative flex-shrink-0">
      <button
        ref={btnRef}
        type="button"
        onClick={(e) => { e.stopPropagation(); setOpen(v => !v); }}
        className="flex items-center justify-center w-5 h-5 rounded-md transition-all"
        style={{
          background: open ? "rgba(251,191,36,0.18)" : "rgba(251,191,36,0.08)",
          border: "1px solid rgba(251,191,36,0.28)",
        }}
      >
        <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="#fbbf24" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
          <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/>
          <line x1="12" y1="9" x2="12" y2="13"/>
          <line x1="12" y1="17" x2="12.01" y2="17"/>
        </svg>
      </button>
      {panel}
    </div>
  );
}

// ── CalibrationPage ───────────────────────────────────────────────────────────

export default function CalibrationPage() {
  const { stateId } = useParams<{ stateId: string }>();
  const stateIdNum = Number(stateId);
  const router = useRouter();
  const entryCounterRef = useRef(0);

  const [state, setState] = useState<StateRead | null>(null);
  const [simulations, setSimulations] = useState<SimulationRead[]>([]);
  const [parameters, setParameters] = useState<ParameterRead[]>([]);
  const [selectedSimId, setSelectedSimId] = useState<number | null>(null);
  const [simHistory, setSimHistory] = useState<Record<string, number[]> | null>(null);
  const [observedEntries, setObservedEntries] = useState<ObservedEntry[]>([]);
  const [entryError, setEntryError] = useState<string | null>(null);
  const [analysing, setAnalysing] = useState(false);
  const [applying, setApplying] = useState(false);
  const [result, setResult] = useState<CalibrationResponse | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [minInfluence, setMinInfluence] = useState(10);
  const [nIterations, setNIterations] = useState(1);
  const [toast, setToast] = useState<{ message: string; tone?: "success" | "error" | "info" } | null>(null);
  const [agentSessionId] = useState<string>("");
  const [historyKey, setHistoryKey] = useState(0);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyMinimized, setHistoryMinimized] = useState(false);
  const [historyPos, setHistoryPos] = useState<{ x: number; y: number } | null>(null);
  const [historyInteracting, setHistoryInteracting] = useState(false);
  const historyDragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);
  const csvInputRef = useRef<HTMLInputElement>(null);
  const csvInputId = useId();

  const handleAuthError = useCallback(async () => {
    clearAccessToken();
    try { if (typeof logoutSession === "function") await logoutSession(); } catch {}
    router.replace("/");
  }, [router]);

  const load = useCallback(async () => {
    if (!getAccessToken()) { await handleAuthError(); return; }
    const [sRes, simRes, pRes] = await Promise.all([
      getState({ path: { state_id: stateIdNum } }),
      getSimulations({ query: { state_id: stateIdNum } }),
      getParameters({ query: { state_id: stateIdNum } }),
    ]);
    if ([sRes, simRes, pRes].some((r) => r.response?.status === 401 || r.response?.status === 403)) {
      await handleAuthError(); return;
    }
    setState(sRes.data ?? null);
    const completed = (simRes.data ?? []).filter((s: SimulationRead) => s.status === "completed");
    setSimulations(completed);
    if (completed.length > 0) setSelectedSimId(completed[0].id);
    setParameters(pRes.data ?? []);
  }, [stateIdNum, handleAuthError]);

  useEffect(() => { load(); }, [load]);

  // Load history for the selected simulation so entry rows can show sparklines
  useEffect(() => {
    if (!selectedSimId) { setSimHistory(null); return; }
    // Try from already-loaded list first
    const cached = simulations.find((s) => s.id === selectedSimId);
    const cachedHistory = (cached?.results as Record<string, unknown> | null)?.history;
    if (cachedHistory && typeof cachedHistory === "object") {
      setSimHistory(cachedHistory as Record<string, number[]>);
      return;
    }
    // Fetch individually
    getSimulation({ path: { simulation_id: selectedSimId } }).then((res) => {
      const h = (res.data?.results as Record<string, unknown> | null)?.history;
      if (h && typeof h === "object") setSimHistory(h as Record<string, number[]>);
      else setSimHistory(null);
    });
  }, [selectedSimId, simulations]);

  // All observable parameter names
  const allVarOptions = parameters.map((p) => ({ name: p.name }));

  const addEntry = () => {
    const id = `entry-${++entryCounterRef.current}`;
    setObservedEntries((prev) => [...prev, { id, varName: "", value: "", step: "" }]);
    setEntryError(null);
    setResult(null);
  };

  const removeEntry = (id: string) => {
    setObservedEntries((prev) => prev.filter((e) => e.id !== id));
    setEntryError(null);
    setResult(null);
  };

  const updateEntry = (id: string, field: "varName" | "value" | "step", value: string) => {
    setObservedEntries((prev) => prev.map((e) => e.id === id ? { ...e, [field]: value } : e));
    setEntryError(null);
    setResult(null);
  };

  const handleAnalyse = useCallback(async () => {
    if (!selectedSimId) return;
    setEntryError(null);
    const selectedSim = simulations.find((s) => s.id === selectedSimId);
    const parsed = parseEntries(observedEntries, selectedSim?.steps ?? undefined);
    if (typeof parsed === "string") { setEntryError(parsed); return; }
    setAnalysing(true);
    try {
      const res = await calibrateFromSimulation({
        path: { state_id: stateIdNum },
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        body: { simulation_id: selectedSimId, observed: parsed as any, n_iterations: 1 },
      });
      if (res.response?.status === 401 || res.response?.status === 403) { await handleAuthError(); return; }
      if (!res.data) throw new Error("No response data");
      setResult(res.data);
      setHistoryKey(k => k + 1);
      setMinInfluence(10);
      setSelected(new Set(
        res.data.suggestions
          .filter((s) => Math.round(s.impact_score * 100) >= 10)
          .slice(0, 3)
          .map((s) => s.parameter_id)
      ));
    } catch {
      setToast({ message: "Analysis failed — check your input and try again.", tone: "error" });
    } finally {
      setAnalysing(false);
    }
  }, [selectedSimId, observedEntries, stateIdNum, handleAuthError]);

  const handleApply = useCallback(async () => {
    if (!result) return;
    const visibleIds = new Set(
      (result.suggestions.filter(s => Math.round(s.impact_score * 100) >= minInfluence))
        .filter(s => selected.has(s.parameter_id))
        .map(s => s.parameter_id)
    );
    if (visibleIds.size === 0) return;
    setApplying(true);
    try {
      const updates = result.suggestions
        .filter((s) => visibleIds.has(s.parameter_id))
        .map((s) => ({ parameter_id: s.parameter_id, new_value: s.suggested_value }));
      const res = await applyCalibration({
        path: { state_id: stateIdNum },
        body: { updates },
      });
      if (res.response?.status === 401 || res.response?.status === 403) { await handleAuthError(); return; }
      setToast({ message: `${res.data?.applied ?? 0} variable${(res.data?.applied ?? 0) !== 1 ? "s" : ""} updated. Re-run your simulation to see the effect.`, tone: "success" });
      setResult(null);
      setSelected(new Set());
      setObservedEntries([]);
    } catch {
      setToast({ message: "Failed to apply changes.", tone: "error" });
    } finally {
      setApplying(false);
    }
  }, [result, selected, minInfluence, stateIdNum, handleAuthError]);

  const toggleSuggestion = (id: number) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  const handleCSVUpload = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      const text = ev.target?.result as string;
      const lines = text.trim().split(/\r?\n/).filter(l => l.trim());
      if (lines.length < 2) return;
      const headers = lines[0].split(",").map(h => h.trim());
      const lastRow = lines[lines.length - 1].split(",").map(v => v.trim());
      const lastStepUI = String((parseInt(lastRow[0], 10) || 0) + 1); // 0-indexed → 1-indexed UI

      const availableNames = new Set(parameters.map(p => p.name));

      const vectorCols: Record<string, number[]> = {};
      const scalarCols: Record<string, number> = {};
      for (let i = 1; i < headers.length; i++) {
        const m = headers[i].match(/^(.+)\[R\d+\]$/);
        if (m) { (vectorCols[m[1]] ??= []).push(i); }
        else { scalarCols[headers[i]] = i; }
      }

      const entries: ObservedEntry[] = [];
      for (const [name, col] of Object.entries(scalarCols)) {
        if (!availableNames.has(name)) continue;
        const val = parseFloat(lastRow[col]);
        if (isNaN(val)) continue;
        entries.push({ id: crypto.randomUUID(), varName: name, value: String(val), step: lastStepUI });
      }
      for (const [name, cols] of Object.entries(vectorCols)) {
        if (!availableNames.has(name)) continue;
        const vals = cols.map(i => parseFloat(lastRow[i])).filter(v => !isNaN(v));
        if (!vals.length) continue;
        const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
        entries.push({ id: crypto.randomUUID(), varName: name, value: String(mean), step: lastStepUI });
      }

      if (entries.length) { setObservedEntries(entries); setEntryError(null); }
      else setEntryError("No matching variables found in the uploaded CSV.");
    };
    reader.readAsText(file);
    e.target.value = "";
  }, [parameters]);

  const onHistoryDragStart = (e: React.MouseEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest("button")) return;
    e.preventDefault();
    const W = 400, NAVBAR_H = 52;
    const vW = Math.min(W, window.innerWidth - 16);
    const resolved = historyPos ?? { x: Math.max(8, (window.innerWidth - vW) / 2), y: NAVBAR_H + 16 };
    historyDragRef.current = { startX: e.clientX, startY: e.clientY, origX: resolved.x, origY: resolved.y };
    setHistoryInteracting(true);
    const onMove = (ev: MouseEvent) => {
      if (!historyDragRef.current) return;
      const w = Math.min(W, window.innerWidth - 16);
      setHistoryPos({
        x: Math.max(8, Math.min(historyDragRef.current.origX + ev.clientX - historyDragRef.current.startX, window.innerWidth - w)),
        y: Math.max(NAVBAR_H, historyDragRef.current.origY + ev.clientY - historyDragRef.current.startY),
      });
    };
    const onUp = () => {
      historyDragRef.current = null;
      setHistoryInteracting(false);
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  if (!state) {
    return (
      <Shell crumbs={[{ label: "Master Panel", href: "/os" }, { label: "Models", href: "/dashboard" }]}>
        <div className="py-20 text-center text-sm" style={{ color: "var(--fg)", opacity: 0.4 }}>Loading…</div>
      </Shell>
    );
  }

  const circ = 2 * Math.PI * 34;
  const ringPct = result ? Math.min(result.overall_drift_pct / 30, 1) : 0;
  const filteredSuggestions = result?.suggestions.filter(s => Math.round(s.impact_score * 100) >= minInfluence) ?? [];
  const shownSignalPct = Math.round(filteredSuggestions.reduce((sum, s) => sum + s.impact_score, 0) * 100);
  const visibleSelectedIds = new Set(filteredSuggestions.filter(s => selected.has(s.parameter_id)).map(s => s.parameter_id));


  return (
    <Shell crumbs={[
      { label: "Master panel", href: "/os" },
      { label: "Models", href: "/dashboard" },
      { label: state.name, href: `/dashboard/${stateId}` },
      { label: "Model calibration" },
    ]}>
      <style>{`
        .calib-slider { -webkit-appearance: none; appearance: none; width: 100%; background: transparent; cursor: pointer; outline: none; }
        .calib-slider::-webkit-slider-runnable-track { height: 3px; background: rgba(var(--fg-rgb),0.12); border-radius: 9999px; }
        .calib-slider::-webkit-slider-thumb { -webkit-appearance: none; width: 13px; height: 13px; margin-top: -5px; border-radius: 9999px; background: #fbbf24; box-shadow: 0 0 0 3px rgba(251,191,36,0.18); }
        .calib-slider::-moz-range-track { height: 3px; background: rgba(var(--fg-rgb),0.12); border-radius: 9999px; }
        .calib-slider::-moz-range-thumb { width: 13px; height: 13px; border-radius: 9999px; background: #fbbf24; border: none; box-shadow: 0 0 0 3px rgba(251,191,36,0.18); }
      `}</style>
      <div className="mx-auto max-w-4xl px-4 sm:px-8 pt-7 pb-32">

          {/* ── Header ── */}
          <div className="flex items-start gap-4 mb-6">
            <div className="w-10 h-10 rounded-xl flex items-center justify-center flex-shrink-0 mt-0.5"
              style={{ background: "linear-gradient(135deg,rgba(var(--c-amber-rgb),0.25),rgba(var(--c-amber-rgb),0.07))", border: "1px solid rgba(var(--c-amber-rgb),0.35)" }}>
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="rgba(var(--c-amber-rgb),1)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/>
                <line x1="12" y1="2" x2="12" y2="6"/><line x1="12" y1="18" x2="12" y2="22"/>
                <line x1="2" y1="12" x2="6" y2="12"/><line x1="18" y1="12" x2="22" y2="12"/>
              </svg>
            </div>
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2 mb-1">
                <h1 className="text-[20px] font-bold tracking-tight leading-tight" style={{ color: "var(--fg)" }}>Model calibration</h1>
                <InfoButton align="left" panelWidth="w-[320px]">
                  <div className="px-4 py-3.5 space-y-1.5">
                    <p className="text-[10px] font-bold uppercase tracking-widest mb-3" style={{ color: "rgba(var(--c-amber-rgb),0.7)" }}>Model Calibration</p>
                    {([
                      {
                        title: "What is this?",
                        body: "Calibration compares a past simulation against values you actually observed in reality and works out which upstream parameters to adjust to close the gap. The causal structure of your model stays completely untouched — only the values fed into it change.",
                      },
                      {
                        title: "How it works",
                        body: "Every simulation quietly builds an influence map: for each parameter, it records how much a small change in that parameter would move each of the others. When you run calibration, the engine measures the gap between predicted and observed, then solves a single equation across all parameters at once — finding the combination of proportional adjustments that minimises the total gap. Parameters are compared fairly: a 10% change to a small value (0.38) and a 10% change to a large one (7,000,000) are treated as equally costly. For large drift (above 20%), the engine takes a conservative step to avoid overshooting — apply the suggestions, re-simulate, then re-calibrate. Each round closes the gap further.",
                        example: "observed: revenue = 148.5 at step 12\nobserved: churn_rate = 0.043 (last step)",
                      },
                      {
                        title: "Reading drift colours",
                        body: "Green under 5%: simulation closely tracks reality. Amber 5–15%: noticeable gap — apply top suggestions and re-simulate. Red above 15%: large divergence — if the gap persists after applying suggestions, the model is likely missing a structural relationship, not just a wrong value.",
                      },
                      {
                        title: "Applying changes",
                        body: "For a parameter with no formula, the suggestion updates the value used everywhere it appears. For one that builds on its own past, it updates what the parameter holds at step 0 — the starting point for the next simulation. Useful for parameters you actively control (budget, headcount) but won't fix a wrong operation or a missing relationship.",
                      },
                    ] as { title: string; body: string; example?: string }[]).map(({ title, body, example }) => (
                      <details key={title} className="group rounded-lg overflow-hidden" style={{ border: "1px solid rgba(var(--fg-rgb),0.07)" }}>
                        <summary className="flex items-center justify-between px-3 py-2 cursor-pointer list-none select-none"
                          style={{ background: "rgba(var(--fg-rgb),0.03)" }}>
                          <span className="text-[11px] font-semibold" style={{ color: "rgba(var(--fg-rgb),0.75)" }}>{title}</span>
                          <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"
                            className="flex-shrink-0 transition-transform group-open:rotate-180" style={{ color: "rgba(var(--fg-rgb),0.35)" }}>
                            <polyline points="6 9 12 15 18 9" />
                          </svg>
                        </summary>
                        <div className="px-3 py-2.5 space-y-1.5" style={{ borderTop: "1px solid rgba(var(--fg-rgb),0.07)" }}>
                          <p className="text-[11px] leading-relaxed" style={{ color: "rgba(var(--fg-rgb),0.5)" }}>{body}</p>
                          {example && (
                            <pre className="text-[10px] font-mono px-2 py-1.5 rounded leading-relaxed whitespace-pre-wrap"
                              style={{ background: "rgba(var(--fg-rgb),0.05)", color: "rgba(var(--fg-rgb),0.45)" }}>{example}</pre>
                          )}
                        </div>
                      </details>
                    ))}
                    <p className="text-[10px] pt-1" style={{ color: "rgba(var(--fg-rgb),0.35)" }}>
                      Nothing is applied automatically — you always review first.
                    </p>
                  </div>
                </InfoButton>
                <button
                  type="button"
                  title="Calibration history"
                  onClick={() => setHistoryOpen(true)}
                  className="h-6 w-6 flex items-center justify-center rounded transition-colors"
                  style={{ color: "rgba(var(--fg-rgb),0.3)" }}
                  onMouseEnter={e => (e.currentTarget.style.color = "rgba(var(--fg-rgb),0.7)")}
                  onMouseLeave={e => (e.currentTarget.style.color = "rgba(var(--fg-rgb),0.3)")}
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/>
                    <line x1="12" y1="2" x2="12" y2="6"/><line x1="12" y1="18" x2="12" y2="22"/>
                    <line x1="2" y1="12" x2="6" y2="12"/><line x1="18" y1="12" x2="22" y2="12"/>
                  </svg>
                </button>
              </div>
              <p className="text-[12px]" style={{ color: "var(--fg)", opacity: 0.42 }}>
                Compare a past simulation against observed data — see where it diverged and apply targeted adjustments.
              </p>
            </div>
          </div>

          {/* ── History floating panel ── */}
          {historyOpen && typeof document !== "undefined" && createPortal(
            <div
              className="flex flex-col overflow-hidden dv-scale-in"
              style={{
                position: "fixed",
                left: (() => { const w = Math.min(400, window.innerWidth - 16); return historyPos?.x ?? Math.max(8, (window.innerWidth - w) / 2); })(),
                top: historyPos?.y ?? 68,
                zIndex: 90,
                width: Math.min(400, window.innerWidth - 16),
                height: historyMinimized ? 44 : 480,
                maxHeight: `calc(100vh - 52px)`,
                borderRadius: 16,
                background: "var(--bg-raised)",
                border: "1px solid rgba(var(--fg-rgb),0.09)",
                boxShadow: "0 24px 80px rgba(0,0,0,0.28)",
                transition: historyInteracting ? "none" : "height 0.2s cubic-bezier(0.16,1,0.3,1)",
              }}
            >
              {/* Drag header */}
              <div
                onMouseDown={onHistoryDragStart}
                className="flex items-center justify-between px-4 flex-shrink-0"
                style={{
                  height: 44,
                  borderBottom: historyMinimized ? "none" : "1px solid rgba(var(--fg-rgb),0.07)",
                  cursor: "grab",
                  userSelect: "none",
                }}
              >
                <div className="flex items-center gap-2">
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ color: "rgba(var(--fg-rgb),0.35)" }}>
                    <circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/>
                  </svg>
                  <span className="text-[12px] font-semibold" style={{ color: "rgba(var(--fg-rgb),0.75)" }}>Calibration history</span>
                </div>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    title={historyMinimized ? "Expand" : "Minimize"}
                    onClick={() => setHistoryMinimized(v => !v)}
                    className="h-6 w-6 flex items-center justify-center rounded transition-colors"
                    style={{ color: "rgba(var(--fg-rgb),0.3)" }}
                    onMouseEnter={e => (e.currentTarget.style.color = "rgba(var(--fg-rgb),0.7)")}
                    onMouseLeave={e => (e.currentTarget.style.color = "rgba(var(--fg-rgb),0.3)")}
                  >
                    <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"
                      style={{ transform: historyMinimized ? "rotate(180deg)" : "rotate(0deg)", transition: "transform 0.2s" }}>
                      <polyline points="6 9 12 15 18 9"/>
                    </svg>
                  </button>
                  <button
                    type="button"
                    title="Close"
                    onClick={() => setHistoryOpen(false)}
                    className="h-6 w-6 flex items-center justify-center rounded transition-colors"
                    style={{ color: "rgba(var(--fg-rgb),0.3)" }}
                    onMouseEnter={e => (e.currentTarget.style.color = "rgba(var(--fg-rgb),0.7)")}
                    onMouseLeave={e => (e.currentTarget.style.color = "rgba(var(--fg-rgb),0.3)")}
                  >
                    <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                      <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
                    </svg>
                  </button>
                </div>
              </div>
              {/* Body */}
              {!historyMinimized && (
                <div className="flex-1 overflow-y-auto px-4 py-3" style={{ scrollbarWidth: "thin", scrollbarColor: "rgba(var(--fg-rgb),0.12) transparent" }}>
                  <CalibrationHistoryPanel stateId={stateIdNum} refreshKey={historyKey} />
                </div>
              )}
            </div>,
            document.body
          )}

          {/* ── Input grid: sim picker + observed entries ── */}
          <div className="grid grid-cols-1 lg:grid-cols-[2fr_3fr] gap-4 mb-5">

            {/* LEFT: Simulation picker */}
            <div className="rounded-2xl p-5" style={{ background: "var(--bg-raised)", border: "1px solid var(--border-default)" }}>
              <div className="flex items-center gap-2 mb-4">
                <h2 className="text-[11px] font-bold uppercase tracking-widest" style={{ color: "var(--fg)", opacity: 0.4 }}>Baseline simulation</h2>
              </div>
              {simulations.length === 0 ? (
                <div className="flex items-start gap-2.5 px-3 py-2.5 rounded-xl"
                  style={{ background: "rgba(var(--c-amber-rgb),0.07)", border: "1px solid rgba(var(--c-amber-rgb),0.2)" }}>
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="rgba(var(--c-amber-rgb),0.8)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="flex-shrink-0 mt-0.5">
                    <circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/>
                  </svg>
                  <p className="text-[12px] leading-relaxed" style={{ color: "rgba(var(--c-amber-rgb),0.9)" }}>No completed simulations yet. Run one first, then come back.</p>
                </div>
              ) : (
                <div className="space-y-1 max-h-56 overflow-y-auto">
                  {simulations.map((sim) => {
                    const isSelected = selectedSimId === sim.id;
                    return (
                      <div
                        key={sim.id}
                        onClick={() => { setSelectedSimId(sim.id); setResult(null); }}
                        className="flex items-center gap-2 rounded-lg py-2 cursor-pointer transition-all duration-150"
                        style={{
                          background: isSelected ? "rgba(var(--c-amber-rgb),0.07)" : "transparent",
                          borderLeft: `2px solid ${isSelected ? "rgba(var(--c-amber-rgb),0.7)" : "transparent"}`,
                          paddingLeft: isSelected ? "10px" : "12px",
                          paddingRight: "8px",
                        }}
                      >
                        <div className="flex-1 min-w-0">
                          <span className="text-[11px] font-medium truncate block"
                            style={{ color: isSelected ? "rgba(var(--fg-rgb),0.95)" : "rgba(var(--fg-rgb),0.7)" }}>
                            {sim.name?.trim() || fmtDate(sim.created_at) || `Simulation #${sim.id}`}
                          </span>
                          <span className="text-[10px] font-mono" style={{ color: "rgba(var(--fg-rgb),0.38)" }}>
                            {sim.steps} steps · Δt {sim.dt}
                          </span>
                        </div>
                        {isSelected && (
                          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="rgba(var(--c-amber-rgb),0.8)" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" className="flex-shrink-0">
                            <polyline points="20 6 9 17 4 12"/>
                          </svg>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* RIGHT: Observed entries */}
            <div className="rounded-2xl p-5" style={{ background: "var(--bg-raised)", border: "1px solid var(--border-default)" }}>
              <div className="flex items-center gap-2 mb-4">
                <h2 className="text-[11px] font-bold uppercase tracking-widest" style={{ color: "var(--fg)", opacity: 0.4 }}>Observations</h2>
              </div>

              {observedEntries.length > 0 && (
                <div className="space-y-2 mb-3">
                  {observedEntries.map((entry) => {
                    const usedNames = new Set(observedEntries.filter((e) => e.id !== entry.id).map((e) => e.varName));
                    const simSteps = simulations.find((s) => s.id === selectedSimId)?.steps;
                    const rawHistory = entry.varName ? simHistory?.[entry.varName] : undefined;
                    const varHistory = rawHistory ? flattenHistory(rawHistory) : undefined;
                    const stepIdx = entry.step.trim() !== "" ? parseInt(entry.step.trim(), 10) - 1 : undefined;
                    const lastVal = varHistory?.length ? varHistory[varHistory.length - 1] : undefined;
                    const stepVal = (stepIdx !== undefined && varHistory && stepIdx >= 0 && stepIdx < varHistory.length) ? varHistory[stepIdx] : undefined;
                    const minVal = varHistory?.length ? Math.min(...varHistory) : undefined;
                    const maxVal = varHistory?.length ? Math.max(...varHistory) : undefined;
                    return (
                      <div key={entry.id} className="space-y-1.5">
                        <div className="flex items-center gap-2">
                          <div className="relative flex-1 min-w-0">
                            <div className="text-[9px] font-semibold uppercase tracking-wide mb-1" style={{ color: "rgba(var(--fg-rgb),0.3)" }}>Variable</div>
                            <select
                              value={entry.varName}
                              onChange={(e) => updateEntry(entry.id, "varName", e.target.value)}
                              className="w-full rounded-lg px-2.5 py-1.5 text-[11px] outline-none cursor-pointer appearance-none pr-6"
                              style={{
                                background: "rgba(var(--fg-rgb),0.04)",
                                border: "1px solid rgba(var(--fg-rgb),0.1)",
                                color: entry.varName ? "var(--fg)" : "rgba(var(--fg-rgb),0.35)",
                              }}
                            >
                              <option value="">Pick variable…</option>
                              {parameters.length > 0 && (
                                <optgroup label="Parameters">
                                  {parameters.map((p) => <option key={`p-${p.id}`} value={p.name} disabled={usedNames.has(p.name)}>{p.name}</option>)}
                                </optgroup>
                              )}
                            </select>
                            <svg className="absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none" width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" style={{ color: "var(--fg)", opacity: 0.35 }}>
                              <polyline points="6 9 12 15 18 9"/>
                            </svg>
                          </div>
                          <button
                            onClick={() => removeEntry(entry.id)}
                            className="flex-shrink-0 w-7 h-7 rounded-lg flex items-center justify-center transition-all"
                            style={{ background: "rgba(248,113,113,0.08)", border: "1px solid rgba(248,113,113,0.15)", color: "rgba(248,113,113,0.6)" }}
                            onMouseEnter={(e) => { e.currentTarget.style.background = "rgba(248,113,113,0.15)"; e.currentTarget.style.color = "rgba(248,113,113,0.9)"; }}
                            onMouseLeave={(e) => { e.currentTarget.style.background = "rgba(248,113,113,0.08)"; e.currentTarget.style.color = "rgba(248,113,113,0.6)"; }}
                          >
                            <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                              <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
                            </svg>
                          </button>
                        </div>
                        <div>
                          <div className="text-[9px] font-semibold uppercase tracking-wide mb-1" style={{ color: "rgba(var(--fg-rgb),0.3)" }}>Value</div>
                          <input
                            type="text" inputMode="decimal" placeholder="e.g. 148.5"
                            value={entry.value} onChange={(e) => updateEntry(entry.id, "value", e.target.value)}
                            className="w-full rounded-lg px-2.5 py-1.5 text-[11px] font-mono outline-none"
                            style={{ background: "rgba(var(--fg-rgb),0.04)", border: "1px solid rgba(var(--fg-rgb),0.1)", color: "var(--fg)" }}
                          />
                        </div>
                        <div>
                          <div className="text-[9px] font-semibold uppercase tracking-wide mb-1" style={{ color: "rgba(var(--fg-rgb),0.3)" }}>Step</div>
                          <div className="flex items-center gap-2">
                          <input
                            type="text" inputMode="numeric" placeholder={simSteps ? `default: last (${simSteps})` : "default: last"}
                            value={entry.step} onChange={(e) => updateEntry(entry.id, "step", e.target.value)}
                            className="flex-1 rounded-lg px-2.5 py-1 text-[11px] font-mono outline-none"
                            style={{ background: "rgba(var(--fg-rgb),0.04)", border: "1px solid rgba(var(--fg-rgb),0.08)", color: "var(--fg)" }}
                          />
                          </div>
                        </div>
                        {varHistory && (
                          <div className="flex items-center gap-2.5 pl-1">
                            <Sparkline values={varHistory} highlightIdx={stepIdx} width={100} height={16} />
                            <div className="flex items-center gap-2 flex-wrap" style={{ color: "rgba(var(--fg-rgb),0.35)" }}>
                              <span className="text-[10px] font-mono">min <span className="font-semibold" style={{ color: "rgba(var(--fg-rgb),0.55)" }}>{formatNumber(minVal!)}</span></span>
                              <span className="text-[10px] font-mono">max <span className="font-semibold" style={{ color: "rgba(var(--fg-rgb),0.55)" }}>{formatNumber(maxVal!)}</span></span>
                              <span className="text-[10px] font-mono">last <span className="font-semibold" style={{ color: "rgba(var(--fg-rgb),0.65)" }}>{formatNumber(lastVal!)}</span></span>
                              {stepVal !== undefined && (
                                <span className="text-[10px] font-mono font-semibold" style={{ color: "rgba(var(--c-amber-rgb),0.85)" }}>→ step {entry.step}: {formatNumber(stepVal)}</span>
                              )}
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              <div className="flex items-center gap-2 mb-4">
                <button
                  onClick={addEntry}
                  disabled={allVarOptions.length === 0}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[11px] font-medium transition-all disabled:opacity-40"
                  style={{ background: "rgba(var(--fg-rgb),0.04)", border: "1px solid rgba(var(--fg-rgb),0.1)", color: "var(--fg)", opacity: 0.6 }}
                  onMouseEnter={(e) => (e.currentTarget.style.opacity = "1")}
                  onMouseLeave={(e) => (e.currentTarget.style.opacity = "0.6")}
                >
                  <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                    <line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>
                  </svg>
                  Add variable
                </button>
                <label
                  htmlFor={csvInputId}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[11px] font-medium transition-all cursor-pointer"
                  style={{ background: "rgba(var(--fg-rgb),0.04)", border: "1px solid rgba(var(--fg-rgb),0.1)", color: "var(--fg)", opacity: 0.6 }}
                  onMouseEnter={(e) => (e.currentTarget.style.opacity = "1")}
                  onMouseLeave={(e) => (e.currentTarget.style.opacity = "0.6")}
                >
                  <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
                    <polyline points="17 8 12 3 7 8"/>
                    <line x1="12" y1="3" x2="12" y2="15"/>
                  </svg>
                  Upload CSV
                </label>
                <input
                  id={csvInputId}
                  ref={csvInputRef}
                  type="file"
                  accept=".csv,text/csv"
                  className="hidden"
                  onChange={handleCSVUpload}
                />
                <InfoButton align="left" panelWidth="w-[300px]">
                  <div className="px-4 py-3.5 space-y-2.5">
                    <p className="text-[10px] font-bold uppercase tracking-widest" style={{ color: "rgba(var(--c-amber-rgb),0.7)" }}>CSV format</p>
                    <p className="text-[11px] leading-relaxed" style={{ color: "rgba(var(--fg-rgb),0.55)" }}>
                      First column is the step index (0-based). Column headers are variable names. Only the <strong style={{ color: "rgba(var(--fg-rgb),0.8)" }}>last row</strong> is read — it represents your most recent observed values and the simulation step they correspond to.
                    </p>
                    <pre className="text-[10px] font-mono px-2.5 py-2 rounded-lg leading-relaxed whitespace-pre" style={{ background: "rgba(var(--fg-rgb),0.05)", color: "rgba(var(--fg-rgb),0.6)", border: "1px solid rgba(var(--fg-rgb),0.07)" }}>{`step,revenue,customers\n0,95000,480\n1,102000,510\n2,110000,543`}</pre>
                    <p className="text-[11px] leading-relaxed" style={{ color: "rgba(var(--fg-rgb),0.45)" }}>
                      You can upload a downloaded simulation CSV directly — the last row becomes the observed baseline. For vector variables the header uses <code className="text-[10px] px-1 rounded" style={{ background: "rgba(var(--fg-rgb),0.07)" }}>[D1]</code>, <code className="text-[10px] px-1 rounded" style={{ background: "rgba(var(--fg-rgb),0.07)" }}>[D2]</code>… and the components are averaged to a scalar automatically.
                    </p>
                    <p className="text-[11px] leading-relaxed" style={{ color: "rgba(var(--fg-rgb),0.35)" }}>
                      Variable names must match exactly. Unrecognised columns are silently skipped.
                    </p>
                  </div>
                </InfoButton>
              </div>

              {entryError && (
                <div className="flex items-center gap-1.5 mb-3">
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="#f87171" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                    <circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/>
                  </svg>
                  <p className="text-[11px]" style={{ color: "#f87171" }}>{entryError}</p>
                </div>
              )}

              <div className="flex items-center gap-3 flex-wrap">
                {/* Epochs stepper */}
                <div className="flex items-center gap-1.5">
                  <span className="text-[10px] font-bold uppercase tracking-widest" style={{ color: "rgba(var(--fg-rgb),0.35)" }} title="One calibration pass per call. For large drift, apply suggestions, re-simulate, then re-calibrate — each round closes the gap further.">epochs</span>
                  <div className="flex items-center rounded-lg overflow-hidden" style={{ border: "1px solid rgba(var(--fg-rgb),0.1)" }}>
                    <button
                      type="button"
                      onClick={() => setNIterations(v => Math.max(1, v - 1))}
                      disabled={nIterations <= 1}
                      className="w-6 h-7 flex items-center justify-center text-[12px] transition-all"
                      style={{ background: "rgba(var(--fg-rgb),0.04)", color: nIterations <= 1 ? "rgba(var(--fg-rgb),0.2)" : "rgba(var(--fg-rgb),0.6)" }}
                    >−</button>
                    <span className="text-[11px] font-mono tabular-nums" style={{ minWidth: 22, textAlign: "center", color: "var(--fg)" }}>{nIterations}</span>
                    <button
                      type="button"
                      disabled
                      className="w-6 h-7 flex items-center justify-center text-[12px]"
                      style={{ background: "rgba(var(--fg-rgb),0.04)", color: "rgba(var(--fg-rgb),0.2)", cursor: "not-allowed" }}
                    >+</button>
                  </div>
                </div>
                <button
                  onClick={handleAnalyse}
                  disabled={analysing || !selectedSimId || observedEntries.length === 0}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-[12px] font-semibold transition-all disabled:opacity-40"
                  style={{ background: "rgba(var(--c-amber-rgb),0.15)", border: "1px solid rgba(var(--c-amber-rgb),0.4)", color: "rgba(var(--c-amber-rgb),0.95)" }}
                >
                  {analysing ? (
                    <><span className="inline-block w-3 h-3 border-2 border-current border-t-transparent rounded-full animate-spin" />Analysing…</>
                  ) : (
                    <><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/></svg>Analyze</>
                  )}
                </button>
                {result && (
                  <button onClick={() => { setResult(null); setSelected(new Set()); }}
                    className="text-[11px] transition-opacity" style={{ color: "var(--fg)", opacity: 0.3 }}
                    onMouseEnter={(e) => (e.currentTarget.style.opacity = "0.6")}
                    onMouseLeave={(e) => (e.currentTarget.style.opacity = "0.3")}>
                    Clear
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* ── Analyzing overlay ── */}
          {analysing && createPortal(<CalibrationAnalyzeAnimation />, document.body)}

          {/* ── Results ── */}
          {result && (
            <div className="space-y-4">

              {/* Row 1: Ring gauge + variable drifts */}
              <div className="grid grid-cols-1 md:grid-cols-[176px_1fr] gap-4">

                {/* Ring gauge */}
                <div className="rounded-2xl p-5 flex flex-col" style={{ background: "var(--bg-raised)", border: "1px solid var(--border-default)" }}>
                  <div className="flex items-center gap-1.5 mb-4">
                    <h2 className="text-[11px] font-bold uppercase tracking-widest" style={{ color: "var(--fg)", opacity: 0.4 }}>Overall drift</h2>
                    <InfoButton align="left" panelWidth="w-[310px]">
                      <div className="px-4 py-3.5 space-y-3">
                        <p className="text-[10px] font-bold uppercase tracking-widest" style={{ color: "rgba(var(--c-amber-rgb),0.7)" }}>What does this number mean?</p>
                        <p className="text-[11px] leading-relaxed" style={{ color: "rgba(var(--fg-rgb),0.55)" }}>
                          Each variable you observed gets its own drift percentage (see the panel to the right). This gauge combines all of them into a single score — it penalises large individual gaps more than small ones.
                        </p>
                        <div className="px-2.5 py-2 rounded-lg space-y-1" style={{ background: "rgba(var(--fg-rgb),0.04)", border: "1px solid rgba(var(--fg-rgb),0.07)" }}>
                          <p className="text-[10px] font-mono" style={{ color: "rgba(var(--fg-rgb),0.55)" }}>per variable: (predicted − observed) / |observed|</p>
                          <p className="text-[10px] font-mono" style={{ color: "rgba(var(--fg-rgb),0.7)" }}>overall = √( mean of all per-variable drift² )</p>
                        </div>
                        <p className="text-[11px] leading-relaxed" style={{ color: "rgba(var(--fg-rgb),0.45)" }}>
                          If the drift stays high after applying all suggestions, it means the available parameters don't have enough leverage to explain the gap — the model may be structurally missing a relationship.
                        </p>
                        <div className="space-y-1.5 pt-0.5">
                          {([
                            { color: "#4ade80", label: "Under 5%", desc: "Simulation closely tracks reality — parameter values are likely well-calibrated" },
                            { color: "#fbbf24", label: "5–15%", desc: "Noticeable gap — apply top suggestions, re-simulate, and re-check" },
                            { color: "#f87171", label: "Over 15%", desc: "Large divergence — if suggestions don't help, a structural relationship is probably missing from the model" },
                          ]).map(({ color, label, desc }) => (
                            <div key={label} className="flex items-start gap-2">
                              <span className="w-2 h-2 rounded-full flex-shrink-0 mt-1.5" style={{ background: color }} />
                              <p className="text-[11px]" style={{ color: "rgba(var(--fg-rgb),0.5)" }}>
                                <span className="font-semibold" style={{ color: "rgba(var(--fg-rgb),0.8)" }}>{label}</span> — {desc}
                              </p>
                            </div>
                          ))}
                        </div>
                      </div>
                    </InfoButton>
                  </div>
                  <div className="flex flex-col items-center flex-1 justify-center">
                    <div className="relative flex items-center justify-center">
                      <div className="absolute rounded-full pointer-events-none" style={{ width: 80, height: 80, background: `radial-gradient(circle, ${driftColor(result.overall_drift_pct)}20 0%, transparent 70%)` }} />
                      <svg viewBox="0 0 96 96" width="96" height="96">
                        <circle cx="48" cy="48" r="34" fill="none" strokeWidth="7" stroke="rgba(255,255,255,0.06)" />
                        <circle cx="48" cy="48" r="34" fill="none" strokeWidth="7"
                          stroke={driftColor(result.overall_drift_pct)}
                          strokeDasharray={`${ringPct * circ} ${circ}`}
                          strokeLinecap="round"
                          style={{ transform: "rotate(-90deg)", transformOrigin: "48px 48px", transition: "stroke-dasharray 0.8s cubic-bezier(0.4,0,0.2,1)" }}
                        />
                        <text x="48" y="47" textAnchor="middle" dominantBaseline="middle"
                          fontSize="13" fontWeight="800" fontFamily="monospace"
                          fill={driftColor(result.overall_drift_pct)}>
                          {result.overall_drift_pct.toFixed(1)}%
                        </text>
                        <text x="48" y="60" textAnchor="middle" dominantBaseline="middle"
                          fontSize="8" fontWeight="600" letterSpacing="0.08em"
                          fill={driftColor(result.overall_drift_pct)} opacity="0.65">
                          DRIFT
                        </text>
                      </svg>
                    </div>
                    <p className="text-[11px] font-semibold mt-2 text-center" style={{ color: driftColor(result.overall_drift_pct) }}>
                      {driftLabel(result.overall_drift_pct)}
                    </p>
                    <div className="flex items-center gap-3 mt-1.5">
                      <span className="text-[10px]" style={{ color: "var(--fg)", opacity: 0.38 }}>
                        <span className="font-bold" style={{ opacity: 0.8 }}>{result.parameter_drifts.length}</span> variables
                      </span>
                      <span className="text-[10px]" style={{ color: "var(--fg)", opacity: 0.38 }}>
                        <span className="font-bold" style={{ opacity: 0.8 }}>{result.suggestions.length}</span> suggestions
                      </span>
                    </div>
                    {result.iteration_history && result.iteration_history.length > 1 && (() => {
                      const hist = result.iteration_history!;
                      const maxDrift = Math.max(...hist);
                      return (
                        <div className="w-full mt-3 pt-2.5" style={{ borderTop: "1px solid rgba(var(--fg-rgb),0.06)" }}>
                          <p className="text-[8px] font-bold uppercase tracking-widest text-center mb-1.5" style={{ color: "rgba(var(--fg-rgb),0.3)" }}>
                            {hist.length} epochs
                          </p>
                          <div className="flex items-end justify-center gap-0.5 h-7">
                            {hist.map((drift, i) => (
                              <div key={i} className="w-2 rounded-t-sm flex-shrink-0" style={{
                                height: Math.max(3, (drift / (maxDrift || 1)) * 24),
                                background: driftColor(drift),
                                opacity: 0.65,
                              }} />
                            ))}
                          </div>
                          <div className="flex items-center justify-between mt-1">
                            <span className="text-[9px] font-mono" style={{ color: "rgba(var(--fg-rgb),0.3)" }}>{hist[0].toFixed(1)}%</span>
                            <span className="text-[9px] font-mono" style={{ color: "rgba(var(--fg-rgb),0.55)" }}>→ {hist[hist.length - 1].toFixed(1)}%</span>
                          </div>
                        </div>
                      );
                    })()}
                  </div>
                </div>

                {/* Per-variable drift list */}
                <div className="rounded-2xl p-5 flex flex-col" style={{ background: "var(--bg-raised)", border: "1px solid var(--border-default)" }}>
                  <div className="flex items-center gap-1.5 mb-4">
                    <h2 className="text-[11px] font-bold uppercase tracking-widest" style={{ color: "var(--fg)", opacity: 0.4 }}>Divergence</h2>
                    <InfoButton align="left" panelWidth="w-[290px]">
                      <div className="px-4 py-3.5 space-y-3">
                        <p className="text-[10px] font-bold uppercase tracking-widest" style={{ color: "rgba(var(--c-amber-rgb),0.7)" }}>Where did the model diverge?</p>
                        <p className="text-[11px] leading-relaxed" style={{ color: "rgba(var(--fg-rgb),0.55)" }}>
                          Each row shows how far off the simulation was for one variable at the step you provided, expressed as a percentage of the real observed value.
                        </p>
                        <div className="px-2.5 py-2 rounded-lg" style={{ background: "rgba(var(--fg-rgb),0.04)", border: "1px solid rgba(var(--fg-rgb),0.07)" }}>
                          <p className="text-[10px] font-mono" style={{ color: "rgba(var(--fg-rgb),0.6)" }}>drift = (predicted − observed) / |observed|</p>
                        </div>
                        <p className="text-[11px] leading-relaxed" style={{ color: "rgba(var(--fg-rgb),0.45)" }}>
                          Over-predicted means the simulation ran too high. Under-predicted means it ran too low. The mini chart shows the simulation&apos;s full trajectory — the filled dot is where it ended, the ring marker is where reality was.
                        </p>
                        <p className="text-[11px] leading-relaxed" style={{ color: "rgba(var(--fg-rgb),0.4)" }}>
                          Adding more observed variables gives the calibration more information to work with — it can then find adjustments that reduce the gap across all of them at once rather than optimising for just one.
                        </p>
                      </div>
                    </InfoButton>
                  </div>

                  <div className="space-y-2">
                    {result.parameter_drifts.map((vd) => {
                      const drift = vd.components[0].drift_pct;
                      const isUp = drift > 0;
                      const predicted = vd.components[0].predicted_final;
                      const observed = vd.components[0].observed_final;
                      const predictedHistory: number[] = flattenHistory((result.predicted[vd.name] ?? []) as unknown[]);
                      return (
                        <div key={vd.name} className="rounded-xl px-3 py-2.5"
                          style={{ background: "rgba(0,0,0,0.08)", border: `1px solid ${driftColor(vd.rms_drift_pct)}22`, borderLeft: `3px solid ${driftColor(vd.rms_drift_pct)}88` }}>

                          <div className="flex items-center gap-3">
                            {/* Name + kind */}
                            <div className="flex flex-col gap-1 min-w-0 flex-shrink-0" style={{ width: "110px" }}>
                              <span className="text-[11px] font-semibold truncate" style={{ color: "var(--fg)" }}>{vd.name}</span>
                              {vd.stateful && (
                                <span className="text-[9px] font-bold uppercase tracking-wide px-1.5 py-0.5 rounded self-start"
                                  style={{ background: "rgba(var(--c-amber-rgb),0.12)", color: "rgba(var(--c-amber-rgb),1)" }}>
                                  carries state
                                </span>
                              )}
                            </div>

                            {/* Drift chart — hidden on small screens */}
                            <div className="hidden sm:block flex-1 min-w-0">
                              {predictedHistory.length >= 2 ? (
                                <DriftChart values={predictedHistory} observedFinal={observed} color={driftColor(vd.rms_drift_pct)} id={vd.name} width={160} height={50} />
                              ) : (
                                <div className="h-[46px]" />
                              )}
                            </div>

                            {/* Drift % */}
                            <div className="flex flex-col items-end flex-shrink-0 ml-auto sm:ml-0">
                              <div className="flex items-baseline gap-0.5">
                                <span className="text-[26px] sm:text-[28px] font-black tabular-nums leading-none" style={{ color: driftColor(vd.rms_drift_pct) }}>
                                  {Math.abs(drift).toFixed(1)}
                                </span>
                                <span className="text-[14px] sm:text-[15px] font-bold" style={{ color: driftColor(vd.rms_drift_pct) }}>%</span>
                              </div>
                              <span className="text-[8px] font-bold uppercase tracking-widest" style={{ color: driftColor(vd.rms_drift_pct), opacity: 0.6 }}>drift</span>
                            </div>

                            {/* Direction + values — desktop only */}
                            <div className="hidden sm:flex flex-col items-end gap-0.5 flex-shrink-0" style={{ width: "96px" }}>
                              <span className="text-[10px] font-semibold" style={{ color: "var(--fg)" }}>
                                {isUp ? "↑ over-predicted" : "↓ under-predicted"}
                              </span>
                              <span className="text-[10px] font-mono" style={{ color: "rgba(var(--fg-rgb),0.38)" }}>
                                simulation {formatNumber(predicted)}
                              </span>
                              <span className="text-[10px] font-mono font-semibold" style={{ color: "rgba(var(--fg-rgb),0.75)" }}>
                                observation {formatNumber(observed)}
                              </span>
                            </div>
                          </div>

                          {/* Mobile only: direction + values row */}
                          <div className="flex sm:hidden items-center justify-between mt-1.5 gap-2">
                            <span className="text-[10px] font-semibold" style={{ color: "var(--fg)", opacity: 0.75 }}>
                              {isUp ? "↑ over-predicted" : "↓ under-predicted"}
                            </span>
                            <div className="flex items-center gap-2">
                              <span className="text-[10px] font-mono" style={{ color: "rgba(var(--fg-rgb),0.38)" }}>
                                sim {formatNumber(predicted)}
                              </span>
                              <span className="text-[10px] font-mono font-semibold" style={{ color: "rgba(var(--fg-rgb),0.75)" }}>
                                obs {formatNumber(observed)}
                              </span>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* Row 2: Suggestions */}
              {result.suggestions.length > 0 && (
                <div className="rounded-2xl p-5" style={{ background: "var(--bg-raised)", border: "1px solid var(--border-default)" }}>
                  <div className="flex items-center justify-between mb-4">
                    <div className="flex items-center gap-1.5">
                      <h2 className="text-[11px] font-bold uppercase tracking-widest" style={{ color: "var(--fg)", opacity: 0.4 }}>Calibrations</h2>
                      <InfoButton align="left" panelWidth="w-[300px]">
                        <div className="px-4 py-3.5 space-y-1.5">
                          <p className="text-[10px] font-bold uppercase tracking-widest mb-3" style={{ color: "rgba(var(--c-amber-rgb),0.7)" }}>About these suggestions</p>

                          {([
                            {
                              title: "How the suggestions are computed",
                              body: "The engine uses an influence map built during the simulation — a record of how much each parameter moves each output when changed. It then solves a single equation across all parameters at once: what combination of proportional adjustments minimises the total gap across all observed variables? Parameters are compared fairly regardless of their magnitude — a 10% change to a rate of 0.05 and a 10% change to a budget of 5,000,000 are treated as equally costly. Each adjustment is also capped at ±80% of the current value to keep suggestions realistic.",
                            },
                            {
                              title: "What influence % means",
                              body: "If you applied all the suggestions, the total correction would be split across parameters. The influence % is each parameter's share of that total. A parameter at 74% is responsible for nearly all of the correction; one at 2% barely contributes. Use the min. influence slider to hide low-signal parameters and focus on the ones that matter.",
                            },
                            {
                              title: "High / medium / low",
                              body: "These are rank labels, not thresholds. High = the single most influential parameter. Medium = 2nd and 3rd. Low = everything else. The labels stay meaningful even when influence is evenly distributed.",
                            },
                            {
                              title: "What gets changed when you apply",
                              body: "For a parameter with no formula, the suggestion updates the value used everywhere it appears. For one that builds on its own past, it updates what the parameter holds at step 0 — the starting point for the next simulation. Useful for parameters you actively control (budget, headcount) but won't fix a wrong formula or a missing relationship.",
                            },
                            {
                              title: "Nothing applies automatically",
                              body: "Check the rows you want and click Apply. Changes take effect on the next simulation run. Re-run calibration afterwards to see whether the drift improved — if it stays high, the model may be missing a structural relationship that no parameter adjustment can fix.",
                            },
                          ] as { title: string; body: string }[]).map(({ title, body }) => (
                            <details key={title} className="group rounded-lg overflow-hidden" style={{ border: "1px solid rgba(var(--fg-rgb),0.07)" }}>
                              <summary className="flex items-center justify-between px-3 py-2 cursor-pointer list-none select-none"
                                style={{ background: "rgba(var(--fg-rgb),0.03)" }}>
                                <span className="text-[11px] font-semibold" style={{ color: "rgba(var(--fg-rgb),0.75)" }}>{title}</span>
                                <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"
                                  className="flex-shrink-0 transition-transform group-open:rotate-180" style={{ color: "rgba(var(--fg-rgb),0.35)" }}>
                                  <polyline points="6 9 12 15 18 9"/>
                                </svg>
                              </summary>
                              <p className="px-3 py-2.5 text-[11px] leading-relaxed" style={{ color: "rgba(var(--fg-rgb),0.5)", borderTop: "1px solid rgba(var(--fg-rgb),0.07)" }}>{body}</p>
                            </details>
                          ))}
                        </div>
                      </InfoButton>
                    </div>
                    <div className="flex items-center gap-2.5">
                      <button onClick={() => setSelected(new Set(filteredSuggestions.map((s) => s.parameter_id)))}
                        className="text-[11px] font-medium" style={{ color: "rgba(var(--c-amber-rgb),0.7)" }}>
                        Select all
                      </button>
                    </div>
                  </div>

                  {/* Influence filter bar */}
                  <div className="flex items-center gap-2.5 mb-4 px-3 py-2 rounded-xl" style={{ background: "rgba(var(--fg-rgb),0.04)", border: "1px solid rgba(var(--fg-rgb),0.08)" }}>
                    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" className="flex-shrink-0" style={{ color: "rgba(var(--fg-rgb),0.35)" }}>
                      <polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"/>
                    </svg>
                    <span className="text-[9px] font-bold uppercase tracking-widest flex-shrink-0" style={{ color: "rgba(var(--fg-rgb),0.4)" }}>min. influence</span>
                    <input
                      type="range" min={0} max={100} step={5}
                      value={minInfluence}
                      onChange={e => setMinInfluence(Number(e.target.value))}
                      className="calib-slider flex-1"
                    />
                    <span className="text-[11px] font-bold tabular-nums w-8 text-right flex-shrink-0" style={{ color: "rgba(var(--c-amber-rgb),0.85)" }}>
                      {minInfluence}%
                    </span>
                    <div className="w-px h-3.5 flex-shrink-0" style={{ background: "rgba(var(--fg-rgb),0.12)" }} />
                    <span className="text-[10px] tabular-nums flex-shrink-0 whitespace-nowrap" style={{ color: "rgba(var(--fg-rgb),0.35)" }}>
                      {filteredSuggestions.length} shown · <span style={{ color: "rgba(var(--fg-rgb),0.55)" }}>{shownSignalPct}%</span>
                    </span>
                  </div>

                  {/* Scrollable list with fade hint — or empty-filter state */}
                  {filteredSuggestions.length === 0 ? (
                    <div className="flex flex-col items-center gap-2 py-8 text-center">
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ color: "rgba(var(--fg-rgb),0.2)" }}>
                        <polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"/>
                      </svg>
                      <p className="text-[12px]" style={{ color: "rgba(var(--fg-rgb),0.35)" }}>
                        No suggestions above {minInfluence}% influence.
                      </p>
                      <button onClick={() => setMinInfluence(0)} className="text-[11px] font-medium transition-opacity" style={{ color: "rgba(var(--c-amber-rgb),0.7)" }}
                        onMouseEnter={e => (e.currentTarget.style.opacity = "1")} onMouseLeave={e => (e.currentTarget.style.opacity = "0.7")}>
                        Reset filter
                      </button>
                    </div>
                  ) : (<>
                  <div className="relative mb-4">
                  <div className="space-y-2 max-h-[420px] overflow-y-auto pr-0.5" style={{ scrollbarWidth: "thin", scrollbarColor: "rgba(var(--fg-rgb),0.18) transparent" }}>
                    {filteredSuggestions.map((s, i) => {
                      const changePct = ((s.suggested_value - s.current_value) / (Math.abs(s.current_value) + 1e-8)) * 100;
                      const isUp = changePct > 0;
                      const isLargeAdj = Math.abs(changePct) > 50;
                      const isChecked = selected.has(s.parameter_id);
                      const impactWidth = Math.round(s.impact_score * 100);
                      const [fmtCurrent, fmtSuggested] = fmtPair(s.current_value, s.suggested_value);
                      const impactColor = s.impact_label === "high"
                        ? "rgba(var(--c-amber-rgb),0.9)"
                        : s.impact_label === "medium"
                        ? "rgba(var(--c-amber-rgb),0.55)"
                        : "rgba(var(--fg-rgb),0.3)";
                      return (
                        <div key={s.parameter_id} onClick={() => toggleSuggestion(s.parameter_id)}
                          className="rounded-xl cursor-pointer transition-all overflow-hidden dv-slide-up"
                          style={{
                            background: isChecked ? "rgba(var(--c-amber-rgb),0.06)" : "var(--bg-base)",
                            border: isChecked ? "1px solid rgba(var(--c-amber-rgb),0.3)" : "1px solid var(--border-default)",
                            animationDelay: `${i * 45}ms`,
                          }}>

                          {/* Top accent stripe for impact */}
                          <div className="h-[2px]" style={{
                            background: s.impact_label === "high"
                              ? "linear-gradient(90deg,rgba(var(--c-amber-rgb),0.7) 0%,transparent 60%)"
                              : s.impact_label === "medium"
                              ? "linear-gradient(90deg,rgba(var(--c-amber-rgb),0.35) 0%,transparent 60%)"
                              : "transparent",
                          }} />

                          <div className="flex items-start gap-3 px-3.5 py-3">
                            {/* Checkbox */}
                            <div className="w-[18px] h-[18px] mt-0.5 rounded-md flex-shrink-0 flex items-center justify-center transition-all"
                              style={{
                                background: isChecked ? "rgba(var(--c-amber-rgb),0.18)" : "transparent",
                                border: isChecked ? "1.5px solid rgba(var(--c-amber-rgb),0.65)" : "1.5px solid var(--border-default)",
                              }}>
                              {isChecked && <svg width="10" height="10" viewBox="0 0 10 10" fill="none"><path d="M2 5l2.5 2.5L8 3" stroke="rgba(var(--c-amber-rgb),1)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/></svg>}
                            </div>

                            {/* Unified content — same layout on all screen sizes */}
                            <div className="flex-1 min-w-0">

                              {/* Row 1: name + kind + adjustment */}
                              <div className="flex items-center gap-1.5 mb-2">
                                <span className="text-[12px] font-semibold truncate" style={{ color: "var(--fg)" }}>{s.parameter_name}</span>
                                {s.stateful && (
                                  <span className="text-[9px] px-1.5 py-0.5 rounded font-bold uppercase tracking-wide flex-shrink-0"
                                    style={{ background: "rgba(var(--c-amber-rgb),0.12)", color: "rgba(var(--c-amber-rgb),1)" }}>
                                    carries state
                                  </span>
                                )}
                                <div className="ml-auto flex items-center gap-1.5 flex-shrink-0">
                                  {isLargeAdj && <LargeAdjWarning />}
                                  <div className="text-right">
                                    <div className="text-[8px] font-semibold uppercase tracking-widest mb-0.5" style={{ color: "rgba(var(--fg-rgb),0.3)" }}>adjustment</div>
                                    <span className="text-[11px] font-bold tabular-nums px-2 py-0.5 rounded-lg"
                                      style={{
                                        background: isLargeAdj ? "rgba(251,191,36,0.1)" : isUp ? "rgba(74,222,128,0.12)" : "rgba(248,113,113,0.12)",
                                        color: isLargeAdj ? "#fbbf24" : isUp ? "#22c55e" : "#ef4444",
                                      }}>
                                      {isUp ? "↑" : "↓"} {Math.abs(changePct).toFixed(1)}%
                                    </span>
                                  </div>
                                </div>
                              </div>

                              {/* Row 2: influence bar + % */}
                              <div className="flex items-center gap-2 mb-2">
                                <span className="text-[8px] font-bold uppercase tracking-widest flex-shrink-0" style={{ color: "rgba(var(--fg-rgb),0.3)" }}>influence</span>
                                <div className="flex-1 h-1.5 rounded-full overflow-hidden" style={{ background: "rgba(var(--fg-rgb),0.08)" }}>
                                  <div className="h-full rounded-full dv-bar-grow" style={{
                                    width: `${impactWidth}%`,
                                    animationDelay: `${i * 45 + 120}ms`,
                                    background: s.impact_label === "high"
                                      ? "linear-gradient(90deg,rgba(var(--c-amber-rgb),0.85),rgba(var(--c-amber-rgb),0.5))"
                                      : s.impact_label === "medium"
                                      ? "rgba(var(--c-amber-rgb),0.45)"
                                      : "rgba(var(--fg-rgb),0.2)",
                                  }} />
                                </div>
                                <span className="text-[11px] font-bold tabular-nums flex-shrink-0" style={{ color: impactColor }}>
                                  {Math.round(s.impact_score * 100)}%
                                </span>
                              </div>

                              {/* Row 3: current value → suggested value */}
                              <div className="flex items-center gap-3">
                                <div>
                                  <div className="text-[8px] font-semibold uppercase tracking-widest mb-0.5" style={{ color: "rgba(var(--fg-rgb),0.3)" }}>current value</div>
                                  <div className="text-[12px] font-mono tabular-nums" style={{ color: "rgba(var(--fg-rgb),0.55)" }}>{fmtCurrent}</div>
                                </div>
                                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ color: "var(--fg)", opacity: 0.2, flexShrink: 0 }}>
                                  <line x1="5" y1="12" x2="19" y2="12"/><polyline points="12 5 19 12 12 19"/>
                                </svg>
                                <div>
                                  <div className="text-[8px] font-semibold uppercase tracking-widest mb-0.5" style={{ color: "rgba(var(--fg-rgb),0.3)" }}>suggested value</div>
                                  <div className="text-[12px] font-bold font-mono tabular-nums" style={{ color: "var(--fg)" }}>{fmtSuggested}</div>
                                </div>
                              </div>

                              {/* Row 4: visual delta bar */}
                              <div className="mt-2 flex items-center gap-2">
                                <div className="flex-1 h-1 rounded-full overflow-hidden" style={{ background: "rgba(var(--fg-rgb),0.06)" }}>
                                  <div className="h-full rounded-full transition-all" style={{
                                    width: `${Math.min(Math.abs(changePct), 100)}%`,
                                    background: isLargeAdj ? "rgba(251,191,36,0.6)" : isUp ? "rgba(74,222,128,0.55)" : "rgba(248,113,113,0.55)",
                                  }} />
                                </div>
                                <span className="text-[9px] font-bold tabular-nums flex-shrink-0" style={{ color: isLargeAdj ? "#fbbf24" : isUp ? "#22c55e" : "#ef4444" }}>
                                  {isUp ? "+" : ""}{changePct.toFixed(1)}%
                                </span>
                              </div>

                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                  {/* Bottom fade — hints that the list is scrollable */}
                  <div className="absolute bottom-0 left-0 right-0 h-10 pointer-events-none" style={{ background: "linear-gradient(to top, var(--bg-raised) 10%, transparent 100%)" }} />
                  </div>

                  {result.missing_equation_hint && (
                    <div className="flex gap-2.5 px-3.5 py-2.5 rounded-xl mb-4"
                      style={{ background: "rgba(var(--c-amber-rgb),0.06)", border: "1px solid rgba(var(--c-amber-rgb),0.16)" }}>
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="rgba(var(--c-amber-rgb),0.7)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="flex-shrink-0 mt-0.5">
                        <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>
                      </svg>
                      <p className="text-[11px] leading-relaxed" style={{ color: "rgba(var(--c-amber-rgb),0.8)" }}>
                        <span className="font-semibold">Structural hint — </span>{result.missing_equation_hint}
                      </p>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-3 pt-3.5" style={{ borderTop: "1px solid var(--border-subtle)" }}>
                    <p className="text-[11px]" style={{ color: "var(--fg)", opacity: 0.32 }}>
                      {visibleSelectedIds.size} of {filteredSuggestions.length} selected · takes effect after applying.
                    </p>
                    <button
                      onClick={handleApply}
                      disabled={applying || visibleSelectedIds.size === 0}
                      className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-[12px] font-semibold transition-all disabled:opacity-40"
                      style={{ background: "rgba(var(--c-amber-rgb),0.15)", border: "1px solid rgba(var(--c-amber-rgb),0.4)", color: "rgba(var(--c-amber-rgb),0.95)" }}>
                      {applying ? (
                        <><span className="inline-block w-3 h-3 border-2 border-current border-t-transparent rounded-full animate-spin" />Applying…</>
                      ) : (
                        <><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><polyline points="20 6 9 17 4 12"/></svg>Apply {visibleSelectedIds.size > 0 ? visibleSelectedIds.size : ""} selected</>
                      )}
                    </button>
                  </div>
                  </>)}
                </div>
              )}

              {result.suggestions.length === 0 && (
                <div className="rounded-2xl px-6 py-8 text-center" style={{ background: "var(--bg-raised)", border: "1px solid var(--border-default)" }}>
                  <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className="mx-auto mb-3" style={{ color: "var(--fg)", opacity: 0.22 }}>
                    <circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/>
                  </svg>
                  <p className="text-[12px]" style={{ color: "var(--fg)", opacity: 0.38 }}>No upstream variables to adjust. The variables you observed may be the model&apos;s root-level inputs — nothing upstream drives them. Update their values directly on the parameter detail pages.</p>
                </div>
              )}

            </div>
          )}

        </div>

      {toast && (
        <NoticeToast message={toast.message} tone={toast.tone ?? "info"} onClose={() => setToast(null)} />
      )}

      <AIChatWidget
        stateId={stateIdNum}
        sessionId={agentSessionId}
        onDataChanged={load}
      />
    </Shell>
  );
}
