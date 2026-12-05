"use client";

import { useState } from "react";
import type { BulkSimulationResponse, SimulationExecutionResponse, OptimizationExecutionResponse } from "@/lib/api";
import { LineChart, BarChart, type Series } from "./line-chart";
import { InfoButton } from "./ui";

/* ── helpers ──────────────────────────────────────── */

type RawHistory = Record<string, (number | number[] | number[][])[]>;

function toSeries(raw: RawHistory): Series[] {
  const result: Series[] = [];
  for (const [name, vals] of Object.entries(raw)) {
    if (vals.length === 0) continue;
    if (typeof vals[0] === "number") {
      result.push({ name, values: vals as number[] });
    } else if (Array.isArray(vals[0])) {
      const n = (vals[0] as number[]).length;
      for (let i = 0; i < n; i++) {
        result.push({ name: `${name}[${i + 1}]`, values: (vals as number[][]).map((v) => v[i]) });
      }
    }
  }
  return result;
}

function toGradientBars(raw: Record<string, number | number[] | number[][]>) {
  return Object.entries(raw)
    .filter(([, v]) => typeof v === "number")
    .map(([label, value]) => ({ label, value: Math.abs(value as number) }))
    .sort((a, b) => b.value - a.value)
    .slice(0, 8);
}

const fmtDate = (iso: string) =>
  new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "2-digit" }).format(new Date(iso));

const fmtNum = (n: number) =>
  new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);

function buildMetrics(values: number[]) {
  return values.map((val, i) => {
    const prev = i > 0 ? values[i - 1] : val;
    const delta = val - prev;
    const pct = prev !== 0 ? (delta / Math.abs(prev)) * 100 : 0;
    return { step: i, value: val, delta, pct };
  });
}

/* ── shared type ──────────────────────────────────── */

export type { BulkSimulationResponse as BulkData };

export type SimRun = SimulationExecutionResponse & {
  runAt: string;
  simulationId?: number;
  bulk?: BulkSimulationResponse;
};

/* ── past-runs strip ──────────────────────────────── */

