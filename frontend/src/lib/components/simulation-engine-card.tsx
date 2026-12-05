"use client";

import { useState, useEffect, useRef, type FormEvent as ReactFormEvent } from "react";
import { createPortal } from "react-dom";
import { simulateState, simulateBulk, getParameters, updateParameter, type ParameterRead, type StateRead, type SimulationExecutionRequest } from "@/lib/api";
import { Card, CardHeader, Input, GoldBtn, InfoButton } from "./ui";
import { type SimRun } from "./simulation-results";
import { NoticeToast } from "./notice-toast";
import { ModelStructureGraph } from "./model-structure-graph";


interface SimulationEngineCardProps {
  stateId: number;
  parameters: ParameterRead[];
  onSimulate: (result: SimRun, suggestion: any) => void;
  onSimulateBulk?: (run: SimRun) => void;
  onError: (message: string) => void;
  onShowHistory: () => void;
  simHistory: SimRun[];
  hasSavedSims?: boolean;
  hasExternalSources?: boolean;
  onSyncSources?: () => Promise<void>;
  availableStates?: StateRead[];
}

interface ConstraintInputProps {
  name: string;
  value?: { min?: number; max?: number };
  onChange: (min: number | undefined, max: number | undefined) => void;
}

const CONSTRAINT_RE = /^-?\d{0,9}(\.\d{0,3})?$/;

function clampConstraintInput(raw: string): string {
  if (!raw || CONSTRAINT_RE.test(raw)) return raw;
  const [int, dec] = raw.replace(/[^\d.\-]/g, "").split(".");
  const trimmedInt = (int ?? "").slice(0, 9);
  return dec !== undefined ? `${trimmedInt}.${dec.slice(0, 3)}` : trimmedInt;
}

function ConstraintInputCompact({ name, value, onChange }: ConstraintInputProps) {
  function handleMin(e: React.ChangeEvent<HTMLInputElement>) {
    const raw = clampConstraintInput(e.target.value);
    e.target.value = raw;
    onChange(raw ? parseFloat(raw) : undefined, value?.max);
  }
  function handleMax(e: React.ChangeEvent<HTMLInputElement>) {
    const raw = clampConstraintInput(e.target.value);
    e.target.value = raw;
    onChange(value?.min, raw ? parseFloat(raw) : undefined);
  }
  return (
    <div className="flex items-center gap-2 group">
      <span className="flex-1 text-[10px] text-white/50 truncate min-w-0 group-hover:text-white/70 transition-colors">{name}</span>
      <input type="number" step="any" placeholder="—" value={value?.min ?? ""} onChange={handleMin}
        className="w-[72px] bg-white/[0.04] border border-white/[0.08] rounded-md px-1.5 h-[22px] text-[10px] text-white/80 placeholder-white/20 outline-none focus:border-violet-500/40 focus:bg-white/[0.07] transition-all text-center" />
      <input type="number" step="any" placeholder="—" value={value?.max ?? ""} onChange={handleMax}
        className="w-[72px] bg-white/[0.04] border border-white/[0.08] rounded-md px-1.5 h-[22px] text-[10px] text-white/80 placeholder-white/20 outline-none focus:border-violet-500/40 focus:bg-white/[0.07] transition-all text-center" />
    </div>
  );
}

function ConstraintInput({ name, value, onChange }: ConstraintInputProps) {
  function handleMin(e: React.ChangeEvent<HTMLInputElement>) {
    const raw = clampConstraintInput(e.target.value);
    e.target.value = raw;
    onChange(raw ? parseFloat(raw) : undefined, value?.max);
  }
  function handleMax(e: React.ChangeEvent<HTMLInputElement>) {
    const raw = clampConstraintInput(e.target.value);
    e.target.value = raw;
    onChange(value?.min, raw ? parseFloat(raw) : undefined);
  }

  return (
    <div className="flex items-center gap-2 group">
      <span className="flex-1 text-[11px] text-white/50 truncate min-w-0 group-hover:text-white/70 transition-colors">
        {name}
      </span>
      <input
        type="number"
        step="any"
        placeholder="—"
        value={value?.min ?? ""}
        onChange={handleMin}
        className="w-[96px] bg-white/[0.04] border border-white/[0.08] rounded-md px-2 h-[26px] text-[11px] text-white/80 placeholder-white/20 outline-none focus:border-emerald-500/40 focus:bg-white/[0.07] transition-all text-center"
      />
      <input
        type="number"
        step="any"
        placeholder="—"
        value={value?.max ?? ""}
        onChange={handleMax}
        className="w-[96px] bg-white/[0.04] border border-white/[0.08] rounded-md px-2 h-[26px] text-[11px] text-white/80 placeholder-white/20 outline-none focus:border-emerald-500/40 focus:bg-white/[0.07] transition-all text-center"
      />
    </div>
  );
}

