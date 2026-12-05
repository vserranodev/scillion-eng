"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { SimulationRead, ParameterRead } from "@/lib/api";
import { LineChart, type Series } from "./line-chart";
import { formatNumber, useUnitSymbols, unitSymbol } from "@/lib/utils";
import { InfoButton } from "./ui";
import { ModelInfluenceGraph } from "./simulation-influence-graph";
import { AIChatWidget } from "./ai-chat-widget";
import { useAskAgent, AskAgentButton, AskAgentPopup } from "./ask-agent";
import type { SimRun } from "./simulation-results";
import type { BulkSimulationResponse } from "@/lib/api";
type BulkData = BulkSimulationResponse;

// Matches LineChart's internal COLOR_PALETTE order (first 5), per theme, so the legend
// chips here line up exactly with the chart lines in both light and dark.
const PALETTE_DARK = ["#34d399", "#818cf8", "#d4a843", "#f87171", "#38bdf8"];
const PALETTE_LIGHT = ["#059669", "#4338ca", "#92650a", "#dc2626", "#0284c7"];

// True when the app is in light theme — mirrors line-chart's data-theme observer so
// series colours track the theme without a page reload.
function useIsLight() {
  const [isLight, setIsLight] = useState(false);
  useEffect(() => {
    const check = () => setIsLight(document.documentElement.dataset.theme === "light");
    check();
    const observer = new MutationObserver(check);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => observer.disconnect();
  }, []);
  return isLight;
}

type SimulationResultsModalProps = {
  simulation?: SimulationRead | null;
  simRun?: SimRun | null;
  onClose: () => void;
  onBack?: () => void;
  parameters?: ParameterRead[];
};

interface SimulationHistory {
  [key: string]: number[] | number[][];
}

interface StatEntry {
  name: string;
  initial: number;
  final: number;
  change: number;
  changePercent: string;
  minValue: number;
  maxValue: number;
  type: 'stateful' | 'stateless';
}