function RunStrip({ runs, activeAt, onSelect, onDelete }: { runs: SimRun[]; activeAt: string; onSelect: (r: SimRun) => void; onDelete?: (r: SimRun) => void }) {
  if (runs.length <= 1) return null;
  return (
    <div className="flex items-center gap-2 flex-wrap pb-4 border-b border-white/5">
      {runs.map((r) => {
        const active = r.runAt === activeAt;
        return (
          <div
            key={r.runAt}
            className="flex items-center gap-1 px-3 py-2 rounded-lg text-[11px] transition-all group"
            style={{
              background: active ? "rgba(var(--accent-rgb),0.1)" : "rgba(var(--fg-rgb),0.03)",
              border: `1px solid ${active ? "rgba(var(--accent-rgb),0.28)" : "rgba(var(--fg-rgb),0.07)"}`,
              color: active ? "rgba(var(--fg-rgb),0.9)" : "rgba(var(--fg-rgb),0.65)",
            }}
          >
            <button
              onClick={() => onSelect(r)}
              className="flex items-center gap-2 flex-1"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="3 12 9 16 21 7"></polyline>
              </svg>
              <div className="flex flex-col gap-0.5">
                <span className="font-mono text-[10px] opacity-60">{fmtDate(r.runAt)}</span>
                <div className="flex items-center gap-1.5 flex-wrap">
                  {Object.entries(r.parameters ?? {}).slice(0, 2).map(([name, val]) => (
                    <span key={name} className="font-mono text-[10px]" style={{ color: "var(--accent)" }}>
                      {name}: {typeof val === "number" ? fmtNum(val) : "—"}
                    </span>
                  ))}
                </div>
              </div>
            </button>
            {onDelete && (
              <button
                onClick={() => onDelete(r)}
                className="flex-shrink-0 w-5 h-5 flex items-center justify-center rounded text-[13px] leading-none transition-all opacity-0 group-hover:opacity-100"
                style={{ color: "var(--fg)" }}
                onMouseEnter={(e) => { e.currentTarget.style.color = "var(--error)"; }}
                onMouseLeave={(e) => { e.currentTarget.style.color = "var(--fg)"; }}
                title="Eliminar simulación"
              >
                🗑
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}

/* ── metrics table ──────────────────────────────────*/

function MetricsTable({ values, height = 280 }: { values: number[]; height?: number }) {
  const metrics = buildMetrics(values);
  const itemHeight = 28;
  const visibleRows = Math.floor(height / itemHeight);

  return (
    <div
      className="rounded-lg overflow-hidden flex flex-col border border-white/5"
      style={{ background: "rgba(var(--fg-rgb),0.01)", height }}
    >
      {/* Header */}
      <div className="grid grid-cols-4 gap-2 px-3 py-2 border-b border-white/5 flex-shrink-0" style={{ background: "rgba(var(--fg-rgb),0.02)" }}>
        <div className="text-[10px] font-bold uppercase text-white/40 tracking-wider">Step</div>
        <div className="text-[10px] font-bold uppercase text-white/40 tracking-wider">Value</div>
        <div className="text-[10px] font-bold uppercase text-white/40 tracking-wider">Δ</div>
        <div className="text-[10px] font-bold uppercase text-white/40 tracking-wider">%</div>
      </div>

      {/* Rows with scroll */}
      <div className="flex-1 overflow-y-auto custom-scrollbar">
        {metrics.slice(-visibleRows).map((m) => (
          <div key={m.step} className="grid grid-cols-4 gap-2 px-3 py-1.5 items-center border-b border-white/[0.02] hover:bg-white/[0.02] transition-colors">
            <span className="text-[11px] font-mono text-white/60">{m.step}</span>
            <span className="text-[11px] font-mono text-white/80 font-semibold">{fmtNum(m.value)}</span>
            <span className="text-[11px] font-mono" style={{ color: m.delta >= 0 ? "rgba(var(--c-pos-rgb),0.9)" : "rgba(var(--c-neg-rgb),0.9)" }}>
              {m.delta >= 0 ? "+" : ""}{fmtNum(m.delta)}
            </span>
            <span className="text-[11px] font-mono flex items-center gap-1" style={{ color: m.pct >= 0 ? "rgba(var(--c-pos-rgb),0.9)" : "rgba(var(--c-neg-rgb),0.9)" }}>
              {m.pct >= 0 ? "↑" : "↓"} {Math.abs(m.pct).toFixed(1)}%
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

/* ── simulation results ───────────────────────────── */

export function SimulationResultsPanel({
  result,
}: {
  result: SimRun;
  history?: SimRun[];
  onSelectRun?: (r: SimRun) => void;
  onDeleteRun?: (r: SimRun) => void;
}) {
  const trajectories = toSeries(result.history as RawHistory);
  const gradients = toGradientBars(result.gradients as Record<string, number | number[] | number[][]>);
  const [selectedStockIdx, setSelectedStockIdx] = useState(0);
  const selectedValues = selectedStockIdx < trajectories.length ? trajectories[selectedStockIdx].values : [];

  return (
    <div className="space-y-6">

      {/* Headline — the quantities that carry state */}
      {Object.keys(result.parameters ?? {}).length > 0 && (
        <div>
          <p className="text-[10px] font-bold uppercase tracking-widest text-white/30 mb-2">Parameters</p>
          <div className="flex flex-wrap gap-4">
            {Object.entries(result.parameters ?? {}).map(([name, val]) => (
              <div key={name}>
                <div className="text-[10px] text-white/40 uppercase tracking-widest font-semibold mb-1">{name}</div>
                <span className="text-xl font-bold tracking-tight text-white tabular-nums">
                  {typeof val === "number" ? fmtNum(val) : "—"}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Headline — parameters */}
      {Object.keys(result.parameters ?? {}).length > 0 && (
        <div>
          <p className="text-[10px] font-bold uppercase tracking-widest text-white/30 mb-2">Parameters</p>
          <div className="flex flex-wrap gap-4">
            {Object.entries(result.parameters!).map(([name, val]) => (
              <div key={name}>
                <div className="text-[10px] text-white/40 uppercase tracking-widest font-semibold mb-1">{name}</div>
                <span className="text-xl font-bold tracking-tight tabular-nums" style={{ color: "rgba(var(--fg-rgb),0.7)" }}>
                  {typeof val === "number" ? fmtNum(val) : "—"}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Charts grid */}
      {trajectories.length > 0 && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Trajectories - span 2 cols */}
          <div className="lg:col-span-2">
            <div className="mb-4 flex items-center justify-between">
              <p className="text-[11px] font-bold uppercase tracking-widest text-white/40">Parameter dynamics over time</p>
              <span className="text-[10px] text-white/30">{trajectories.length} parameters</span>
            </div>
            <LineChart series={trajectories} x_label="Step" height={280} />
          </div>

          {/* Sensitivity - col 1 */}
          {gradients.length > 0 && (
            <div>
              <div className="flex items-center gap-2 mb-4">
                <p className="text-[11px] font-bold uppercase tracking-widest text-white/40">Parameter sensitivity</p>
                <InfoButton align="right" text="Shows how much each parameter influences the final values of the ones that carry state. A larger bar means a small change to that parameter has a big effect on the outcome — these are your highest-leverage levers. Bars pointing right are positive (increasing the parameter grows the result); left means negative." />
              </div>
              <BarChart items={gradients} height={280} />
            </div>
          )}
        </div>
      )}


      {/* Detailed metrics table */}
      {trajectories.length > 0 && (
        <div>
          <div className="mb-4 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <p className="text-[11px] font-bold uppercase tracking-widest text-white/40">Metrics</p>
              <InfoButton align="right" text="Per-parameter statistics across the full simulation run. Min/max show the range the parameter reached. Mean is the average value. Std dev measures volatility — a high value means the parameter fluctuated a lot. Use these to spot instabilities or confirm a parameter settles to a steady state." />
            </div>
            {trajectories.length > 1 && (
              <select
                value={selectedStockIdx}
                onChange={(e) => setSelectedStockIdx(Number(e.target.value))}
                className="text-[11px] bg-white/5 border border-white/10 rounded-lg px-2 py-1 text-white/80 focus:border-white/20 outline-none"
              >
                {trajectories.map((s, i) => (
                  <option key={i} value={i}>
                    {s.name}
                  </option>
                ))}
              </select>
            )}
          </div>
          {selectedValues.length > 0 && <MetricsTable values={selectedValues} height={320} />}
        </div>
      )}
    </div>
  );
}

/* ── optimization results ─────────────────────────── */

export function OptimizationResultsPanel({ result }: { result: OptimizationExecutionResponse }) {
  const convergence = toSeries(result.epoch_history as RawHistory);
  const [selectedParamIdx, setSelectedParamIdx] = useState(0);
  const paramNames = Object.keys(result.optimized_parameters);
  const selectedParam = paramNames[selectedParamIdx] ?? null;
  const selectedValues = selectedParamIdx < convergence.length ? convergence[selectedParamIdx].values : [];

  return (
    <div className="space-y-6">
      {/* Headline */}
      <div className="flex items-baseline gap-4">
        <div>
          <div className="text-[13px] text-white/40 uppercase tracking-widest font-semibold mb-1">Optimized Result</div>
          <div className="flex items-baseline gap-3">
            <span className="text-3xl sm:text-5xl font-bold tracking-tight text-white tabular-nums">
              {typeof result.target_value === "number" ? fmtNum(result.target_value) : "—"}
            </span>
            <span className="text-sm text-white/50">{result.target_parameter_name}</span>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Learned parameters - col 1 */}
        <div>
          <p className="text-[11px] font-bold uppercase tracking-widest text-white/40 mb-4">Learned Parameters</p>
          <div className="space-y-2 max-h-[320px] overflow-y-auto custom-scrollbar">
            {paramNames.map((name, i) => (
              <button
                key={name}
                onClick={() => setSelectedParamIdx(i)}
                className="w-full text-left p-3 rounded-lg transition-all"
                style={{
                  background: selectedParamIdx === i ? "rgba(var(--accent-rgb),0.08)" : "rgba(var(--fg-rgb),0.02)",
                  border: `1px solid ${selectedParamIdx === i ? "rgba(var(--accent-rgb),0.25)" : "rgba(var(--fg-rgb),0.07)"}`,
                }}
              >
                <p className="text-[10px] text-white/40 mb-1 truncate">{name}</p>
                <p className="text-sm font-mono" style={{ color: "var(--accent)" }}>
                  {typeof result.optimized_parameters[name] === "number" ? fmtNum(result.optimized_parameters[name] as number) : String(result.optimized_parameters[name])}
                </p>
              </button>
            ))}
          </div>
        </div>

        {/* Convergence - cols 2-3 */}
        {convergence.length > 0 && (
          <div className="lg:col-span-2">
            <p className="text-[11px] font-bold uppercase tracking-widest text-white/40 mb-4">Parameter Convergence</p>
            <LineChart series={convergence} x_label="Epoch" height={280} />
          </div>
        )}
      </div>

      {/* Detailed convergence table */}
      {selectedParam && selectedValues.length > 0 && (
        <div>
          <p className="text-[11px] font-bold uppercase tracking-widest text-white/40 mb-4">Epoch Progression: {selectedParam}</p>
          <MetricsTable values={selectedValues} height={280} />
        </div>
      )}
    </div>
  );
}
