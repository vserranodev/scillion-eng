"use client";

import { useEffect, useRef, useState } from "react";
import type { BulkSimulationResponse, SimulationRead, SimulationSummary } from "@/lib/api";
import { getBulkSimulationGroup, getSimulations, getSimulation, deleteSimulation, updateSimulation } from "@/lib/api";
import { downloadSimulationCSV } from "@/lib/components/simulation-results-modal";
import { ConfirmModal } from "@/lib/components/ui";

// ── types ─────────────────────────────────────────────────────────────────────

type SoloItem = { kind: "solo"; sim: SimulationSummary };
type BulkItem = { kind: "bulk"; bulkId: number; sims: SimulationSummary[]; createdAt: string | null };
type HistoryItem = SoloItem | BulkItem;
type LoadedGroup = BulkSimulationResponse & { _loaded: true };

export type SimulationHistoryPanelProps = {
  stateId: number;
  availableStates?: { id: number; name?: string | null }[];
  onSelectSimulation: (sim: SimulationRead) => void;
  onSelectBulkGroup: (bulkSimulationId: number) => void;
};

// ── helpers ───────────────────────────────────────────────────────────────────

function fmtDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return (
    d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) +
    " · " +
    d.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" })
  );
}

function defaultLabel(sim: SimulationSummary): string {
  if (!sim.created_at) return `${sim.steps} steps`;
  const d = new Date(sim.created_at);
  return `${String(d.getDate()).padStart(2, "0")}-${String(d.getMonth() + 1).padStart(2, "0")}-${d.getFullYear()} · ${sim.steps} steps`;
}

function bulkDefaultLabel(createdAt: string | null, steps: number | undefined): string {
  if (!createdAt) return `Bulk run · ${steps ?? "?"} steps`;
  const d = new Date(createdAt);
  return `Bulk ${String(d.getDate()).padStart(2, "0")}-${String(d.getMonth() + 1).padStart(2, "0")}-${d.getFullYear()} · ${steps ?? "?"} steps`;
}

function groupItems(sims: SimulationSummary[]): HistoryItem[] {
  const items: HistoryItem[] = [];
  const bulkMap = new Map<number, SimulationSummary[]>();

  for (const sim of sims) {
    if (sim.bulk_simulation_id != null) {
      const group = bulkMap.get(sim.bulk_simulation_id) ?? [];
      group.push(sim);
      bulkMap.set(sim.bulk_simulation_id, group);
    } else {
      items.push({ kind: "solo", sim });
    }
  }

  for (const [bulkId, groupSims] of bulkMap) {
    const latest = groupSims.reduce((a, b) =>
      new Date(a.created_at ?? 0) > new Date(b.created_at ?? 0) ? a : b
    );
    items.push({ kind: "bulk", bulkId, sims: groupSims, createdAt: latest.created_at ?? null });
  }

  return items.sort((a, b) => {
    const da = a.kind === "solo" ? a.sim.created_at : a.createdAt;
    const db = b.kind === "solo" ? b.sim.created_at : b.createdAt;
    return new Date(db ?? 0).getTime() - new Date(da ?? 0).getTime();
  });
}

// ── CRC-32 + minimal stored ZIP (no external deps) ────────────────────────────

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    t[i] = c;
  }
  return t;
})();

function crc32(data: Uint8Array): number {
  let crc = 0xFFFFFFFF;
  for (const b of data) crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ b) & 0xFF];
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