export function downloadSimulationCSV(history: SimulationHistory, label?: string, dimensionLabels?: string[] | string[][] | null) {
  const varNames = Object.keys(history);
  if (varNames.length === 0) return;
  const numSteps = history[varNames[0]].length;

  // Scan ALL steps (not just [0]) — some computed vars have a scalar at step 0
  // but arrays at subsequent steps, causing header/row mismatch if we only check [0].
  const varMeta: Record<string, { isVec: boolean; numDims: number }> = {};
  for (const name of varNames) {
    const vals = history[name];
    const firstVec = vals.find(v => Array.isArray(v)) as number[] | undefined;
    varMeta[name] = { isVec: firstVec !== undefined, numDims: firstVec?.length ?? 0 };
  }

  const isMultiIndexLabels = Array.isArray(dimensionLabels?.[0]);
  const axis0Labels = isMultiIndexLabels ? (dimensionLabels as string[][])[0] : null;
  const axis1Labels = isMultiIndexLabels ? (dimensionLabels as string[][])[1] : null;
  const axis1Length = axis1Labels?.length ?? 1;

  const headers: string[] = ["step"];
  for (const name of varNames) {
    const { isVec, numDims } = varMeta[name];
    if (isVec) {
      for (let d = 0; d < numDims; d++) {
        let flatLabel: string;
        if (isMultiIndexLabels && axis0Labels && axis1Labels) {
          flatLabel = `${axis0Labels[Math.floor(d / axis1Length)]}_${axis1Labels[d % axis1Length]}`;
        } else {
          flatLabel = (dimensionLabels as string[] | null)?.[d] ?? `D${d + 1}`;
        }
        headers.push(`${name}[${flatLabel}]`);
      }
    } else {
      headers.push(name);
    }
  }

  const rows: string[] = [headers.join(",")];
  for (let s = 0; s < numSteps; s++) {
    const row: (string | number)[] = [s];
    for (const name of varNames) {
      const vals = history[name];
      const { isVec, numDims } = varMeta[name];
      if (isVec) {
        const entry = vals[s];
        if (Array.isArray(entry)) {
          entry.forEach(v => row.push(v));
        } else {
          // Step 0 stored as scalar for a vector variable — repeat it across all dims
          for (let d = 0; d < numDims; d++) row.push((entry as number) ?? "");
        }
      } else {
        row.push((vals[s] as number) ?? "");
      }
    }
    rows.push(row.join(","));
  }

  const blob = new Blob([rows.join("\n")], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `simulation_${label ?? "results"}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

// ── CompareVarBlock ──────────────────────────────────────────────────────────
// Renders one variable's chart + per-model final value footer.
// Highlighted winner has a faint color glow background; a crown marks #1.
interface CompareVarBlockProps {
  name: string;
  bulk: BulkData;
  isStateful: boolean;
  rank: number; // 1 = highest spread (most interesting)
}

function CompareVarBlock({ name, bulk, isStateful }: CompareVarBlockProps) {
  const series: Series[] = bulk.runs.map((r, i) => ({
    name: bulk.state_names[r.state_id] ?? `State ${r.state_id}`,
    values: ((r.history as Record<string, number[]>)[name] ?? []) as number[],
  }));

  // Footer: only models that actually have this variable (idx = original model index, so the
  // colour stays aligned with the overlaid chart line and the rest of the cards).
  const finals = bulk.runs
    .map((r, i) => ({ r, i }))
    .filter(({ r }) => {
      const vals = (r.history as Record<string, number[]>)[name];
      return Array.isArray(vals) && vals.length > 0;
    })
    .map(({ r, i }) => {
      const vals = (r.history as Record<string, number[]>)[name];
      return { stateId: r.state_id, value: vals[vals.length - 1] ?? 0, idx: i };
    });

  const maxFinal = finals.length > 0 ? Math.max(...finals.map(f => f.value)) : 0;
  const minFinal = finals.length > 0 ? Math.min(...finals.map(f => f.value)) : 0;
  const spread = maxFinal - minFinal;
  const isLight = useIsLight();
  const PALETTE = isLight ? PALETTE_LIGHT : PALETTE_DARK;
  const labelColor = isStateful ? (isLight ? "#92650a" : "#d4a843") : (isLight ? "#4338ca" : "#818cf8");

  return (
    <div
      className="rounded-xl overflow-hidden transition-all"
      style={{
        border: "1px solid rgba(var(--fg-rgb),0.07)",
        background: "rgba(var(--fg-rgb),0.015)",
      }}
    >
      {/* Card header */}
      <div className="flex items-center justify-between px-3 pt-3 pb-1.5">
        <div className="flex items-center gap-2">
          <span
            className="w-1.5 h-1.5 rounded-full flex-shrink-0"
            style={{ background: labelColor, boxShadow: `0 0 6px ${labelColor}88` }}
          />
          <span className="text-[11px] font-semibold" style={{ color: labelColor }}>{name}</span>
        </div>
        <div className="flex items-center gap-2">
          {spread > 0 && (
            <span
              className="text-[9px] font-mono px-1.5 py-0.5 rounded"
              style={{ background: "rgba(var(--fg-rgb),0.04)", color: "rgba(var(--fg-rgb),0.4)", border: "1px solid rgba(var(--fg-rgb),0.07)" }}
            >
              ±{formatNumber(spread / 2)}
            </span>
          )}
        </div>
      </div>

      {/* Chart */}
      <div className="px-2 pb-1">
        <LineChart series={series} height={160} showLegend={false} />
      </div>

      {/* Per-model footer */}
      <div
        className="flex items-stretch border-t"
        style={{ borderColor: "rgba(var(--fg-rgb),0.06)" }}
      >
        {finals.map((f, i) => {
          const color = PALETTE[f.idx % PALETTE.length];

          return (
            <div
              key={f.stateId}
              className="flex-1 flex flex-col items-center gap-0.5 pt-2 pb-2.5 px-1 transition-all"
              style={{
                borderRight: i < finals.length - 1 ? "1px solid rgba(var(--fg-rgb),0.05)" : undefined,
              }}
            >
              {/* Model name */}
              <span
                className="text-[8px] font-bold uppercase tracking-wider truncate max-w-full px-1"
                style={{ color }}
              >
                {bulk.state_names[f.stateId] ?? `S${f.stateId}`}
              </span>

              {/* Final value */}
              <span
                className="text-[12px] font-mono font-bold leading-tight"
                style={{ color: "rgba(var(--fg-rgb),0.65)" }}
              >
                {formatNumber(f.value)}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

interface ComparisonBodyProps {
  bulk: BulkData;
  varNames: string[];
  statefulNames: Set<string>;
  typeFilter: 'all' | 'stateful' | 'stateless';
}

function ComparisonBody({ bulk, varNames, statefulNames, typeFilter }: ComparisonBodyProps) {
  const [errorsDismissed, setErrorsDismissed] = useState(false);
  const hasErrors = !errorsDismissed && bulk.errors && Object.keys(bulk.errors).length > 0;

  // Already sorted by spread from the caller — the most divergent first, whatever they are.
  const visibleVarNames = typeFilter === 'all'
    ? varNames
    : varNames.filter(n => statefulNames.has(n) === (typeFilter === 'stateful'));

  return (
    <div className="flex flex-col gap-6">

      {/* ── Dismissible errors banner ─────────────────────────────────── */}
      {hasErrors && (
        <div
          className="flex items-start gap-3 rounded-xl px-4 py-3"
          style={{
            background: "rgba(var(--c-neg-rgb),0.07)",
            border: "1px solid rgba(var(--c-neg-rgb),0.18)",
          }}
        >
          <svg className="flex-shrink-0 mt-0.5" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="rgba(var(--c-neg-rgb),0.8)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/>
          </svg>
          <div className="flex-1 text-[11px] leading-relaxed space-y-0.5" style={{ color: "rgba(var(--c-neg-rgb),0.75)" }}>
            {Object.entries(bulk.errors ?? {}).map(([id, err]) => (
              <div key={id}>
                <span className="font-semibold">{bulk.state_names[Number(id)] ?? `State ${id}`}:</span> {err}
              </div>
            ))}
          </div>
          <button
            type="button"
            onClick={() => setErrorsDismissed(true)}
            className="flex-shrink-0 opacity-40 hover:opacity-80 transition-opacity text-[16px] leading-none mt-0.5"
            style={{ color: "rgba(var(--c-neg-rgb),0.8)" }}
          >
            ×
          </button>
        </div>
      )}

      {/* ── One list, ranked by how much the runs diverge ─────────────── */}
      <div className={`grid grid-cols-1 gap-4 ${bulk.runs.length < 3 ? "sm:grid-cols-2" : ""}`}>
        {visibleVarNames.map((n, i) => (
          <CompareVarBlock key={n} name={n} bulk={bulk} isStateful={statefulNames.has(n)} rank={i + 1} />
        ))}
      </div>
    </div>
  );
}

export function SimulationResultsModal({ simulation, simRun, onClose, onBack, parameters = [] }: SimulationResultsModalProps) {
  const isComparison = !!simRun?.bulk && simRun.bulk.runs.length > 1;
  const unitSymbols = useUnitSymbols();
  const isLight = useIsLight();
  const PALETTE = isLight ? PALETTE_LIGHT : PALETTE_DARK;
  const [showChartInfo, setShowChartInfo] = useState(false);
  const [selectedVarIdx, setSelectedVarIdx] = useState(0);
  const [scalar1DPage, setScalar1DPage] = useState<number>(-1); // -1 = all vars, 0..n-1 = per variable
  const [comparisonFilter, setComparisonFilter] = useState<'all' | 'stateful' | 'stateless'>('all'); // bulk view: which section(s) to show
  const [showLegend, setShowLegend] = useState<boolean | null>(null); // null = auto
  const [openSections, setOpenSections] = useState<Record<string, boolean>>({ stateful: true, stateless: true });
  const toggleSection = (type: string) => setOpenSections(prev => ({ ...prev, [type]: !prev[type] }));
  const [view, setView] = useState<'chart' | 'graph'>('chart');
  const [openDescId, setOpenDescId] = useState<string | null>(null);
  const [axis0Filter, setAxis0Filter] = useState<number>(0);
  const [axis1Filter, setAxis1Filter] = useState<number>(-1);

  const { open: agentOpen, activate: activateAgent, deactivate: deactivateAgent } = useAskAgent();
  const [minimized, setMinimized] = useState(false);
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  const [interacting, setInteracting] = useState(false);
  const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);
  const W = 900, NAVBAR_H = 52, HEADER_H = 52;

  const onDragStart = (e: React.MouseEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest("button,select,input")) return;
    e.preventDefault();
    const vW = Math.min(W, window.innerWidth - 16);
    const resolved = pos ?? { x: Math.max(8, (window.innerWidth - vW) / 2), y: NAVBAR_H + 16 };
    dragRef.current = { startX: e.clientX, startY: e.clientY, origX: resolved.x, origY: resolved.y };
    setInteracting(true);
    const onMove = (ev: MouseEvent) => {
      if (!dragRef.current) return;
      const w = Math.min(W, window.innerWidth - 16);
      setPos({
        x: Math.max(8, Math.min(dragRef.current.origX + ev.clientX - dragRef.current.startX, window.innerWidth - w)),
        y: Math.max(NAVBAR_H, dragRef.current.origY + ev.clientY - dragRef.current.startY),
      });
    };
    const onUp = () => {
      dragRef.current = null;
      setInteracting(false);
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const history = useMemo((): SimulationHistory | null => {
    if (isComparison) return simRun!.bulk!.runs[0].history as SimulationHistory;
    if (simRun) return simRun.history as SimulationHistory;
    const results = simulation?.results as { history?: SimulationHistory } | null;
    return results?.history ?? null;
  }, [isComparison, simRun, simulation?.results]);

  const dimensionLabels = useMemo((): string[] | string[][] | null => {
    if (simRun) return simRun.labels ?? null;
    const results = simulation?.results as { labels?: string[] | string[][] } | null;
    return results?.labels ?? null;
  }, [simRun, simulation?.results]);

  const gradientMatrix = useMemo(() => {
    if (isComparison || simRun) return null;
    const results = simulation?.results as { gradient_matrix?: Record<string, Record<string, number>> } | null;
    return results?.gradient_matrix ?? null;
  }, [isComparison, simRun, simulation?.results]);

  const isVectorized = useMemo(() => {
    if (isComparison) return false;
    if (!history) return false;
    const firstKey = Object.keys(history)[0];
    return firstKey ? Array.isArray(history[firstKey][0]) : false;
  }, [isComparison, history]);

  const isMultiIndex = useMemo(() => Array.isArray(dimensionLabels?.[0]), [dimensionLabels]);

  const axes = useMemo((): [string[], string[]] | null => {
    if (!isMultiIndex || !dimensionLabels) return null;
    const nested = dimensionLabels as unknown as string[][];
    return [nested[0], nested[1]];
  }, [isMultiIndex, dimensionLabels]);

  const varNames = useMemo(() => {
    if (!history) return [];
    if (!isComparison) return Object.keys(history);
    // Union across all runs: show a variable if ANY model has it. Models that don't have
    // it simply contribute no line (and are dropped from that card's footer). This lets you
    // compare models that don't share the exact same parameter set.
    const seen = new Set<string>();
    const union: string[] = [];
    for (const run of simRun!.bulk!.runs) {
      for (const key of Object.keys(run.history as Record<string, unknown>)) {
        if (!seen.has(key)) { seen.add(key); union.push(key); }
      }
    }
    return union;
  }, [history, isComparison, simRun]);

  const typeOf = (name: string): StatEntry['type'] => {
    const found = parameters.find(p => p.name === name);
    return found?.stateful ? 'stateful' : 'stateless';
  };

  // Bulk view: how many of each type are present, for the comparison filter labels.
  const statefulVarCount = varNames.filter(n => typeOf(n) === 'stateful').length;
  const statelessVarCount = varNames.length - statefulVarCount;

  const typeColor = (t: StatEntry['type']) =>
    t === 'stateful' ? (isLight ? '#92650a' : '#d4a843') : (isLight ? '#4338ca' : '#818cf8');

  const descriptionOf = (name: string): string | null | undefined => {
    return parameters.find(p => p.name === name)?.description;
  };

  const unitSymbolOf = (name: string): string =>
    unitSymbol(parameters.find(p => p.name === name)?.unit, unitSymbols);

  useEffect(() => { setSelectedVarIdx(0); setScalar1DPage(-1); setAxis0Filter(0); setAxis1Filter(-1); setComparisonFilter('all'); }, [simulation?.id, simRun?.simulationId]);

  // ── Clamp index if var list shrinks ──────────────────────────────────────
  const safeIdx = Math.min(selectedVarIdx, Math.max(0, varNames.length - 1));

  // ── Chart series for current view ─────────────────────────────────────────
  const chartSeries = useMemo((): Series[] => {
    if (!history || varNames.length === 0) return [];
    const name = varNames[safeIdx];
    const raw = history[name];
    if (!raw || raw.length === 0) return [];

    if (isVectorized) {
      const vals = raw as number[][];
      if (isMultiIndex && axes) {
        const [ax0, ax1] = axes;
        const cols = ax1.length;
        if (axis1Filter >= 0 && axis0Filter < 0) {
          return ax0.map((label, i) => ({ name: label, values: vals.map(step => step[i * cols + axis1Filter]) }));
        }
        if (axis0Filter >= 0 && axis1Filter >= 0) {
          return [{ name: `${ax0[axis0Filter]} · ${ax1[axis1Filter]}`, values: vals.map(step => step[axis0Filter * cols + axis1Filter]) }];
        }
        const row = Math.max(0, axis0Filter);
        return ax1.map((label, j) => ({ name: label, values: vals.map(step => step[row * cols + j]) }));
      }
      const numDims = vals[0]?.length ?? 0;
      return Array.from({ length: numDims }, (_, d) => ({
        name: dimensionLabels?.[d] as string ?? `D${d + 1}`,
        values: vals.map(step => step[d]),
      }));
    }
    // 1D: all vars on overview page, single var on per-variable pages
    if (scalar1DPage === -1) {
      return varNames.map(n => ({ name: n, values: (history[n] ?? []) as number[] }));
    }
    const selName = varNames[scalar1DPage] ?? varNames[0];
    return [{ name: selName, values: (history[selName] ?? []) as number[] }];
  }, [history, varNames, safeIdx, isVectorized, scalar1DPage, isMultiIndex, axes, axis0Filter, axis1Filter]);

  // ── Scalar stats (all variables, 1D case) ────────────────────────────────
  const scalarStats = useMemo((): StatEntry[] => {
    if (!history || isVectorized) return [];
    const typeOrder: Record<StatEntry['type'], number> = { stateful: 0, stateless: 1 };
    return Object.entries(history)
      .map(([name, raw]) => {
        const values = raw as number[];
        const initial = values[0] ?? 0;
        const final = values[values.length - 1] ?? 0;
        return {
          name,
          initial,
          final,
          change: final - initial,
          changePercent: initial !== 0 ? (((final - initial) / Math.abs(initial)) * 100).toFixed(1) : "0.0",
          minValue: Math.min(...values),
          maxValue: Math.max(...values),
          type: typeOf(name),
        };
      })
      .sort((a, b) => typeOrder[a.type] - typeOrder[b.type]);
  }, [history, isVectorized]);

  const { withPct, maxAbsPct } = useMemo(() => {
    if (!history || scalarStats.length === 0) return { withPct: [], maxAbsPct: 1 };
    const withPct = scalarStats.map(s => {
      const vals = (history[s.name] ?? []) as number[];
      const initial = vals[0] ?? 0;
      const final = vals[vals.length - 1] ?? 0;
      const pct = initial !== 0 ? ((final - initial) / Math.abs(initial)) * 100 : 0;
      return { ...s, pct };
    });
    return { withPct, maxAbsPct: Math.max(...withPct.map(s => Math.abs(s.pct)), 0.01) };
  }, [scalarStats, history]);

  // ── Chart min/max reference lines (per-variable views only) ─────────────
  const chartRefLines = useMemo((): { min?: number; max?: number } => {
    const isPerVar = isVectorized || (!isVectorized && scalar1DPage >= 0);
    if (!isPerVar || chartSeries.length === 0) return {};
    const allVals = chartSeries.flatMap(s => s.values).filter(v => isFinite(v));
    if (allVals.length === 0) return {};
    const minV = Math.min(...allVals);
    const maxV = Math.max(...allVals);
    if (minV === maxV) return {};
    return { min: minV, max: maxV };
  }, [chartSeries, isVectorized, scalar1DPage]);

  const createdDate = simulation?.created_at
    ? new Date(simulation.created_at).toLocaleString('en-US', { year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' })
    : "Unknown";

  const stepXLabels = useMemo((): string[] | null => {
    const tc = simulation?.time_config;
    if (!tc) return null;
    const numSteps = chartSeries[0]?.values.length ?? 0;
    if (numSteps === 0) return null;
    const deltaT = tc.delta_t ?? 1;
    const UNIT_MS: Record<string, number> = {
      hour: 3600000, day: 86400000, week: 604800000,
      month: 2592000000, quarter: 7776000000, year: 31536000000,
    };
    const unitMs = UNIT_MS[tc.timestep_unit] ?? UNIT_MS.day;
    const origin = new Date(tc.start_time).getTime();
    return Array.from({ length: numSteps }, (_, i) => {
      const d = new Date(origin + (i + 1) * deltaT * unitMs);
      if (tc.timestep_unit === "hour") return d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false });
      if (tc.timestep_unit === "day") return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
      if (tc.timestep_unit === "week") return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
      if (tc.timestep_unit === "month") return d.toLocaleDateString(undefined, { month: "short", year: "2-digit" });
      if (tc.timestep_unit === "quarter") return `Q${Math.floor(d.getMonth() / 3) + 1} ${d.getFullYear()}`;
      return String(d.getFullYear());
    });
  }, [simulation?.time_config, chartSeries]);

  const selectedVarName = varNames[safeIdx] ?? "";
  const selectedVarType = typeOf(selectedVarName);

  if (typeof document === "undefined") return null;

  const agentInitialPrompt = (() => {
    const nameCtx = simulation?.name ? ` for "${simulation.name}"` : "";
    if (isComparison) return `I'm looking at the model comparison results${nameCtx}. Can you analyse what you see?`;
    if (view === "graph") return `I'm looking at the causal influence graph${nameCtx}. Can you help me interpret it?`;
    if (scalar1DPage >= 0 && varNames[scalar1DPage]) return `I'm looking at the chart for variable "${varNames[scalar1DPage]}"${nameCtx}. Can you help me interpret it?`;
    return `I'm looking at the simulation results overview${nameCtx}. Can you help me interpret them?`;
  })();

  const panelW = Math.min(W, window.innerWidth - 16);
  return createPortal(
    <>
    <div
      className="flex flex-col overflow-hidden dv-scale-in"
      style={{
        position: "fixed",
        left: pos?.x ?? Math.max(8, (window.innerWidth - panelW) / 2),
        top: pos?.y ?? NAVBAR_H + 16,
        zIndex: 90,
        width: panelW,
        height: minimized ? HEADER_H : "80vh",
        maxHeight: `calc(100vh - ${NAVBAR_H}px)`,
        borderRadius: 16,
        background: "var(--bg-raised)",
        border: "1px solid rgba(var(--fg-rgb),0.09)",
        boxShadow: "0 24px 80px rgba(0,0,0,0.28)",
        transition: interacting ? "none" : "height 0.2s cubic-bezier(0.16,1,0.3,1)",
      }}
    >
        {/* ── Header — drag handle ── */}
        <div onMouseDown={onDragStart} className="flex-shrink-0 border-b flex flex-col gap-2 px-4 pt-3 pb-3" style={{ background: "var(--bg-raised)", cursor: "grab", userSelect: "none", borderColor: minimized ? "transparent" : "rgba(var(--fg-rgb),0.1)" }}>

          {/* Row 1: title + close */}
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              {onBack && (
                <button
                  onClick={onBack}
                  className="flex items-center gap-1 text-[11px] font-medium opacity-40 hover:opacity-90 transition-opacity flex-shrink-0"
                  style={{ color: "var(--fg)" }}
                >
                  <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                    <polyline points="15 18 9 12 15 6"/>
                  </svg>
                  History
                </button>
              )}
              <h2 className="text-[14px] font-semibold flex-shrink-0" style={{ color: "var(--fg)" }}>
                {isComparison ? "Model comparison" : "Simulation results"}
              </h2>
              <InfoButton align="left">
                <div className="px-3.5 py-3 flex flex-col gap-2.5">
                  <p className="text-[11px] leading-relaxed" style={{ color: "rgba(var(--fg-rgb),0.7)" }}>
                    {isComparison
                      ? "Each colour represents a different model variant run in parallel. Cards show the final value for every parameter — useful for side-by-side scenario comparison."
                      : "Each card shows how a parameter evolved over the simulation. The chart overlays all Monte Carlo realisations; the band width reflects uncertainty from your deviation settings."}
                  </p>
                  <div className="flex flex-col gap-1">
                    <div className="flex items-start gap-2">
                      <code className="text-[9px] font-mono px-1 py-0.5 rounded flex-shrink-0" style={{ background: "rgba(var(--fg-rgb),0.07)", color: "rgba(var(--fg-rgb),0.6)" }}>±value</code>
                      <span className="text-[9.5px]" style={{ color: "rgba(var(--fg-rgb),0.5)" }}>Half the spread across Monte Carlo paths — a proxy for output uncertainty.</span>
                    </div>
                    <div className="flex items-start gap-2">
                      <code className="text-[9px] font-mono px-1 py-0.5 rounded flex-shrink-0" style={{ background: "rgba(var(--fg-rgb),0.07)", color: "rgba(var(--fg-rgb),0.6)" }}>Chart / Graph</code>
                      <span className="text-[9.5px]" style={{ color: "rgba(var(--fg-rgb),0.5)" }}>Switch between time-series charts and the causal influence graph view.</span>
                    </div>
                  </div>
                </div>
              </InfoButton>
              {isComparison && simRun?.bulk && (
                <div className="flex items-center gap-1.5 flex-wrap">
                  {simRun.bulk.runs.map((r, i) => (
                    <span key={r.state_id} className="flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-full" style={{ background: `${PALETTE[i % PALETTE.length]}18`, color: PALETTE[i % PALETTE.length], border: `1px solid ${PALETTE[i % PALETTE.length]}40` }}>
                      <span className="w-1.5 h-1.5 rounded-full flex-shrink-0" style={{ background: PALETTE[i % PALETTE.length] }} />
                      {simRun.bulk!.state_names[r.state_id] ?? `State ${r.state_id}`}
                    </span>
                  ))}
                </div>
              )}
            </div>
            <div className="flex items-center gap-1 flex-shrink-0">
              {simulation?.state_id && (
                <AskAgentButton onClick={activateAgent} title="Ask agent about these results" />
              )}
              <button type="button" onClick={() => setMinimized(v => !v)} className="w-6 h-6 flex items-center justify-center rounded opacity-40 hover:opacity-90 transition-opacity" style={{ color: "var(--fg)" }}>
                <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  {minimized ? <polyline points="18 15 12 9 6 15"/> : <polyline points="6 9 12 15 18 9"/>}
                </svg>
              </button>
              <button onClick={onClose} className="flex-shrink-0 text-[18px] leading-none opacity-40 hover:opacity-100 transition-opacity" style={{ color: "var(--fg)" }}>×</button>
            </div>
          </div>

          {/* Row 2: controls */}
          {!minimized && <div className="flex items-center gap-2 flex-wrap">

            {/* View toggle: Charts | Graph — hidden in comparison mode */}
            {!isComparison && (
              <div className="flex items-center rounded-lg overflow-hidden flex-shrink-0" style={{ border: "1px solid rgba(var(--fg-rgb),0.1)", background: "rgba(var(--fg-rgb),0.04)" }}>
                {(['chart', 'graph'] as const).map((v) => (
                  <button
                    key={v}
                    onClick={() => setView(v)}
                    className="px-3 py-1 text-[10px] font-bold uppercase tracking-widest transition-all"
                    style={{
                      background: view === v ? "rgba(var(--fg-rgb),0.1)" : "transparent",
                      color: view === v ? "rgba(var(--fg-rgb),0.85)" : "rgba(var(--fg-rgb),0.38)",
                      borderRight: v === 'chart' ? "1px solid rgba(var(--fg-rgb),0.1)" : undefined,
                    }}
                  >
                    {v === 'chart' ? 'Charts' : 'Graph'}
                  </button>
                ))}
              </div>
            )}

            {/* Variable picker — vectorized mode */}
            {view === 'chart' && isVectorized && varNames.length > 1 && (
              <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg min-w-0" style={{ background: "rgba(var(--fg-rgb),0.05)", border: "1px solid rgba(var(--fg-rgb),0.1)" }}>
                <button onClick={() => setSelectedVarIdx(i => Math.max(0, i - 1))} disabled={safeIdx === 0}
                  className="px-1.5 py-0.5 text-[12px] font-bold rounded transition-opacity flex-shrink-0"
                  style={{ color: safeIdx === 0 ? "rgba(var(--fg-rgb),0.3)" : "rgba(var(--fg-rgb),0.7)", cursor: safeIdx === 0 ? "not-allowed" : "pointer" }}>←</button>
                <span className="text-[11px] font-semibold px-1 truncate" style={{ color: typeColor(selectedVarType), maxWidth: "clamp(60px,30vw,140px)" }} title={selectedVarName}>{selectedVarName}</span>
                <button onClick={() => setSelectedVarIdx(i => Math.min(varNames.length - 1, i + 1))} disabled={safeIdx === varNames.length - 1}
                  className="px-1.5 py-0.5 text-[12px] font-bold rounded transition-opacity flex-shrink-0"
                  style={{ color: safeIdx === varNames.length - 1 ? "rgba(var(--fg-rgb),0.3)" : "rgba(var(--fg-rgb),0.7)", cursor: safeIdx === varNames.length - 1 ? "not-allowed" : "pointer" }}>→</button>
                <span className="text-[9px] font-mono ml-1 flex-shrink-0" style={{ color: "rgba(var(--fg-rgb),0.55)" }}>{safeIdx + 1}/{varNames.length}</span>
              </div>
            )}

            {/* Page picker — 1D mode */}
            {view === 'chart' && !isComparison && !isVectorized && varNames.length > 1 && (
              <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg min-w-0" style={{ background: "rgba(var(--fg-rgb),0.05)", border: "1px solid rgba(var(--fg-rgb),0.1)" }}>
                <button onClick={() => setScalar1DPage(p => p <= 0 ? -1 : p - 1)} disabled={scalar1DPage === -1}
                  className="px-1.5 py-0.5 text-[12px] font-bold rounded transition-opacity flex-shrink-0"
                  style={{ color: scalar1DPage === -1 ? "rgba(var(--fg-rgb),0.3)" : "rgba(var(--fg-rgb),0.7)", cursor: scalar1DPage === -1 ? "not-allowed" : "pointer" }}>←</button>
                <span className="text-[11px] font-semibold px-1 truncate"
                  style={{ color: scalar1DPage === -1 ? "rgba(var(--fg-rgb),0.6)" : typeColor(typeOf(varNames[scalar1DPage])), maxWidth: "clamp(60px,30vw,140px)" }}
                  title={scalar1DPage === -1 ? "All" : varNames[scalar1DPage]}>
                  {scalar1DPage === -1 ? "All" : varNames[scalar1DPage]}
                </span>
                <button onClick={() => setScalar1DPage(p => Math.min(varNames.length - 1, p + 1))} disabled={scalar1DPage === varNames.length - 1}
                  className="px-1.5 py-0.5 text-[12px] font-bold rounded transition-opacity flex-shrink-0"
                  style={{ color: scalar1DPage === varNames.length - 1 ? "rgba(var(--fg-rgb),0.3)" : "rgba(var(--fg-rgb),0.7)", cursor: scalar1DPage === varNames.length - 1 ? "not-allowed" : "pointer" }}>→</button>
                <span className="text-[9px] font-mono ml-1 flex-shrink-0" style={{ color: "rgba(var(--fg-rgb),0.55)" }}>
                  {scalar1DPage === -1 ? "ALL" : `${scalar1DPage + 1}/${varNames.length}`}
                </span>
              </div>
            )}

            {/* Multi-index axis filters */}
            {isMultiIndex && axes && (
              <div className="w-full flex flex-col gap-1 pt-1 border-t" style={{ borderColor: "rgba(var(--fg-rgb),0.08)" }}>
                <div className="flex items-center gap-1 overflow-x-auto" style={{ scrollbarWidth: "none" }}>
                  {axes[0].map((label, i) => {
                    const isActive = axis0Filter === i;
                    return (
                      <button key={i} onClick={() => {
                        const nextAxis0Filter = isActive ? -1 : i;
                        const wouldLeaveNothingSelected = nextAxis0Filter < 0 && axis1Filter < 0;
                        setAxis0Filter(wouldLeaveNothingSelected ? 0 : nextAxis0Filter);
                      }}
                        className="px-2 py-0.5 rounded-full text-[10px] font-semibold flex-shrink-0 transition-all"
                        style={{
                          background: isActive ? "rgba(var(--fg-rgb),0.14)" : "rgba(var(--fg-rgb),0.05)",
                          color: isActive ? "rgba(var(--fg-rgb),0.9)" : "rgba(var(--fg-rgb),0.4)",
                          border: `1px solid ${isActive ? "rgba(var(--fg-rgb),0.22)" : "rgba(var(--fg-rgb),0.1)"}`,
                        }}>{label}</button>
                    );
                  })}
                </div>
                <div className="flex items-center gap-1 overflow-x-auto" style={{ scrollbarWidth: "none" }}>
                  {axes[1].map((label, j) => {
                    const isActive = axis1Filter === j;
                    return (
                      <button key={j} onClick={() => {
                        const nextAxis1Filter = isActive ? -1 : j;
                        const wouldLeaveNothingSelected = nextAxis1Filter < 0 && axis0Filter < 0;
                        setAxis1Filter(wouldLeaveNothingSelected ? -1 : nextAxis1Filter);
                        if (wouldLeaveNothingSelected) setAxis0Filter(0);
                      }}
                        className="px-2 py-0.5 rounded-full text-[10px] font-semibold flex-shrink-0 transition-all"
                        style={{
                          background: isActive ? "rgba(var(--fg-rgb),0.14)" : "rgba(var(--fg-rgb),0.05)",
                          color: isActive ? "rgba(var(--fg-rgb),0.9)" : "rgba(var(--fg-rgb),0.4)",
                          border: `1px solid ${isActive ? "rgba(var(--fg-rgb),0.22)" : "rgba(var(--fg-rgb),0.1)"}`,
                        }}>{label}</button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Bulk comparison filter — single inline select (replaces the dead pills/arrows) */}
            {isComparison && varNames.length > 1 && (
              <select
                value={comparisonFilter}
                onChange={e => setComparisonFilter(e.target.value as 'all' | 'stateful' | 'stateless')}
                className="ml-auto text-[10px] font-mono rounded-lg px-2 py-1 outline-none cursor-pointer"
                style={{ background: "rgba(var(--fg-rgb),0.05)", border: "1px solid rgba(var(--fg-rgb),0.1)", color: "rgba(var(--fg-rgb),0.7)" }}
              >
                <option value="all">All parameters ({varNames.length})</option>
                {statefulVarCount > 0 && <option value="stateful">Carries state ({statefulVarCount})</option>}
                {statelessVarCount > 0 && <option value="stateless">Does not ({statelessVarCount})</option>}
              </select>
            )}

            {/* Variable type pills — quick jump (hidden on mobile); non-comparison only */}
            {!isComparison && (
            <div className={`hidden sm:flex items-center gap-1 flex-wrap ml-auto ${view === 'graph' ? 'invisible' : ''}`}>
              {isVectorized && (['stateful', 'stateless'] as const).map(t => {
                const group = varNames.filter(n => typeOf(n) === t);
                if (group.length === 0) return null;
                return (
                  <button key={t} onClick={() => setSelectedVarIdx(varNames.indexOf(group[0]))}
                    className="px-2 py-0.5 rounded text-[9px] font-bold uppercase tracking-widest transition-opacity"
                    style={{ background: `${typeColor(t)}18`, color: typeColor(t), border: `1px solid ${typeColor(t)}30`, opacity: selectedVarType === t ? 1 : 0.45 }}>
                    {t === 'stateful' ? 'carries state' : 'does not'} ({group.length})
                  </button>
                );
              })}
              {!isVectorized && varNames.length > 1 && (
                <>
                  <button onClick={() => setScalar1DPage(-1)}
                    className="px-2 py-0.5 rounded text-[9px] font-bold uppercase tracking-widest transition-opacity"
                    style={{ background: "rgba(var(--fg-rgb),0.05)", color: "rgba(var(--fg-rgb),0.5)", border: "1px solid rgba(var(--fg-rgb),0.1)", opacity: scalar1DPage === -1 ? 1 : 0.45 }}>
                    all
                  </button>
                  {(['stateful', 'stateless'] as const).map(t => {
                    const group = varNames.filter(n => typeOf(n) === t);
                    if (group.length === 0) return null;
                    const activeType = scalar1DPage >= 0 ? typeOf(varNames[scalar1DPage]) : null;
                    return (
                      <button key={t} onClick={() => setScalar1DPage(varNames.indexOf(group[0]))}
                        className="px-2 py-0.5 rounded text-[9px] font-bold uppercase tracking-widest transition-opacity"
                        style={{ background: `${typeColor(t)}18`, color: typeColor(t), border: `1px solid ${typeColor(t)}30`, opacity: activeType === t ? 1 : 0.45 }}>
                        {t === 'stateful' ? 'carries state' : 'does not'} ({group.length})
                      </button>
                    );
                  })}
                </>
              )}
            </div>
            )}

          </div>}
        </div>

        {/* ── Body ── */}
        {!minimized && <div className="flex-1 overflow-auto p-4 space-y-6">

          {/* ── Comparison mode body ── */}
          {isComparison && simRun?.bulk && (() => {
            const bulk = simRun.bulk;
            const statefulNames = new Set(parameters.filter(p => p.stateful).map(p => p.name));

            // ── Sort variables by spread (highest divergence first) ──────────────
            const sortedVarNames = [...varNames].sort((a, b) => {
              const spread = (name: string) => {
                // Only models that actually have this variable — a model missing it must not
                // count as a 0 and fake divergence.
                const vals = bulk.runs
                  .map(r => (r.history as Record<string, number[]>)[name])
                  .filter(v => Array.isArray(v) && v.length > 0)
                  .map(v => v[v.length - 1]);
                if (vals.length === 0) return 0;
                return Math.max(...vals) - Math.min(...vals);
              };
              return spread(b) - spread(a);
            });

            // ── Errors dismissible state — use a local variable trick via IIFE ──
            // (can't use hooks inside IIFE — render as a component instead)
            return <ComparisonBody
              bulk={bulk}
              varNames={sortedVarNames}
              statefulNames={statefulNames}
              typeFilter={comparisonFilter}
            />;
          })()}

          {view === 'graph' && !isComparison && (
            <div className="rounded-lg p-4" style={{ background: "rgba(var(--fg-rgb),0.02)", border: "1px solid rgba(var(--fg-rgb),0.08)" }}>
              <ModelInfluenceGraph
                history={history ?? {}}
                stateful_parameters={parameters.filter(p => p.stateful)}
                parameters={parameters.filter(p => !p.stateful)}
                gradientMatrix={gradientMatrix ?? undefined}
                title={simulation?.name ?? `Simulation # · ${simulation?.steps ?? 0} steps`}
              />
            </div>
          )}
          {!isComparison && view === 'chart' && chartSeries.length > 0 ? (
            <>
              {/* ── Main chart ── */}
              <div className="rounded-lg p-4 space-y-3" style={{ background: "rgba(var(--fg-rgb),0.02)", border: "1px solid rgba(var(--fg-rgb),0.08)" }}>
                <div className="flex items-start justify-between gap-4 pb-2 border-b border-white/5">
                  <div className="min-w-0 flex-1">
                    <p className="text-[12px] font-semibold" style={{ color: "rgba(var(--fg-rgb),0.85)" }}>
                      {isVectorized ? selectedVarName : scalar1DPage === -1 ? "Variable dynamics over time" : varNames[scalar1DPage]}
                    </p>
                    {/* Description for the currently-focused variable */}
                    {(() => {
                      const focusedName = isVectorized ? selectedVarName : scalar1DPage >= 0 ? varNames[scalar1DPage] : null;
                      const desc = focusedName ? descriptionOf(focusedName) : null;
                      if (desc) return <p className="text-[10px] mt-1 leading-relaxed max-w-xl" style={{ color: "rgba(var(--fg-rgb),0.68)" }}>{desc}</p>;
                      return null;
                    })()}
                    <p className="text-[10px] mt-0.5" style={{ color: "rgba(var(--fg-rgb),0.55)" }}>
                      {isVectorized
                        ? `Each line is one dimension. X = step, Y = value.`
                        : scalar1DPage === -1
                          ? `Each line is one variable. X = simulation step, Y = value. ${chartSeries[0]?.values.length ?? 0} steps.`
                          : `${varNames[scalar1DPage]} · 1 dimension. X = time step, Y = value. ${chartSeries[0]?.values.length ?? 0} steps.`}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 flex-shrink-0">
                    {/* Legend toggle */}
                    {(() => {
                      const autoOn = chartSeries.length <= 10;
                      const isOn = showLegend !== null ? showLegend : autoOn;
                      return (
                        <button
                          onClick={() => setShowLegend(prev => prev === null ? !autoOn : !prev)}
                          className="flex items-center gap-1.5 px-2 py-1 rounded text-[9px] font-bold uppercase tracking-widest transition-all"
                          style={{ background: isOn ? "rgba(var(--fg-rgb),0.08)" : "rgba(var(--fg-rgb),0.03)", color: isOn ? "rgba(var(--fg-rgb),0.6)" : "rgba(var(--fg-rgb),0.55)", border: "1px solid rgba(var(--fg-rgb),0.08)" }}
                        >
                          <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="18" x2="21" y2="18"/></svg>
                          legend
                        </button>
                      );
                    })()}
                    <div className="relative">
                      <button
                        onClick={() => setShowChartInfo(v => !v)}
                        className="w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-bold transition-all"
                        style={{ background: showChartInfo ? "rgba(var(--accent-rgb),0.2)" : "rgba(var(--fg-rgb),0.06)", color: showChartInfo ? "var(--accent)" : "rgba(var(--fg-rgb),0.65)", border: `1px solid ${showChartInfo ? "rgba(var(--accent-rgb),0.3)" : "rgba(var(--fg-rgb),0.1)"}` }}
                      >i</button>
                      {showChartInfo && (
                        <div className="absolute right-0 top-7 z-20 w-64 rounded-xl p-3 text-[10px] leading-relaxed shadow-xl"
                          style={{ background: "var(--bg-overlay)", border: "1px solid rgba(var(--accent-rgb),0.2)", color: "rgba(var(--fg-rgb),0.65)" }}>
                          {isVectorized
                            ? `Showing all ${chartSeries.length} Monte Carlo paths for "${selectedVarName}". Each line = one observation, pathway. Use ← → in the header to switch variable.`
                            : scalar1DPage === -1
                              ? `Showing all ${varNames.length} variables as separate lines. Use ← → in the header to focus on a single variable.`
                              : `Showing ${varNames[scalar1DPage]} over ${chartSeries[0]?.values.length ?? 0} steps.`}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
                <LineChart series={chartSeries} height={480} showLegend={showLegend !== null ? showLegend : chartSeries.length <= 10} minRef={chartRefLines.min} maxRef={chartRefLines.max} xLabels={stepXLabels ?? undefined} />
              </div>

              {/* ── Vectorized: per-path table for selected variable ── */}
              {isVectorized && (() => {
                const raw = history?.[selectedVarName] as number[][] | undefined;
                if (!raw || raw.length === 0) return null;
                const numDims = raw[0]?.length ?? 0;
                const numSteps = raw.length;
                const stepIndices = Array.from({ length: numSteps }, (_, i) => i);

                return (
                  <div>
                    <div className="flex items-center gap-2 mb-3">
                      <div className="h-px flex-1 bg-white/10" />
                      <span className="text-[10px] font-bold uppercase tracking-widest" style={{ color: typeColor(selectedVarType), opacity: 0.6 }}>
                        {selectedVarName} · {numDims} dimensions
                      </span>
                      <div className="h-px flex-1 bg-white/10" />
                    </div>
                    <div className="rounded-lg overflow-hidden" style={{ border: "1px solid rgba(var(--fg-rgb),0.07)" }}>
                      <div className="overflow-x-auto">
                        <table className="text-[10px] border-collapse w-full">
                          <thead>
                            <tr style={{ background: "rgba(var(--fg-rgb),0.03)", borderBottom: "1px solid rgba(var(--fg-rgb),0.08)" }}>
                              <th className="text-left py-2 px-3 whitespace-nowrap font-bold" style={{ color: "rgba(var(--fg-rgb),0.58)" }}>Dimension</th>
                              {stepIndices.map((si) => {
                                const isFirst = si === 0;
                                const isLast = si === numSteps - 1;
                                return (
                                  <th key={si} className="text-right py-2 px-3 font-mono whitespace-nowrap"
                                    style={{ color: isLast ? "rgba(var(--fg-rgb),0.7)" : isFirst ? "rgba(var(--fg-rgb),0.5)" : "rgba(var(--fg-rgb),0.55)", fontWeight: isLast ? 700 : 400 }}>
                                    step {si}
                                  </th>
                                );
                              })}
                              <th className="text-right py-2 px-3 font-mono font-bold text-white/40 whitespace-nowrap border-l border-white/10">Δ total</th>
                              <th className="text-right py-2 px-3 font-mono font-bold text-white/40 whitespace-nowrap">% total</th>
                              <th className="text-right py-2 px-3 font-mono font-bold whitespace-nowrap border-l border-white/10" style={{ color: "rgba(var(--c-neg-rgb),0.5)" }}>min</th>
                              <th className="text-right py-2 px-3 font-mono font-bold whitespace-nowrap" style={{ color: "rgba(var(--c-pos-rgb),0.5)" }}>max</th>
                            </tr>
                          </thead>
                          <tbody>
                            {(() => {
                              const tableRows: { flatIndex: number; label: string }[] = [];
                              if (isMultiIndex && axes) {
                                const [ax0, ax1] = axes;
                                const axis1Length = ax1.length;
                                if (axis1Filter >= 0 && axis0Filter < 0) {
                                  ax0.forEach((label, i) => tableRows.push({ flatIndex: i * axis1Length + axis1Filter, label }));
                                } else if (axis0Filter >= 0 && axis1Filter >= 0) {
                                  tableRows.push({ flatIndex: axis0Filter * axis1Length + axis1Filter, label: `${ax0[axis0Filter]} · ${ax1[axis1Filter]}` });
                                } else {
                                  const scenarioIndex = Math.max(0, axis0Filter);
                                  ax1.forEach((label, j) => tableRows.push({ flatIndex: scenarioIndex * axis1Length + j, label }));
                                }
                              } else {
                                Array.from({ length: numDims }, (_, d) => tableRows.push({ flatIndex: d, label: dimensionLabels?.[d] as string ?? `D${d + 1}` }));
                              }
                              return tableRows.map(({ flatIndex, label }) => {
                                const dimVals = raw.map(step => step[flatIndex]);
                                const initial = dimVals[0] ?? 0;
                                const final = dimVals[dimVals.length - 1] ?? 0;
                                const delta = final - initial;
                                const pct = initial !== 0 ? (delta / Math.abs(initial)) * 100 : 0;
                                const dc = delta > 0 ? "rgba(var(--c-pos-rgb),0.9)" : delta < 0 ? "rgba(var(--c-neg-rgb),0.9)" : "rgba(var(--fg-rgb),0.65)";
                                const minVal = Math.min(...dimVals);
                                const maxVal = Math.max(...dimVals);
                                return (
                                  <tr key={flatIndex} className="border-b border-white/[0.03] hover:bg-white/[0.02] transition-colors group">
                                    <td className="py-1.5 px-3 font-bold whitespace-nowrap group-hover:opacity-100 transition-opacity" style={{ color: typeColor(selectedVarType), opacity: 0.6 }}>{label}</td>
                                    {stepIndices.map((si) => {
                                      const isLast = si === numSteps - 1;
                                      return (
                                        <td key={si} className="text-right py-1.5 px-3 font-mono whitespace-nowrap"
                                          style={{ color: isLast ? "rgba(var(--fg-rgb),0.9)" : "rgba(var(--fg-rgb),0.5)", fontWeight: isLast ? 700 : 400 }}>
                                          {formatNumber(dimVals[si])}
                                        </td>
                                      );
                                    })}
                                    <td className="text-right py-1.5 px-3 font-mono font-bold whitespace-nowrap border-l border-white/10" style={{ color: dc }}>{delta >= 0 ? "+" : ""}{formatNumber(delta)}</td>
                                    <td className="text-right py-1.5 px-3 font-mono font-bold whitespace-nowrap" style={{ color: dc }}>{pct >= 0 ? "+" : ""}{pct.toFixed(1)}%</td>
                                    <td className="text-right py-1.5 px-3 font-mono whitespace-nowrap border-l border-white/10" style={{ color: "rgba(var(--c-neg-rgb),0.7)" }}>{formatNumber(minVal)}</td>
                                    <td className="text-right py-1.5 px-3 font-mono whitespace-nowrap" style={{ color: "rgba(var(--c-pos-rgb),0.7)" }}>{formatNumber(maxVal)}</td>
                                  </tr>
                                );
                              });
                            })()}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  </div>
                );
              })()}

              {/* ── Scalar: total change overview bar chart (overview page only) ── */}
              {!isVectorized && scalar1DPage === -1 && scalarStats.length > 0 && (() => {
                return (
                  <div>
                    <div className="flex items-center gap-2 mb-3">
                      <div className="h-px flex-1 bg-white/10" />
                      <span className="text-[10px] font-bold text-white/30 uppercase tracking-widest">Total change overview</span>
                      <div className="h-px flex-1 bg-white/10" />
                    </div>
                    <div className="rounded-xl p-4 space-y-4" style={{ background: "rgba(var(--fg-rgb),0.02)", border: "1px solid rgba(var(--fg-rgb),0.06)" }}>
                      <div className="flex items-center gap-4 pb-2 border-b border-white/5">
                        {(['stateful', 'stateless'] as const).filter(t => withPct.some(s => s.type === t)).map(t => (
                          <div key={t} className="flex items-center gap-1.5">
                            <div className="w-2 h-2 rounded-full" style={{ background: typeColor(t) }} />
                            <span className="text-[9px] font-bold uppercase tracking-widest" style={{ color: "rgba(var(--fg-rgb),0.60)" }}>{t}</span>
                          </div>
                        ))}
                        <div className="ml-auto flex items-center gap-3">
                          <div className="flex items-center gap-1.5"><div className="w-6 h-1.5 rounded-full" style={{ background: "rgba(var(--c-pos-rgb),0.6)" }} /><span className="text-[9px] text-white/30">growth</span></div>
                          <div className="flex items-center gap-1.5"><div className="w-6 h-1.5 rounded-full" style={{ background: "rgba(var(--c-neg-rgb),0.6)" }} /><span className="text-[9px] text-white/30">decline</span></div>
                        </div>
                      </div>
                      <div className="space-y-2">
                        {withPct.map(s => {
                          const logMax = Math.log10(maxAbsPct + 1);
                          const logVal = Math.log10(Math.abs(s.pct) + 1);
                          const halfPct = logMax > 0 ? (logVal / logMax) * 50 : 0;
                          const intensity = logMax > 0 ? 0.35 + (logVal / logMax) * 0.65 : 0.35;
                          const positive = s.pct >= 0;
                          const barColor = positive ? `rgba(22,163,74,${0.55 + intensity * 0.45})` : `rgba(220,38,38,${0.55 + intensity * 0.45})`;
                          const desc = descriptionOf(s.name);
                          return (
                            <div key={s.name} className="flex items-center gap-3">
                              <div className="w-28 flex-shrink-0 text-right relative">
                                <span
                                  className="text-[10px] font-semibold truncate block cursor-pointer"
                                  style={{ color: typeColor(s.type) }}
                                  title={s.name}
                                  onClick={(e) => { e.stopPropagation(); setOpenDescId(openDescId === `bar-${s.name}` ? null : `bar-${s.name}`); }}
                                >{s.name}{unitSymbolOf(s.name) && <span className="font-normal text-white/25"> ({unitSymbolOf(s.name)})</span>}</span>
                                {desc && openDescId === `bar-${s.name}` && (
                                  <div className="absolute right-full top-1/2 -translate-y-1/2 mr-2 z-30 w-64 rounded-lg p-2.5 text-[10px] leading-relaxed shadow-xl"
                                    style={{ background: "var(--bg-overlay)", border: "1px solid rgba(var(--fg-rgb),0.12)", color: "rgba(var(--fg-rgb),0.7)" }}>
                                    <div className="fixed inset-0 z-[-1]" onClick={(e) => { e.stopPropagation(); setOpenDescId(null); }} />
                                    <span className="font-semibold block mb-1" style={{ color: typeColor(s.type) }}>{s.name}</span>
                                    {desc}
                                  </div>
                                )}
                              </div>
                              <div className="flex-1 relative h-5 flex items-center">
                                <div className="absolute inset-0 rounded" style={{ background: "rgba(var(--fg-rgb),0.02)" }} />
                                <div className="relative h-3 rounded transition-all duration-500" style={{ width: `${halfPct * 2}%`, background: barColor, boxShadow: `0 0 10px ${barColor}55`, minWidth: halfPct > 0 ? "2px" : 0 }} />
                              </div>
                              <div className="w-16 flex-shrink-0 text-right">
                                <span className="text-[10px] font-mono font-bold" style={{ color: positive ? "rgba(var(--c-pos-rgb),1)" : "rgba(var(--c-neg-rgb),1)" }}>
                                  {positive ? "+" : ""}{s.pct.toFixed(1)}%
                                </span>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                );
              })()}

              {/* ── Scalar: step-by-step values table (overview = all vars, per-page = single var) ── */}
              {!isVectorized && scalarStats.length > 0 && (
                <div>
                  <div className="flex items-center gap-2 mb-3">
                    <div className="h-px flex-1 bg-white/10" />
                    <span className="text-[10px] font-bold text-white/30 uppercase tracking-widest">Values over time</span>
                    <div className="h-px flex-1 bg-white/10" />
                  </div>
                  <div className="rounded-lg overflow-hidden" style={{ border: "1px solid rgba(var(--fg-rgb),0.07)" }}>
                    <div className="overflow-x-auto">
                      {(() => {
                        const steps = (history?.[scalarStats[0]?.name] as number[] | undefined)?.length ?? 0;
                        return (
                          <table className="text-[10px] border-collapse" style={{ minWidth: "100%" }}>
                            <thead>
                              <tr style={{ background: "rgba(var(--fg-rgb),0.03)", borderBottom: "1px solid rgba(var(--fg-rgb),0.08)" }}>
                                <th className="text-left py-2 px-3 whitespace-nowrap" />
                                {Array.from({ length: steps }, (_, i) => (
                                  <th key={i} className="text-right py-2 px-3 font-mono font-bold whitespace-nowrap" style={{ color: i === steps - 1 ? "rgba(var(--fg-rgb),0.6)" : "rgba(var(--fg-rgb),0.55)" }}>step {i}</th>
                                ))}
                                <th className="text-right py-2 px-3 font-mono font-bold text-white/40 whitespace-nowrap border-l border-white/10">Δ total</th>
                                <th className="text-right py-2 px-3 font-mono font-bold text-white/40 whitespace-nowrap">% total</th>
                                <th className="text-right py-2 px-3 font-mono font-bold whitespace-nowrap border-l border-white/10" style={{ color: "rgba(var(--c-neg-rgb),0.5)" }}>min</th>
                                <th className="text-right py-2 px-3 font-mono font-bold whitespace-nowrap" style={{ color: "rgba(var(--c-pos-rgb),0.5)" }}>max</th>
                              </tr>
                            </thead>
                            <tbody>
                              {(() => {
                                const group = scalar1DPage >= 0
                                  ? scalarStats.filter(s => s.name === varNames[scalar1DPage])
                                  : scalarStats;
                                return group.map((s) => {
                                    const type = s.type;
                                    const vals = (history?.[s.name] ?? []) as number[];
                                    const final = vals[vals.length - 1] ?? 0;
                                    const prev = vals[vals.length - 2] ?? final;
                                    const initial = vals[0] ?? 0;
                                    const deltaLast = final - prev;
                                    const pctTotal = initial !== 0 ? ((final - initial) / Math.abs(initial)) * 100 : 0;
                                    const dc = (v: number) => v > 0 ? "rgba(var(--c-pos-rgb),0.9)" : v < 0 ? "rgba(var(--c-neg-rgb),0.9)" : "rgba(var(--fg-rgb),0.65)";
                                    const desc = descriptionOf(s.name);
                                    return (
                                      <tr key={s.name} className="border-b border-white/[0.03] hover:bg-white/[0.02] transition-colors">
                                        <td className="py-1.5 px-3 font-bold whitespace-nowrap relative" style={{ color: typeColor(type) }}>
                                          <span
                                            className="cursor-pointer"
                                            onClick={(e) => { e.stopPropagation(); setOpenDescId(openDescId === `tbl-${s.name}` ? null : `tbl-${s.name}`); }}
                                          >{type === 'stateful' && <span className="font-normal" title="Builds on its own previous value">↻ </span>}{s.name.length > 20 ? s.name.slice(0, 18) + "…" : s.name}{unitSymbolOf(s.name) && <span className="font-normal text-white/25"> ({unitSymbolOf(s.name)})</span>}</span>
                                          {desc && openDescId === `tbl-${s.name}` && (
                                            <div className="absolute left-full top-1/2 -translate-y-1/2 ml-2 z-30 w-72 rounded-lg p-3 text-[10px] leading-relaxed shadow-xl"
                                              style={{ background: "var(--bg-overlay)", border: "1px solid rgba(var(--fg-rgb),0.12)", color: "rgba(var(--fg-rgb),0.7)" }}>
                                              <div className="fixed inset-0 z-[-1]" onClick={(e) => { e.stopPropagation(); setOpenDescId(null); }} />
                                              <span className="font-semibold block mb-1" style={{ color: typeColor(type) }}>{s.name}</span>
                                              {desc}
                                            </div>
                                          )}
                                        </td>
                                        {Array.from({ length: steps }, (_, i) => {
                                          const isLast = i === steps - 1;
                                          return (
                                            <td key={i} className="text-right py-1.5 px-3 font-mono whitespace-nowrap" style={{ color: isLast ? "rgba(var(--fg-rgb),0.9)" : "rgba(var(--fg-rgb),0.5)", fontWeight: isLast ? 700 : 400 }}>
                                              {vals[i] !== undefined ? formatNumber(vals[i]) : "—"}
                                            </td>
                                          );
                                        })}
                                        <td className="text-right py-1.5 px-3 font-mono font-bold whitespace-nowrap border-l border-white/10" style={{ color: dc(deltaLast) }}>
                                          {deltaLast >= 0 ? "+" : ""}{formatNumber(deltaLast)}
                                        </td>
                                        <td className="text-right py-1.5 px-3 font-mono font-bold whitespace-nowrap" style={{ color: dc(pctTotal), opacity: Math.min(0.4 + (Math.abs(pctTotal) / maxAbsPct) * 0.6, 1) }}>
                                          {pctTotal >= 0 ? "+" : ""}{pctTotal.toFixed(1)}%
                                        </td>
                                        <td className="text-right py-1.5 px-3 font-mono whitespace-nowrap border-l border-white/10" style={{ color: "rgba(var(--c-neg-rgb),0.7)" }}>{formatNumber(s.minValue)}</td>
                                        <td className="text-right py-1.5 px-3 font-mono whitespace-nowrap" style={{ color: "rgba(var(--c-pos-rgb),0.7)" }}>{formatNumber(s.maxValue)}</td>
                                      </tr>
                                    );
                                });
                              })()}
                            </tbody>
                          </table>
                        );
                      })()}
                    </div>
                  </div>
                </div>
              )}
            </>
          ) : (!isComparison && view === 'chart') ? (
            <div className="flex items-center justify-center py-20">
              <p className="text-[12px] text-white/40 italic">Calculating projection vectors...</p>
            </div>
          ) : null}
        </div>}
    </div>
    {agentOpen && simulation?.state_id && (
      <AskAgentPopup
        stateId={simulation.state_id}
        sessionId={`sim-results-${simulation.state_id}`}
        message={agentInitialPrompt}
        zIndex={603}
        onClose={deactivateAgent}
      />
    )}
    </>,
    document.body
  );
}
