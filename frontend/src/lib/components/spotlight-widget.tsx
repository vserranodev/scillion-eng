"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  getUserSettings,
  updateUserSettings,
  getParameters,
  getSimulations,
  getSimulation,
  simulateState,
  loadExternalValues,
} from "@/lib/api";
import type { ParameterRead, StateRead, SimulationSummary, SpotlightConfig as Config, SpotlightTile as Tile, SpotlightSource as Source } from "@/lib/api";
import { compactNumber, useUnitSymbols, unitSymbol } from "@/lib/utils";
import { NoticeToast } from "./notice-toast";

/**
 *  — a curated, at-a-glance board of pinned parameters on the master panel.
 *
 * A parameter is, redundantly, a named value that evolves over steps. Each tile renders exactly that
 * primitive — name · unit · value · trajectory — and nothing domain-specific. Finance, apples, or a
 * pure math model render identically; only the pinned params, units, and the chosen source differ,
 * and those come from data. There is no `if (finance)` anywhere: "wealth / SDG" is a saved config.
 *
 * Each tile binds to a SOURCE (where its value-per-step series comes from) plus a STEP selection
 * (which step / range of that series to show):
 *   - auto        → latest run's recorded path, else the live current value
 *   - current     → just the live value (1 point, no line)
 *   - run         → a specific operation/simulation's recorded `results.history`
 *   - projection  → a forward projection of N steps (t+1 … t+N)
 * The step selection then reads one step (a single value at t+X) or a window (a trajectory A→B).
 *
 * Config types come straight from the generated SDK (`Config`/`Tile`/`Source`)
 * — the single source of truth mirrored from the backend Pydantic. `TileData` below is
 * internal, derived display data (not persisted), so it is intentionally not an SDK type.
 */

// ── Hidden reveal ────────────────────────────────────────────────────────────────────────────
// The board is never shown by default. A 3-second press on the master-panel title opens a small
// code prompt; the right code reveals it for the browser session only (sessionStorage — no backend).
// A 3-second press while shown hides it again. CHANGE THIS CODE to whatever you want to hand clients.
const _CODE = "scillion";
const REVEAL_KEY = "scillion__revealed";

type TileData = { name: string; value: number | null; trajectory: number[]; delta: number | null; unit?: string; sourceText?: string; lastSynced?: string; hasSource?: boolean; error?: boolean };

/** Does the parameter have at least one external data source configured? */
function hasDataSource(param?: ParameterRead): boolean {
  const ds = param?.data_source;
  return Array.isArray(ds) ? ds.length > 0 : !!ds;
}