export function SimulationEngineCard({
  stateId,
  parameters,
  onSimulate,
  onSimulateBulk,
  onError,
  onShowHistory,
  simHistory,
  hasSavedSims = false,
  hasExternalSources = false,
  onSyncSources,
  availableStates = [],
}: SimulationEngineCardProps) {
  const [simName, setSimName] = useState("");
  const [simSteps, setSimSteps] = useState("10");
  const [simDt, setSimDt] = useState("1");
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [simBusy, setSimBusy] = useState(false);
  const [showStructure, setShowStructure] = useState(false);
  const [graphMinimized, setGraphMinimized] = useState(false);
  const [graphPos, setGraphPos] = useState<{ x: number; y: number } | null>(null);
  const [graphInteracting, setGraphInteracting] = useState(false);
  const graphDragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);
  const [structureOverrides, setStructureOverrides] = useState<Record<number, number>>({});
  const [bulkBusy, setBulkBusy] = useState(false);
  const [syncBusy, setSyncBusy] = useState(false);
  const [simConstraints, setSimConstraints] = useState<{
    [key: string]: { min?: number; max?: number };
  }>(() => {
    // Bounds live on the parameter they bound, so they come straight off it.
    const defaults: { [key: string]: { min?: number; max?: number } } = {};
    for (const p of parameters) {
      defaults[p.name] = p.constraints
        ? { min: p.constraints.min ?? undefined, max: p.constraints.max ?? undefined }
        : { min: 0 };
    }
    return defaults;
  });
  const [savingConstraints, setSavingConstraints] = useState(false);
  const [constraintsSaved, setConstraintsSaved] = useState(false);


  // Info panels (click-toggle, mobile-safe)
  const [showConstraintsInfo, setShowConstraintsInfo] = useState(false);
  const [showSyncInfo, setShowSyncInfo] = useState(false);

  // Compare mode
  const [isBulkMode, setIsBulkMode] = useState(false);
  const [bulkSelected, setBulkSelected] = useState<number[]>([]);
  const [bulkConstraints, setBulkConstraints] = useState<Record<number, Record<string, { min?: number; max?: number }>>>({});
  const [openConstraintsId, setOpenConstraintsId] = useState<number | null>(null);
  const [stateVarsCache, setStateVarsCache] = useState<Record<number, ParameterRead[]>>({});
  const [loadingVarsId, setLoadingVarsId] = useState<number | null>(null);

  const otherStates = availableStates.filter(s => s.id !== stateId);
  const currentStateName = availableStates.find(s => s.id === stateId)?.name ?? `State ${stateId}`;
  const allBulkIds = [stateId, ...bulkSelected];
  const canRunBulk = bulkSelected.length >= 1;
  // Two models are comparable when they carry the same parameters by name.
  const baseVarNames = new Set(parameters.map(p => p.name));

  function hasMismatchWith(other: ParameterRead[]) {
    const otherNames = new Set(other.map(p => p.name));
    if (otherNames.size !== baseVarNames.size) return true;
    for (const n of baseVarNames) if (!otherNames.has(n)) return true;
    return false;
  }

  const anyMismatch = bulkSelected.some(id => {
    const cv = stateVarsCache[id];
    return cv !== undefined && hasMismatchWith(cv);
  });

  // Silently load vars when models are selected so mismatch can be detected
  useEffect(() => {
    const idsToLoad = bulkSelected.filter(id => !stateVarsCache[id]);
    if (!idsToLoad.length) return;
    for (const id of idsToLoad) {
      (async () => {
        try {
          const pr = await getParameters({ query: { state_id: id } });
          if (pr.data) {
            const allParams = pr.data;
            setStateVarsCache(prev => ({ ...prev, [id]: allParams }));
          }
        } catch { /* silent */ }
      })();
    }
  }, [bulkSelected]); // eslint-disable-line react-hooks/exhaustive-deps

  function getVars(id: number): ParameterRead[] {
    if (id === stateId) return parameters;
    return stateVarsCache[id] ?? [];
  }

  function countConstraints(id: number) {
    return Object.values(bulkConstraints[id] ?? {}).filter(b => b.min !== undefined || b.max !== undefined).length;
  }

  function toggleBulk(id: number) {
    setBulkSelected(prev =>
      prev.includes(id) ? prev.filter(x => x !== id) : prev.length < 4 ? [...prev, id] : prev
    );
  }

  async function toggleConstraints(e: React.MouseEvent, id: number) {
    e.stopPropagation();
    if (openConstraintsId === id) { setOpenConstraintsId(null); return; }
    setOpenConstraintsId(id);
    if (id === stateId || stateVarsCache[id]) return;
    setLoadingVarsId(id);
    try {
      const pr = await getParameters({ query: { state_id: id } });
      if (pr.data) {
        const allParams = pr.data;
        setStateVarsCache(prev => ({ ...prev, [id]: allParams }));
      }
    } finally {
      setLoadingVarsId(null);
    }
  }

  function setBulkConstraint(stateId: number, name: string, min: number | undefined, max: number | undefined) {
    setBulkConstraints(prev => ({ ...prev, [stateId]: { ...(prev[stateId] ?? {}), [name]: { min, max } } }));
  }

  async function handleSimulate(e: ReactFormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (isBulkMode) return; // bulk has its own handler
    setSimBusy(true);

    const simulationBody: SimulationExecutionRequest = {
      state_id: stateId,
      name: simName.trim() || null,
      steps: parseInt(simSteps, 10) || 10,
      dt: parseFloat(simDt) || 1,
      with_agent: true,
    };

    const constraintValues = Object.fromEntries(
      Object.entries(simConstraints).filter(
        ([_, bounds]) => bounds.min !== undefined || bounds.max !== undefined
      )
    );
    if (Object.keys(constraintValues).length > 0) {
      simulationBody.constraints = constraintValues;
    }

    if (Object.keys(structureOverrides).length > 0) simulationBody.parameter_overrides = structureOverrides;

    const res = await simulateState({ body: simulationBody });

    if (res.response?.status === 401) {
      onError("Session expired");
      setSimBusy(false);
      return;
    }

    if (res.error) {
      onError("Simulation failed");
    } else {
      const run: SimRun = {
        ...(res.data as NonNullable<typeof res.data>),
        runAt: new Date().toISOString(),
      };
      const suggestion = (res.data as unknown as {
        agent_suggestion?: {
          status?: "ok" | "warning" | "critical";
          findings?: string[];
          actions?: string[];
          confidence?: number;
        } | null;
      })?.agent_suggestion;
      onSimulate(run, suggestion ?? null);
    }

    setSimBusy(false);
  }

  async function handleBulkRun() {
    if (!canRunBulk) return;
    setBulkBusy(true);
    try {
      const constraintsPayload: Record<string, Record<string, Record<string, number>>> = {};
      for (const id of allBulkIds) {
        const perVar = bulkConstraints[id] ?? {};
        const filtered: Record<string, Record<string, number>> = {};
        for (const [name, bounds] of Object.entries(perVar)) {
          const entry: Record<string, number> = {};
          if (bounds.min !== undefined) entry.min = bounds.min;
          if (bounds.max !== undefined) entry.max = bounds.max;
          if (Object.keys(entry).length) filtered[name] = entry;
        }
        if (Object.keys(filtered).length) constraintsPayload[String(id)] = filtered;
      }
      const res = await simulateBulk({
        body: {
          state_ids: allBulkIds,
          steps: parseInt(simSteps, 10) || 10,
          dt: parseFloat(simDt) || 1,
          ...(Object.keys(constraintsPayload).length ? { constraints: constraintsPayload as never } : {}),
        },
      });
      if (res.error || !res.data) { onError("Bulk simulation failed"); return; }
      const bulk = {
        bulk_simulation_id: res.data.bulk_simulation_id,
        runs: res.data.runs,
        state_names: res.data.state_names,
        errors: res.data.errors,
      };
      const run: SimRun = {
        simulationId: Date.now(),
        state_id: stateId,
        parameters: res.data.runs[0]?.parameters ?? {},
        history: res.data.runs[0]?.history ?? {},
        gradients: {},
        gradient_matrix: {},
        agent_suggestion: null,
        constraints: null,
        runAt: new Date().toISOString(),
        bulk,
      };
      onSimulateBulk?.(run);
    } finally {
      setBulkBusy(false);
    }
  }

  const busy = simBusy || bulkBusy;

  const onGraphDragStart = (e: React.MouseEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest("button")) return;
    e.preventDefault();
    const W = 720, NAVBAR_H = 52;
    const vW = Math.min(W, window.innerWidth - 16);
    const resolved = graphPos ?? { x: Math.max(8, (window.innerWidth - vW) / 2), y: NAVBAR_H + 8 };
    graphDragRef.current = { startX: e.clientX, startY: e.clientY, origX: resolved.x, origY: resolved.y };
    setGraphInteracting(true);
    const onMove = (ev: MouseEvent) => {
      if (!graphDragRef.current) return;
      const w = Math.min(W, window.innerWidth - 16);
      setGraphPos({
        x: Math.max(8, Math.min(graphDragRef.current.origX + ev.clientX - graphDragRef.current.startX, window.innerWidth - w)),
        y: Math.max(NAVBAR_H, graphDragRef.current.origY + ev.clientY - graphDragRef.current.startY),
      });
    };
    const onUp = () => {
      graphDragRef.current = null;
      setGraphInteracting(false);
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  return (
    <Card
      accentBorder="emerald"
      className="bg-[#0a0c12] border-emerald-500/10 shadow-2xl shadow-emerald-500/5 flex flex-col"
    >
      {/* ── Header ── */}
      <div className="flex items-center justify-between pb-4 border-b border-white/5">
        <div className="flex items-center gap-1">
          <CardHeader label="Simulation Engine" icon={<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/></svg>} />
          <InfoButton
            text={isBulkMode
              ? "Run multiple models in parallel to compare how they co-evolve over time. Best used with the same base model under different initial values or parameter tweaks — each model is an independent scenario. A yellow warning appears when a selected model has a different variable count from the base."
              : "Run your causal dynamics model forward in time. Set the number of steps and time interval (Δt), apply value constraints to keep variables in range."}
          />
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setShowStructure(v => !v)}
            title="Model graph"
            className="relative flex items-center justify-center w-8 h-8 rounded-lg transition-colors"
            style={{
              background: showStructure ? "rgba(167,139,250,0.15)" : "rgba(var(--fg-rgb),0.05)",
              color: showStructure ? "rgba(167,139,250,0.9)" : "rgba(var(--fg-rgb),0.6)",
              border: `1px solid ${showStructure ? "rgba(167,139,250,0.3)" : "transparent"}`,
            }}
          >
            {Object.keys(structureOverrides).length > 0 && (
              <span className="absolute -top-1 -right-1 w-3 h-3 rounded-full text-[7px] font-bold flex items-center justify-center"
                style={{ background: "rgba(234,179,8,0.85)", color: "#000" }}>
                {Object.keys(structureOverrides).length}
              </span>
            )}
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/>
              <line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/>
            </svg>
          </button>
          {(simHistory.length > 0 || hasSavedSims) && (
            <button
              onClick={onShowHistory}
              className="flex items-center justify-center w-8 h-8 rounded-lg transition-colors"
              style={{ background: "rgba(var(--fg-rgb),0.05)", color: "rgba(var(--fg-rgb),0.6)" }}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/>
              </svg>
            </button>
          )}
        </div>
      </div>

      <form onSubmit={handleSimulate} className="mt-6 flex-1 flex flex-col">
        {/* Steps + Advanced — same in both modes */}
        <div className="flex flex-col gap-5 mb-6">
          <Input label="NAME" value={simName} onChange={setSimName} placeholder="Optional" />
          <Input label="STEPS" value={simSteps} onChange={setSimSteps} placeholder="10" />

          <div>
            <button
              type="button"
              onClick={() => setShowAdvanced(v => !v)}
              className="flex items-center gap-1 text-[10px] font-medium transition-colors"
              style={{ color: showAdvanced ? "rgba(var(--fg-rgb),0.45)" : "rgba(var(--fg-rgb),0.22)", background: "none", border: "none", padding: 0, cursor: "pointer" }}
              onMouseEnter={(e) => { e.currentTarget.style.color = "rgba(var(--fg-rgb),0.55)"; }}
              onMouseLeave={(e) => { e.currentTarget.style.color = showAdvanced ? "rgba(var(--fg-rgb),0.45)" : "rgba(var(--fg-rgb),0.22)"; }}
            >
              <svg
                width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"
                strokeLinecap="round" strokeLinejoin="round"
                style={{ transition: "transform 0.15s", transform: showAdvanced ? "rotate(90deg)" : "rotate(0deg)" }}
              >
                <polyline points="9 18 15 12 9 6" />
              </svg>
              Advanced
            </button>

            <div
              className="overflow-hidden transition-all duration-200"
              style={{ maxHeight: showAdvanced ? 100 : 0, opacity: showAdvanced ? 1 : 0 }}
            >
              <div className="pt-4">
                <Input
                  label={<>Δ<sub style={{ fontSize: "0.85em", textTransform: "lowercase" }}>t</sub></>}
                  value={simDt}
                  onChange={setSimDt}
                  placeholder="1"
                />
                <p className="mt-1.5 text-[10px] leading-relaxed" style={{ color: "rgba(var(--fg-rgb),0.28)" }}>
                  Integration step size. Smaller = more accurate but slower. 1 works for most models.
                </p>
              </div>
            </div>
          </div>
        </div>

        {isBulkMode ? (
          /* ── Compare mode: model picker ── */
          <div className="mb-6">
            <div className="flex items-center justify-between mb-3">
              <label className="text-[10px] font-bold text-white/40 uppercase tracking-widest">Models</label>
              <span className="text-[9px] font-mono tabular-nums" style={{ color: bulkSelected.length > 0 ? "rgba(var(--c-bulk-rgb),0.75)" : "rgba(var(--fg-rgb),0.2)" }}>
                {allBulkIds.length}/5
              </span>
            </div>

            <div className="space-y-1 max-h-[300px] overflow-y-auto">
              {/* Anchor: current model */}
              {[{ id: stateId, name: currentStateName, isAnchor: true }, ...otherStates.map(s => ({ ...s, isAnchor: false }))].map((s) => {
                const isAnchor = s.isAnchor;
                const isSelected = isAnchor || bulkSelected.includes(s.id);
                const disabled = !isAnchor && !isSelected && bulkSelected.length >= 4;
                const isOpen = openConstraintsId === s.id;
                const nConstraints = countConstraints(s.id);
                // Only a computed parameter can drift out of range during a run; a constant never moves.
                const boundable = getVars(s.id).filter(p => p.operation !== null);
                const isLoadingVars = loadingVarsId === s.id;
                const cachedVars = stateVarsCache[s.id];
                const hasMismatch = !isAnchor && isSelected && cachedVars !== undefined && hasMismatchWith(cachedVars);

                return (
                  <div key={s.id} className="rounded-lg overflow-hidden transition-all" style={{ border: `1px solid ${isSelected ? "rgba(var(--fg-rgb),0.14)" : "rgba(var(--fg-rgb),0.06)"}` }}>

                    {/* Model row */}
                    <div
                      className="flex items-center gap-2.5 px-2.5 py-2 transition-all"
                      style={{ background: isSelected ? "rgba(var(--fg-rgb),0.04)" : "rgba(var(--fg-rgb),0.02)" }}
                    >
                      {/* Checkbox / anchor pin */}
                      {isAnchor ? (
                        <svg width="9" height="9" viewBox="0 0 24 24" fill="currentColor" className="flex-shrink-0" style={{ color: "rgba(var(--fg-rgb),0.5)" }}>
                          <path d="M12 2C8.13 2 5 5.13 5 9c0 5.25 7 13 7 13s7-7.75 7-13c0-3.87-3.13-7-7-7zm0 9.5c-1.38 0-2.5-1.12-2.5-2.5s1.12-2.5 2.5-2.5 2.5 1.12 2.5 2.5-1.12 2.5-2.5 2.5z"/>
                        </svg>
                      ) : (
                        <button
                          type="button"
                          disabled={disabled}
                          onClick={() => toggleBulk(s.id)}
                          className="w-[14px] h-[14px] rounded-[3px] flex items-center justify-center flex-shrink-0 transition-all"
                          style={{
                            background: isSelected ? "rgba(var(--fg-rgb),0.15)" : "rgba(var(--fg-rgb),0.06)",
                            border: `1.5px solid ${isSelected ? "rgba(var(--fg-rgb),0.3)" : "rgba(var(--fg-rgb),0.12)"}`,
                            opacity: disabled ? 0.3 : 1,
                            cursor: disabled ? "not-allowed" : "pointer",
                          }}
                        >
                          {isSelected && (
                            <svg width="7" height="7" viewBox="0 0 24 24" fill="none" stroke="var(--fg)" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round">
                              <polyline points="20 6 9 17 4 12"/>
                            </svg>
                          )}
                        </button>
                      )}

                      {/* Name — clicking the text area toggles selection for non-anchors */}
                      <span
                        className="text-[11px] font-medium truncate flex-1 transition-colors"
                        style={{ color: isSelected ? "var(--fg)" : "rgba(var(--fg-rgb),0.45)", cursor: isAnchor ? "default" : disabled ? "not-allowed" : "pointer" }}
                        onClick={() => !isAnchor && !disabled && toggleBulk(s.id)}
                      >
                        {s.name}
                        {isAnchor && (
                          <span className="ml-1.5 text-[8px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded" style={{ background: "rgba(var(--fg-rgb),0.08)", color: "rgba(var(--fg-rgb),0.5)" }}>base</span>
                        )}
                      </span>

                      {/* Mismatch warning */}
                      {hasMismatch && (
                        <svg className="flex-shrink-0" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="rgba(234,179,8,0.8)" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/>
                          <line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>
                        </svg>
                      )}

                      {/* Constraints toggle button */}
                      <button
                        type="button"
                        onClick={(e) => toggleConstraints(e, s.id)}
                        title={isOpen ? "Close constraints" : "Add constraints"}
                        className="flex-shrink-0 flex items-center gap-1 px-1.5 h-6 rounded transition-all"
                        style={{
                          background: isOpen || nConstraints > 0 ? "rgba(var(--c-bulk-rgb),0.12)" : "transparent",
                          color: isOpen || nConstraints > 0 ? "rgba(var(--c-bulk-rgb),0.95)" : "rgba(var(--fg-rgb),0.25)",
                          border: `1px solid ${isOpen || nConstraints > 0 ? "rgba(var(--c-bulk-rgb),0.28)" : "transparent"}`,
                        }}
                        onMouseEnter={e => { if (!isOpen && nConstraints === 0) e.currentTarget.style.color = "rgba(var(--fg-rgb),0.6)"; }}
                        onMouseLeave={e => { if (!isOpen && nConstraints === 0) e.currentTarget.style.color = "rgba(var(--fg-rgb),0.25)"; }}
                      >
                        <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                          <line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="1" y1="14" x2="7" y2="14"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="17" y1="16" x2="23" y2="16"/>
                        </svg>
                        {nConstraints > 0 && (
                          <span className="text-[8px] font-bold tabular-nums">{nConstraints}</span>
                        )}
                      </button>
                    </div>

                    {/* Inline constraints panel — smooth accordion */}
                    <div style={{ maxHeight: isOpen ? "260px" : "0", overflow: "hidden", transition: "max-height 0.22s ease" }}>
                      <div className="px-3 pb-3 pt-2" style={{ borderTop: "1px solid rgba(var(--fg-rgb),0.08)", background: "rgba(var(--fg-rgb),0.02)" }}>
                        {isLoadingVars ? (
                          <div className="flex items-center gap-2 py-2 text-[10px]" style={{ color: "rgba(var(--fg-rgb),0.4)" }}>
                            <svg className="animate-spin h-3 w-3 flex-shrink-0" viewBox="0 0 24 24">
                              <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none"/>
                              <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"/>
                            </svg>
                            Loading variables…
                          </div>
                        ) : (
                          <>
                            <div className="flex items-center gap-1 mb-2">
                              <span className="text-[9px] font-bold uppercase tracking-widest flex-1" style={{ color: "rgba(var(--fg-rgb),0.3)" }}>Constraints</span>
                              <span className="w-[72px] text-center text-[8px] font-bold uppercase tracking-wider" style={{ color: "rgba(var(--fg-rgb),0.2)" }}>Min</span>
                              <span className="w-[72px] text-center text-[8px] font-bold uppercase tracking-wider" style={{ color: "rgba(var(--fg-rgb),0.2)" }}>Max</span>
                            </div>
                            <div className="space-y-1.5 max-h-[180px] overflow-y-auto">
                              {boundable.map(p => (
                                <ConstraintInputCompact
                                  key={p.id}
                                  name={p.name}
                                  value={(bulkConstraints[s.id] ?? {})[p.name]}
                                  onChange={(min: number | undefined, max: number | undefined) => setBulkConstraint(s.id, p.name, min, max)}
                                />
                              ))}
                              {boundable.length === 0 && (
                                <p className="text-[10px] py-1" style={{ color: "rgba(var(--fg-rgb),0.3)" }}>Nothing computed to bound.</p>
                              )}
                            </div>
                          </>
                        )}
                      </div>
                    </div>

                  </div>
                );
              })}
            </div>

            {/* Mismatch info panel */}
            {anyMismatch && (
              <div className="mt-3 rounded-xl px-3 py-2.5 flex gap-2.5" style={{ background: "rgba(234,179,8,0.06)", border: "1px solid rgba(234,179,8,0.18)" }}>
                <svg className="flex-shrink-0 mt-[1px]" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="rgba(234,179,8,0.75)" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/>
                  <line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>
                </svg>
                <p className="text-[10px] leading-relaxed" style={{ color: "rgba(var(--fg-rgb),0.7)" }}>
                  One or more selected models have a different variable structure than the base. The simulation will still run, but models with extra or missing variables will produce empty cells in the by-variable CSV. For cleanest results, compare models that share the same variable names.
                </p>
              </div>
            )}
          </div>
        ) : (
          /* ── Single mode: value constraints ── */
          <div className="mb-6">
            <div className="flex items-center gap-1 mb-3">
              <label className="text-[10px] font-bold text-white/40 uppercase tracking-widest">
                Value constraints (Optional)
              </label>
              <div className="relative inline-flex ml-1">
                <button
                  type="button"
                  onClick={() => setShowConstraintsInfo(v => !v)}
                  className="flex h-5 w-5 items-center justify-center rounded-full transition-all"
                  style={{
                    background: showConstraintsInfo ? "rgba(var(--fg-rgb),0.12)" : "rgba(255,255,255,0.05)",
                    border: `1px solid ${showConstraintsInfo ? "rgba(var(--fg-rgb),0.25)" : "rgba(255,255,255,0.10)"}`,
                    color: showConstraintsInfo ? "rgba(var(--fg-rgb),0.8)" : "rgba(255,255,255,0.40)",
                  }}
                >
                  <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>
                </button>
                {showConstraintsInfo && (
                  <div className="absolute top-full left-1/2 -translate-x-1/2 mt-2 w-64 z-50">
                    <div className="mx-auto w-2 h-2 -mb-1 rotate-45" style={{ background: "var(--bg-overlay)", borderTop: "1px solid rgba(var(--fg-rgb),0.1)", borderLeft: "1px solid rgba(var(--fg-rgb),0.1)" }} />
                    <div className="rounded-xl px-3 py-2.5 text-[11px] leading-relaxed text-white/70" style={{ background: "var(--bg-overlay)", border: "1px solid var(--border-default)", boxShadow: "0 8px 32px rgba(0,0,0,0.4)" }}>
                      Computed parameters appear here — a bound holds the value inside a range at every step. Constants are excluded: their value is already what you set. All are pre-filled with min=0 for convenience, and you can adjust or clear them.
                    </div>
                  </div>
                )}
              </div>
            </div>
            <div className="flex items-center gap-2 mb-2">
              <span className="flex-1" />
              <span className="w-[96px] text-center text-[9px] font-bold text-white/25 uppercase tracking-wider">Min</span>
              <span className="w-[96px] text-center text-[9px] font-bold text-white/25 uppercase tracking-wider">Max</span>
            </div>

            <div className="space-y-1.5 max-h-[200px] overflow-y-auto">
              {parameters.filter(p => p.operation !== null).map((p) => (
                <ConstraintInput
                  key={p.id}
                  name={p.name}
                  value={simConstraints[p.name]}
                  onChange={(min, max) =>
                    setSimConstraints({ ...simConstraints, [p.name]: { min, max } })
                  }
                />
              ))}
            </div>
            <div className="flex justify-end mt-3">
              <button
                type="button"
                disabled={savingConstraints || constraintsSaved}
                onClick={async () => {
                  setSavingConstraints(true);
                  try {
                    // A bound belongs to the parameter it bounds, so it is written there. Clearing
                    // both ends removes the bound rather than storing an empty one.
                    await Promise.all(parameters.map(p => {
                      const bound = simConstraints[p.name];
                      const set = bound && (bound.min !== undefined || bound.max !== undefined);
                      return updateParameter({
                        path: { parameter_id: p.id },
                        body: { constraints: set ? { min: bound.min ?? null, max: bound.max ?? null } : null },
                      });
                    }));
                    setConstraintsSaved(true);
                    setTimeout(() => setConstraintsSaved(false), 2200);
                  } finally {
                    setSavingConstraints(false);
                  }
                }}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[10px] font-medium transition-all duration-200 disabled:cursor-default"
                style={constraintsSaved ? {
                  background: "rgba(var(--fg-rgb),0.04)",
                  border: "1px solid rgba(34,197,94,0.25)",
                  color: "light-dark(rgb(21,128,61), rgb(74,222,128))",
                } : {
                  background: "rgba(var(--fg-rgb),0.04)",
                  border: "1px solid rgba(var(--fg-rgb),0.10)",
                  color: "rgba(var(--fg-rgb),0.45)",
                }}
                onMouseEnter={e => {
                  if (constraintsSaved) return;
                  (e.currentTarget as HTMLElement).style.background = "rgba(var(--fg-rgb),0.07)";
                  (e.currentTarget as HTMLElement).style.borderColor = "rgba(var(--fg-rgb),0.18)";
                  (e.currentTarget as HTMLElement).style.color = "rgba(var(--fg-rgb),0.75)";
                }}
                onMouseLeave={e => {
                  if (constraintsSaved) return;
                  (e.currentTarget as HTMLElement).style.background = "rgba(var(--fg-rgb),0.04)";
                  (e.currentTarget as HTMLElement).style.borderColor = "rgba(var(--fg-rgb),0.10)";
                  (e.currentTarget as HTMLElement).style.color = "rgba(var(--fg-rgb),0.45)";
                }}
              >
                {savingConstraints ? (
                  <>
                    <svg className="animate-spin h-3 w-3 flex-shrink-0" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none"/><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"/></svg>
                    Saving…
                  </>
                ) : constraintsSaved ? (
                  <>
                    <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" className="flex-shrink-0"><polyline points="20 6 9 17 4 12"/></svg>
                    Saved
                  </>
                ) : (
                  <>
                    <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" className="flex-shrink-0"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/></svg>
                    Save constraints
                  </>
                )}
              </button>
            </div>
          </div>
        )}

        {/* ── Footer ── */}
        <div className="mt-auto border-t border-white/5">

          {/* Compare toggle — only shown when other states exist */}
          {otherStates.length > 0 && (
            <button
              type="button"
              onClick={() => setIsBulkMode(v => !v)}
              className="w-full flex items-center justify-between py-3 border-b transition-all"
              style={{ borderColor: "rgba(var(--fg-rgb),0.05)" }}
            >
              <span className="flex items-center gap-2 text-[11px] font-medium" style={{ color: isBulkMode ? "rgba(var(--c-bulk-rgb),0.95)" : `rgba(var(--compare-toggle-fg-rgb),0.6)` }}>
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <polygon points="12 2 2 7 12 12 22 7 12 2"/>
                  <polyline points="2 17 12 22 22 17"/>
                  <polyline points="2 12 12 17 22 12"/>
                </svg>
                Compare models
              </span>
              {/* Pill toggle */}
              <div
                className="w-8 h-[18px] rounded-full relative flex-shrink-0 transition-all duration-200"
                style={{ background: isBulkMode ? "rgba(var(--c-bulk-rgb),0.6)" : `rgba(var(--compare-toggle-fg-rgb),0.18)` }}
              >
                <div
                  className="absolute top-[3px] h-3 w-3 rounded-full transition-all duration-200"
                  style={{ background: `rgba(var(--compare-toggle-fg-rgb),0.9)`, left: isBulkMode ? "calc(100% - 15px)" : "3px" }}
                />
              </div>
            </button>
          )}

        <div className="pt-4 flex items-center justify-between">
          <div>
            {!isBulkMode && hasExternalSources && onSyncSources && (
              <div className="relative inline-flex items-center gap-1">
                <button
                  type="button"
                  onClick={async () => {
                    setSyncBusy(true);
                    try { await onSyncSources(); } finally { setSyncBusy(false); }
                  }}
                  disabled={syncBusy || busy}
                  className="flex items-center gap-1.5 px-2.5 h-8 rounded-lg text-[11px] font-medium transition-all disabled:opacity-40"
                  style={{ color: "rgba(var(--c-teal-rgb),0.75)", border: "1px solid rgba(var(--c-teal-rgb),0.2)", background: "rgba(var(--c-teal-rgb),0.04)" }}
                >
                  {syncBusy ? (
                    <svg className="animate-spin h-3 w-3" viewBox="0 0 24 24">
                      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none" />
                      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                    </svg>
                  ) : (
                    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/>
                      <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>
                    </svg>
                  )}
                  <span className="hidden sm:inline">Sync data sources</span>
                </button>
                <div className="relative inline-flex">
                  <button
                    type="button"
                    onClick={() => setShowSyncInfo(v => !v)}
                    className="flex h-5 w-5 items-center justify-center rounded-full transition-all"
                    style={{
                      background: showSyncInfo ? "rgba(var(--fg-rgb),0.12)" : "rgba(var(--fg-rgb),0.05)",
                      border: `1px solid ${showSyncInfo ? "rgba(var(--fg-rgb),0.25)" : "rgba(var(--fg-rgb),0.10)"}`,
                      color: showSyncInfo ? "rgba(var(--fg-rgb),0.8)" : "rgba(var(--fg-rgb),0.40)",
                    }}
                  >
                    <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>
                  </button>
                  {showSyncInfo && (
                    <div className="absolute bottom-full left-0 mb-2 w-52 z-50">
                      <div className="rounded-xl px-3 py-2.5 text-[11px] leading-relaxed" style={{ background: "var(--bg-overlay)", border: "1px solid var(--border-default)", color: "rgba(var(--fg-rgb),0.65)", boxShadow: "0 8px 32px rgba(0,0,0,0.4)" }}>
                        Fetch the latest value from each connected external data source and update parameter values before simulating.
                      </div>
                      <div className="ml-3 w-2 h-2 -mt-1 rotate-45" style={{ background: "var(--bg-overlay)", borderRight: "1px solid var(--border-default)", borderBottom: "1px solid var(--border-default)" }} />
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>

          {isBulkMode ? (
            <GoldBtn
              type="button"
              disabled={!canRunBulk || bulkBusy}
              onClick={handleBulkRun}
            >
              {bulkBusy ? (
                <span className="flex items-center gap-2">
                  <svg className="animate-spin h-4 w-4" viewBox="0 0 24 24">
                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none"/>
                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"/>
                  </svg>
                  Running {allBulkIds.length} models…
                </span>
              ) : (
                <span className="flex items-center gap-2">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <polygon points="12 2 2 7 12 12 22 7 12 2"/>
                    <polyline points="2 17 12 22 22 17"/>
                    <polyline points="2 12 12 17 22 12"/>
                  </svg>
                  <span className="hidden sm:inline">Run {allBulkIds.length} models in parallel</span>
                  <span className="sm:hidden">Run bulk sim.</span>
                </span>
              )}
            </GoldBtn>
          ) : (
            <GoldBtn type="submit" disabled={simBusy}>
              <svg className="sm:hidden w-4 h-4" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" viewBox="0 0 24 24">
                <polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/>
              </svg>
              <span className="hidden sm:inline">Simulate</span>
            </GoldBtn>
          )}
        </div>
        </div>{/* end footer outer */}
      </form>

      <NoticeToast
        message={bulkBusy ? `Running ${allBulkIds.length} models in parallel…` : simBusy ? "Running your system forward in time…" : null}
        onClose={() => {}}
        tone="loading"
      />

      {/* Model graph floating panel */}
      {showStructure && typeof document !== "undefined" && createPortal(
        <div
          className="flex flex-col overflow-hidden dv-scale-in"
          style={{
            position: "fixed",
            left: (() => { const w = Math.min(720, window.innerWidth - 16); return graphPos?.x ?? Math.max(8, (window.innerWidth - w) / 2); })(),
            top: graphPos?.y ?? 60,
            zIndex: 200,
            width: Math.min(720, window.innerWidth - 16),
            height: graphMinimized ? 44 : "70vh",
            maxHeight: "calc(100vh - 52px)",
            borderRadius: 16,
            background: "var(--bg-raised)",
            border: "1px solid rgba(var(--fg-rgb),0.09)",
            boxShadow: "0 24px 80px rgba(0,0,0,0.28)",
            transition: graphInteracting ? "none" : "height 0.2s cubic-bezier(0.16,1,0.3,1)",
          }}
        >
          {/* drag handle header */}
          <div
            onMouseDown={onGraphDragStart}
            className="flex items-center justify-between px-4 flex-shrink-0"
            style={{ height: 44, borderBottom: graphMinimized ? "none" : "1px solid rgba(var(--fg-rgb),0.07)", cursor: "grab", userSelect: "none" }}
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ color: "rgba(var(--fg-rgb),0.35)", flexShrink: 0 }}>
                <circle cx="12" cy="12" r="3"/><path d="M12 1v4M12 19v4M4.22 4.22l2.83 2.83M16.95 16.95l2.83 2.83M1 12h4M19 12h4M4.22 19.78l2.83-2.83M16.95 7.05l2.83-2.83"/>
              </svg>
              <span className="text-[12px] font-bold tracking-tight truncate" style={{ color: "var(--fg)" }}>Model graph</span>
              {Object.keys(structureOverrides).length > 0 && (
                <button
                  type="button"
                  onClick={() => setStructureOverrides({})}
                  className="text-[9px] font-medium px-2 py-0.5 rounded transition-colors flex-shrink-0"
                  style={{ color: "rgba(234,179,8,0.7)", border: "1px solid rgba(234,179,8,0.2)", background: "rgba(234,179,8,0.05)" }}
                >
                  Reset {Object.keys(structureOverrides).length} override{Object.keys(structureOverrides).length !== 1 ? "s" : ""}
                </button>
              )}
            </div>
            <div className="flex items-center gap-1 flex-shrink-0">
              <button type="button" onClick={() => setGraphMinimized(v => !v)} className="w-6 h-6 flex items-center justify-center rounded opacity-40 hover:opacity-90 transition-opacity" style={{ color: "var(--fg)" }}>
                <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  {graphMinimized ? <polyline points="18 15 12 9 6 15"/> : <polyline points="6 9 12 15 18 9"/>}
                </svg>
              </button>
              <button type="button" onClick={() => { setShowStructure(false); setGraphMinimized(false); setGraphPos(null); }} className="w-6 h-6 flex items-center justify-center rounded text-[16px] leading-none opacity-40 hover:opacity-90 transition-opacity" style={{ color: "var(--fg)" }}>×</button>
            </div>
          </div>
          {!graphMinimized && (
            <>
              <p className="text-[9.5px] px-5 py-2 leading-relaxed flex-shrink-0" style={{ color: "rgba(var(--fg-rgb),0.35)", borderBottom: "1px solid rgba(var(--fg-rgb),0.04)" }}>
                Click any parameter node to temporarily override its value for this simulation run only.
              </p>
              <div className="flex-1 overflow-y-auto p-4">
                <ModelStructureGraph
                  parameters={parameters}
                  overrides={structureOverrides}
                  onOverride={(id, value) => {
                    if (value === null) {
                      setStructureOverrides(prev => { const next = { ...prev }; delete next[id]; return next; });
                    } else {
                      setStructureOverrides(prev => ({ ...prev, [id]: value }));
                    }
                  }}
                />
              </div>
            </>
          )}
        </div>,
        document.body
      )}

    </Card>
  );
}
