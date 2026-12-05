"use client";

import { useEffect, useState, useCallback, useRef } from "react";
import { createPortal } from "react-dom";
import { useParams, useRouter } from "next/navigation";
import Link from "next/link";
import {
  getOperation,
  getState,
  deleteSimulation,
  updateSimulation,
  getActions,
  rejectAction,
  type SimulationRead,
  type StateRead,
  type TimeConfig,
  type ActionRead,
} from "@/lib/api";
import { getAccessToken, compactNumber, flattenHistory, scalarParameterValue } from "@/lib/utils";
import { Shell, EditBtn, DelBtn, ConfirmModal, AIChatWidget, ActionModal, ActionApprovalModal, useAskAgent, AskAgentButton, AskAgentPopup } from "@/lib/components";
import { cancelSimulation } from "@/lib/api";
import { UNIT_MS, UNIT_LABELS, nextStepMs, formatCountdown, formatLate, isActive, statusColor } from "../utils";
import { LineChart, type Series } from "@/lib/components/line-chart";

/* ── constants ───────────────────────────────────── */

const UNIT_SINGULAR: Record<string, string> = {
  hour: "hour", day: "day", week: "week",
  month: "month", quarter: "quarter", year: "year",
};

/* ── helpers ─────────────────────────────────────── */

type RawResults = {
  history?: Record<string, number[] | number[][]>;
  parameters?: Record<string, number | number[]>;
};

function extractResults(sim: SimulationRead): { history: Record<string, number[] | number[][]>; parameters: Record<string, number | number[]> } {
  const r = sim.results as RawResults | null | undefined;
  return { history: r?.history ?? {}, parameters: r?.parameters ?? {} };
}

function completedStepsFromHistory(history: Record<string, number[] | number[][]>): number {
  const lengths = Object.values(history).map((v) => v.length);
  if (lengths.length === 0) return 0;
  return Math.max(...lengths) - 1;
}

function stepDate(tc: TimeConfig, step: number): string {
  const deltaT = tc.delta_t ?? 1;
  const unitMs = UNIT_MS[tc.timestep_unit] ?? UNIT_MS.day;
  const d = new Date(new Date(tc.start_time).getTime() + step * deltaT * unitMs);
  if (tc.timestep_unit === "hour") {
    return d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
  }
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

function stepXLabel(tc: TimeConfig, step: number): string {
  const deltaT = tc.delta_t ?? 1;
  const unitMs = UNIT_MS[tc.timestep_unit] ?? UNIT_MS.day;
  const d = new Date(new Date(tc.start_time).getTime() + step * deltaT * unitMs);
  if (tc.timestep_unit === "hour") return d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false });
  if (tc.timestep_unit === "day") return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  if (tc.timestep_unit === "week") return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  if (tc.timestep_unit === "month") return d.toLocaleDateString(undefined, { month: "short", year: "2-digit" });
  if (tc.timestep_unit === "quarter") return `Q${Math.floor(d.getMonth() / 3) + 1} ${d.getFullYear()}`;
  return String(d.getFullYear());
}

function makeXLabels(tc: TimeConfig, numSteps: number): string[] {
  return Array.from({ length: numSteps }, (_, i) => stepXLabel(tc, i + 1));
}

function formatDate(dateStr: string): string {
  return new Date(dateStr).toLocaleDateString(undefined, {
    month: "short", day: "numeric", year: "numeric",
  });
}

function formatDatetime(dateStr: string): string {
  return new Date(dateStr).toLocaleDateString(undefined, {
    month: "short", day: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit",
  });
}

function pctChange(vals: number[]): number {
  if (!vals || vals.length < 2 || vals[0] === 0) return 0;
  return ((vals[vals.length - 1] - vals[0]) / Math.abs(vals[0])) * 100;
}

function toSeries(history: Record<string, number[]>): Series[] {
  return Object.entries(history)
    .filter(([, vals]) => Array.isArray(vals) && vals.length > 1)
    .map(([name, values]) => ({ name: name.replace(/_/g, " "), values }));
}

function pickTopSeries(series: Series[], max = 10): Series[] {
  return series
    .map((s) => {
      const vals = s.values;
      const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
      const variance = vals.reduce((a, b) => a + (b - mean) ** 2, 0) / vals.length;
      return { s, variance, peak: Math.max(...vals.map(Math.abs)) };
    })
    .filter(({ peak }) => peak > 0)
    .sort((a, b) => b.variance - a.variance)
    .slice(0, max)
    .map(({ s }) => s);
}

/* ── design primitives ───────────────────────────── */

function MetaChip({ label }: { label: string }) {
  return (
    <span className="inline-flex items-center px-2 py-0.5 rounded text-[9px] font-bold uppercase tracking-widest"
      style={{
        background: "var(--chip-bg)",
        border: "1px solid var(--chip-border)",
        color: "var(--chip-fg)",
        letterSpacing: "0.08em",
      }}>
      {label}
    </span>
  );
}

function StatusBadge({ status }: { status: string }) {
  const color = statusColor(status);
  return (
    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-bold uppercase tracking-widest"
      style={{
        color,
        background: "color-mix(in srgb, currentColor 12%, transparent)",
        border: "1px solid color-mix(in srgb, currentColor 28%, transparent)",
      }}>
      <span className={`w-1.5 h-1.5 rounded-full flex-shrink-0${status === "running" ? " animate-pulse" : ""}`}
        style={{ background: color, boxShadow: status === "running" ? "0 0 6px var(--status-running)" : undefined }} />
      {status}
    </span>
  );
}

function CountdownTicker({ tc, done }: { tc: TimeConfig; done: number }) {
  const [ms, setMs] = useState(() => nextStepMs(tc, done));
  useEffect(() => {
    const iv = setInterval(() => setMs(nextStepMs(tc, done)), 1000);
    return () => clearInterval(iv);
  }, [tc, done]);
  const overdue = ms <= 0;
  return (
    <span className="font-mono tabular-nums font-bold text-[13px]"
      style={{ color: overdue ? "var(--status-failed)" : "var(--fg)" }}>
      {overdue ? formatLate(ms) : formatCountdown(ms)}
    </span>
  );
}