function makeZip(files: { name: string; content: string }[]): Uint8Array {
  const enc = new TextEncoder();
  const records: { nameBytes: Uint8Array; data: Uint8Array; crc: number; offset: number }[] = [];
  const bodyParts: Uint8Array[] = [];
  let offset = 0;

  for (const { name, content } of files) {
    const nameBytes = enc.encode(name);
    const data = enc.encode(content);
    const crc = crc32(data);
    const header = new Uint8Array(30 + nameBytes.length);
    const dv = new DataView(header.buffer);
    dv.setUint32(0, 0x04034b50, true); dv.setUint16(4, 20, true); dv.setUint16(6, 0, true);
    dv.setUint16(8, 0, true); dv.setUint16(10, 0, true); dv.setUint16(12, 0, true);
    dv.setUint32(14, crc, true); dv.setUint32(18, data.length, true); dv.setUint32(22, data.length, true);
    dv.setUint16(26, nameBytes.length, true); dv.setUint16(28, 0, true);
    header.set(nameBytes, 30);
    records.push({ nameBytes, data, crc, offset });
    bodyParts.push(header, data);
    offset += header.length + data.length;
  }

  const centralDirOffset = offset;
  const centralParts: Uint8Array[] = [];
  for (const { nameBytes, data, crc, offset: fileOffset } of records) {
    const entry = new Uint8Array(46 + nameBytes.length);
    const dv = new DataView(entry.buffer);
    dv.setUint32(0, 0x02014b50, true); dv.setUint16(4, 20, true); dv.setUint16(6, 20, true);
    dv.setUint16(8, 0, true); dv.setUint16(10, 0, true); dv.setUint16(12, 0, true); dv.setUint16(14, 0, true);
    dv.setUint32(16, crc, true); dv.setUint32(20, data.length, true); dv.setUint32(24, data.length, true);
    dv.setUint16(28, nameBytes.length, true); dv.setUint16(30, 0, true); dv.setUint16(32, 0, true);
    dv.setUint16(34, 0, true); dv.setUint16(36, 0, true); dv.setUint32(38, 0, true);
    dv.setUint32(42, fileOffset, true);
    entry.set(nameBytes, 46);
    centralParts.push(entry);
  }

  const centralSize = centralParts.reduce((s, p) => s + p.length, 0);
  const eocd = new Uint8Array(22);
  const dvE = new DataView(eocd.buffer);
  dvE.setUint32(0, 0x06054b50, true); dvE.setUint16(4, 0, true); dvE.setUint16(6, 0, true);
  dvE.setUint16(8, records.length, true); dvE.setUint16(10, records.length, true);
  dvE.setUint32(12, centralSize, true); dvE.setUint32(16, centralDirOffset, true); dvE.setUint16(20, 0, true);

  const allParts = [...bodyParts, ...centralParts, eocd];
  const result = new Uint8Array(allParts.reduce((s, p) => s + p.length, 0));
  let pos = 0;
  for (const p of allParts) { result.set(p, pos); pos += p.length; }
  return result;
}

// ── CSV builders ───────────────────────────────────────────────────────────────

function maxStepsOf(runs: BulkSimulationResponse["runs"]): number {
  return Math.max(...runs.map(r => {
    const key = Object.keys(r.history)[0];
    return key ? (r.history[key] as unknown[]).length : 0;
  }));
}

function serVal(v: number | number[] | undefined): string {
  if (v === undefined) return "";
  return typeof v === "number" ? String(v) : JSON.stringify(v);
}

// Grouped by model: ModelA·VarX, ModelA·VarY, ModelB·VarX, ModelB·VarY …
function buildByModelCSV(group: BulkSimulationResponse): string {
  const { runs, state_names } = group;
  if (!runs.length) return "";
  const maxSteps = maxStepsOf(runs);
  const headers = ["step"];
  for (const run of runs) {
    const model = state_names[String(run.state_id)] ?? `State ${run.state_id}`;
    for (const v of Object.keys(run.history)) headers.push(`${model} · ${v}`);
  }
  const rows: string[][] = [];
  for (let s = 0; s < maxSteps; s++) {
    const row = [String(s)];
    for (const run of runs)
      for (const v of Object.keys(run.history))
        row.push(serVal((run.history[v] as (number | number[])[])[s]));
    rows.push(row);
  }
  return [headers, ...rows].map(r => r.join(",")).join("\n");
}