/** Compact "Xm ago" for a last-sync ISO timestamp. */
function relativeTime(iso?: string): string | null {
  if (!iso) return null;
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return null;
  const seconds = Math.floor((Date.now() - then) / 1000);
  if (seconds < 60) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

/** The most recent `last_synced` across a parameter's data source(s), if any. */
function lastSyncedOf(param?: ParameterRead): string | undefined {
  const ds = param?.data_source;
  const configs = Array.isArray(ds) ? ds : ds ? [ds] : [];
  return configs.map((c) => c?.last_synced ?? undefined).filter(Boolean).sort().at(-1) as string | undefined;
}

// A tile is identified by model + parameter + source, so the SAME parameter can be pinned more than
// once with different sources (e.g. "current value" and "30-step projection" side by side).
const sourceKey = (s?: Source | null) =>
  s ? `${s.kind ?? "auto"}|${s.run_id ?? ""}|${s.horizon ?? ""}|${s.step_from ?? ""}|${s.step_to ?? ""}|${s.value_step ?? ""}` : "auto";
const tileKey = (tile: Tile) => `${tile.state_id}:${tile.parameter_id}:${sourceKey(tile.source)}`;

/** Collapse any scalar / n-dimensional value to a single number (mean of leaves). */
function scalarOf(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (Array.isArray(value)) {
    const leaves = value.map(scalarOf).filter((n): n is number => n !== null);
    return leaves.length ? leaves.reduce((sum, n) => sum + n, 0) / leaves.length : null;
  }
  return null;
}

const toNums = (series?: unknown[]): number[] => (series ?? []).map(scalarOf).filter((n): n is number => n !== null);

/** Apply a tile's step selection to a raw series → the visible trajectory, its headline value, and delta. */
function applyStepSelection(series: number[], source?: Source | null): { trajectory: number[]; value: number | null; delta: number | null } {
  if (series.length === 0) return { trajectory: [], value: null, delta: null };
  const n = series.length;
  const clamp = (i: number) => Math.max(0, Math.min(n - 1, i));
  const from = source?.step_from != null ? clamp(source.step_from) : 0;
  const to = source?.step_to != null ? clamp(source.step_to) : n - 1;
  const [lo, hi] = from <= to ? [from, to] : [to, from];
  const trajectory = series.slice(lo, hi + 1);
  const value = source?.value_step != null
    ? series[clamp(source.value_step)]
    : (trajectory.length ? trajectory[trajectory.length - 1] : null);
  const first = trajectory.length ? trajectory[0] : null;
  const last = trajectory.length ? trajectory[trajectory.length - 1] : null;
  const delta = first !== null && last !== null && first !== 0 ? (last - first) / Math.abs(first) : null;
  return { trajectory, value, delta };
}

/** Tiny, axis-less line + area sparkline for a compact tile. Scrub with the mouse (desktop) or a
 *  tap/drag (mobile) to read the value at any step; the pill shows `step N · value`. */
function MiniSparkline({ values, color }: { values: number[]; color: string }) {
  const [hover, setHover] = useState<number | null>(null);
  if (values.length < 2) return null;
  const W = 120, H = 24, P = 2;
  const iW = W - P * 2, iH = H - P * 2;
  const min = Math.min(...values), max = Math.max(...values);
  const range = max - min || 1;
  const n = values.length;
  const px = (i: number) => P + (i / (n - 1)) * iW;
  const py = (v: number) => P + iH - ((v - min) / range) * iH;
  const pts = values.map((v, i) => `${px(i).toFixed(1)},${py(v).toFixed(1)}`);
  const gradId = `sl-${Math.round(min)}-${n}-${color.replace(/\W/g, "")}`;
  const pick = (clientX: number, el: Element) => {
    const rect = el.getBoundingClientRect();
    const i = Math.round(((clientX - rect.left) / rect.width) * (n - 1));
    setHover(Math.max(0, Math.min(n - 1, i)));
  };
  return (
    <div
      className="relative"
      style={{ touchAction: "none" }}
      onPointerDown={(e) => pick(e.clientX, e.currentTarget)}
      onPointerMove={(e) => pick(e.clientX, e.currentTarget)}
      onPointerLeave={(e) => { if (e.pointerType === "mouse") setHover(null); }}
    >
      {hover !== null && (
        <div
          className="absolute z-10 pointer-events-none whitespace-nowrap rounded px-1 py-0.5 text-[8.5px] font-mono leading-none"
          style={{
            left: `${(px(hover) / W) * 100}%`,
            top: -2,
            transform: `translate(${hover > n / 2 ? "-100%" : "0"}, -100%)`,
            background: "var(--bg-raised)",
            border: "1px solid rgba(var(--fg-rgb),0.14)",
            color: "var(--fg)",
          }}
        >
          <span style={{ opacity: 0.5 }}>step {hover} · </span>
          <span className="font-semibold" style={{ color }}>{compactNumber(values[hover])}</span>
        </div>
      )}
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" style={{ display: "block", width: "100%", height: H }}>
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity="0.22" />
            <stop offset="100%" stopColor={color} stopOpacity="0.01" />
          </linearGradient>
        </defs>
        <path d={`M${px(0).toFixed(1)},${P + iH} ${pts.join(" ")} L${px(n - 1).toFixed(1)},${P + iH} Z`} fill={`url(#${gradId})`} />
        <path d={`M${pts.join("L")}`} fill="none" stroke={color} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        {hover !== null && (
          <line x1={px(hover)} y1={P} x2={px(hover)} y2={P + iH} stroke="rgba(var(--fg-rgb),0.28)" strokeWidth="0.6" strokeDasharray="2 2" />
        )}
        <circle cx={px(hover ?? n - 1)} cy={py(values[hover ?? n - 1])} r={hover !== null ? 2.6 : 2} fill={color} />
      </svg>
    </div>
  );
}

/** "Operation · Q3 rebalance" / "Simulation · scenario A" — human name + kind, never a raw id. */
function describeRun(run?: SimulationSummary): string {
  if (!run) return "run";
  const kind = run.time_config != null ? "Operation" : "Simulation";
  const name = run.name?.trim() || "untitled";
  return `${kind} · ${name}`;
}

function stepLabel(source?: Source | null): string | null {
  if (!source) return null;
  if (source.value_step != null && source.step_from === source.step_to && source.step_from != null) return `@ step ${source.value_step}`;
  if (source.step_from != null || source.step_to != null) return `steps ${source.step_from ?? 0}–${source.step_to ?? "end"}`;
  return null;
}

function TileCard({
  tile, data, modelName, editing, onRemove, onSync, syncing,
}: {
  tile: Tile; data?: TileData; modelName: string; editing: boolean; onRemove: () => void; onSync: () => void; syncing: boolean;
}) {
  const unitSymbols = useUnitSymbols();
  const symbol = unitSymbol(data?.unit, unitSymbols);
  const value = data?.value;
  const delta = data?.delta;
  const label = data?.name ?? tile.parameter ?? `#${tile.parameter_id}`;
  const showChart = tile.chart !== false && data && data.trajectory.length > 1;
  const hasDelta = delta !== null && delta !== undefined && Number.isFinite(delta);
  const deltaPct = hasDelta ? delta * 100 : 0;
  const meta = data?.sourceText;

  // Name wraps to 2 lines; a more/less toggle reveals the full name (growing the tile) when it overflows.
  const nameRef = useRef<HTMLDivElement | null>(null);
  const [nameExpanded, setNameExpanded] = useState(false);
  const [nameOverflows, setNameOverflows] = useState(false);
  useEffect(() => {
    const el = nameRef.current;
    if (!el || nameExpanded) return; // only measure against the 2-line clamp
    const measure = () => setNameOverflows(el.scrollHeight > el.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [label, nameExpanded]);

  return (
    <div
      className="relative rounded-lg px-2.5 py-2 min-w-0"
      style={{ border: "1px solid rgba(var(--fg-rgb),0.08)", background: "rgba(var(--fg-rgb),0.02)" }}
    >
      {/* Sync — only on "current" tiles (the one dynamic source). Sits LEFT. */}
      {tile.source?.kind === "current" && (
        <button
          type="button"
          onClick={(e) => { e.stopPropagation(); onSync(); }}
          disabled={syncing}
          aria-label={`Sync ${label}`}
          title="Sync data source"
          className="absolute left-1 top-1 grid place-items-center rounded-md hover:brightness-125"
          style={{ width: 17, height: 17, color: "var(--fg)", opacity: syncing ? 1 : 0.75, background: "var(--bg-raised)", border: "1px solid rgba(var(--fg-rgb),0.16)" }}
        >
          <i className={`ti ti-refresh text-[10px] leading-none ${syncing ? "animate-spin" : ""}`} aria-hidden="true"></i>
        </button>
      )}
      {/* Unpin — RIGHT, only while editing. */}
      {editing && (
        <button
          type="button"
          onClick={onRemove}
          aria-label={`Unpin ${label}`}
          title="Remove from spotlight"
          className="absolute right-1 top-1 grid place-items-center rounded-md text-[10px] leading-none hover:brightness-125"
          style={{ width: 17, height: 17, color: "var(--fg)", opacity: 0.75, background: "var(--bg-raised)", border: "1px solid rgba(var(--fg-rgb),0.16)" }}
        >
          ✕
        </button>
      )}
      <div
        ref={nameRef}
        className={`text-[10px] font-medium break-words ${nameExpanded ? "" : "line-clamp-2"}`}
        style={{
          color: "var(--fg)", opacity: 0.6,
          // keep the name clear of the corner buttons (sync left · unpin right)
          paddingLeft: tile.source?.kind === "current" ? 16 : undefined,
          paddingRight: editing ? 16 : undefined,
        }}
        title={`${label} · ${modelName}`}
      >
        {label}
        {symbol ? <span style={{ opacity: 0.7 }}> ({symbol})</span> : null}
      </div>
      {nameOverflows && (
        <button
          type="button"
          onClick={(e) => { e.stopPropagation(); setNameExpanded((v) => !v); }}
          className="mt-0.5 text-[8.5px] font-semibold uppercase tracking-wide hover:opacity-100"
          style={{ color: "var(--fg)", opacity: 0.45 }}
        >
          {nameExpanded ? "less" : "more"}
        </button>
      )}
      <div className="mt-0.5 flex items-baseline gap-1.5">
        <span className="text-[17px] font-semibold tabular-nums leading-none" style={{ color: "var(--fg)" }}>
          {value !== null && value !== undefined ? compactNumber(value) : "—"}
        </span>
        {hasDelta && (
          <span className="text-[10px] font-medium tabular-nums leading-none" style={{ color: "var(--fg)", opacity: 0.55 }} title="change over the shown trajectory">
            {deltaPct >= 0 ? "▲" : "▼"}{Math.abs(deltaPct) >= 0.05 ? `${Math.abs(deltaPct).toFixed(1)}%` : "0%"}
          </span>
        )}
      </div>
      {showChart && (
        <div className="mt-1.5">
          <MiniSparkline values={data.trajectory} color="rgba(var(--c-amber-rgb),0.9)" />
        </div>
      )}
      {meta && (
        <div className="mt-1 text-[8.5px] uppercase tracking-wide truncate" style={{ color: "var(--fg)", opacity: 0.35 }} title={meta}>{meta}</div>
      )}
      {tile.source?.kind === "current" && data?.lastSynced && (
        <div className="mt-1 flex items-center gap-1 text-[8.5px]" style={{ color: "var(--fg)", opacity: 0.4 }} title={`Last synced ${new Date(data.lastSynced).toLocaleString()}`}>
          <i className="ti ti-refresh text-[8px]" aria-hidden="true"></i>
          synced {relativeTime(data.lastSynced)}
        </div>
      )}
    </div>
  );
}

export function Widget({ states }: { states: StateRead[] }) {
  const [config, setConfig] = useState<Config | null>(null);
  const [tileData, setTileData] = useState<Record<string, TileData>>({});
  const [editing, setEditing] = useState(false);
  const [loading, setLoading] = useState(true);
  const [syncingParams, setSyncingParams] = useState<Record<string, boolean>>({});
  const [syncingAll, setSyncingAll] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [toast, setToast] = useState<{ tone: "success" | "warning" | "error" | "info"; message: string; failed: { name: string; error: string }[]; stateId: number | null } | null>(null);
  const unitSymbols = useUnitSymbols();

  // Add-tile picker state.
  const [addModel, setAddModel] = useState<number | "">("");
  const [addParams, setAddParams] = useState<ParameterRead[]>([]);
  const [addRuns, setAddRuns] = useState<SimulationSummary[]>([]);
  const [addParamId, setAddParamId] = useState("");
  const [addKind, setAddKind] = useState<"auto" | "current" | "run" | "projection">("auto");
  const [addRunId, setAddRunId] = useState("");
  const [addHorizon, setAddHorizon] = useState("21");
  const [addStepMode, setAddStepMode] = useState<"full" | "single" | "range">("full");
  const [addStep, setAddStep] = useState("");
  const [addFrom, setAddFrom] = useState("");
  const [addTo, setAddTo] = useState("");

  const modelName = useCallback(
    (id: number) => states.find((s) => s.id === id)?.name ?? `Model ${id}`,
    [states],
  );

  // Load config once.
  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const res = await getUserSettings();
        if (live) setConfig(res.data?.spotlight ?? { tiles: [] });
      } catch {
        if (live) setConfig({ tiles: [] });
      } finally {
        if (live) setLoading(false);
      }
    })();
    return () => { live = false; };
  }, []);

  // Resolve every tile's value + trajectory whenever the pinned set (incl. sources) changes.
  const tilesSignature = config ? (config.tiles ?? []).map(tileKey).join("|") : "";
  useEffect(() => {
    const configTiles = config?.tiles ?? [];
    if (!config || configTiles.length === 0) { setTileData({}); return; }
    let live = true;
    (async () => {
      const modelIds = [...new Set(configTiles.map((t) => t.state_id))];
      const next: Record<string, TileData> = {};
      await Promise.all(modelIds.map(async (stateId) => {
        const tiles = configTiles.filter((t) => t.state_id === stateId);
        try {
          const params = ((await getParameters({ query: { state_id: stateId } })).data ?? []) as ParameterRead[];

          // The latest run (prefer a live operation) drives the "auto" source. Keep a name lookup so
          // tiles can label their source by operation/simulation NAME, never a raw id.
          let latestRunId: number | null = null;
          const runsById: Record<number, SimulationSummary> = {};
          try {
            const runs = ((await getSimulations({ query: { state_id: stateId } })).data ?? []) as SimulationSummary[];
            for (const run of runs) runsById[run.id] = run;
            const alive = runs.filter((r) => r.status === "completed" || r.status === "running");
            const byNewest = (a: SimulationSummary, b: SimulationSummary) => (b.created_at ?? "").localeCompare(a.created_at ?? "");
            const operations = alive.filter((r) => r.time_config != null).sort(byNewest);
            latestRunId = (operations[0] ?? [...alive].sort(byNewest)[0])?.id ?? null;
          } catch { /* no runs → auto tiles fall back to current value */ }

          // Which runs / projection horizons do this model's tiles actually need? Fetch each once.
          const neededRunIds = new Set<number>();
          const neededHorizons = new Set<number>();
          for (const tile of tiles) {
            const kind = tile.source?.kind ?? "auto";
            if (kind === "run" && tile.source?.run_id != null) neededRunIds.add(tile.source.run_id);
            else if (kind === "projection") neededHorizons.add(tile.source?.horizon ?? 21);
            else if (kind === "auto" && latestRunId != null) neededRunIds.add(latestRunId);
          }

          const runHistories: Record<number, Record<string, unknown[]>> = {};
          await Promise.all([...neededRunIds].map(async (runId) => {
            try {
              const results = ((await getSimulation({ path: { simulation_id: runId } })).data?.results ?? {}) as { history?: Record<string, unknown[]> };
              runHistories[runId] = results.history ?? {};
            } catch { runHistories[runId] = {}; }
          }));
          const projHistories: Record<number, Record<string, unknown[]>> = {};
          await Promise.all([...neededHorizons].map(async (horizon) => {
            try {
              projHistories[horizon] = ((await simulateState({ body: { state_id: stateId, steps: horizon, save: false } })).data?.history ?? {}) as Record<string, unknown[]>;
            } catch { projHistories[horizon] = {}; }
          }));

          for (const tile of tiles) {
            const param = params.find((p) => p.id === tile.parameter_id);
            const name = param?.name ?? tile.parameter ?? `#${tile.parameter_id}`;
            const current = scalarOf(param?.value);
            const kind = tile.source?.kind ?? "auto";

            // Build the raw series for this tile's source, and a human label (kind + name, no ids).
            let series: number[] = [];
            let sourceText: string;
            if (kind === "current") {
              series = current !== null ? [current] : [];
              sourceText = "current";
            } else if (kind === "run" && tile.source?.run_id != null) {
              series = toNums(runHistories[tile.source.run_id]?.[name]);
              sourceText = describeRun(runsById[tile.source.run_id]);
            } else if (kind === "projection") {
              series = toNums(projHistories[tile.source?.horizon ?? 21]?.[name]);
              sourceText = `Projection · ${tile.source?.horizon ?? 21} steps`;
            } else {
              // auto: latest run's recorded path, else the live current value (never a fabricated projection).
              const fromRun = latestRunId != null ? toNums(runHistories[latestRunId]?.[name]) : [];
              const usedRun = fromRun.length > 0;
              series = usedRun ? fromRun : (current !== null ? [current] : []);
              sourceText = usedRun && latestRunId != null ? describeRun(runsById[latestRunId]) : "current";
            }
            const step = stepLabel(tile.source);
            if (step) sourceText += ` · ${step}`;

            const { trajectory, value, delta } = applyStepSelection(series, tile.source);
            next[tileKey(tile)] = { name, value, trajectory, delta, unit: param?.unit ?? undefined, sourceText, lastSynced: lastSyncedOf(param), hasSource: hasDataSource(param) };
          }
        } catch {
          for (const tile of tiles) next[tileKey(tile)] = { name: tile.parameter ?? `#${tile.parameter_id}`, value: null, trajectory: [], delta: null, error: true };
        }
      }));
      if (live) setTileData(next);
    })();
    return () => { live = false; };
  }, [tilesSignature, reloadNonce]); // eslint-disable-line react-hooks/exhaustive-deps

  // Persist tiles. Send ONLY  — the backend merges partial updates, so sdg / other settings survive.
  const persist = useCallback(async (nextConfig: Config) => {
    setConfig(nextConfig);
    try {
      await updateUserSettings({ body: { spotlight: nextConfig } });
    } catch { /* keep optimistic state; a reload re-reads the server */ }
  }, []);

  const removeTile = (tile: Tile) => {
    if (!config) return;
    persist({ ...config, tiles: (config.tiles ?? []).filter((t) => tileKey(t) !== tileKey(tile)) });
  };

  // Refresh the given sync targets, then report synced/failed in a toast and reload. A target is a
  // whole model (parameterId omitted) or a single parameter (parameterId set → syncs only that source).
  const runSync = useCallback(async (targets: { stateId: number; parameterId?: number }[]) => {
    const perModel = await Promise.all(targets.map(async ({ stateId, parameterId }) => {
      const id = stateId;
      try {
        const { data, error } = await loadExternalValues({
          path: { state_id: stateId },
          query: parameterId != null ? { parameter_id: parameterId } : undefined,
        });
        if (error || !data) return { id, ok: 0, failed: [] as { name: string; error: string }[], unreachable: true };
        return {
          id,
          ok: data.filter((r) => r.status === "ok").length,
          failed: data.filter((r) => r.status === "error").map((r) => ({ name: r.name ?? "source", error: r.error ?? "Fetch failed" })),
          unreachable: false,
        };
      } catch {
        return { id, ok: 0, failed: [] as { name: string; error: string }[], unreachable: true };
      }
    }));
    const ok = perModel.reduce((sum, r) => sum + r.ok, 0);
    const failed = perModel.flatMap((r) => r.failed);
    const unreachable = perModel.some((r) => r.unreachable);
    // For "Ask agent", point at the first model that had trouble.
    const stateId = perModel.find((r) => r.failed.length > 0 || r.unreachable)?.id ?? targets[0]?.stateId ?? null;

    let message: string;
    let tone: "success" | "warning" | "error" | "info";
    if (unreachable && ok === 0 && failed.length === 0) {
      message = "Couldn't reach the sync endpoint.";
      tone = "error";
    } else if (failed.length === 0) {
      if (ok === 0) {
        message = "No data source to sync.";
        tone = "info";
      } else {
        message = `Synced ${ok} source${ok !== 1 ? "s" : ""}.`;
        tone = "success";
      }
    } else if (ok === 0) {
      message = `Sync failed — ${failed.length} source${failed.length !== 1 ? "s" : ""} errored.`;
      tone = "error";
    } else {
      message = `Synced ${ok}, ${failed.length} failed.`;
      tone = "warning";
    }
    setToast({ tone, message, failed, stateId });
    setReloadNonce((n) => n + 1);
  }, []);

  // Sync a single parameter's source(s) (per-tile button) — not the whole model.
  const syncParam = useCallback(async (stateId: number, parameterId: number) => {
    const key = `${stateId}:${parameterId}`;
    setSyncingParams((m) => ({ ...m, [key]: true }));
    try { await runSync([{ stateId, parameterId }]); }
    finally { setSyncingParams((m) => ({ ...m, [key]: false })); }
  }, [runSync]);

  // Sync every model that has a pinned tile, whole-model each (sync-all button).
  const syncAll = useCallback(async () => {
    const ids = [...new Set((config?.tiles ?? []).map((t) => t.state_id))];
    if (ids.length === 0) return;
    setSyncingAll(true);
    try { await runSync(ids.map((stateId) => ({ stateId }))); }
    finally { setSyncingAll(false); }
  }, [config, runSync]);

  // Assemble a source spec from the add-picker state (undefined = "auto", the default).
  const buildSource = (): Source | undefined => {
    const stepFields: Partial<Source> =
      addStepMode === "single" && addStep !== "" ? { value_step: Number(addStep), step_from: Number(addStep), step_to: Number(addStep) }
      : addStepMode === "range" ? { step_from: addFrom !== "" ? Number(addFrom) : null, step_to: addTo !== "" ? Number(addTo) : null }
      : {};
    if (addKind === "current") return { kind: "current" };
    if (addKind === "run" && addRunId !== "") return { kind: "run", run_id: Number(addRunId), ...stepFields };
    if (addKind === "projection") return { kind: "projection", horizon: addHorizon !== "" ? Number(addHorizon) : 21, ...stepFields };
    return undefined; // auto
  };

  const addTile = () => {
    if (!config || addModel === "" || !addParamId) return;
    if (addKind === "run" && addRunId === "") return; // a run source needs a run chosen
    const param = addParams.find((p) => String(p.id) === addParamId);
    if (!param) return;
    const tile: Tile = { state_id: Number(addModel), parameter_id: param.id, parameter: param.name, source: buildSource(), chart: true };
    if ((config.tiles ?? []).some((t) => tileKey(t) === tileKey(tile))) return;
    persist({ ...config, tiles: [...(config.tiles ?? []), tile] });
    // Reset the per-tile bits; keep the model selected for quick multi-pinning.
    setAddParamId(""); setAddKind("auto"); setAddRunId(""); setAddStepMode("full"); setAddStep(""); setAddFrom(""); setAddTo("");
  };

  // Load params + runs for the add-picker when a model is chosen.
  useEffect(() => {
    if (addModel === "") { setAddParams([]); setAddRuns([]); return; }
    let live = true;
    (async () => {
      try {
        const [pRes, rRes] = await Promise.all([
          getParameters({ query: { state_id: Number(addModel) } }),
          getSimulations({ query: { state_id: Number(addModel) } }),
        ]);
        if (!live) return;
        setAddParams((pRes.data ?? []) as ParameterRead[]);
        const runs = ((rRes.data ?? []) as SimulationSummary[])
          .filter((r) => r.status === "completed" || r.status === "running")
          .sort((a, b) => (b.created_at ?? "").localeCompare(a.created_at ?? ""));
        setAddRuns(runs);
      } catch { if (live) { setAddParams([]); setAddRuns([]); } }
    })();
    return () => { live = false; };
  }, [addModel]);

  if (loading || !config) return null;

  const tiles = config.tiles ?? [];
  const groupBy = config.group_by ?? "model";

  // Group tiles along the chosen dimension, preserving first-appearance order. A parameter is a
  // value-per-step regardless of domain, so these dimensions are all generic — no finance semantics.
  const sourceKindLabel = (k?: string) =>
    k === "current" ? "Current value" : k === "run" ? "Specific run" : k === "projection" ? "Projection" : "Latest run";
  const groupOf = (tile: Tile): { key: string; label: string } => {
    if (groupBy === "unit") {
      const unit = tileData[tileKey(tile)]?.unit;
      const sym = unitSymbol(unit, unitSymbols);
      return { key: unit ?? "∅", label: unit ? (sym ? `${unit} (${sym})` : unit) : "Unitless" };
    }
    if (groupBy === "source") {
      const kind = tile.source?.kind ?? "auto";
      return { key: kind, label: sourceKindLabel(kind) };
    }
    if (groupBy === "none") return { key: "all", label: "" };
    return { key: `m${tile.state_id}`, label: modelName(tile.state_id) };
  };
  const groups: { key: string; label: string; tiles: Tile[] }[] = [];
  for (const tile of tiles) {
    const { key, label } = groupOf(tile);
    let group = groups.find((g) => g.key === key);
    if (!group) { group = { key, label, tiles: [] }; groups.push(group); }
    group.tiles.push(tile);
  }
  const grouped = groupBy !== "none";

  const runLabel = (r: SimulationSummary) => {
    const date = r.created_at ? new Date(r.created_at).toLocaleDateString() : "";
    return `${describeRun(r)}${date ? ` · ${date}` : ""}`;
  };

  const selectStyle = {
    border: "1px solid rgba(var(--fg-rgb),0.12)",
    background: "rgba(var(--fg-rgb),0.03)",
    color: "var(--fg)",
  } as const;
  const numStyle = { ...selectStyle, width: 58 } as const;

  return (
    <section
      className="rounded-xl p-4"
      style={{ border: "1px solid rgba(var(--fg-rgb),0.08)", background: "var(--bg-raised)" }}
    >
      {toast && (
        <div className="fixed right-5 top-[72px] z-[140] w-[min(420px,calc(100vw-2rem))] max-h-[calc(100vh-6rem)] overflow-y-auto overscroll-contain pr-1">
          <NoticeToast
            contained
            tone={toast.tone}
            message={toast.message}
            onClose={() => setToast(null)}
            autoCloseMs={toast.tone === "error" || toast.tone === "warning" ? 0 : 5000}
            details={toast.failed.length > 0 ? (
              <div className="space-y-1.5 border-t border-white/[0.08] pt-2">
                {toast.failed.map((f, i) => (
                  <div key={`${f.name}-${i}`} className="flex flex-col gap-0.5">
                    <span className="text-[11px] font-semibold truncate" style={{ color: "var(--fg)" }}>{f.name}</span>
                    <span className="text-[10px] leading-snug" style={{ color: "rgba(var(--fg-rgb),0.6)" }}>{f.error}</span>
                  </div>
                ))}
              </div>
            ) : undefined}
            askAgent={(toast.tone === "error" || toast.tone === "warning") && toast.stateId != null ? {
              stateId: toast.stateId,
              message: `Syncing data sources failed for ${toast.failed.length} source${toast.failed.length !== 1 ? "s" : ""}: ${toast.failed.slice(0, 20).map((f) => `${f.name} (${f.error})`).join("; ")}. What's likely wrong and how do I fix it?`,
            } : undefined}
          />
        </div>
      )}
      <div className="flex items-center justify-between mb-3 gap-2">
        {/* Grouping control — lives here in the header, apart from the add/edit row */}
        <div className="flex items-center gap-1.5">
          <span className="text-[10px] font-medium uppercase tracking-wider" style={{ color: "var(--fg)", opacity: 0.4 }}>GROUP BY</span>
          <select
            value={groupBy}
            onChange={(e) => persist({ ...config, group_by: e.target.value })}
            className="text-[11px] rounded-md px-1.5 py-1 outline-none"
            style={selectStyle}
            title="Group tiles by…"
          >
            <option value="model">Model</option>
            <option value="unit">Unit</option>
            <option value="source">Source</option>
            <option value="none">None</option>
          </select>
        </div>

        <div className="flex items-center gap-1.5">
          {/* Sync all — loop-arrows, to the LEFT of Edit */}
          <button
            type="button"
            onClick={syncAll}
            disabled={syncingAll || tiles.length === 0}
            aria-label="Sync all data sources"
            title="Sync all data sources"
            className="inline-flex items-center justify-center rounded-md transition-colors disabled:opacity-40"
            style={{ width: 28, height: 28, color: "var(--fg)", background: "rgba(var(--fg-rgb),0.05)" }}
          >
            <i className={`ti ti-refresh text-[13px] ${syncingAll ? "animate-spin" : ""}`} aria-hidden="true"></i>
          </button>
          <button
            type="button"
            onClick={() => setEditing((e) => !e)}
            aria-label={editing ? "Done editing" : "Edit board"}
            title={editing ? "Done" : "Edit"}
            className="inline-flex items-center justify-center rounded-md transition-colors"
            style={{
              width: 28, height: 28,
              color: "var(--fg)",
              opacity: editing ? 1 : 0.7,
              background: editing ? "rgba(var(--c-blue-rgb),0.14)" : "rgba(var(--fg-rgb),0.05)",
            }}
          >
            <i className={`ti ti-${editing ? "check" : "pencil"} text-[13px]`} aria-hidden="true"></i>
          </button>
        </div>
      </div>

      {tiles.length === 0 && !editing ? (
        <div className="text-[12px] leading-relaxed rounded-lg px-3 py-4 text-center" style={{ color: "var(--fg)", opacity: 0.6, border: "1px dashed rgba(var(--fg-rgb),0.12)" }}>
          Pin the parameters you care about to see their value and trend at a glance.
          <div>
            <button
              type="button"
              onClick={() => setEditing(true)}
              className="mt-2 inline-flex items-center gap-1 text-[11px] font-medium rounded-md px-2 py-1"
              style={{ color: "var(--fg)", opacity: 0.85, background: "rgba(var(--fg-rgb),0.06)" }}
            >
              <i className="ti ti-plus" aria-hidden="true"></i> Pin a parameter
            </button>
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-3.5">
          {groups.map((group) => (
            <div key={group.key}>
              {grouped && (
                <div className="text-[10px] font-semibold uppercase tracking-[0.1em] mb-1.5 truncate" style={{ color: "var(--fg)", opacity: 0.45 }} title={group.label}>
                  {group.label}
                </div>
              )}
              <div className="grid gap-2" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(128px, 1fr))" }}>
                {group.tiles.map((tile) => (
                  <TileCard
                    key={tileKey(tile)}
                    tile={tile}
                    data={tileData[tileKey(tile)]}
                    modelName={modelName(tile.state_id)}
                    editing={editing}
                    onRemove={() => removeTile(tile)}
                    onSync={() => syncParam(tile.state_id, tile.parameter_id)}
                    syncing={!!syncingParams[`${tile.state_id}:${tile.parameter_id}`] || syncingAll}
                  />
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      {editing && (
        <div className="flex flex-wrap items-center gap-2 mt-3 pt-3" style={{ borderTop: "1px solid rgba(var(--fg-rgb),0.08)" }}>
          <select
            className="text-[11px] rounded-md px-2 py-1 outline-none"
            style={selectStyle}
            value={addModel}
            onChange={(e) => { setAddModel(e.target.value === "" ? "" : Number(e.target.value)); setAddParamId(""); setAddRunId(""); }}
          >
            <option value="">Model…</option>
            {states.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>

          <select
            className="text-[11px] rounded-md px-2 py-1 outline-none disabled:opacity-40"
            style={selectStyle}
            value={addParamId}
            onChange={(e) => setAddParamId(e.target.value)}
            disabled={addModel === ""}
          >
            <option value="">Parameter…</option>
            {addParams.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>

          {/* Source */}
          <select
            className="text-[11px] rounded-md px-2 py-1 outline-none disabled:opacity-40"
            style={selectStyle}
            value={addKind}
            onChange={(e) => setAddKind(e.target.value as typeof addKind)}
            disabled={addModel === ""}
            title="Where this tile's value-per-step series comes from"
          >
            <option value="auto">Auto (latest run)</option>
            <option value="current">Current value</option>
            <option value="run">From a run…</option>
            <option value="projection">Projection…</option>
          </select>

          {addKind === "run" && (
            <select className="text-[11px] rounded-md px-2 py-1 outline-none max-w-[220px]" style={selectStyle} value={addRunId} onChange={(e) => setAddRunId(e.target.value)}>
              <option value="">Run…</option>
              {addRuns.map((r) => <option key={r.id} value={r.id}>{runLabel(r)}</option>)}
            </select>
          )}
          {addKind === "projection" && (
            <label className="text-[11px] flex items-center gap-1" style={{ color: "var(--fg)", opacity: 0.7 }}>
              steps
              <input type="number" min={1} className="text-[11px] rounded-md px-1.5 py-1 outline-none" style={numStyle} value={addHorizon} onChange={(e) => setAddHorizon(e.target.value)} />
            </label>
          )}

          {/* Step selection — only meaningful for a real series (run / projection / auto) */}
          {addKind !== "current" && (
            <>
              <select className="text-[11px] rounded-md px-2 py-1 outline-none" style={selectStyle} value={addStepMode} onChange={(e) => setAddStepMode(e.target.value as typeof addStepMode)} title="Which step(s) to show">
                <option value="full">Full trajectory</option>
                <option value="single">Value at step…</option>
                <option value="range">Steps range…</option>
              </select>
              {addStepMode === "single" && (
                <input type="number" min={0} placeholder="step" className="text-[11px] rounded-md px-1.5 py-1 outline-none" style={numStyle} value={addStep} onChange={(e) => setAddStep(e.target.value)} />
              )}
              {addStepMode === "range" && (
                <span className="flex items-center gap-1">
                  <input type="number" min={0} placeholder="from" className="text-[11px] rounded-md px-1.5 py-1 outline-none" style={numStyle} value={addFrom} onChange={(e) => setAddFrom(e.target.value)} />
                  <span className="text-[11px]" style={{ color: "var(--fg)", opacity: 0.5 }}>–</span>
                  <input type="number" min={0} placeholder="to" className="text-[11px] rounded-md px-1.5 py-1 outline-none" style={numStyle} value={addTo} onChange={(e) => setAddTo(e.target.value)} />
                </span>
              )}
            </>
          )}

          <button
            type="button"
            onClick={addTile}
            disabled={addModel === "" || !addParamId || (addKind === "run" && addRunId === "")}
            className="inline-flex items-center gap-1 text-[11px] font-medium rounded-md px-2.5 py-1 disabled:opacity-40"
            style={{ color: "var(--fg)", background: "rgba(var(--c-blue-rgb),0.16)" }}
          >
            <i className="ti ti-plus" aria-hidden="true"></i> Pin
          </button>
        </div>
      )}
    </section>
  );
}

// ── Reveal hook + code prompt ──────────────────────────────────────────────────────────────────

/**
 * Session-only, code-gated reveal for the  board. Attach `holdHandlers` to the master-panel
 * title: a 3-second press opens the code prompt (when hidden) or hides the board (when shown). The
 * right code reveals it for the browser session (sessionStorage) — nothing is persisted to the backend.
 */
export function useReveal() {
  const [revealed, setRevealed] = useState(false);
  const [promptOpen, setPromptOpen] = useState(false);
  const timer = useRef<number | null>(null);

  useEffect(() => {
    try { setRevealed(sessionStorage.getItem(REVEAL_KEY) === "1"); } catch { /* SSR / privacy mode */ }
  }, []);

  const setReveal = useCallback((on: boolean) => {
    setRevealed(on);
    try { if (on) sessionStorage.setItem(REVEAL_KEY, "1"); else sessionStorage.removeItem(REVEAL_KEY); } catch { /* ignore */ }
  }, []);

  const clear = () => { if (timer.current) { window.clearTimeout(timer.current); timer.current = null; } };
  const holdHandlers = {
    onPointerDown: () => {
      clear();
      timer.current = window.setTimeout(() => {
        timer.current = null;
        if (revealed) setReveal(false);   // press-hold while shown → hide
        else setPromptOpen(true);         // hidden → ask for the code
      }, 3000);
    },
    onPointerUp: clear,
    onPointerLeave: clear,
    onPointerCancel: clear,
    style: { userSelect: "none" as const, WebkitUserSelect: "none" as const, touchAction: "none" as const },
  };

  const submitCode = useCallback((code: string): boolean => {
    if (code.trim() === _CODE) { setReveal(true); setPromptOpen(false); return true; }
    return false;
  }, [setReveal]);

  return { revealed, promptOpen, setPromptOpen, holdHandlers, submitCode };
}

/** The little code-entry popup shown after the 3-second press. */
export function CodePrompt({
  open, onClose, onSubmit,
}: {
  open: boolean; onClose: () => void; onSubmit: (code: string) => boolean;
}) {
  const [code, setCode] = useState("");
  const [error, setError] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (open) { setCode(""); setError(false); const t = window.setTimeout(() => inputRef.current?.focus(), 30); return () => window.clearTimeout(t); }
  }, [open]);

  if (!open) return null;
  const submit = () => { if (!onSubmit(code)) setError(true); };

  return (
    <div
      className="fixed inset-0 z-[150] flex items-center justify-center px-4"
      style={{ background: "rgba(0,0,0,0.45)" }}
      onClick={onClose}
    >
      <div
        className="rounded-xl p-4 w-[min(300px,100%)] shadow-xl"
        style={{ border: "1px solid rgba(var(--fg-rgb),0.1)", background: "var(--bg-raised)", boxShadow: "0 12px 40px rgba(0,0,0,0.35)" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.12em] mb-2.5" style={{ color: "var(--fg)", opacity: 0.85 }}>
          Access code
        </div>
        <input
          ref={inputRef}
          type="password"
          value={code}
          onChange={(e) => { setCode(e.target.value); setError(false); }}
          onKeyDown={(e) => { if (e.key === "Enter") submit(); if (e.key === "Escape") onClose(); }}
          placeholder="Enter code"
          className="w-full text-[13px] rounded-md px-2.5 py-1.5 outline-none"
          style={{ border: `1px solid ${error ? "rgba(var(--c-neg-rgb),0.6)" : "rgba(var(--fg-rgb),0.14)"}`, background: "rgba(var(--fg-rgb),0.03)", color: "var(--fg)" }}
        />
        {error && <div className="mt-1.5 text-[10.5px]" style={{ color: "rgba(var(--c-neg-rgb),0.9)" }}>Incorrect code.</div>}
        <div className="flex justify-end gap-2 mt-3">
          <button type="button" onClick={onClose} className="text-[11px] font-medium rounded-md px-2.5 py-1" style={{ color: "var(--fg)", opacity: 0.7, background: "rgba(var(--fg-rgb),0.06)" }}>Cancel</button>
          <button type="button" onClick={submit} className="text-[11px] font-medium rounded-md px-2.5 py-1" style={{ color: "var(--fg)", background: "rgba(var(--c-blue-rgb),0.18)" }}>Unlock</button>
        </div>
      </div>
    </div>
  );
}