/* ── step grid ───────────────────────────────────── */

const GRID_MAX = 80;

function StepGrid({ done, total, active }: { done: number; total: number; active: boolean }) {
  const show = Math.min(total, GRID_MAX);
  const hidden = total - show;
  return (
    <div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 2 }}>
        {Array.from({ length: show }, (_, i) => {
          const isDone = i < done;
          const isLast = active && i === done - 1;
          return (
            <div key={i} style={{
              width: 7, height: 7, borderRadius: 1.5,
              background: isDone
                ? isLast ? "var(--status-running)" : "rgba(245,158,11,0.65)"
                : "rgba(var(--fg-rgb),0.07)",
              boxShadow: isLast ? "0 0 5px var(--status-running)" : undefined,
              transition: "background 0.4s",
            }} />
          );
        })}
      </div>
      {hidden > 0 && (
        <span className="text-[9px] mt-1.5 block font-mono"
          style={{ color: "var(--fg-tertiary)" }}>
          +{hidden} additional steps not shown
        </span>
      )}
    </div>
  );
}

/* ── progress card ───────────────────────────────── */

function ProgressCard({ sim, done, tc, active }: {
  sim: SimulationRead;
  done: number;
  tc: TimeConfig | null;
  active: boolean;
}) {
  const pct = sim.steps > 0 ? Math.min(100, (done / sim.steps) * 100) : 0;
  const startStepDate = tc ? stepDate(tc, 0) : null;
  const lastStepDate = tc && done > 0 ? stepDate(tc, done) : null;
  const nextStepDate = tc && active ? stepDate(tc, done) : null;

  return (
    <div className="rounded-xl p-5 mb-3"
      style={{
        background: "var(--bg-overlay)",
        border: "1px solid var(--border-default)",
        boxShadow: "0 1px 3px rgba(0,0,0,0.08)",
      }}>
      {/* Top row: label + pct */}
      <div className="flex items-center justify-between mb-3">
        <span className="text-[9px] font-bold uppercase tracking-widest"
          style={{ color: "var(--fg-secondary)", letterSpacing: "0.1em" }}>Progress</span>
        <span className="font-mono text-[11px] font-semibold tabular-nums"
          style={{ color: "var(--fg-secondary)" }}>
          {pct.toFixed(1)}%
        </span>
      </div>

      {/* Big step counter */}
      <div className="flex items-baseline gap-1.5 mb-3">
        <span className="text-[36px] font-black tabular-nums leading-none tracking-tight"
          style={{ color: "var(--fg)", fontFeatureSettings: '"tnum"' }}>
          {done}
        </span>
        <span className="text-[14px] font-semibold tabular-nums"
          style={{ color: "var(--fg-tertiary)" }}>
          / {sim.steps}
        </span>
        <span className="text-[11px] ml-0.5"
          style={{ color: "var(--fg-tertiary)" }}>
          steps complete
        </span>
      </div>

      {/* Progress bar */}
      <div className="w-full rounded-full overflow-hidden mb-4"
        style={{ height: 5, background: "var(--border-default)" }}>
        <div className="h-full rounded-full transition-all duration-700"
          style={{
            width: `${pct}%`,
            background: pct >= 100
              ? "var(--fg-secondary)"
              : active
                ? "linear-gradient(90deg, var(--status-pending), var(--status-running))"
                : "var(--accent)",
            boxShadow: active && pct > 0 && pct < 100 ? "0 0 8px color-mix(in srgb, var(--status-running) 50%, transparent)" : undefined,
          }} />
      </div>

      {/* Step grid */}
      {sim.steps <= GRID_MAX + 20 && <div className="mb-4"><StepGrid done={done} total={sim.steps} active={active} /></div>}

      {/* Timeline info */}
      <div className="space-y-1.5">
        {active && tc && (() => {
          const msToNext = nextStepMs(tc, done);
          const isLate = msToNext <= 0;
          return (
            <div className="flex items-center gap-2">
              <span className={`w-1.5 h-1.5 rounded-full flex-shrink-0${isLate ? "" : " animate-pulse"}`}
                style={{
                  background: isLate ? "var(--status-failed)" : "var(--status-running)",
                  boxShadow: isLate ? undefined : "0 0 4px var(--status-running)",
                }} />
              <span className="text-[11px]" style={{ color: "var(--fg-secondary)" }}>
                {isLate ? `Step ${done + 1} is` : `Step ${done + 1} runs in`}
              </span>
              <CountdownTicker tc={tc} done={done} />
              {!isLate && nextStepDate && (
                <span className="text-[11px]" style={{ color: "var(--fg-tertiary)" }}>
                  — on {nextStepDate}
                </span>
              )}
            </div>
          );
        })()}
        {lastStepDate && done > 0 && startStepDate && (
          <div className="flex items-center gap-2">
            <span className="w-1.5 h-1.5 rounded-full flex-shrink-0"
              style={{ background: "var(--status-pending)" }} />
            <span className="text-[11px]" style={{ color: "var(--fg-secondary)" }}>
              {startStepDate}
            </span>
            <span className="text-[11px]" style={{ color: "var(--fg-tertiary)" }}>→</span>
            <span className="text-[11px]" style={{ color: "var(--fg-secondary)" }}>
              {lastStepDate}
            </span>
          </div>
        )}
        {sim.status === "completed" && sim.finished_at && (
          <div className="flex items-center gap-2">
            <span className="w-1.5 h-1.5 rounded-full flex-shrink-0"
              style={{ background: "var(--status-completed)" }} />
            <span className="text-[11px]" style={{ color: "var(--fg-secondary)" }}>
              Completed {formatDatetime(sim.finished_at)}
            </span>
          </div>
        )}
      </div>
    </div>
  );
}

/* ── trajectory card ─────────────────────────────── */