// Grouped by variable: VarX·ModelA, VarX·ModelB, VarY·ModelA, VarY·ModelB …
function buildByVariableCSV(group: BulkSimulationResponse): string {
  const { runs, state_names } = group;
  if (!runs.length) return "";
  const varNames: string[] = [];
  const seen = new Set<string>();
  for (const run of runs)
    for (const name of Object.keys(run.history))
      if (!seen.has(name)) { seen.add(name); varNames.push(name); }

  const maxSteps = maxStepsOf(runs);
  const headers = ["step"];
  for (const v of varNames)
    for (const run of runs) {
      const model = state_names[String(run.state_id)] ?? `State ${run.state_id}`;
      headers.push(`${v} · ${model}`);
    }
  const rows: string[][] = [];
  for (let s = 0; s < maxSteps; s++) {
    const row = [String(s)];
    for (const v of varNames)
      for (const run of runs) {
        const vals = run.history[v] as (number | number[])[] | undefined;
        row.push(serVal(vals?.[s]));
      }
    rows.push(row);
  }
  return [headers, ...rows].map(r => r.join(",")).join("\n");
}

function buildConstraintsCSV(group: BulkSimulationResponse): string {
  const { runs, state_names } = group;
  const rows: string[][] = [["model", "variable", "min", "max"]];
  for (const run of runs) {
    const model = state_names[String(run.state_id)] ?? `State ${run.state_id}`;
    const constraints = run.constraints as Record<string, { min?: number; max?: number }> | null | undefined;
    if (!constraints) continue;
    for (const [varName, bounds] of Object.entries(constraints)) {
      if (bounds.min === undefined && bounds.max === undefined) continue;
      rows.push([model, varName, bounds.min !== undefined ? String(bounds.min) : "", bounds.max !== undefined ? String(bounds.max) : ""]);
    }
  }
  return rows.length > 1 ? rows.map(r => r.join(",")).join("\n") : "";
}

