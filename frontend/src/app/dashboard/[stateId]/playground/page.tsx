"use client";

import { useEffect, useState, useCallback, useRef, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import {
  getState,
  getStates,
  getParameters,
  getSimulation,
  getSimulations,
  getBulkSimulationGroup,
  loadExternalValues,
  optimizeState,
  getPredictiveModels,
  predictPlayground,
  downloadPredictiveModel,
  deletePredictiveModel,
  updatePredictiveModel,
  simulateState,
  simulateBulk,
  SimulationExecutionResponse,
  type StateRead,
  type ParameterRead,
  type OptimizationExecutionResponse,
  type SimulationRead,
  type PlaygroundModelRead,
  type PlaygroundPredictResponse,
} from "@/lib/api";
import { getAccessToken, clearAccessToken, logoutSession, formatNumber } from "@/lib/utils";
import {
  Shell,
  Card,
  CardHeader,
  Input,
  GoldBtn,
  InfoButton,
  ParameterPicker,
  AIChatWidget,
  UserSettingsWidget,
  ConfirmModal,
  SimulationEngineCard,
  TrainModelCard,
  SimulationHistoryPanel,
  SimulationResultsModal,
  NoticeToast,
  type SimRun,
} from "@/lib/components";



// ── PredictCard ───────────────────────────────────────────────────────────────

function ForecastChart({ values, color = "rgba(99,200,180,0.8)" }: { values: number[]; color?: string }) {
  const [hover, setHover] = useState<{ xi: number; yi: number; val: number; step: number } | null>(null);
  if (values.length < 2) return null;

  // Layout
  const VB_W = 300, VB_H = 80;
  const PAD = { top: 6, right: 8, bottom: 26, left: 44 };
  const cW = VB_W - PAD.left - PAD.right;
  const cH = VB_H - PAD.top - PAD.bottom;

  const minV = Math.min(...values);
  const maxV = Math.max(...values);
  const absScale = Math.max(Math.abs(minV), Math.abs(maxV), 1e-10);
  const isFlat = (maxV - minV) / absScale < 1e-4;
  const range = isFlat ? 1 : maxV - minV;

  const toX = (i: number) => PAD.left + (i / (values.length - 1)) * cW;
  // flat line: draw at vertical center
  const toY = (v: number) => isFlat ? PAD.top + cH / 2 : PAD.top + cH - ((v - minV) / range) * cH;

  const pts = values.map((v, i) => [toX(i), toY(v)] as [number, number]);
  const linePath = pts.map(([x, y], i) => `${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  const areaPath = `${linePath} L${pts[pts.length - 1][0].toFixed(1)},${(PAD.top + cH).toFixed(1)} L${PAD.left},${(PAD.top + cH).toFixed(1)} Z`;

  const gradId = `fc-${color.replace(/[^a-z0-9]/gi, "").slice(0, 8)}`;

  function handleMouseMove(e: React.MouseEvent<SVGSVGElement>) {
    const rect = e.currentTarget.getBoundingClientRect();
    const scaleX = VB_W / rect.width;
    const mx = (e.clientX - rect.left) * scaleX;
    const rawIdx = (mx - PAD.left) / cW * (values.length - 1);
    const idx = Math.max(0, Math.min(values.length - 1, Math.round(rawIdx)));
    setHover({ xi: pts[idx][0], yi: pts[idx][1], val: values[idx], step: idx + 1 });
  }

  function handleTouchMove(e: React.TouchEvent<SVGSVGElement>) {
    const touch = e.touches[0];
    if (!touch) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const scaleX = VB_W / rect.width;
    const mx = (touch.clientX - rect.left) * scaleX;
    const rawIdx = (mx - PAD.left) / cW * (values.length - 1);
    const idx = Math.max(0, Math.min(values.length - 1, Math.round(rawIdx)));
    setHover({ xi: pts[idx][0], yi: pts[idx][1], val: values[idx], step: idx + 1 });
  }

  function fmtVal(v: number) {
    if (Math.abs(v) >= 1_000_000) return (v / 1_000_000).toFixed(2) + "M";
    if (Math.abs(v) >= 1_000) return (v / 1_000).toFixed(1) + "k";
    if (Math.abs(v) >= 0.1) return v.toFixed(2);
    if (Math.abs(v) >= 0.001) return v.toFixed(4);
    return v.toExponential(2);
  }

  return (
    <div className="relative w-full">
      <svg
        viewBox={`0 0 ${VB_W} ${VB_H}`}
        width="100%"
        className="cursor-crosshair overflow-visible"
        onMouseMove={handleMouseMove}
        onMouseLeave={() => setHover(null)}
        onTouchMove={handleTouchMove}
        onTouchStart={handleTouchMove}
        onTouchEnd={() => setHover(null)}
        style={{ touchAction: "none" }}
      >
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity="0.2" />
            <stop offset="100%" stopColor={color} stopOpacity="0" />
          </linearGradient>
        </defs>

        {/* Axis lines */}
        <line x1={PAD.left} y1={PAD.top} x2={PAD.left} y2={PAD.top + cH} stroke="rgba(var(--fg-rgb),0.08)" strokeWidth="0.8" />
        <line x1={PAD.left} y1={PAD.top + cH} x2={PAD.left + cW} y2={PAD.top + cH} stroke="rgba(var(--fg-rgb),0.08)" strokeWidth="0.8" />

        {/* Y gridlines + labels */}
        {(isFlat ? [minV] : [minV, (minV + maxV) / 2, maxV]).map((v, i) => {
          const y = toY(v);
          return (
            <g key={i}>
              <line x1={PAD.left} y1={y} x2={PAD.left + cW} y2={y} stroke="rgba(var(--fg-rgb),0.04)" strokeWidth="0.6" strokeDasharray="3,3" />
              <text x={PAD.left - 4} y={y + 3.5} textAnchor="end" fontSize="7" fill="rgba(var(--fg-rgb),0.58)" fontFamily="monospace">
                {fmtVal(v)}
              </text>
            </g>
          );
        })}

        {/* X axis labels — 0 = input (now), last = final forecast step */}
        <text x={PAD.left} y={VB_H - 10} textAnchor="middle" fontSize="7" fill="rgba(var(--fg-rgb),0.55)" fontFamily="monospace">0</text>
        <text x={PAD.left + cW / 2} y={VB_H - 10} textAnchor="middle" fontSize="7" fill="rgba(var(--fg-rgb),0.18)" fontFamily="monospace">{Math.round((values.length - 1) / 2)}</text>
        <text x={PAD.left + cW} y={VB_H - 10} textAnchor="middle" fontSize="7" fill="rgba(var(--fg-rgb),0.55)" fontFamily="monospace">{values.length - 1}</text>
        {/* X axis title */}
        <text x={PAD.left + cW / 2} y={VB_H - 1} textAnchor="middle" fontSize="6" fill="rgba(var(--fg-rgb),0.18)" fontFamily="monospace" fontStyle="italic">time step →</text>
        {/* Y axis title */}
        <text x={6} y={PAD.top + cH / 2} textAnchor="middle" fontSize="6" fill="rgba(var(--fg-rgb),0.18)" fontFamily="monospace" fontStyle="italic" transform={`rotate(-90, 6, ${PAD.top + cH / 2})`}>value</text>

        {/* Area + line */}
        <path d={areaPath} fill={`url(#${gradId})`} />
        <path d={linePath} fill="none" stroke={color} strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" />

        {/* End dot */}
        <circle cx={pts[pts.length - 1][0]} cy={pts[pts.length - 1][1]} r="2.5" fill={color} />

        {/* Hover */}
        {hover && (
          <>
            <line x1={hover.xi} y1={PAD.top} x2={hover.xi} y2={PAD.top + cH} stroke={color} strokeWidth="0.8" strokeDasharray="2,2" opacity="0.5" />
            <circle cx={hover.xi} cy={hover.yi} r="3.5" fill={color} stroke="rgba(0,0,0,0.7)" strokeWidth="1.2" />
          </>
        )}
      </svg>

      {/* Hover bubble */}
      {hover && (
        <div
          className="pointer-events-none absolute text-[9px] font-mono px-2 py-1 rounded-lg whitespace-nowrap z-20 flex flex-col gap-0.5"
          style={{
            top: 0,
            left: `${(hover.xi / VB_W) * 100}%`,
            transform: hover.xi > VB_W * 0.65 ? "translateX(-110%)" : "translateX(8px)",
            background: "var(--bg-overlay)",
            border: `1px solid ${color}40`,
            boxShadow: `0 4px 16px rgba(0,0,0,0.5)`,
          }}
        >
          <span style={{ color }}>{fmtVal(hover.val)}</span>
          <span style={{ color: "rgba(var(--fg-rgb),0.60)" }}>Step {hover.step}</span>
        </div>
      )}
    </div>
  );
}

// ── CompareModal — sim vs 1 model, or sim vs N models (benchmark) ─────────────

// Temporary benchmark colors — DMD teal, Analytic amber, Analytic EDMD violet
const PRED_COLORS = ["rgba(45,212,191,0.85)", "rgba(251,191,36,0.85)", "rgba(167,139,250,0.85)"];
// Theme-adaptive text variants — teal uses CSS variable so it darkens in light mode
const PRED_TEXT_COLORS = ["rgba(var(--c-teal-rgb),0.9)", "rgba(209,140,20,0.9)", "rgba(139,92,246,0.9)"];
function shortName(m: PlaygroundModelRead) {
  const match = m.name.match(/\[(.+)\]$/);
  return match ? match[1] : m.name;
}

function CompareChart({ sim, preds }: {
  sim:   number[];
  preds: { values: number[]; color: string; label: string }[];
}) {
  const VB_W = 300, VB_H = 72;
  const PAD = { top: 6, right: 8, bottom: 20, left: 44 };
  const cW = VB_W - PAD.left - PAD.right;
  const cH = VB_H - PAD.top - PAD.bottom;
  const all = [...sim, ...preds.flatMap(p => p.values)].filter(isFinite);
  if (all.length < 2) return null;
  const minV = Math.min(...all), maxV = Math.max(...all);
  const absScale = Math.max(Math.abs(minV), Math.abs(maxV), 1e-10);
  const isFlat = (maxV - minV) / absScale < 1e-4;
  const range = isFlat ? 1 : maxV - minV;
  const toX = (i: number, len: number) => PAD.left + (i / (len - 1)) * cW;
  const toY = (v: number) => isFlat ? PAD.top + cH / 2 : PAD.top + cH - ((v - minV) / range) * cH;
  function fmtV(v: number) {
    if (Math.abs(v) >= 1_000_000) return (v / 1_000_000).toFixed(1) + "M";
    if (Math.abs(v) >= 1_000) return (v / 1_000).toFixed(1) + "k";
    return v.toFixed(2);
  }
  function pathOf(vals: number[]) {
    return vals.map((v, i) => `${i === 0 ? "M" : "L"}${toX(i, vals.length).toFixed(1)},${toY(v).toFixed(1)}`).join(" ");
  }
  return (
    <svg viewBox={`0 0 ${VB_W} ${VB_H}`} width="100%" className="overflow-visible">
      <line x1={PAD.left} y1={PAD.top} x2={PAD.left} y2={PAD.top + cH} stroke="rgba(var(--fg-rgb),0.06)" strokeWidth="0.8" />
      <line x1={PAD.left} y1={PAD.top + cH} x2={PAD.left + cW} y2={PAD.top + cH} stroke="rgba(var(--fg-rgb),0.06)" strokeWidth="0.8" />
      {[minV, maxV].map((v, i) => (
        <text key={i} x={PAD.left - 4} y={toY(v) + 3.5} textAnchor="end" fontSize="7" fill="rgba(var(--fg-rgb),0.55)" fontFamily="monospace">{fmtV(v)}</text>
      ))}
      <path d={pathOf(sim)} fill="none" stroke="rgba(var(--fg-rgb),0.55)" strokeWidth="1.2" strokeLinejoin="round" strokeDasharray="4,3" />
      {preds.map((p, i) => (
        <path key={i} d={pathOf(p.values)} fill="none" stroke={p.color} strokeWidth="1.5" strokeLinejoin="round" />
      ))}
    </svg>
  );
}

function CompareModal({
  models,
  stateId,
  nSteps,
  onClose,
}: {
  models:  PlaygroundModelRead[];
  stateId: number;
  nSteps:  number;
  onClose: () => void;
}) {
  const isBenchmark = models.length > 1;
  const [busy, setBusy]       = useState(true);
  const [error, setError]     = useState<string | null>(null);
  const [simSeries, setSimSeries]     = useState<Record<string, number[]>>({});
  const [predsByModel, setPredsByModel] = useState<Record<number, Record<string, number[]>>>({});
  const [hiddenModels, setHiddenModels] = useState<Set<number>>(new Set());

  useEffect(() => {
    async function run() {
      try {
        // Build constraints from the first model's parameter_bounds (already merged across all
        // training simulations at train time). Mirrors the clamps applied at prediction time
        // so the ground-truth simulation and model predictions operate under the same envelope.
        const constraints: Record<string, { min?: number; max?: number }> = {};
        const refModel = models[0];
        if (refModel.parameter_bounds) {
          refModel.parameter_names.forEach((name, i) => {
            const b = refModel.parameter_bounds![i];
            if (!b) return;
            const entry: { min?: number; max?: number } = {};
            if (b[0] != null) entry.min = b[0];
            if (b[1] != null) entry.max = b[1];
            if (Object.keys(entry).length > 0) constraints[name] = entry;
          });
        }
        const simBody: Record<string, unknown> = { state_id: stateId, steps: nSteps, dt: 1, save: false };
        if (Object.keys(constraints).length > 0) simBody.constraints = constraints;
        const simRes = await simulateState({ body: simBody as never });
        if (simRes.error || !simRes.data) throw new Error("Simulation failed");
        const history = simRes.data.history as Record<string, any>;

        const results = await Promise.all(models.map(async (m) => {
          const row = m.parameter_names.map(n => {
            const col = history[n]; const v = col?.[0];
            return Array.isArray(v) ? (v[0] ?? 0) : (v ?? 0);
          });
          const res = await predictPlayground({ body: { predictive_model_id: m.id, input_vector: [row], n_steps: nSteps } });
          if (res.error || !res.data) throw new Error(`Prediction failed for ${m.name}`);
          const preds: Record<string, number[]> = {};
          m.parameter_names.forEach((name, vi) => {
            preds[name] = [row[vi], ...res.data!.sequence.map(s => s.prediction[vi])];
          });
          return { id: m.id, row, preds };
        }));

        // sim series from history
        const sim: Record<string, number[]> = {};
        models[0].parameter_names.forEach(name => {
          const col = history[name];
          sim[name] = col ? col.map((v: any) => Array.isArray(v) ? (v[0] ?? 0) : v) : [];
        });
        const map: Record<number, Record<string, number[]>> = {};
        results.forEach(r => { map[r.id] = r.preds; });
        setSimSeries(sim);
        setPredsByModel(map);
      } catch (e: any) {
        setError(e.message ?? "Failed");
      } finally {
        setBusy(false);
      }
    }
    void run();
  }, []);

  const variableNames = models[0]?.parameter_names ?? [];
  const sampleCount = 6;

  function fmtN(v: number | undefined) {
    if (v == null || !isFinite(v)) return "—";
    if (Math.abs(v) >= 1_000_000) return (v / 1_000_000).toFixed(2) + "M";
    if (Math.abs(v) >= 1_000) return (v / 1_000).toFixed(1) + "k";
    return v.toPrecision(4);
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center pt-[72px] px-4 pb-4" style={{ background: "rgba(0,0,0,0.75)", backdropFilter: "blur(4px)" }} onClick={onClose}>
      <div className="relative w-full max-w-4xl max-h-[calc(100vh-120px)] flex flex-col rounded-2xl overflow-hidden" style={{ background: "var(--bg-raised)", border: "1px solid rgba(var(--fg-rgb),0.1)", boxShadow: "0 24px 64px rgba(0,0,0,0.6)" }} onClick={e => e.stopPropagation()}>

        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-white/5 flex-shrink-0">
          <div>
            <div className="flex items-center gap-1">
              <h2 className="text-[14px] font-semibold text-white/90">
                {isBenchmark ? "Model benchmark" : "Predictive model vs Simulation forecast"}
              </h2>
              <InfoButton text="The dashed line is the simulation ground truth. Colored lines are model predictions rolled out from the same starting point. Lower loss is better, but a low loss does not guarantee accurate predictions. 'DIVERGED' means the model was more than 50% off the simulation at some point for that variable." />
            </div>
            <div className="flex items-center gap-4 mt-1">
              <span className="flex items-center gap-1.5 text-[10px] font-mono text-white/50">
                <span className="inline-block w-4 border-t border-dashed border-white/50" /> Simulation
              </span>
              {models.map((m, i) => (
                <label key={m.id} className="flex items-center gap-1.5 text-[10px] font-mono cursor-pointer select-none" style={{ opacity: hiddenModels.has(m.id) ? 0.35 : 1 }}>
                  <input type="checkbox" checked={!hiddenModels.has(m.id)} onChange={() => setHiddenModels(prev => { const s = new Set(prev); s.has(m.id) ? s.delete(m.id) : s.add(m.id); return s; })} className="w-2.5 h-2.5 accent-white/60 cursor-pointer" />
                  <span className="inline-block w-3 h-0.5 rounded" style={{ background: PRED_COLORS[i % PRED_COLORS.length] }} />
                  <span style={{ color: PRED_TEXT_COLORS[i % PRED_TEXT_COLORS.length] }}>{shortName(m)}</span>
                  <span className="text-white/45">Loss: {m.final_loss.toExponential(2)}</span>
                </label>
              ))}
            </div>
          </div>
          <button onClick={onClose} className="w-7 h-7 flex items-center justify-center rounded-full text-white/50 hover:text-white/80 transition-all text-lg">×</button>
        </div>

        {/* Body */}
        <div className="overflow-y-auto flex-1 px-6 py-4">
          {busy ? (
            <div className="flex items-center justify-center gap-3 py-16 text-white/50 text-[13px]">
              <svg className="animate-spin h-4 w-4" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none" /><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" /></svg>
              {isBenchmark ? "Running all models…" : "Running simulation + prediction…"}
            </div>
          ) : error ? (
            <p className="text-[12px] text-red-400/80 py-10 text-center">{error}</p>
          ) : (
            <div className="flex flex-col gap-5">
              {variableNames.map(name => {
                const sim = simSeries[name] ?? [];
                const preds = models.filter(m => !hiddenModels.has(m.id)).map((m) => ({
                  values: predsByModel[m.id]?.[name] ?? [],
                  color:  PRED_COLORS[models.indexOf(m) % PRED_COLORS.length],
                  label:  shortName(m),
                }));
                const len = Math.max(sim.length, ...preds.map(p => p.values.length));
                const sampleIdxs = Array.from({ length: Math.min(sampleCount, len) }, (_, i) =>
                  Math.round(i * (len - 1) / (Math.min(sampleCount, len) - 1))
                );

                // flag if any model diverges >50% from sim
                const maxDiff = preds.reduce((acc, p) => sampleIdxs.reduce((a, i) => {
                  const sv = sim[i], pv = p.values[i];
                  if (!sv || !pv || !isFinite(sv) || !isFinite(pv) || sv === 0) return a;
                  return Math.max(a, Math.abs((pv - sv) / sv));
                }, acc), 0);
                const diverged = maxDiff > 0.5;

                return (
                  <div key={name} className="rounded-xl overflow-hidden" style={{ border: `1px solid ${diverged ? "rgba(var(--c-neg-rgb),0.15)" : "rgba(var(--fg-rgb),0.05)"}`, background: "rgba(var(--fg-rgb),0.015)" }}>
                    <div className="flex items-center justify-between px-3 pt-2.5 pb-1.5">
                      <p className="text-[11px] font-medium text-white/60 truncate" title={name}>{name}</p>
                      {diverged && <span className="text-[9px] text-red-400/60 font-mono uppercase tracking-wider">diverged</span>}
                    </div>
                    <div className="px-3 pb-1">
                      <CompareChart sim={sim} preds={preds} />
                    </div>
                    <div className="overflow-x-auto border-t border-white/5">
                      <table className="w-full text-[10px] font-mono">
                        <thead>
                          <tr className="border-b border-white/5">
                            <th className="text-left px-3 py-1.5 text-white/45 font-normal w-20">model</th>
                            {sampleIdxs.map(i => <th key={i} className="text-right px-2 py-1.5 text-white/45 font-normal">t={i}</th>)}
                          </tr>
                        </thead>
                        <tbody>
                          {/* sim row */}
                          <tr className="border-b border-white/[0.03]">
                            <td className="px-3 py-1.5 text-white/50">Simulation</td>
                            {sampleIdxs.map(i => <td key={i} className="text-right px-2 py-1.5 text-white/45">{fmtN(sim[i])}</td>)}
                          </tr>
                          {/* one row per model */}
                          {preds.map((p, pi) => (
                            <tr key={pi} className="border-b border-white/[0.03] last:border-0">
                              <td className="px-3 py-1.5 font-semibold" style={{ color: p.color }}>{p.label}</td>
                              {sampleIdxs.map(i => {
                                const sv = sim[i], pv = p.values[i];
                                const err = sv != null && pv != null && isFinite(sv) && isFinite(pv) && sv !== 0
                                  ? Math.abs((pv - sv) / sv) : null;
                                const hi = err != null && err > 0.5;
                                return (
                                  <td key={i} className="text-right px-2 py-1.5" style={{ color: hi ? "rgba(var(--c-neg-rgb),0.8)" : p.color }}>
                                    {fmtN(pv)}
                                  </td>
                                );
                              })}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function DownloadConfirmModal({
  model,
  onConfirm,
  onCancel,
}: {
  model: PlaygroundModelRead;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center pt-[72px] px-4 pb-4"
      style={{ background: "rgba(0,0,0,0.7)", backdropFilter: "blur(4px)" }}
    >
      <div
        className="w-full max-w-md rounded-2xl flex flex-col gap-5 p-6 max-h-[calc(100vh-120px)] overflow-y-auto"
        style={{ background: "var(--bg-raised)", border: "1px solid rgba(var(--fg-rgb),0.1)", boxShadow: "0 24px 64px rgba(0,0,0,0.6)" }}
      >
        <div className="flex items-start gap-3">
          <div className="mt-0.5 flex-shrink-0 w-9 h-9 rounded-xl bg-teal-500/10 border border-teal-500/20 flex items-center justify-center">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="rgba(45,212,191,0.8)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
              <polyline points="7 10 12 15 17 10" />
              <line x1="12" y1="15" x2="12" y2="3" />
            </svg>
          </div>
          <div>
            <h3 className="text-[14px] font-semibold text-white/90">Export ScillionNet model</h3>
            <p className="text-[11px] text-white/40 mt-0.5">
              {model.n_vars} variables · {model.steps_trained_on} training steps · {model.epochs} epochs
            </p>
          </div>
        </div>

        <div className="flex flex-col gap-2 text-[11px] text-white/50 leading-relaxed">
          <p>
            Downloads a <span className="text-white/70 font-medium">self-contained JSON bundle</span> with everything needed to reconstruct and run this model outside this platform:
          </p>
          <ul className="flex flex-col gap-1 ml-3 list-disc list-outside text-white/40">
            <li><span className="text-white/60">model_weights</span> — base64 PyTorch state_dict</li>
            <li><span className="text-white/60">x_min / x_range</span> — z-score mean and std per variable</li>
            <li><span className="text-white/60">dynamics_jacobian_matrix</span> — VAR(1) transition matrix A [n×n]</li>
            <li><span className="text-white/60">parameter_names / parameter_bounds / simulation_ids</span></li>
          </ul>
          <p className="mt-1">
            Reconstruct in Python with{" "}
            <span className="font-mono text-teal-400/70">ScillionNet.from_base64(...)</span> and the saved scaling tensors.
          </p>
        </div>

        <div className="flex items-center justify-end gap-3 pt-1 border-t border-white/5">
          <button
            onClick={onCancel}
            className="px-4 py-2 rounded-lg text-[12px] text-white/40 hover:text-white/60 transition-colors"
          >
            Cancel
          </button>
          <button
            onClick={onConfirm}
            className="px-5 py-2 rounded-lg text-[12px] font-semibold text-teal-900 transition-all hover:brightness-110"
            style={{ background: "rgba(var(--c-teal-rgb),0.85)", boxShadow: "0 0 20px rgba(var(--c-teal-rgb),0.2)" }}
          >
            Export JSON
          </button>
        </div>
      </div>
    </div>
  );
}

function PredictCard({
  stateId,
  stateful_parameters,
  parameters = [],
  refreshKey = 0,
  simHistory: latestHistory = null,
}: {
  stateId: number;
  stateful_parameters: ParameterRead[];
  parameters?: ParameterRead[];
  refreshKey?: number;
  simHistory?: Record<string, any[]> | null;
}) {
  const [models, setModels] = useState<PlaygroundModelRead[]>([]);
  const [selectedId, setSelectedId] = useState<string>("");
  const [inputVector, setInputVector] = useState<Record<string, string>>({});
  const [nSteps, setNSteps] = useState(12);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<PlaygroundPredictResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showDownloadModal, setShowDownloadModal] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [showCompare, setShowCompare] = useState(false);
  const [deletingModelId, setDeletingModelId] = useState<number | null>(null);
  const [confirmDeleteModelId, setConfirmDeleteModelId] = useState<number | null>(null);
  const [editingModelId, setEditingModelId] = useState<number | null>(null);
  const [editingName, setEditingName] = useState<string>("");

  useEffect(() => {
    getPredictiveModels({ path: { state_id: stateId } }).then((res) => {
      if (res.data && Array.isArray(res.data)) {
        setModels(res.data);
        if (res.data.length > 0) setSelectedId((prev) => prev || String(res.data![0].id));
      }
    });
  }, [stateId, refreshKey]);

  const selectedModel = models.find((m) => String(m.id) === selectedId);

  // Pre-fill input vector from current stateful parameter values and stateless parameter values.
  useEffect(() => {
    if (!selectedModel) return;
    const prefilled: Record<string, string> = {};
    selectedModel.parameter_names.forEach((name) => {
      const stateful = stateful_parameters.find((s) => s.name === name);
      const param = parameters.find((p) => p.name === name);
      prefilled[name] = stateful
        ? String(Array.isArray(stateful.value) ? (stateful.value[0] ?? 0) : (stateful.value ?? 0))
        : param?.value !== undefined
        ? String(param.value)
        : "0";
    });
    setInputVector(prefilled);
    setResult(null);
  }, [selectedId, selectedModel, stateful_parameters, parameters]);

  async function handleDeleteModel(id: number) {
    setConfirmDeleteModelId(null);
    setDeletingModelId(id);
    const res = await deletePredictiveModel({ path: { model_id: id } });
    if (!res.error) {
      const remaining = models.filter((m) => m.id !== id);
      setModels(remaining);
      if (selectedId === String(id)) {
        setSelectedId(remaining.length > 0 ? String(remaining[0].id) : "");
      }
    }
    setDeletingModelId(null);
  }

  async function handleRenameModel(id: number, name: string) {
    const trimmed = name.trim();
    if (!trimmed) return;
    const res = await updatePredictiveModel({ path: { model_id: id }, body: { name: trimmed } });
    if (!res.error && res.data) {
      setModels((prev) => prev.map((m) => m.id === id ? { ...m, name: trimmed } : m));
    }
    setEditingModelId(null);
  }

  async function handleDownloadConfirm() {
    if (!selectedModel) return;
    setShowDownloadModal(false);
    setDownloading(true);
    try {
      const res = await downloadPredictiveModel({ path: { model_id: selectedModel.id } });
      if (res.error) return;
      const blob = new Blob([JSON.stringify(res.data)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `scillion_state${stateId}_model${selectedModel.id}.json`;
      a.click();
      URL.revokeObjectURL(url);
    } finally {
      setDownloading(false);
    }
  }

  async function runPredict() {
    if (!selectedModel) return;
    setBusy(true);
    setError(null);
    setResult(null);

    // Always predict from the current form values (T=1 cold start).
    // The backend bootstraps W warm-up steps internally so the model has velocity context.
    // Sending the full simulation history would use the end-of-simulation (equilibrium)
    // context, which gives flat predictions even when the user enters initial-state values.
    const row = selectedModel.parameter_names.map(n => parseFloat(inputVector[n] ?? "0") || 0);
    const input_vector: number[][] = [row];

    const res = await predictPlayground({
      body: {
        predictive_model_id: selectedModel.id,
        input_vector,
        n_steps: nSteps,
      },
    });
    if (res.error) {
      const detail = (res.error as any)?.detail;
      setError(typeof detail === "string" ? detail : Array.isArray(detail) ? detail.map((e: any) => e.msg).join(", ") : "Prediction failed");
    } else {
      setResult(res.data ?? null);
    }
    setBusy(false);
  }

  return (
    <Card className="bg-[#0a0c12] border-teal-500/10 shadow-2xl shadow-teal-500/5 flex flex-col">
      <div className="flex items-center gap-1 pb-0">
        <CardHeader
          label="Predictive engine"
          icon={
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 2L2 7l10 5 10-5-10-5z" />
              <path d="M2 17l10 5 10-5" />
              <path d="M2 12l10 5 10-5" />
            </svg>
          }
        />
        <InfoButton text="Use a trained predictive model to forecast how your system evolves over time. Select a model, enter current variable values as the starting point, then choose how many steps ahead to project." />
      </div>

      {models.length === 0 ? (
        <div className="mt-6 flex-1 flex flex-col items-center justify-center gap-3 py-10 text-center">
          <div className="w-10 h-10 rounded-full bg-white/5 flex items-center justify-center">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="rgba(var(--fg-rgb),0.58)" strokeWidth="1.5">
              <path d="M12 2L2 7l10 5 10-5-10-5z" />
              <path d="M2 17l10 5 10-5" />
              <path d="M2 12l10 5 10-5" />
            </svg>
          </div>
          <p className="text-[12px] text-white/50 max-w-[200px]">
            No predictive model yet. Run a simulation, then use <span className="text-white/50 font-medium">Train a predictive model</span> to create one.
          </p>
        </div>
      ) : (
        <div className="mt-6 flex-1 flex flex-col gap-5">
          {/* Model selector */}
          <div className="flex flex-col gap-2">
            <label className="text-[10px] font-bold text-white/40 uppercase tracking-widest">Model</label>
            <div className="space-y-1.5 max-h-[180px] overflow-y-auto pr-1">
              {models.map((m) => {
                const isSelected  = String(m.id) === selectedId;
                const isDeleting  = deletingModelId === m.id;
                const displayName = m.name.replace(/\s*\[.*\]$/, "") || m.name;
                const date        = m.trained_at
                  ? new Date(m.trained_at).toLocaleDateString("en-US", { month: "short", day: "numeric" })
                    + " · "
                    + new Date(m.trained_at).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" })
                  : "";
                const isEditing = editingModelId === m.id;
                return (
                  <div
                    key={m.id}
                    className="flex items-center gap-2 px-3 py-2.5 rounded-lg transition-all cursor-pointer"
                    style={{
                      background: isSelected ? "rgba(var(--c-teal-rgb),0.07)" : "rgba(var(--fg-rgb),0.025)",
                      border: `1px solid ${isSelected ? "rgba(var(--c-teal-rgb),0.25)" : "rgba(var(--fg-rgb),0.06)"}`,
                      opacity: isDeleting ? 0.4 : 1,
                    }}
                    onClick={() => { if (!isDeleting && !isEditing) setSelectedId(String(m.id)); }}
                  >
                    <div className="flex flex-col gap-0.5 min-w-0 flex-1">
                      {isEditing ? (
                        <input
                          autoFocus
                          type="text"
                          value={editingName}
                          onChange={(e) => setEditingName(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") handleRenameModel(m.id, editingName);
                            if (e.key === "Escape") setEditingModelId(null);
                          }}
                          onClick={(e) => e.stopPropagation()}
                          className="text-[12px] bg-white/10 border border-teal-500/30 rounded px-1.5 py-0.5 outline-none text-white/80 w-full"
                        />
                      ) : (
                        <span className="text-[12px] truncate" style={{ color: isSelected ? "rgba(var(--c-teal-rgb),0.9)" : "rgba(var(--fg-rgb),0.55)" }}>
                          {displayName}
                        </span>
                      )}
                      <span className="text-[10px] font-mono" style={{ color: "rgba(var(--fg-rgb),0.55)" }}>
                        {m.steps_trained_on} steps{date ? ` | ${date}` : ""}
                      </span>
                    </div>
                    {isEditing ? (
                      <div className="flex items-center gap-1 flex-shrink-0">
                        <button
                          type="button"
                          onClick={(e) => { e.stopPropagation(); handleRenameModel(m.id, editingName); }}
                          className="h-6 w-6 flex items-center justify-center rounded text-teal-400/60 hover:text-teal-300 hover:bg-teal-500/[0.1] transition-all"
                          title="Save"
                        >
                          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                            <polyline points="20 6 9 17 4 12"/>
                          </svg>
                        </button>
                        <button
                          type="button"
                          onClick={(e) => { e.stopPropagation(); setEditingModelId(null); }}
                          className="h-6 w-6 flex items-center justify-center rounded text-white/25 hover:text-white/60 hover:bg-white/[0.05] transition-all"
                          title="Cancel"
                        >
                          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                            <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
                          </svg>
                        </button>
                      </div>
                    ) : (
                      <div className="flex items-center gap-1 flex-shrink-0">
                        <button
                          type="button"
                          disabled={isDeleting}
                          onClick={(e) => { e.stopPropagation(); setEditingModelId(m.id); setEditingName(displayName); }}
                          className="h-6 w-6 flex items-center justify-center rounded text-white/25 hover:text-white/60 hover:bg-white/[0.05] transition-all disabled:opacity-40"
                          title="Rename model"
                        >
                          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>
                          </svg>
                        </button>
                        <button
                          type="button"
                          disabled={isDeleting}
                          onClick={(e) => { e.stopPropagation(); setConfirmDeleteModelId(m.id); }}
                          className="h-6 w-6 flex items-center justify-center rounded text-white/25 hover:text-red-400 hover:bg-red-500/[0.08] transition-all disabled:opacity-40"
                          title="Delete model"
                        >
                          {isDeleting ? (
                            <svg className="animate-spin h-3 w-3" viewBox="0 0 24 24">
                              <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none" />
                              <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                            </svg>
                          ) : (
                            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                              <polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/>
                            </svg>
                          )}
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Input vector */}
          {selectedModel && (
            <div className="flex flex-col gap-2">
              <div className="flex items-center gap-1.5">
                <label className="text-[10px] font-bold text-white/40 uppercase tracking-widest">Starting point</label>
                <InfoButton text="The model needs to know where your system is right now. Enter the current real-world value for each variable — the prediction will project forward from this exact state. Values are pre-filled from your model's initial settings. Adjust the values if needed before running a prediction run." />
              </div>
              {(() => {
                const statefulNamesSet = new Set(stateful_parameters.map((s) => s.name));
                function renderInputField(name: string) {
                  return (
                    <div key={name} className="flex flex-col gap-1">
                      <label className="text-[9px] text-white/30 truncate" title={name}>
                        {statefulNamesSet.has(name) && <span style={{ color: "rgba(var(--c-amber-rgb),0.8)" }} title="Builds on its own previous value">↻ </span>}{name}
                      </label>
                      <input
                        type="number"
                        value={inputVector[name] ?? "0"}
                        onChange={(e) =>
                          setInputVector((prev) => ({ ...prev, [name]: e.target.value }))
                        }
                        className="h-8 bg-white/5 border border-white/10 rounded-lg px-2 text-xs text-white font-mono outline-none focus:border-teal-500/50"
                      />
                    </div>
                  );
                }
                return (
                  <div className="max-h-[220px] overflow-y-auto pr-1 custom-scrollbar">
                    <div className="grid grid-cols-2 gap-2">
                      {selectedModel.parameter_names.map(renderInputField)}
                    </div>
                  </div>
                );
              })()}
            </div>
          )}

          {/* n_steps */}
          <div className="flex flex-col gap-2">
            <label className="text-[11px] text-white/50 italic">
              How many steps into the future? — <span className="font-semibold not-italic text-white/70">{nSteps}</span>
            </label>
            <input
              type="range"
              min={1}
              max={50}
              value={nSteps}
              onChange={(e) => setNSteps(parseInt(e.target.value))}
              className="w-full accent-teal-500"
            />
          </div>

          {error && <p className="text-[11px] text-red-400/80">{error}</p>}

          <div className="mt-auto pt-4 flex items-center justify-between border-t border-white/5">
            <div>
              <button
                type="button"
                onClick={() => {
                  setShowCompare(true);
                  window.dispatchEvent(new CustomEvent("ob:compare-opened"));
                }}
                disabled={!selectedModel}
                className="flex items-center gap-1.5 px-3 h-8 rounded-lg text-[11px] text-white/35 hover:text-white/60 hover:bg-white/5 transition-all disabled:opacity-30 disabled:cursor-not-allowed"
              >
                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                  <polyline points="22 12 18 12 15 21 9 3 6 12 2 12" />
                </svg>
                Compare vs simulation
              </button>
            </div>
            <GoldBtn onClick={runPredict} disabled={busy || !selectedModel}>
              {busy ? (
                <span className="flex items-center gap-2">
                  <svg className="animate-spin h-4 w-4" viewBox="0 0 24 24">
                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none" />
                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
                  </svg>
                  Predicting...
                </span>
              ) : (
                <>
                  <svg className="sm:hidden w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M3 17L9 11L13 14L20 7" />
                    <polyline points="15 7 20 7 20 12" />
                  </svg>
                  <span className="hidden sm:inline">Predict</span>
                </>
              )}
            </GoldBtn>
          </div>

          {/* Results */}
          {result && (() => {
            const statefulNames = new Set(stateful_parameters.map((s) => s.name));
            const forecastVars = result.parameter_names.map((name, i) => ({ name, i }));

            function renderVarCard({ name, i }: { name: string; i: number }) {
              const trajectory = result!.sequence.map((s) => s.prediction[i]);
              const inputVal = parseFloat(inputVector[name] ?? "0") || 0;
              const chartValues = [inputVal, ...trajectory]; // step 0 = user input (now), steps 1..N = forecast
              const finalVal = trajectory[trajectory.length - 1];
              const delta = finalVal - inputVal;
              const pct = inputVal !== 0 ? (delta / Math.abs(inputVal)) * 100 : 0;
              const isFlat = Math.abs(pct) < 0.05;
              const up = delta >= 0;
              const chartColor = isFlat ? "rgba(150,150,170,0.7)" : up ? "rgba(99,200,180,0.85)" : "rgba(var(--c-neg-rgb),0.75)";
              return (
                <div key={name} className="rounded-xl bg-white/[0.02] border border-white/5 hover:border-white/10 transition-colors px-3 pt-2.5 pb-1">
                  <div className="flex items-center justify-between mb-1.5">
                    <span className="text-[11px] font-medium text-white/70 truncate max-w-[55%]" title={name}>
                      {statefulNames.has(name) && <span style={{ color: "rgba(var(--c-amber-rgb),0.8)" }} title="Builds on its own previous value">↻ </span>}{name}
                    </span>
                    <div className="flex items-center gap-2">
                      <span className="text-[11px] font-mono" style={{ color: chartColor }}>{finalVal != null ? formatNumber(finalVal) : "—"}</span>
                      <div className="relative group">
                        <span className={`text-[10px] font-mono cursor-default ${isFlat ? "text-white/25" : up ? "text-emerald-400/80" : "text-red-400/80"}`}>
                          {isFlat ? "≈ 0%" : `${up ? "▲" : "▼"} ${Math.abs(pct).toFixed(1)}%`}
                        </span>
                        <div className="absolute right-0 top-full mt-1 w-44 border border-white/10 rounded-lg px-3 py-2.5 opacity-0 group-hover:opacity-100 pointer-events-none transition-opacity z-20 shadow-xl" style={{ background: "var(--bg-overlay)" }}>
                          <p className="text-[9px] font-bold text-white/30 uppercase tracking-widest mb-2">Forecast detail</p>
                          <div className="flex justify-between items-center gap-2">
                            <span className="text-[10px] text-white/40">Now (step 0)</span>
                            <span className="text-[10px] font-mono text-white/55">{formatNumber(inputVal)}</span>
                          </div>
                          <div className="flex justify-between items-center gap-2 mt-1">
                            <span className="text-[10px] text-white/40">Step {trajectory.length}</span>
                            <span className="text-[10px] font-mono" style={{ color: chartColor }}>{formatNumber(finalVal)}</span>
                          </div>
                          <div className="flex justify-between items-center gap-2 mt-2 pt-2 border-t border-white/[0.06]">
                            <span className="text-[10px] text-white/40">Change</span>
                            <span className="text-[10px] font-mono" style={{ color: chartColor }}>{delta >= 0 ? "+" : ""}{formatNumber(delta)}</span>
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                  <ForecastChart values={chartValues} color={chartColor} />
                </div>
              );
            }

            return (
              <div className="mt-2 border-t border-white/5 pt-4">
                <p className="text-[10px] font-bold text-white/40 uppercase tracking-widest mb-3">
                  {result.n_steps}-step forecast
                </p>
                <div className="flex flex-col gap-2 sm:max-h-[520px] sm:overflow-y-auto pr-1 custom-scrollbar">
                  {forecastVars.map(renderVarCard)}
                </div>
              </div>
            );
          })()}
        </div>
      )}

      {showDownloadModal && selectedModel && (
        <DownloadConfirmModal
          model={selectedModel}
          onConfirm={handleDownloadConfirm}
          onCancel={() => setShowDownloadModal(false)}
        />
      )}

      <ConfirmModal
        open={confirmDeleteModelId !== null}
        title="Delete a predictive model"
        description="This model will be permanently removed and can no longer be used for predictions."
        confirmLabel="Delete"
        onConfirm={() => { if (confirmDeleteModelId !== null) handleDeleteModel(confirmDeleteModelId); }}
        onCancel={() => setConfirmDeleteModelId(null)}
      />

      {showCompare && selectedModel && (
        <CompareModal
          models={models.length > 1 ? models : [selectedModel]}
          stateId={stateId}
          nSteps={nSteps}
          onClose={() => setShowCompare(false)}
        />
      )}
    </Card>
  );
}

// ── SyncResultMessage — expandable list inside a NoticeToast ──────────────────

function SyncResultMessage({ items }: { items: { name: string; value: number; domain?: string }[] }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <span>
      <button
        type="button"
        onClick={() => setExpanded(v => !v)}
        className="inline-flex items-center gap-1.5"
        style={{ color: "var(--fg)" }}
      >
        Synced {items.length} source{items.length !== 1 ? "s" : ""}
        <svg
          width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor"
          strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"
          style={{ transform: expanded ? "rotate(180deg)" : "rotate(0deg)", transition: "transform 0.2s", flexShrink: 0 }}
        >
          <polyline points="6 9 12 15 18 9" />
        </svg>
      </button>
      {expanded && (
        <span className="block mt-2 space-y-1.5 border-t border-white/[0.08] pt-2">
          {items.map(item => (
            <span key={item.name} className="flex items-center justify-between gap-4">
              <span className="flex items-center gap-1.5 min-w-0">
                <span className="text-[11px] truncate" style={{ color: "rgba(var(--fg-rgb),0.65)" }}>{item.name}</span>
                {item.domain && (
                  <span className="text-[8px] font-mono shrink-0" style={{ color: "rgba(var(--c-teal-rgb),0.65)" }}>
                    {item.domain}
                  </span>
                )}
              </span>
              <span className="text-[12px] font-mono font-semibold shrink-0" style={{ color: "rgba(var(--c-pos-rgb),0.95)" }}>
                {formatNumber(item.value)}
              </span>
            </span>
          ))}
        </span>
      )}
    </span>
  );
}

// ── Page ──────────────────────────────────────────────────────────────────────

export default function PlaygroundPage() {
  const params = useParams();
  const router = useRouter();
  const stateId = Number(params.stateId);

  const [state, setState] = useState<StateRead | null>(null);
  const [parameters, setParameters] = useState<ParameterRead[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [showPageInfo, setShowPageInfo] = useState(false);

  const [agentSessionId] = useState<string>("");
  const [availableStates, setAvailableStates] = useState<StateRead[]>([]);
  const [selectedSimRun, setSelectedSimRun] = useState<SimRun | null>(null);
  const [syncSuccessItems, setSyncSuccessItems] = useState<{ name: string; value: number; domain?: string }[] | null>(null);
  const [sourceErrors, setSourceErrors] = useState<{ name: string; id: number; error: string }[]>([]);
  const [bulkErrors, setBulkErrors] = useState<string[]>([]);
  const [predictModelsVersion, setPredictModelsVersion] = useState(0);
  const [benchmarkModels, setBenchmarkModels] = useState<PlaygroundModelRead[] | null>(null);
  const [simHistory, setSimHistory] = useState<SimRun[]>([]);
  const [hasSavedSims, setHasSavedSims] = useState(false);
  const [showSimHistoryModal, setShowSimHistoryModal] = useState(false);
  const [showSimResultsModal, setShowSimResultsModal] = useState(false);
  const [selectedSimulation, setSelectedSimulation] = useState<SimulationRead | null>(null);
  const [simHistMinimized, setSimHistMinimized] = useState(false);

  // Deep-link: /playground?simulation=ID opens that finished simulation's results modal (e.g. arriving
  // from a checkpoint). Fetch it once, then strip the param so it doesn't retrigger.
  const searchParams = useSearchParams();
  const openedSimParamRef = useRef(false);
  useEffect(() => {
    if (openedSimParamRef.current || !getAccessToken()) return;
    const simId = Number(searchParams.get("simulation"));
    if (!Number.isFinite(simId) || simId <= 0) return;
    openedSimParamRef.current = true;
    getSimulation({ path: { simulation_id: simId } }).then((res) => {
      if (res.data) { setSelectedSimulation(res.data); setSelectedSimRun(null); setShowSimResultsModal(true); }
    });
    router.replace(`/dashboard/${stateId}/playground`, { scroll: false });
  }, [searchParams, stateId, router]);
  const [simHistPos, setSimHistPos] = useState<{ x: number; y: number } | null>(null);
  const [simHistInteracting, setSimHistInteracting] = useState(false);
  const simHistDragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);

  const [optSteps, setOptSteps] = useState("12");
  const [optDt, setOptDt] = useState("1");
  const [optTarget, setOptTarget] = useState("");
  const [optParamIds, setOptParamIds] = useState<number[]>([]);
  const [optMode, setOptMode] = useState<"maximize" | "minimize">("maximize");
  const [optLr, setOptLr] = useState("0.01");
  const [optEpochs, setOptEpochs] = useState("20");
  const [optResult, setOptResult] = useState<OptimizationExecutionResponse | null>(null);
  const [optBusy, setOptBusy] = useState(false);

  const handleAuthError = useCallback(async () => {
    clearAccessToken();
    try { if (typeof logoutSession === "function") await logoutSession(); } catch {}
    router.replace("/");
  }, [router]);

  const load = useCallback(async () => {
    if (!getAccessToken()) { await handleAuthError(); return; }
    const [sRes, pRes, simRes, allStatesRes] = await Promise.all([
      getState({ path: { state_id: stateId } }),
      getParameters({ query: { state_id: stateId } }),
      getSimulations({ query: { state_id: stateId } }),
      getStates(),
    ]);
    if ([sRes, pRes].some(r => r.response?.status === 401)) {
      await handleAuthError(); return;
    }
    if (sRes.error) { setError("State not found"); return; }
    setState(sRes.data ?? null);
    setParameters(pRes.data ?? []);
    setHasSavedSims((simRes.data ?? []).some(s => s.status === "completed"));
    setAvailableStates(allStatesRes.data ?? []);
  }, [stateId, handleAuthError]);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    return () => { router.refresh(); };
  }, [router]);


  const hasExternalSources = parameters.some(p => Array.isArray(p.data_source) ? p.data_source.length > 0 : !!p.data_source);

  async function handleSyncSources() {
    setSourceErrors([]);
    const { data, error: syncErr } = await loadExternalValues({ path: { state_id: stateId } });
    if (syncErr) {
      setSourceErrors([{ name: "External sources", id: 0, error: "Could not reach the sync endpoint. Check your network connection." }]);
      return;
    }
    if (data) {
      const successful = data.filter(r => r.status === "ok");
      const failed = data.filter(r => r.status === "error");
      if (successful.length > 0) {
        setSyncSuccessItems(successful.map(r => {
          const entity = parameters.find(p => p.name === r.name);
          const rawDataSource = entity?.data_source;
          const url: string | undefined = Array.isArray(rawDataSource) ? rawDataSource[0]?.url : rawDataSource?.url;
          let domain: string | undefined;
          try { if (url) domain = new URL(url).hostname.split(".").at(-2) ?? undefined; } catch {}
          return { name: r.name ?? "", value: r.value ?? 0, domain };
        }));
      }
      if (failed.length > 0) {
        setSourceErrors(failed.map(r => {
          const id = parameters.find(p => p.name === r.name)?.id ?? 0;
          return { name: r.name ?? "", id, error: r.error ?? "Fetch failed" };
        }));
      }
      setParameters(prev => prev.map(p => {
        const hit = data.find(r => r.name === p.name && r.status === "ok");
        return hit && hit.value != null ? { ...p, value: hit.value } : p;
      }));
    }
  }

  function handleSimulateBulkResult(run: SimRun) {
    setSimHistory(prev => [run, ...prev].slice(0, 5));
    setShowSimHistoryModal(true);
    // Per-model failures (e.g. an operation referencing an undefined parameter) → a toast that stays
    // ABOVE the history modal (toasts are z-[140], the modal z-50), so they coexist and don't get hidden.
    const names = run.bulk?.state_names ?? {};
    const entries = Object.entries(run.bulk?.errors ?? {});
    setBulkErrors(entries.map(([id, msg]) => `${names[Number(id)] ?? `Model ${id}`}: ${msg}`));
  }

  async function handleSelectBulkGroup(bulkSimulationId: number) {
    try {
      const res = await getBulkSimulationGroup({ path: { bulk_simulation_id: bulkSimulationId } });
      if (!res.data) return;
      const run: SimRun = {
        state_id: stateId,
        parameters: res.data.runs[0]?.parameters ?? {},
        history: res.data.runs[0]?.history ?? {},
        gradients: {},
        gradient_matrix: {},
        agent_suggestion: null,
        constraints: null,
        runAt: new Date().toISOString(),
        bulk: res.data,
      };
      setSelectedSimRun(run);
      setShowSimHistoryModal(false);
      setShowSimResultsModal(true);
    } catch {
      /* silent */
    }
  }

  async function handleSimulateResult(run: SimulationExecutionResponse) {
    const newRun: SimRun = {
      simulationId: Date.now(),
      state_id: stateId,
      parameters: run.parameters,
      history: run.history,
      gradients: run.gradients,
      agent_suggestion: null,
      runAt: new Date().toISOString(),
    };
    setSimHistory((prev) => [newRun, ...prev].slice(0, 5));
    setPredictModelsVersion((v) => v + 1);
    setShowSimHistoryModal(true);
  }

  async function handleOptimize(e: FormEvent) {
    e.preventDefault();
    if (!optTarget || optParamIds.length === 0) return;
    setOptBusy(true); setOptResult(null); setError(null);
    const res = await optimizeState({
      body: {
        state_id: stateId,
        steps: parseInt(optSteps, 10) || 12,
        dt: parseFloat(optDt) || 1,
        target_parameter_id: parseInt(optTarget, 10),
        tunable_parameter_ids: optParamIds,
        mode: optMode,
        learning_rate: parseFloat(optLr) || 0.01,
        epochs: parseInt(optEpochs, 10) || 20,
        with_agent: true,
      } as never,
    });
    if (res.response?.status === 401) { await handleAuthError(); return; }
    if (res.error) setError("Optimization failed.");
    else setOptResult(res.data ?? null);
    setOptBusy(false);
  }

  function fmt(v: number | number[] | number[][]): string {
    if (typeof v === "number") return v.toFixed(2);
    if (Array.isArray(v) && typeof v[0] === "number") return (v as number[]).map((n) => n.toFixed(2)).join(", ");
    return JSON.stringify(v);
  }

  if (!state) return <Shell><div className="py-20 text-center opacity-50 text-white">Loading playground...</div></Shell>;

  const onSimHistDragStart = (e: React.MouseEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest("button")) return;
    e.preventDefault();
    const W = 680, NAVBAR_H = 52;
    const vW = Math.min(W, window.innerWidth - 16);
    const resolved = simHistPos ?? { x: Math.max(8, (window.innerWidth - vW) / 2), y: NAVBAR_H + 16 };
    simHistDragRef.current = { startX: e.clientX, startY: e.clientY, origX: resolved.x, origY: resolved.y };
    setSimHistInteracting(true);
    const onMove = (ev: MouseEvent) => {
      if (!simHistDragRef.current) return;
      const w = Math.min(W, window.innerWidth - 16);
      setSimHistPos({
        x: Math.max(8, Math.min(simHistDragRef.current.origX + ev.clientX - simHistDragRef.current.startX, window.innerWidth - w)),
        y: Math.max(NAVBAR_H, simHistDragRef.current.origY + ev.clientY - simHistDragRef.current.startY),
      });
    };
    const onUp = () => {
      simHistDragRef.current = null;
      setSimHistInteracting(false);
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  return (
    <Shell crumbs={[{ label: "Master Panel", href: "/os" }, { label: "Models", href: "/dashboard" }, { label: state.name, href: `/dashboard/${stateId}` }, { label: "Playground" }]}>
      <NoticeToast message={notice} onClose={() => setNotice(null)} tone="success" autoCloseMs={5000} />

      {/* Source sync toasts — success + per-variable errors */}
      <div className="fixed right-5 top-[72px] z-[140] flex flex-col gap-2 w-[min(420px,calc(100vw-2rem))] max-h-[calc(100vh-6rem)] overflow-y-auto overscroll-contain pr-1">
        {bulkErrors.map((msg, i) => (
          <NoticeToast
            key={`bulk-error-${i}`}
            tone="error"
            contained
            autoCloseMs={0}
            onClose={() => setBulkErrors(prev => prev.filter((_, j) => j !== i))}
            message={msg}
            askAgent={{ stateId, message: `A simulation failed: ${msg}. Fix the model so it builds.` }}
          />
        ))}
        {syncSuccessItems && (
          <NoticeToast
            tone="success"
            contained
            autoCloseMs={8000}
            onClose={() => setSyncSuccessItems(null)}
            message={<SyncResultMessage items={syncSuccessItems} />}
          />
        )}
        {sourceErrors.map((e, i) => (
          <NoticeToast
            key={`${e.name}-${i}`}
            tone="error"
            contained
            autoCloseMs={30000}
            onClose={() => setSourceErrors(prev => prev.filter((_, j) => j !== i))}
            message={
              <span>
                {e.id > 0 ? (
                  <Link href={`/dashboard/${stateId}/parameters/${e.id}`} className="font-semibold underline underline-offset-2">
                    {e.name}
                  </Link>
                ) : (
                  <span className="font-semibold">{e.name}</span>
                )}
                <span className="block mt-0.5 opacity-80 break-all">{e.error}</span>
              </span>
            }
          />
        ))}
      </div>

      <div className="mx-auto max-w-7xl px-4 sm:px-8 pt-8 sm:pt-12 pb-20 sm:pb-32">

        {/* ── Header ── */}
        <header className="mb-12 flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b pb-8" style={{ borderColor: "rgba(var(--fg-rgb),0.07)" }}>
          <div className="space-y-1">
            <div className="flex items-center gap-2.5">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" style={{ color: "rgba(var(--c-teal-rgb),0.85)", flexShrink: 0 }}>
                <path d="M12 2L2 7l10 5 10-5-10-5z" />
                <path d="M2 17l10 5 10-5" />
                <path d="M2 12l10 5 10-5" />
              </svg>
              <h1 className="text-2xl sm:text-4xl font-bold tracking-tight" style={{ color: "var(--fg)" }}>Playground</h1>
              <div className="relative mt-1">
                <button
                  type="button"
                  onClick={() => setShowPageInfo(v => !v)}
                  className="flex h-5 w-5 items-center justify-center rounded-full transition-all"
                  style={{
                    background: showPageInfo ? "rgba(var(--fg-rgb),0.12)" : "rgba(var(--fg-rgb),0.06)",
                    border: `1px solid ${showPageInfo ? "rgba(var(--fg-rgb),0.25)" : "rgba(var(--fg-rgb),0.10)"}`,
                    color: showPageInfo ? "rgba(var(--fg-rgb),0.9)" : "rgba(var(--fg-rgb),0.40)",
                  }}
                >
                  <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>
                </button>
                {showPageInfo && (
                  <div className="absolute top-full left-0 mt-2 w-[min(288px,calc(100vw-2rem))] z-50 rounded-xl px-3.5 py-3 text-[11.5px] leading-relaxed" style={{ background: "var(--bg-overlay)", border: "1px solid var(--border-default)", boxShadow: "0 12px 40px rgba(0,0,0,0.3)", color: "rgba(var(--fg-rgb),0.7)" }}>
                    <p className="font-semibold mb-1.5" style={{ color: "rgba(var(--fg-rgb),0.85)" }}>What you can do here</p>
                    <ul className="space-y-1 list-none">
                      <li>⏵ <span className="text-white/60">Run forward simulations</span> — step through your model and see how parameters evolve</li>
                      <li>⊞ <span className="text-white/60">Multi-model runs</span> — compare several scenarios side-by-side in parallel</li>
                      <li>◎ <span className="text-white/60">Train predictive models</span> — fit a ScillionNet to your simulation data for fast inference</li>
                      <li>⇢ <span className="text-white/60">Predict & export</span> — run trained models on custom inputs and export weights</li>
                    </ul>
                  </div>
                )}
              </div>
            </div>
            <p className="text-sm" style={{ color: "rgba(var(--fg-rgb),0.4)" }}>Simulate, optimize and predict.</p>
          </div>
          <TrainModelCard stateId={stateId} onTrained={(models) => { setPredictModelsVersion(v => v + 1); setBenchmarkModels(models); }} />
        </header>

        {error && (
          <div className="mb-8 flex items-center justify-between rounded-xl px-4 py-3" style={{ background: "rgba(var(--c-neg-rgb),0.08)", border: "1px solid rgba(var(--c-neg-rgb),0.15)" }}>
            <p className="text-[13px]" style={{ color: "var(--error)" }}>{error}</p>
            <button onClick={() => setError(null)} className="text-[12px] font-medium underline" style={{ color: "var(--error)", opacity: 0.8 }}>dismiss</button>
          </div>
        )}

        {/* ── Cards grid ── */}
        <div className="grid grid-cols-1 gap-8 lg:grid-cols-2">

          {/* Simulation */}
          <SimulationEngineCard
            stateId={stateId}
            parameters={parameters}
            onSimulate={handleSimulateResult}
            onSimulateBulk={handleSimulateBulkResult}
            onError={(msg) => setError(msg)}
            onShowHistory={() => setShowSimHistoryModal(true)}
            simHistory={simHistory}
            hasSavedSims={hasSavedSims}
            hasExternalSources={hasExternalSources}
            onSyncSources={handleSyncSources}
            availableStates={availableStates}
          />

          {/* Predict */}
          <PredictCard stateId={stateId} stateful_parameters={parameters.filter(p => p.stateful)} parameters={parameters.filter(p => !p.stateful)} refreshKey={predictModelsVersion} simHistory={simHistory[0]?.history ?? null} />

          {/* Optimization */}
          <div className="relative lg:col-span-2">
            {process.env.NEXT_PUBLIC_DEBUG?.toLowerCase() === "false" && (
              <div className="absolute inset-0 z-10 rounded-2xl flex flex-col items-center justify-center gap-3 backdrop-blur-[2px]"
                style={{ background: "rgba(7,10,20,0.72)", border: "1px solid rgba(129,140,248,0.25)" }}>
                <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="rgba(129,140,248,0.7)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
                  <path d="M7 11V7a5 5 0 0 1 10 0v4" />
                </svg>
                <p className="text-[12px] font-semibold" style={{ color: "rgba(var(--fg-rgb),0.7)" }}></p>
                <p className="text-[10px] text-center max-w-[160px]" style={{ color: "rgba(var(--fg-rgb),0.60)" }}>Optimization engine is not yet available.</p>
              </div>
            )}
            <Card accentBorder="violet" className="bg-[#0a0c12] border-violet-500/10 shadow-2xl shadow-violet-500/5 flex flex-col">
              <div className="flex items-center gap-1">
                <CardHeader label="Optimization engine" icon="◎" />
                <InfoButton text="Find the parameter values that maximise or minimise a target. Choose which constants to tune, set the learning rate and epochs, and let the engine run gradient descent over repeated simulations to find the optimal configuration." />
              </div>
              <form onSubmit={handleOptimize} className="mt-6 flex-1 flex flex-col space-y-4">
                <div className="flex flex-col gap-5 mb-2">
                  <Input label="STEPS" value={optSteps} onChange={setOptSteps} placeholder="12" />
                  <Input label={<>Δ<sub style={{ fontSize: "0.85em", textTransform: "lowercase" }}>t</sub></>} value={optDt} onChange={setOptDt} placeholder="1" />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <Input label="EPOCHS" value={optEpochs} onChange={setOptEpochs} />
                  <Input label="LR" value={optLr} onChange={setOptLr} />
                </div>
                <ParameterPicker label="TRAINABLE PARAMETERS" selectedIds={optParamIds} onChange={setOptParamIds} parameters={parameters} />
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="text-[10px] font-bold text-white/40 uppercase tracking-widest mb-2 block">Mode</label>
                    <select value={optMode} onChange={(e: any) => setOptMode(e.target.value)} className="w-full h-10 bg-white/5 border border-white/10 rounded-lg px-3 text-sm text-white outline-none focus:border-violet-500/50">
                      <option value="maximize">Max</option>
                      <option value="minimize">Min</option>
                    </select>
                  </div>
                  <div>
                    <label className="text-[10px] font-bold text-white/40 uppercase tracking-widest mb-2 block">Target</label>
                    <select value={optTarget} onChange={(e) => setOptTarget(e.target.value)} className="w-full h-10 bg-white/5 border border-white/10 rounded-lg px-3 text-sm text-white outline-none focus:border-violet-500/50">
                      <option value="">Target parameter</option>
                      {parameters.filter(p => p.operation !== null).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                    </select>
                  </div>
                </div>
                <div className="mt-auto pt-4 flex justify-end border-t border-white/5">
                  <GoldBtn type="submit" disabled={optBusy}>
                    {optBusy ? (
                      <span className="flex items-center gap-2">
                        <svg className="animate-spin h-4 w-4" viewBox="0 0 24 24">
                          <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none" />
                          <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
                        </svg>
                        Optimizing...
                      </span>
                    ) : (
                      <>
                        <svg className="sm:hidden w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                          <circle cx="12" cy="12" r="3" />
                          <path d="M12 2v3M12 19v3M4.22 4.22l2.12 2.12M17.66 17.66l2.12 2.12M2 12h3M19 12h3M4.22 19.78l2.12-2.12M17.66 6.34l2.12-2.12" />
                        </svg>
                        <span className="hidden sm:inline">Execute optimization engine</span>
                      </>
                    )}
                  </GoldBtn>
                </div>
              </form>
            </Card>
          </div>

        </div>
      </div>

      {/* ── Modals ── */}
      {showSimHistoryModal && typeof document !== "undefined" && createPortal(
        <div
          className="flex flex-col overflow-hidden dv-scale-in"
          style={{
            position: "fixed",
            left: (() => { const w = Math.min(680, window.innerWidth - 16); return simHistPos?.x ?? Math.max(8, (window.innerWidth - w) / 2); })(),
            top: simHistPos?.y ?? 68,
            zIndex: 90,
            width: Math.min(680, window.innerWidth - 16),
            height: simHistMinimized ? 44 : 560,
            maxHeight: "calc(100vh - 52px)",
            borderRadius: 16,
            background: "var(--bg-raised)",
            border: "1px solid rgba(var(--fg-rgb),0.09)",
            boxShadow: "0 24px 80px rgba(0,0,0,0.28)",
            transition: simHistInteracting ? "none" : "height 0.2s cubic-bezier(0.16,1,0.3,1)",
          }}
        >
          <div
            onMouseDown={onSimHistDragStart}
            className="flex items-center justify-between px-4 flex-shrink-0"
            style={{ height: 44, borderBottom: simHistMinimized ? "none" : "1px solid rgba(var(--fg-rgb),0.07)", cursor: "grab", userSelect: "none" }}
          >
            <div className="flex items-center gap-2">
              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ color: "rgba(var(--fg-rgb),0.35)" }}>
                <polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/>
              </svg>
              <span className="text-[12px] font-semibold" style={{ color: "rgba(var(--fg-rgb),0.75)" }}>Simulation history</span>
            </div>
            <div className="flex items-center gap-1">
              <button type="button" title={simHistMinimized ? "Expand" : "Minimize"} onClick={() => setSimHistMinimized(v => !v)}
                className="h-6 w-6 flex items-center justify-center rounded transition-colors"
                style={{ color: "rgba(var(--fg-rgb),0.3)" }}
                onMouseEnter={e => (e.currentTarget.style.color = "rgba(var(--fg-rgb),0.7)")}
                onMouseLeave={e => (e.currentTarget.style.color = "rgba(var(--fg-rgb),0.3)")}>
                <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"
                  style={{ transform: simHistMinimized ? "rotate(180deg)" : "rotate(0deg)", transition: "transform 0.2s" }}>
                  <polyline points="6 9 12 15 18 9"/>
                </svg>
              </button>
              <button type="button" title="Close" onClick={() => setShowSimHistoryModal(false)}
                className="h-6 w-6 flex items-center justify-center rounded transition-colors"
                style={{ color: "rgba(var(--fg-rgb),0.3)" }}
                onMouseEnter={e => (e.currentTarget.style.color = "rgba(var(--fg-rgb),0.7)")}
                onMouseLeave={e => (e.currentTarget.style.color = "rgba(var(--fg-rgb),0.3)")}>
                <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
                </svg>
              </button>
            </div>
          </div>
          {!simHistMinimized && (
            <div className="flex-1 overflow-y-auto px-5 py-4" style={{ scrollbarWidth: "thin", scrollbarColor: "rgba(var(--fg-rgb),0.12) transparent" }}>
              <SimulationHistoryPanel
                stateId={stateId}
                availableStates={availableStates}
                onSelectSimulation={(sim) => { setSelectedSimulation(sim); setSelectedSimRun(null); setShowSimHistoryModal(false); setShowSimResultsModal(true); }}
                onSelectBulkGroup={handleSelectBulkGroup}
              />
            </div>
          )}
        </div>,
        document.body
      )}
      {showSimResultsModal && (selectedSimulation || selectedSimRun) && (
        <SimulationResultsModal
          key={selectedSimulation?.id ?? selectedSimRun?.simulationId}
          simulation={selectedSimulation ?? undefined}
          simRun={selectedSimRun ?? undefined}
          onClose={() => { setShowSimResultsModal(false); setSelectedSimulation(null); setSelectedSimRun(null); }}
          onBack={() => { setShowSimResultsModal(false); setSelectedSimulation(null); setSelectedSimRun(null); setShowSimHistoryModal(true); }}
          parameters={parameters}
        />
      )}

      {process.env.NEXT_PUBLIC_DEBUG === "true" && benchmarkModels && benchmarkModels.length > 0 && (
        <CompareModal
          models={benchmarkModels}
          stateId={stateId}
          nSteps={12}
          onClose={() => setBenchmarkModels(null)}
        />
      )}

      <AIChatWidget
        stateId={stateId}
        sessionId={agentSessionId}
        onDataChanged={load}
      />
    </Shell>
  );
}