function TrajectoryCard({ series, done, tc, active }: {
  series: Series[];
  done: number;
  tc: TimeConfig | null;
  active: boolean;
}) {
  const throughDate = tc && done > 0 ? stepDate(tc, done) : null;
  const xLabels = tc && done > 0 ? makeXLabels(tc, done) : undefined;
  const xAxisLabel = tc
    ? tc.timestep_unit === "hour" ? "Time" : tc.timestep_unit === "day" ? "Date" : tc.timestep_unit.charAt(0).toUpperCase() + tc.timestep_unit.slice(1)
    : "Step";
  return (
    <div className="rounded-xl overflow-hidden mb-3"
      style={{
        border: "1px solid var(--border-default)",
        background: "var(--bg-overlay)",
        boxShadow: "0 1px 3px rgba(0,0,0,0.08)",
      }}>
      <div className="flex items-center justify-between px-5 py-3.5"
        style={{ borderBottom: "1px solid var(--border-subtle)" }}>
        <span className="text-[9px] font-bold uppercase tracking-widest"
          style={{ color: "var(--fg-secondary)", letterSpacing: "0.1em" }}>
          Trajectory
        </span>
        <div className="flex items-center gap-3">
          {throughDate && (
            <span className="text-[10px] font-mono" style={{ color: "var(--fg-tertiary)" }}>
              through {throughDate}
            </span>
          )}
          <span className="text-[10px] font-mono tabular-nums"
            style={{ color: "var(--fg-secondary)" }}>
            {done} {done === 1 ? "step" : "steps"}
          </span>
          {active && (
            <span className="flex items-center gap-1.5 text-[10px] font-bold"
              style={{ color: "var(--status-running)" }}>
              <span className="w-1.5 h-1.5 rounded-full animate-pulse"
                style={{ background: "var(--status-running)", boxShadow: "0 0 4px var(--status-running)" }} />
              Live
            </span>
          )}
        </div>
      </div>
      <div className="px-4 pt-4 pb-5">
        <LineChart series={series} x_label={xAxisLabel} xLabels={xLabels} height={260} showLegend />
      </div>
    </div>
  );
}

/* ── variables card (collapsible) ────────────────── */