function downloadBulkZip(group: BulkSimulationResponse, baseName: string) {
  const safe = baseName.replace(/[^a-zA-Z0-9_\-]/g, "_");
  const files: { name: string; content: string }[] = [
    { name: `${safe}_by_model.csv`, content: buildByModelCSV(group) },
    { name: `${safe}_by_variable.csv`, content: buildByVariableCSV(group) },
  ];
  const constraintsCSV = buildConstraintsCSV(group);
  if (constraintsCSV) files.push({ name: `${safe}_constraints.csv`, content: constraintsCSV });
  const zip = makeZip(files);
  const blob = new Blob([zip.buffer as ArrayBuffer], { type: "application/zip" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${safe}.zip`;
  a.click();
  URL.revokeObjectURL(url);
}

// ── icon helpers ──────────────────────────────────────────────────────────────

function SpinnerIcon({ size = 14 }: { size?: number }) {
  return (
    <svg className="animate-spin flex-shrink-0" width={size} height={size} viewBox="0 0 24 24">
      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none" />
      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
    </svg>
  );
}

// ── action button ─────────────────────────────────────────────────────────────

function ActionBtn({ onClick, title, disabled, danger, children }: {
  onClick: (e: React.MouseEvent) => void;
  title: string;
  disabled?: boolean;
  danger?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      className={`flex-shrink-0 h-6 w-6 flex items-center justify-center rounded transition-all disabled:opacity-40 ${danger ? "text-white/25 hover:text-red-400 hover:bg-red-500/[0.08]" : ""}`}
      style={danger ? undefined : { color: "rgba(var(--fg-rgb),0.35)" }}
      onMouseEnter={e => { if (!danger) e.currentTarget.style.color = "rgba(var(--fg-rgb),0.75)"; }}
      onMouseLeave={e => { if (!danger) e.currentTarget.style.color = "rgba(var(--fg-rgb),0.35)"; }}
    >
      {children}
    </button>
  );
}

// ── main component ────────────────────────────────────────────────────────────

export function SimulationHistoryPanel({
  stateId,
  availableStates = [],
  onSelectSimulation,
  onSelectBulkGroup,
}: SimulationHistoryPanelProps) {
  const [simulations, setSimulations] = useState<SimulationSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadingId, setLoadingId] = useState<number | null>(null);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [downloadingId, setDownloadingId] = useState<number | null>(null);
  const [downloadingBulkId, setDownloadingBulkId] = useState<number | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [confirmDeleteBulkId, setConfirmDeleteBulkId] = useState<number | null>(null);
  const [renamingId, setRenamingId] = useState<number | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [expandedBulkIds, setExpandedBulkIds] = useState<Set<number>>(new Set());
  const [bulkGroupCache, setBulkGroupCache] = useState<Map<number, LoadedGroup | "loading">>(new Map());
  const [subSimCustomNames, setSubSimCustomNames] = useState<Map<number, string>>(new Map());
  const renameInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => { loadSimulations(); }, [stateId]);
  useEffect(() => { if (renamingId !== null) renameInputRef.current?.focus(); }, [renamingId]);

  async function loadSimulations() {
    setLoading(true);
    try {
      const res = await getSimulations({ query: { state_id: stateId } });
      if (res.data) {
        setSimulations(res.data.sort((a, b) =>
          new Date(b.created_at ?? 0).getTime() - new Date(a.created_at ?? 0).getTime()
        ));
      }
    } finally {
      setLoading(false);
    }
  }

  function stateName(id: number) {
    return availableStates.find(s => s.id === id)?.name ?? `State ${id}`;
  }

  // ── bulk expand ───────────────────────────────────────────────────────────────

  async function toggleBulkExpand(e: React.MouseEvent, bulkId: number) {
    e.stopPropagation();
    if (expandedBulkIds.has(bulkId)) {
      setExpandedBulkIds(prev => { const n = new Set(prev); n.delete(bulkId); return n; });
      return;
    }
    setExpandedBulkIds(prev => new Set(prev).add(bulkId));
    if (bulkGroupCache.has(bulkId)) return;
    setBulkGroupCache(prev => new Map(prev).set(bulkId, "loading"));
    try {
      const res = await getBulkSimulationGroup({ path: { bulk_simulation_id: bulkId } });
      if (res.data) setBulkGroupCache(prev => new Map(prev).set(bulkId, { ...res.data!, _loaded: true }));
    } catch {
      setBulkGroupCache(prev => { const n = new Map(prev); n.delete(bulkId); return n; });
      setExpandedBulkIds(prev => { const n = new Set(prev); n.delete(bulkId); return n; });
    }
  }

  // ── select ────────────────────────────────────────────────────────────────────

  async function handleSelectSolo(sim: SimulationSummary) {
    setLoadingId(sim.id);
    try {
      const res = await getSimulation({ path: { simulation_id: sim.id } });
      if (res.data) onSelectSimulation(res.data);
    } finally { setLoadingId(null); }
  }

  // ── rename (shared for solo + bulk anchor) ────────────────────────────────────

  function startRename(sim: SimulationSummary) {
    setRenameValue(sim.name ?? "");
    setRenamingId(sim.id);
  }

  async function commitRename(sim: SimulationSummary) {
    const trimmed = renameValue.trim();
    setRenamingId(null);
    if (trimmed === (sim.name ?? "")) return;
    try {
      const res = await updateSimulation({ path: { simulation_id: sim.id }, body: { name: trimmed || null } });
      if (res.data) {
        setSimulations(prev => prev.map(s => s.id === sim.id ? { ...s, name: res.data!.name } : s));
        setSubSimCustomNames(prev => new Map(prev).set(sim.id, res.data!.name ?? ""));
      }
    } catch { /* silent */ }
  }

  // ── download ──────────────────────────────────────────────────────────────────

  async function handleDownloadSolo(sim: SimulationSummary) {
    if (sim.status !== "completed") return;
    setDownloadingId(sim.id);
    try {
      const res = await getSimulation({ path: { simulation_id: sim.id } });
      if (res.data?.results) {
        const results = res.data.results as { history?: Record<string, number[] | number[][]>; labels?: string[] | string[][] };
        const { history, labels } = results;
        if (history) downloadSimulationCSV(history, sim.name?.trim() || defaultLabel(sim), labels);
      }
    } finally { setDownloadingId(null); }
  }

  async function handleDownloadBulk(bulkId: number, fileName: string) {
    setDownloadingBulkId(bulkId);
    try {
      // Use cache if available, otherwise fetch
      const cached = bulkGroupCache.get(bulkId);
      const group: BulkSimulationResponse | null = (cached && cached !== "loading")
        ? cached
        : (await getBulkSimulationGroup({ path: { bulk_simulation_id: bulkId } })).data ?? null;
      if (group) {
        if (!bulkGroupCache.has(bulkId)) setBulkGroupCache(prev => new Map(prev).set(bulkId, { ...group, _loaded: true }));
        downloadBulkZip(group, fileName);
      }
    } finally { setDownloadingBulkId(null); }
  }

  // ── delete ────────────────────────────────────────────────────────────────────

  async function handleDeleteSolo(id: number) {
    setConfirmDeleteId(null);
    setDeletingId(id);
    const res = await deleteSimulation({ path: { simulation_id: id } });
    if (!res.error) {
      setSimulations(prev => prev.filter(s => s.id !== id));
      setBulkGroupCache(prev => {
        const next = new Map(prev);
        for (const [bulkId, cached] of next) {
          if (cached === "loading" || !cached._loaded) continue;
          const idx = cached.simulation_ids?.indexOf(id) ?? -1;
          if (idx === -1) continue;
          next.set(bulkId, {
            ...cached,
            runs: cached.runs.filter((_, i) => i !== idx),
            simulation_ids: cached.simulation_ids?.filter((_, i) => i !== idx),
          });
        }
        return next;
      });
    }
    setDeletingId(null);
  }

  async function handleDeleteBulkGroup(bulkId: number) {
    setConfirmDeleteBulkId(null);
    const cached = bulkGroupCache.get(bulkId);
    let simIdsToDelete: number[];
    if (cached && cached !== "loading" && cached.simulation_ids?.length) {
      simIdsToDelete = cached.simulation_ids;
    } else {
      const res = await getBulkSimulationGroup({ path: { bulk_simulation_id: bulkId } });
      simIdsToDelete = res.data?.simulation_ids?.length
        ? res.data.simulation_ids
        : simulations.filter(s => s.bulk_simulation_id === bulkId).map(s => s.id);
    }
    await Promise.all(simIdsToDelete.map(id => deleteSimulation({ path: { simulation_id: id } })));
    setSimulations(prev => prev.filter(s => s.bulk_simulation_id !== bulkId));
    setBulkGroupCache(prev => { const n = new Map(prev); n.delete(bulkId); return n; });
    setExpandedBulkIds(prev => { const n = new Set(prev); n.delete(bulkId); return n; });
  }

  // ── loading / empty ───────────────────────────────────────────────────────────

  if (loading) {
    return (
      <div className="flex items-center gap-2 py-5 text-[12px]" style={{ color: "rgba(var(--fg-rgb),0.58)" }}>
        <SpinnerIcon /> Loading…
      </div>
    );
  }

  const items = groupItems(simulations);

  if (!items.length) {
    return (
      <div className="rounded-xl p-5 flex flex-col items-center gap-2 text-center" style={{ background: "rgba(var(--fg-rgb),0.02)", border: "1px solid rgba(var(--fg-rgb),0.05)" }}>
        <div className="w-8 h-8 rounded-full flex items-center justify-center text-base" style={{ background: "rgba(var(--fg-rgb),0.05)" }}>⏵</div>
        <p className="text-[12px] font-medium" style={{ color: "rgba(var(--fg-rgb),0.65)" }}>No simulations yet</p>
        <p className="text-[11px] leading-relaxed" style={{ color: "rgba(var(--fg-rgb),0.35)" }}>
          Use the Simulation Engine on this page to run your first simulation.
        </p>
      </div>
    );
  }

  // ── render ────────────────────────────────────────────────────────────────────

  return (
    <>
      <div className="space-y-2 max-h-[70vh] overflow-y-auto">
        {items.map(item => {
          if (item.kind === "solo") {
            return (
              <SoloRow
                key={item.sim.id}
                sim={item.sim}
                loadingId={loadingId}
                deletingId={deletingId}
                downloadingId={downloadingId}
                renamingId={renamingId}
                renameValue={renameValue}
                renameInputRef={renameInputRef}
                onSelect={() => handleSelectSolo(item.sim)}
                onRenameStart={() => startRename(item.sim)}
                onRenameChange={setRenameValue}
                onRenameCommit={() => commitRename(item.sim)}
                onRenameCancel={() => setRenamingId(null)}
                onDownload={() => handleDownloadSolo(item.sim)}
                onDelete={() => setConfirmDeleteId(item.sim.id)}
              />
            );
          }

          // ── bulk entry ────────────────────────────────────────────────────
          const { bulkId, sims: groupSims, createdAt } = item;
          const anchorSim = groupSims[0]; // the sim for this state within the group
          const isExpanded = expandedBulkIds.has(bulkId);
          const cachedGroup = bulkGroupCache.get(bulkId);
          const isRenaming = renamingId === anchorSim?.id;
          const isDownloading = downloadingBulkId === bulkId;
          const displayName = anchorSim?.name?.trim() || bulkDefaultLabel(createdAt, anchorSim?.steps);
          const fileName = anchorSim?.name?.trim() || bulkDefaultLabel(createdAt, anchorSim?.steps);

          return (
            <div key={`bulk-${bulkId}`} className="rounded-lg overflow-hidden" style={{ background: "rgba(var(--fg-rgb),0.03)", border: "1px solid rgba(var(--fg-rgb),0.06)" }}>

              {/* Main row — same layout as SoloRow */}
              <div className="flex items-center gap-2 px-3 py-2.5">

                {/* Info area — click to open the side-by-side comparison of all models in the group */}
                <button
                  onClick={() => !isRenaming && onSelectBulkGroup(bulkId)}
                  disabled={isRenaming}
                  title="Compare models side by side"
                  className="flex-1 text-left min-w-0 cursor-pointer disabled:cursor-default"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <div className="flex flex-col gap-0.5 min-w-0 flex-1">
                      {isRenaming ? (
                        <input
                          ref={renameInputRef}
                          value={renameValue}
                          onChange={e => setRenameValue(e.target.value)}
                          onBlur={() => anchorSim && commitRename(anchorSim)}
                          onKeyDown={e => {
                            if (e.key === "Enter") { e.preventDefault(); anchorSim && commitRename(anchorSim); }
                            if (e.key === "Escape") setRenamingId(null);
                          }}
                          onClick={e => e.stopPropagation()}
                          placeholder={bulkDefaultLabel(createdAt, anchorSim?.steps)}
                          className="text-[11px] font-medium w-full rounded px-1.5 py-0.5 outline-none"
                          style={{ background: "rgba(var(--fg-rgb),0.06)", border: "1px solid rgba(var(--accent-rgb),0.4)", color: "rgba(var(--fg-rgb),0.9)" }}
                        />
                      ) : (
                        <span className="text-[11px] font-medium truncate flex items-center gap-1.5" style={{ color: "rgba(var(--fg-rgb),0.85)" }}>
                          {displayName}
                          <span className="text-[8px] font-bold uppercase tracking-widest px-1.5 py-0.5 rounded flex-shrink-0" style={{ background: "rgba(var(--c-bulk-rgb),0.14)", color: "rgba(var(--c-bulk-rgb),0.95)" }}>
                            bulk
                          </span>
                        </span>
                      )}
                      <span className="text-[10px] font-mono" style={{ color: "rgba(var(--fg-rgb),0.55)" }}>
                        {anchorSim?.steps ?? "?"} steps · Δt {anchorSim?.dt ?? "?"}
                      </span>
                    </div>
                    {/* Status badge */}
                    <div className="flex-shrink-0">
                      <span className="text-[8px] uppercase tracking-widest font-bold px-2 py-1 rounded" style={{ background: "rgba(var(--c-pos-rgb),0.7)", color: "#0a2818" }}>
                        completed
                      </span>
                    </div>
                  </div>
                </button>

                {/* Expand chevron */}
                <ActionBtn onClick={e => toggleBulkExpand(e, bulkId)} title={isExpanded ? "Collapse models" : "Expand models"}>
                  <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"
                    style={{ transform: isExpanded ? "rotate(180deg)" : "rotate(0deg)", transition: "transform 0.2s" }}>
                    <polyline points="6 9 12 15 18 9" />
                  </svg>
                </ActionBtn>

                {/* Download */}
                <ActionBtn onClick={e => { e.stopPropagation(); handleDownloadBulk(bulkId, fileName); }} title="Download as CSV" disabled={isDownloading}>
                  {isDownloading ? <SpinnerIcon size={11} /> : (
                    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><polyline points="7 10 12 15 17 10" /><line x1="12" y1="15" x2="12" y2="3" />
                    </svg>
                  )}
                </ActionBtn>

                {/* Rename */}
                {!isRenaming && (
                  <ActionBtn onClick={e => { e.stopPropagation(); anchorSim && startRename(anchorSim); }} title="Rename">
                    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
                      <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" />
                    </svg>
                  </ActionBtn>
                )}

                {/* Delete */}
                <ActionBtn onClick={e => { e.stopPropagation(); setConfirmDeleteBulkId(bulkId); }} title="Delete bulk run" danger>
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <polyline points="3 6 5 6 21 6" /><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" /><path d="M10 11v6M14 11v6" /><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" />
                  </svg>
                </ActionBtn>
              </div>

              {/* Expanded sub-model dropdown */}
              {isExpanded && (
                <div style={{ borderTop: "1px solid rgba(var(--fg-rgb),0.05)" }}>
                  {cachedGroup === "loading" || cachedGroup == null ? (
                    <div className="flex items-center gap-2 px-4 py-3 text-[11px]" style={{ color: "rgba(var(--fg-rgb),0.45)" }}>
                      <SpinnerIcon size={12} /> Loading models…
                    </div>
                  ) : (
                    <div className="px-2 pb-2 pt-1.5 flex flex-col gap-1.5">
                      {cachedGroup.runs.map((run, i) => {
                        const simId = cachedGroup.simulation_ids?.[i];
                        if (!simId) return null;
                        const modelName = cachedGroup.state_names[String(run.state_id)] ?? stateName(run.state_id);
                        const fakeSim = {
                          id: simId,
                          state_id: run.state_id,
                          name: subSimCustomNames.get(simId) ?? modelName,
                          status: "completed",
                          steps: anchorSim?.steps ?? 10,
                          dt: anchorSim?.dt ?? 1,
                          created_at: null,
                          bulk_simulation_id: bulkId,
                        } as SimulationSummary;

                        return (
                          <SoloRow
                            key={simId}
                            sim={fakeSim}
                            loadingId={loadingId}
                            deletingId={deletingId}
                            downloadingId={downloadingId}
                            renamingId={renamingId}
                            renameValue={renameValue}
                            renameInputRef={renameInputRef}
                            onSelect={() => handleSelectSolo(fakeSim)}
                            onRenameStart={() => startRename(fakeSim)}
                            onRenameChange={setRenameValue}
                            onRenameCommit={() => commitRename(fakeSim)}
                            onRenameCancel={() => setRenamingId(null)}
                            onDownload={() => handleDownloadSolo(fakeSim)}
                            onDelete={() => setConfirmDeleteId(simId)}
                          />
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      <ConfirmModal
        open={confirmDeleteId !== null}
        title="Delete this simulation?"
        description="This run will be permanently removed and can no longer be used for training."
        confirmLabel="Delete"
        onConfirm={() => { if (confirmDeleteId !== null) handleDeleteSolo(confirmDeleteId); }}
        onCancel={() => setConfirmDeleteId(null)}
      />
      <ConfirmModal
        open={confirmDeleteBulkId !== null}
        title="Delete this bulk run?"
        description="All individual simulations in this group will be permanently removed."
        confirmLabel="Delete all"
        onConfirm={() => { if (confirmDeleteBulkId !== null) handleDeleteBulkGroup(confirmDeleteBulkId); }}
        onCancel={() => setConfirmDeleteBulkId(null)}
      />
    </>
  );
}

// ── SoloRow ───────────────────────────────────────────────────────────────────

type SoloRowProps = {
  sim: SimulationSummary;
  loadingId: number | null;
  deletingId: number | null;
  downloadingId: number | null;
  renamingId: number | null;
  renameValue: string;
  renameInputRef: React.RefObject<HTMLInputElement | null>;
  onSelect: () => void;
  onRenameStart: () => void;
  onRenameChange: (v: string) => void;
  onRenameCommit: () => void;
  onRenameCancel: () => void;
  onDownload: () => void;
  onDelete: () => void;
};

function SoloRow({
  sim, loadingId, deletingId, downloadingId, renamingId, renameValue, renameInputRef,
  onSelect, onRenameStart, onRenameChange, onRenameCommit, onRenameCancel, onDownload, onDelete,
}: SoloRowProps) {
  const isLoading = loadingId === sim.id;
  const isDeleting = deletingId === sim.id;
  const isRenaming = renamingId === sim.id;
  const statusColor =
    sim.status === "completed" ? "rgba(var(--c-pos-rgb),0.7)"
    : sim.status === "failed" ? "rgba(255,100,100,0.7)"
    : "rgba(var(--accent-rgb),0.7)";

  return (
    <div
      className="flex items-center gap-2 rounded-lg px-3 py-2.5 transition-all duration-150"
      style={{ background: "rgba(var(--fg-rgb),0.03)", border: "1px solid rgba(var(--fg-rgb),0.06)", opacity: isDeleting ? 0.4 : 1 }}
    >
      <button onClick={() => !isRenaming && onSelect()} disabled={isLoading || isDeleting || isRenaming} className="flex-1 text-left min-w-0">
        <div className="flex items-center gap-2 min-w-0">
          <div className="flex flex-col gap-0.5 min-w-0 flex-1">
            {isRenaming ? (
              <input
                ref={renameInputRef}
                value={renameValue}
                onChange={e => onRenameChange(e.target.value)}
                onBlur={onRenameCommit}
                onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); onRenameCommit(); } if (e.key === "Escape") onRenameCancel(); }}
                onClick={e => e.stopPropagation()}
                placeholder={defaultLabel(sim)}
                className="text-[11px] font-medium w-full rounded px-1.5 py-0.5 outline-none"
                style={{ background: "rgba(var(--fg-rgb),0.06)", border: "1px solid rgba(var(--accent-rgb),0.4)", color: "rgba(var(--fg-rgb),0.9)" }}
              />
            ) : (
              <span className="text-[11px] font-medium truncate" style={{ color: "rgba(var(--fg-rgb),0.85)" }}>
                {sim.name?.trim() || fmtDate(sim.created_at)}
              </span>
            )}
            <span className="text-[10px] font-mono" style={{ color: "rgba(var(--fg-rgb),0.55)" }}>
              {sim.steps} steps · Δt {sim.dt}
            </span>
          </div>
          <div className="flex-shrink-0">
            {isLoading ? <SpinnerIcon size={14} /> : (
              <span className="text-[8px] uppercase tracking-widest font-bold px-2 py-1 rounded" style={{ background: statusColor, color: "#0a2818" }}>
                {sim.status}
              </span>
            )}
          </div>
        </div>
      </button>

      {sim.status === "completed" && !isLoading && !isRenaming && (
        <ActionBtn onClick={() => onDownload()} title="Download as CSV" disabled={downloadingId === sim.id}>
          {downloadingId === sim.id ? <SpinnerIcon size={11} /> : (
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><polyline points="7 10 12 15 17 10" /><line x1="12" y1="15" x2="12" y2="3" />
            </svg>
          )}
        </ActionBtn>
      )}

      {!isRenaming && !isLoading && (
        <ActionBtn onClick={e => { e.stopPropagation(); onRenameStart(); }} title="Rename">
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
            <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" />
          </svg>
        </ActionBtn>
      )}

      <ActionBtn onClick={() => onDelete()} title="Delete simulation" disabled={isDeleting || isLoading} danger>
        {isDeleting ? <SpinnerIcon size={11} /> : (
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <polyline points="3 6 5 6 21 6" /><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" /><path d="M10 11v6M14 11v6" /><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" />
          </svg>
        )}
      </ActionBtn>
    </div>
  );
}