function VariablesCard({
  stateful_parameter_values,
  history,
  parameters,
  tc,
  done,
}: {
  stateful_parameter_values: Record<string, number>;
  history: Record<string, number[]>;
  parameters: Record<string, number>;
  tc: TimeConfig | null;
  done: number;
}) {
  const [open, setOpen] = useState(true);

  const stateful_names = Object.keys(stateful_parameter_values);
  const paramNames = Object.keys(parameters).filter((k) => !k.startsWith("_") && k !== "dt");
  const total = stateful_names.length + paramNames.length;

  if (total === 0) return null;

  const xLabels = tc && done > 0
    ? ["Start", ...makeXLabels(tc, done)]
    : Array.from({ length: done + 1 }, (_, i) => i === 0 ? "Start" : `T${i}`);

  const thStyle: React.CSSProperties = {
    padding: "5px 10px", textAlign: "right", fontSize: 8, fontWeight: 600,
    color: "var(--fg-tertiary)", whiteSpace: "nowrap", minWidth: 72,
    borderRight: "1px solid var(--border-subtle)",
  };

  const stickyCell = (zebra: boolean): React.CSSProperties => ({
    position: "sticky", left: 0, zIndex: 1,
    background: zebra ? "var(--bg-surface)" : "var(--bg-raised)",
    padding: "6px 14px", fontSize: 11, color: "var(--fg-secondary)",
    whiteSpace: "nowrap", borderRight: "1px solid var(--border-subtle)",
  });

  const renderRows = (names: string[], getHist: (n: string) => number[]) =>
    names.map((name, i) => {
      const hist = getHist(name);
      const pct = hist.length >= 2 ? pctChange(hist) : 0;
      const sig = Math.abs(pct) > 0.05;
      const pos = pct >= 0;
      const zebra = i % 2 !== 0;
      return (
        <tr key={name} style={{ background: zebra ? "var(--bg-surface)" : "transparent", borderBottom: "1px solid var(--border-subtle)" }}>
          <td style={stickyCell(zebra)}>{name.replace(/_/g, " ")}</td>
          <td style={{
            padding: "6px 10px", textAlign: "right", fontSize: 9, fontWeight: 600,
            whiteSpace: "nowrap", borderRight: "1px solid var(--border-subtle)",
            color: sig ? (pos ? "rgba(var(--c-pos-rgb),0.85)" : "rgba(var(--c-neg-rgb),0.85)") : "var(--fg-tertiary)",
          }}>
            {sig ? `${pos ? "+" : "-"}${Math.abs(pct).toFixed(1)}%` : "—"}
          </td>
          {hist.map((v, j) => (
            <td key={j} style={{
              padding: "6px 10px", textAlign: "right", fontFamily: "monospace",
              fontSize: 11, fontWeight: 700, color: "var(--fg)", whiteSpace: "nowrap",
              borderRight: j < hist.length - 1 ? "1px solid var(--border-subtle)" : "none",
            }}>
              {compactNumber(v)}
            </td>
          ))}
        </tr>
      );
    });

  return (
    <div className="rounded-xl overflow-hidden mb-3"
      style={{ background: "var(--bg-raised)", border: "1px solid var(--border-default)", boxShadow: "0 1px 3px rgba(0,0,0,0.08)" }}>

      {/* Header toggle */}
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full flex items-center justify-between px-5 py-3.5"
        style={{
          background: open ? "var(--bg-surface)" : "transparent",
          borderBottom: open ? "1px solid var(--border-subtle)" : "none",
          cursor: "pointer",
        }}
        onMouseEnter={(e) => { (e.currentTarget as HTMLElement).style.background = "var(--bg-overlay)"; }}
        onMouseLeave={(e) => { (e.currentTarget as HTMLElement).style.background = open ? "var(--bg-surface)" : "transparent"; }}>
        <div className="flex items-center gap-2">
          <span className="text-[9px] font-bold uppercase tracking-widest"
            style={{ color: "var(--fg-secondary)", letterSpacing: "0.1em" }}>
            Parameters
          </span>
          <span className="text-[9px] font-mono px-1.5 py-0.5 rounded"
            style={{ color: "var(--fg-secondary)", background: "rgba(var(--fg-rgb),0.06)" }}>
            {`${total} param${total !== 1 ? "s" : ""}`}
          </span>
        </div>
        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"
          strokeLinecap="round"
          style={{ color: "var(--fg-secondary)", transition: "transform 0.2s", transform: open ? "rotate(180deg)" : "rotate(0deg)" }}>
          <polyline points="6 9 12 15 18 9" />
        </svg>
      </button>

      {/* Scrollable table */}
      {open && (
        <div style={{ overflowX: "auto" }}>
          <table style={{ borderCollapse: "collapse", minWidth: "100%", tableLayout: "auto" }}>
            <thead>
              <tr style={{ background: "var(--bg-overlay)", borderBottom: "1px solid var(--border-subtle)" }}>
                <th style={{
                  position: "sticky", left: 0, zIndex: 2, background: "var(--bg-overlay)",
                  padding: "5px 14px", textAlign: "left", fontSize: 8, fontWeight: 700,
                  textTransform: "uppercase", letterSpacing: "0.1em",
                  color: "var(--fg-secondary)", whiteSpace: "nowrap",
                  borderRight: "1px solid var(--border-subtle)", minWidth: 140,
                }}>
                  Parameter
                </th>
                <th style={{ ...thStyle, minWidth: 56 }}>Change</th>
                {xLabels.map((label, i) => (
                  <th key={i} style={{ ...thStyle, borderRight: i < xLabels.length - 1 ? "1px solid var(--border-subtle)" : "none" }}>
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {renderRows([...stateful_names, ...paramNames], (n) => history[n] ?? [])}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/* ── waiting card ────────────────────────────────── */

function WaitingCard({ tc }: { tc: TimeConfig | null }) {
  return (
    <div className="rounded-xl mb-3"
      style={{ border: "1px solid var(--border-default)", background: "var(--bg-overlay)", boxShadow: "0 1px 3px rgba(0,0,0,0.08)" }}>
      <div className="px-5 py-3.5" style={{ borderBottom: "1px solid var(--border-subtle)" }}>
        <span className="text-[9px] font-bold uppercase tracking-widest"
          style={{ color: "var(--fg-secondary)", letterSpacing: "0.1em" }}>
          Results
        </span>
      </div>
      <div className="flex flex-col items-center justify-center py-12 gap-4">
        <svg width="44" height="44" viewBox="0 0 48 48" fill="none" style={{ opacity: 0.3 }}>
          {[0, 0.8, 1.6].map((delay, i) => (
            <circle key={i} cx="24" cy="24" r="10" stroke="var(--accent)" strokeWidth="1">
              <animate attributeName="r" values="10;22" dur="2.4s" begin={`${delay}s`} repeatCount="indefinite"
                calcMode="spline" keySplines="0.4 0 0.6 1" />
              <animate attributeName="opacity" values="0.6;0" dur="2.4s" begin={`${delay}s`} repeatCount="indefinite"
                calcMode="spline" keySplines="0.4 0 0.6 1" />
            </circle>
          ))}
          <circle cx="24" cy="24" r="10" fill="rgba(245,158,11,0.08)" stroke="rgba(245,158,11,0.35)" strokeWidth="1.2" />
          <line x1="24" y1="24" x2="24" y2="17" stroke="rgba(245,158,11,0.6)" strokeWidth="1.5" strokeLinecap="round">
            <animateTransform attributeName="transform" type="rotate" from="0 24 24" to="360 24 24" dur="8s" repeatCount="indefinite" />
          </line>
          <line x1="24" y1="24" x2="29" y2="27" stroke="rgba(245,158,11,0.35)" strokeWidth="1.2" strokeLinecap="round">
            <animateTransform attributeName="transform" type="rotate" from="0 24 24" to="360 24 24" dur="48s" repeatCount="indefinite" />
          </line>
          <circle cx="24" cy="24" r="1.8" fill="rgba(245,158,11,0.6)" />
        </svg>
        <div className="text-center">
          <p className="text-[12px] font-semibold" style={{ color: "var(--fg-secondary)" }}>
            Waiting to run first step
          </p>
          {tc && (
            <p className="text-[10px] mt-1" style={{ color: "var(--fg-tertiary)" }}>
              Step 1 runs on {stepDate(tc, 1)}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

/* ── page ────────────────────────────────────────── */

export default function OperationDetailPage() {
  const params = useParams();
  const router = useRouter();
  const simulationId = Number(params.simulationId);

  const [sim, setSim] = useState<SimulationRead | null>(null);
  const [state, setState] = useState<StateRead | null>(null);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [isStopping, setIsStopping] = useState(false);
  const [isRenaming, setIsRenaming] = useState(false);
  const [nameDraft, setNameDraft] = useState("");
  const [renameError, setRenameError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [actions, setActions] = useState<ActionRead[]>([]);
  const [showActionModal, setShowActionModal] = useState(false);
  const [approvalAction, setApprovalAction] = useState<ActionRead | null>(null);
  const [editingAction, setEditingAction] = useState<ActionRead | null>(null);
  const [showActions, setShowActions] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const { open: agentOpen, activate: activateAgent, deactivate: deactivateAgent } = useAskAgent();
  const pollingRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stateFetchedRef = useRef(false);
  const latestSimStatusRef = useRef<string | null>(null);

  const token = typeof window !== "undefined" ? (getAccessToken() ?? "") : "";

  useEffect(() => {
    if (!getAccessToken()) router.replace("/");
  }, [router]);

  const load = useCallback(async () => {
    if (!token || isNaN(simulationId)) return;
    const simRes = await getOperation({
      path: { operation_id: simulationId },
      headers: { Authorization: `Bearer ${token}` },
    });
    if (simRes.response?.status === 401 || simRes.response?.status === 403) { router.replace("/"); return; }
    if (simRes.response?.status === 404 || !simRes.data) { setNotFound(true); setLoading(false); return; }

    const simData = simRes.data as SimulationRead;
    latestSimStatusRef.current = simData.status ?? null;
    setSim(simData);

    if (!stateFetchedRef.current) {
      const stateRes = await getState({
        path: { state_id: simData.state_id },
        headers: { Authorization: `Bearer ${token}` },
      });
      if (stateRes.data) {
        stateFetchedRef.current = true;
        setState(stateRes.data);
      }
    }
    setLoading(false);
    // Load actions for this operation
    getActions({ path: { operation_id: simulationId }, headers: { Authorization: `Bearer ${token}` } })
      .then((res) => { if (res.data) setActions(res.data); });
  }, [simulationId, token, router]);

  useEffect(() => {
    let cancelled = false;

    const schedule = async () => {
      if (cancelled) return;
      await load();
      if (cancelled) return;
      const isActive = latestSimStatusRef.current === "running";
      pollingRef.current = setTimeout(schedule, isActive ? 3000 : 60000);
    };

    void schedule();
    return () => {
      cancelled = true;
      if (pollingRef.current) clearTimeout(pollingRef.current);
    };
  }, [load]);

  if (loading) {
    return (
      <Shell crumbs={[{ label: "Master Panel", href: "/os" }, { label: "Models", href: "/dashboard" }, { label: "Operations", href: "/dashboard/operations" }, { label: "…" }]}>
        <div className="flex items-center justify-center py-32">
          <div className="flex items-center gap-2.5" style={{ color: "var(--fg-tertiary)" }}>
            <svg className="animate-spin" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
              <path d="M12 2a10 10 0 0 1 10 10" />
            </svg>
            <span className="text-[11px]">Loading…</span>
          </div>
        </div>
      </Shell>
    );
  }

  if (notFound || !sim) {
    return (
      <Shell crumbs={[{ label: "Master Panel", href: "/os" }, { label: "Models", href: "/dashboard" }, { label: "Operations", href: "/dashboard/operations" }, { label: "Not found" }]}>
        <div className="mx-auto max-w-3xl px-4 sm:px-8 pt-16 text-center">
          <p className="text-[13px] mb-1" style={{ color: "var(--fg-secondary)" }}>Operation not found</p>
          <p className="text-[11px] mb-6" style={{ color: "var(--fg-tertiary)" }}>This operation may have been deleted.</p>
          <Link href="/dashboard/operations" className="text-[11px] font-semibold" style={{ color: "var(--accent)" }}>← Back to Operations</Link>
        </div>
      </Shell>
    );
  }

  /* ── handlers ── */
  const handleStop = async () => {
    if (!token || isStopping) return;
    setIsStopping(true);
    try {
      await cancelSimulation({
        path: { simulation_id: simulationId },
        headers: { Authorization: `Bearer ${token}` },
      });
      await load();
      router.refresh();
    } finally { setIsStopping(false); }
  };

  const handleRename = async () => {
    if (!token || !nameDraft.trim()) return;
    setRenameError(null);
    const res = await updateSimulation({
      path: { simulation_id: simulationId },
      body: { name: nameDraft.trim() },
      headers: { Authorization: `Bearer ${token}` },
    });
    if (res.error || !res.data) {
      setRenameError(`Save failed (${res.response?.status ?? "network error"})`);
      return;
    }
    setSim(res.data as SimulationRead);
    setIsRenaming(false);
    sessionStorage.setItem("dv_op_name_update", JSON.stringify({ id: simulationId, name: nameDraft.trim() }));
  };

  const handleDelete = async () => {
    if (!token || isDeleting) return;
    setIsDeleting(true);
    try {
      await deleteSimulation({
        path: { simulation_id: simulationId },
        headers: { Authorization: `Bearer ${token}` },
      });
      router.push("/dashboard/operations");
    } finally { setIsDeleting(false); }
  };

  /* ── derived ── */
  const results = extractResults(sim);
  const done = sim.status === "completed"
    ? sim.steps
    : completedStepsFromHistory(results.history ?? {});
  const tc = sim.time_config ?? null;
  const stateName = state?.name ?? "—";
  const active = isActive(sim.status);
  const history = flattenHistory(results.history ?? {});
  const rawParameters = results.parameters ?? {};
  const stateful_parameter_values: Record<string, number> = Object.fromEntries(
    Object.entries(rawParameters).map(([k, v]) => [k, scalarParameterValue(v)])
  );

  // Pull parameter values from history last-step rather than results.parameters —
  // history is built by simulate() and always goes through display_value, so it
  // has correct values even when results.parameters was stored with stale NaN.
  const statefulNameSet = new Set(Object.keys(stateful_parameter_values));
  const parameters: Record<string, number> = {};
  for (const [name, hist] of Object.entries(history)) {
    if (statefulNameSet.has(name) || name.startsWith("_") || name === "dt") continue;
    // Skip names that aren't in results.parameters at all
    if (!(name in (results.parameters ?? {}))) continue;
    const last = hist[hist.length - 1];
    if (typeof last === "number" && isFinite(last) && !isNaN(last)) {
      parameters[name] = last;
    }
  }
  const allSeries = toSeries(history);
  const series = pickTopSeries(allSeries);
  const hasData = done > 0 && allSeries.length > 0;
  const hasVariables = Object.keys(stateful_parameter_values).length > 0 || Object.keys(parameters).filter(k => !k.startsWith("_")).length > 0;

  /* cadence label */
  const cadenceLabel = tc
    ? `Every ${tc.delta_t && tc.delta_t !== 1 ? `${tc.delta_t} ${UNIT_SINGULAR[tc.timestep_unit] ?? tc.timestep_unit}s` : UNIT_SINGULAR[tc.timestep_unit] ?? tc.timestep_unit}`
    : null;
  const operationTitle = sim.name ?? (tc ? `${UNIT_LABELS[tc.timestep_unit] ?? tc.timestep_unit} · ${sim.steps} steps` : `Operation #${sim.id}`);

  /* action button base style */
  const actionBtn = (accent?: boolean): React.CSSProperties => ({
    display: "inline-flex", alignItems: "center", gap: 4,
    borderRadius: 8, padding: "5px 10px",
    fontSize: 11, fontWeight: 600,
    transition: "background 0.15s, border-color 0.15s",
    cursor: "pointer",
    color: accent ? "var(--accent)" : "var(--fg-secondary)",
    background: accent ? "rgba(245,158,11,0.07)" : "rgba(var(--fg-rgb),0.04)",
    border: accent ? "1px solid rgba(245,158,11,0.22)" : "1px solid var(--border-default)",
  });

  return (
    <Shell crumbs={[
      { label: "Models", href: "/dashboard" },
      { label: "Operations", href: "/dashboard/operations" },
      { label: stateName },
    ]}>
      <div className="mx-auto max-w-2xl px-4 sm:px-8 pt-8 sm:pt-10 pb-24">

        {/* ── HEADER ─────────────────────────────────── */}
        <div className="mb-6">
          {/* Action bar */}
          <div className="flex items-center justify-between mb-4">
            <div className="flex items-center gap-2">
              <Link href="/dashboard/operations"
                className="inline-flex items-center gap-1.5 text-[10px] font-semibold transition-colors"
                style={{ color: "var(--fg-tertiary)" }}
                onMouseEnter={(e) => { (e.currentTarget as HTMLElement).style.color = "var(--fg)"; }}
                onMouseLeave={(e) => { (e.currentTarget as HTMLElement).style.color = "var(--fg-tertiary)"; }}>
                <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
                  <path d="M19 12H5M12 19l-7-7 7-7" />
                </svg>
                All operations
              </Link>
              {state && (
                <Link href={`/dashboard/${state.id}?from=operations`}
                  style={actionBtn(true)}
                  onMouseEnter={(e) => { (e.currentTarget as HTMLElement).style.background = "rgba(245,158,11,0.14)"; }}
                  onMouseLeave={(e) => { (e.currentTarget as HTMLElement).style.background = "rgba(245,158,11,0.07)"; }}>
                  Open model
                  <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M5 12h14M12 5l7 7-7 7" />
                  </svg>
                </Link>
              )}
            </div>

            <div className="flex items-center gap-1.5">
              <AskAgentButton onClick={activateAgent} title="Ask agent about this operation" />
              {!isRenaming && (
                <EditBtn onClick={() => { setNameDraft(sim.name ?? ""); setIsRenaming(true); }} />
              )}
              <DelBtn onClick={() => setConfirmDelete(true)} />
            </div>
          </div>

          {/* Status + Live badge + Stop */}
          <div className="flex items-center justify-between mb-2">
            <div className="flex items-center gap-2">
              <StatusBadge status={sim.status} />
              {active && (
                <span className="flex items-center gap-1.5 text-[9px] font-black uppercase tracking-widest"
                  style={{ color: "var(--status-running)", letterSpacing: "0.12em" }}>
                  <span className="w-1.5 h-1.5 rounded-full animate-pulse"
                    style={{ background: "var(--status-running)", boxShadow: "0 0 5px var(--status-running)" }} />
                  Live
                </span>
              )}
              {actions.length > 0 && (
                <button
                  type="button"
                  onClick={() => setShowActions((v) => !v)}
                  className="flex items-center gap-1.5 text-[9px] font-bold uppercase tracking-widest transition-all"
                  style={{
                    padding: "2px 7px", borderRadius: 5,
                    background: showActions ? "rgba(var(--fg-rgb),0.08)" : "rgba(var(--fg-rgb),0.04)",
                    border: `1px solid ${actions.some(a => a.status === "pending_approval") ? "rgba(251,146,60,0.35)" : "rgba(var(--fg-rgb),0.1)"}`,
                    color: actions.some(a => a.status === "pending_approval") ? "rgba(251,146,60,0.9)" : "var(--fg-tertiary)",
                  }}
                >
                  <svg width="8" height="8" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M13 2L3 14h9l-1 8 10-12h-9l1-8z"/>
                  </svg>
                  {actions.length} {actions.length === 1 ? "action" : "actions"}
                </button>
              )}
            </div>
            {active && (
              <button type="button" disabled={isStopping} onClick={handleStop}
                style={{
                  ...actionBtn(),
                  color: "var(--status-failed)",
                  background: "color-mix(in srgb, var(--status-failed) 8%, transparent)",
                  border: "1px solid color-mix(in srgb, var(--status-failed) 20%, transparent)",
                  opacity: isStopping ? 0.5 : 1,
                  cursor: isStopping ? "not-allowed" : "pointer",
                }}
                onMouseEnter={(e) => { (e.currentTarget as HTMLElement).style.background = "color-mix(in srgb, var(--status-failed) 16%, transparent)"; }}
                onMouseLeave={(e) => { (e.currentTarget as HTMLElement).style.background = "color-mix(in srgb, var(--status-failed) 8%, transparent)"; }}>
                <svg width="9" height="9" viewBox="0 0 24 24" fill="currentColor"><rect x="4" y="4" width="16" height="16" rx="2" /></svg>
                {isStopping ? "Stopping…" : "Stop"}
              </button>
            )}
          </div>

          {/* Title — editable */}
          {isRenaming ? (
            <div className="flex flex-col gap-1 mb-2">
              <div className="flex items-center gap-2">
                <input
                  autoFocus
                  value={nameDraft}
                  onChange={(e) => { setNameDraft(e.target.value); setRenameError(null); }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void handleRename();
                    if (e.key === "Escape") { setIsRenaming(false); setRenameError(null); }
                  }}
                  className="text-[22px] font-black tracking-tight bg-transparent outline-none border-b"
                  style={{ color: "var(--fg)", borderColor: renameError ? "var(--status-failed)" : "var(--accent)", minWidth: 0, flex: 1, maxWidth: 360 }}
                />
                <button type="button" onClick={() => void handleRename()}
                  className="text-[11px] font-bold px-2.5 py-1 rounded-lg"
                  style={{ color: "var(--accent)", background: "rgba(245,158,11,0.1)", border: "1px solid rgba(245,158,11,0.22)" }}>
                  Save
                </button>
                <button type="button" onClick={() => { setIsRenaming(false); setRenameError(null); }}
                  className="text-[11px] px-2.5 py-1 rounded-lg"
                  style={{ color: "var(--fg-secondary)", background: "rgba(var(--fg-rgb),0.05)", border: "1px solid var(--border-default)" }}>
                  Cancel
                </button>
              </div>
              {renameError && (
                <span className="text-[10px]" style={{ color: "var(--status-failed)" }}>{renameError}</span>
              )}
            </div>
          ) : (
            <h1 className="text-[22px] font-black tracking-tight leading-tight mb-2"
              style={{ color: "var(--fg)", letterSpacing: "-0.02em" }}>
              {operationTitle}
            </h1>
          )}

          {/* Meta chips row */}
          <div className="flex flex-wrap items-center gap-1.5">
            {cadenceLabel && <MetaChip label={cadenceLabel} />}
            {tc && <MetaChip label={`Started ${formatDate(tc.start_time)}`} />}
            <MetaChip label={`${sim.steps} steps total`} />
            {state && (
              <Link href={`/dashboard/${state.id}?from=operations`}
                className="inline-flex items-center px-2 py-0.5 rounded text-[9px] font-bold uppercase tracking-widest transition-colors"
                style={{
                  background: "color-mix(in srgb, var(--accent) 8%, transparent)", border: "1px solid color-mix(in srgb, var(--accent) 22%, transparent)",
                  color: "var(--accent)", letterSpacing: "0.08em",
                }}
                onMouseEnter={(e) => { (e.currentTarget as HTMLElement).style.background = "color-mix(in srgb, var(--accent) 14%, transparent)"; }}
                onMouseLeave={(e) => { (e.currentTarget as HTMLElement).style.background = "color-mix(in srgb, var(--accent) 8%, transparent)"; }}>
                {stateName}
              </Link>
            )}
          </div>
        </div>

        {/* ── PROGRESS ─────────────────────────────── */}
        <ProgressCard sim={sim} done={done} tc={tc} active={active} />

        {/* ── TRAJECTORY ───────────────────────────── */}
        {hasData && series.length > 0 && (
          <TrajectoryCard series={series} done={done} tc={tc} active={active} />
        )}

        {/* ── WAITING ──────────────────────────────── */}
        {!hasData && <WaitingCard tc={tc} />}

        {/* ── VARIABLES ────────────────────────────── */}
        {hasVariables && (
          <VariablesCard
            stateful_parameter_values={stateful_parameter_values}
            history={history}
            parameters={parameters}
            tc={tc}
            done={done}
          />
        )}
      </div>

      <ConfirmModal
        open={confirmDelete}
        title="Delete operation?"
        description="This will permanently delete the operation and all its results. This cannot be undone."
        confirmLabel="Delete"
        onConfirm={() => { setConfirmDelete(false); void handleDelete(); }}
        onCancel={() => setConfirmDelete(false)}
      />

      {/* Actions panel — portal overlay */}
      {showActions && typeof window !== "undefined" && createPortal(
        <div
          style={{ position: "fixed", inset: 0, zIndex: 60, display: "flex", alignItems: "center", justifyContent: "center" }}
          onClick={() => setShowActions(false)}
        >
          {/* Backdrop */}
          <div style={{ position: "absolute", inset: 0, background: "rgba(0,0,0,0.35)", backdropFilter: "blur(2px)" }} />

          {/* Panel */}
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              position: "relative", zIndex: 1,
              width: "100%", maxWidth: 480,
              margin: "0 16px",
              background: "var(--bg-raised)",
              border: "1px solid rgba(var(--fg-rgb),0.1)",
              borderRadius: 14,
              boxShadow: "0 20px 60px rgba(0,0,0,0.35)",
              overflow: "hidden",
              animation: "dvBlockFadeIn 0.15s ease both",
            }}
          >
            {/* Header */}
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "12px 16px", borderBottom: "1px solid rgba(var(--fg-rgb),0.06)" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <span style={{ fontSize: 11, fontWeight: 700, letterSpacing: "0.1em", textTransform: "uppercase", color: "rgba(var(--fg-rgb),0.5)" }}>Actions</span>
                {actions.length > 0 && (
                  <span style={{ fontSize: 9, padding: "1px 6px", borderRadius: 99, background: "rgba(var(--fg-rgb),0.07)", color: "rgba(var(--fg-rgb),0.45)" }}>{actions.length}</span>
                )}
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <button type="button" onClick={() => { setShowActions(false); setShowActionModal(true); }}
                  style={{ fontSize: 11, padding: "4px 10px", borderRadius: 7, cursor: "pointer", background: "rgba(var(--accent-rgb),0.1)", color: "rgba(var(--accent-rgb),0.85)", border: "1px solid rgba(var(--accent-rgb),0.2)" }}>
                  + New action
                </button>
                <button type="button" onClick={() => setShowActions(false)}
                  style={{ width: 24, height: 24, borderRadius: 6, display: "flex", alignItems: "center", justifyContent: "center", background: "rgba(var(--fg-rgb),0.05)", border: "1px solid rgba(var(--fg-rgb),0.08)", cursor: "pointer", color: "rgba(var(--fg-rgb),0.4)" }}>
                  <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M18 6 6 18M6 6l12 12"/></svg>
                </button>
              </div>
            </div>

            {/* Content */}
            {actions.length === 0 ? (
              <div style={{ padding: "24px 16px", textAlign: "center" }}>
                <p style={{ fontSize: 12, color: "rgba(var(--fg-rgb),0.35)" }}>No actions configured. Create one to trigger outbound calls when conditions are met.</p>
              </div>
            ) : (
              <div style={{ overflowY: "auto", maxHeight: "60vh" }}>
                {actions.map((action, i) => {
                  const condition = action.trigger_condition as { parameter?: string; operator?: string; value?: unknown } | null;
                  const isPending = action.status === "pending_approval";
                  const isExecuted = action.status === "executed";
                  const isFailed = action.status === "failed";
                  const dotColor = isPending ? "rgba(251,146,60,0.9)" : isExecuted ? "var(--status-completed)" : isFailed ? "var(--status-failed)" : "rgba(var(--fg-rgb),0.25)";
                  return (
                    <div key={action.id} style={{ display: "flex", alignItems: "flex-start", gap: 12, padding: "12px 16px", borderBottom: i < actions.length - 1 ? "1px solid rgba(var(--fg-rgb),0.05)" : "none" }}>
                      <div style={{ width: 6, height: 6, borderRadius: "50%", marginTop: 5, flexShrink: 0, background: dotColor, boxShadow: isPending ? `0 0 6px ${dotColor}` : "none" }} />
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 2 }}>
                          <span style={{ fontSize: 13, fontWeight: 500, color: "rgba(var(--fg-rgb),0.85)" }}>{action.name}</span>
                          <span style={{ fontSize: 9, fontFamily: "monospace", padding: "1px 5px", borderRadius: 4, background: "rgba(var(--fg-rgb),0.06)", color: "rgba(var(--fg-rgb),0.45)" }}>
                            {String((action.config as Record<string, unknown>)?.method ?? "POST")}
                          </span>
                          <span style={{ fontSize: 9, textTransform: "uppercase", letterSpacing: "0.04em", color: dotColor }}>{action.status}</span>
                        </div>
                        {condition?.parameter && (
                          <p style={{ fontSize: 10, fontFamily: "monospace", color: "rgba(var(--fg-rgb),0.4)", margin: 0 }}>
                            when {condition.parameter} {condition.operator} {String(condition.value)}
                          </p>
                        )}
                        {action.trigger_note && (
                          <p style={{ fontSize: 10, color: "rgba(var(--fg-rgb),0.35)", marginTop: 2 }}>{action.trigger_note}</p>
                        )}
                        {isExecuted && action.executed_at && (
                          <p style={{ fontSize: 10, color: "rgba(var(--fg-rgb),0.3)", marginTop: 2 }}>
                            Executed · HTTP {action.response_status} · {new Date(action.executed_at).toLocaleString()}
                          </p>
                        )}
                      </div>
                      <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
                        {isPending && (
                          <>
                            <button type="button" onClick={() => setApprovalAction(action)}
                              style={{ fontSize: 10, padding: "3px 8px", borderRadius: 6, cursor: "pointer", background: "rgba(var(--c-pos-rgb),0.1)", color: "rgba(var(--c-pos-rgb),0.9)", border: "1px solid rgba(var(--c-pos-rgb),0.2)" }}>
                              Approve
                            </button>
                            <button type="button" onClick={async () => {
                              await rejectAction({ path: { action_id: action.id } });
                              setActions((prev) => prev.map((a) => a.id === action.id ? { ...a, status: "rejected" } : a));
                            }}
                              style={{ fontSize: 10, padding: "3px 8px", borderRadius: 6, cursor: "pointer", background: "rgba(var(--c-neg-rgb),0.07)", color: "rgba(var(--c-neg-rgb),0.7)", border: "1px solid rgba(var(--c-neg-rgb),0.15)" }}>
                              Reject
                            </button>
                          </>
                        )}
                        <button type="button" onClick={() => { setShowActions(false); setEditingAction(action); }}
                          style={{ fontSize: 10, padding: "3px 8px", borderRadius: 6, cursor: "pointer", background: "rgba(var(--fg-rgb),0.05)", color: "rgba(var(--fg-rgb),0.45)", border: "1px solid rgba(var(--fg-rgb),0.08)" }}>
                          Edit
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>,
        document.body
      )}

      {showActionModal && (
        <ActionModal
          operationId={simulationId}
          stateId={sim.state_id}
          operationName={sim.name ?? `Operation #${simulationId}`}
          onSaved={(action) => { setActions((prev) => [...prev, action]); setShowActionModal(false); }}
          onClose={() => setShowActionModal(false)}
        />
      )}

      {editingAction && (
        <ActionModal
          operationId={simulationId}
          stateId={sim.state_id}
          operationName={sim.name ?? `Operation #${simulationId}`}
          existingAction={editingAction}
          onSaved={(updated) => { setActions((prev) => prev.map((a) => a.id === updated.id ? updated : a)); setEditingAction(null); }}
          onClose={() => setEditingAction(null)}
        />
      )}

      {approvalAction && (
        <ActionApprovalModal
          action={approvalAction}
          stateId={sim.state_id}
          onApproved={() => { setActions((prev) => prev.map((a) => a.id === approvalAction.id ? { ...a, status: "approved" } : a)); setApprovalAction(null); }}
          onRejected={() => { setActions((prev) => prev.map((a) => a.id === approvalAction.id ? { ...a, status: "rejected" } : a)); setApprovalAction(null); }}
          onClose={() => setApprovalAction(null)}
        />
      )}

      <AIChatWidget
        stateId={sim.state_id}
        sessionId={`operation-${simulationId}`}
        operationId={simulationId}
        onActionSaved={(action) => setActions((prev) => [...prev, action])}
      />
      {agentOpen && (
        <AskAgentPopup
          stateId={sim.state_id}
          sessionId={`operation-ask-${simulationId}`}
          message={`I'm looking at the operation "${operationTitle}". Can you help me understand its current state and results?`}
          zIndex={601}
          onClose={deactivateAgent}
        />
      )}
    </Shell>
  );
}
