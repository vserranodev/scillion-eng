"use client";

import { useEffect, useState, useCallback, useRef } from "react";
import { createPortal } from "react-dom";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import {
  getState,
  getParameters,
  deleteParameter,
  type StateRead,
  type ParameterRead,
} from "@/lib/api";
import { getAccessToken, clearAccessToken, logoutSession, compactNumber, useUnitSymbols, unitSymbol } from "@/lib/utils";
import {
  Shell,
  Card,
  CardHeader,
  EditBtn,
  DelBtn,
  ConfirmModal,
  EditVariableModal,
  EditStateModal,
  AIChatWidget,
  ExpandableText,
  InfoButton,
  FileSourcesModal,
} from "@/lib/components";
import { ModelStructureGraph } from "@/lib/components/model-structure-graph";

export default function StateDetailPage() {
  const params = useParams();
  const router = useRouter();
  const searchParams = useSearchParams();
  const fromOperations = searchParams.get("from") === "operations";
  const stateId = Number(params.stateId);

  const [state, setState] = useState<StateRead | null>(null);
  const [parameters, setParameters] = useState<ParameterRead[]>([]);
  const unitSymbols = useUnitSymbols();
  const [error, setError] = useState<string | null>(null);

  const [editingParameter, setEditingParameter] = useState<ParameterRead | null>(null);
  const [editingState, setEditingState] = useState(false);
  const [creating, setCreating] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [fileSourcesOpen, setFileSourcesOpen] = useState(false);
  const [agentTrigger, setAgentTrigger] = useState(0);
  const [agentMessage, setAgentMessage] = useState("");
  const [agentAttachFileIds, setAgentAttachFileIds] = useState<number[]>([]);
  const [search, setSearch] = useState("");

  /* ── model graph ── */
  const [showModelGraph, setShowModelGraph] = useState(false);
  const [graphMinimized, setGraphMinimized] = useState(false);
  const [graphPos, setGraphPos] = useState<{ x: number; y: number } | null>(null);
  const [graphInteracting, setGraphInteracting] = useState(false);
  const graphDragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);

  const [agentSessionId, setAgentSessionId] = useState<string>("");

  const handleAuthError = useCallback(async () => {
    clearAccessToken();
    try { if (typeof logoutSession === "function") await logoutSession(); } catch {}
    router.replace("/");
  }, [router]);

  const load = useCallback(async () => {
    if (!getAccessToken()) { await handleAuthError(); return; }
    const [sRes, pRes] = await Promise.all([
      getState({ path: { state_id: stateId } }),
      getParameters({ query: { state_id: stateId } }),
    ]);
    if ([sRes, pRes].some(r => r.response?.status === 401 || r.response?.status === 403)) {
      await handleAuthError(); return;
    }
    if (sRes.error) { setError("State not found"); return; }
    setState(sRes.data ?? null);
    setParameters(pRes.data ?? []);
  }, [stateId, handleAuthError]);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    const key = `agentSession-${stateId}`;
    const stored = localStorage.getItem(key);
    const id = stored || `state-${stateId}-${Date.now()}`;
    if (!stored) localStorage.setItem(key, id);
    setAgentSessionId(id);
    localStorage.setItem("lastAgentStateId", String(stateId));
    localStorage.setItem("lastAgentSessionId", id);
  }, [stateId]);

  if (error && !state) {
    return (
      <Shell>
        <div className="flex flex-col items-center justify-center py-32 text-center">
          <p className="text-[14px] mb-3" style={{ color: "var(--error)" }}>{error}</p>
          <Link href="/dashboard" className="text-[13px] font-medium text-white">← Back to dashboard</Link>
        </div>
      </Shell>
    );
  }
  if (!state) return <Shell><div className="py-20 text-center opacity-50 text-white">Initializing engine...</div></Shell>;

  const onGraphDragStart = (e: React.MouseEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest("button")) return;
    e.preventDefault();
    const W = 720, NAVBAR_H = 52;
    const vW = Math.min(W, window.innerWidth - 16);
    const resolved = graphPos ?? { x: Math.max(8, (window.innerWidth - vW) / 2), y: NAVBAR_H + 16 };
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

  // Simple text filter over name + description — a model can carry hundreds of params.
  const query = search.trim().toLowerCase();
  const matchesSearch = (p: ParameterRead) =>
    !query || p.name.toLowerCase().includes(query) || (p.description ?? "").toLowerCase().includes(query);
  const visibleParameters = parameters.filter(matchesSearch);

  return (
    <Shell crumbs={
      fromOperations
        ? [{ label: "Master Panel", href: "/os" }, { label: "Models", href: "/dashboard" }, { label: "Operations", href: "/dashboard/operations" }, { label: state.name }]
        : [{ label: "Master Panel", href: "/os" }, { label: "Models", href: "/dashboard" }, { label: state.name }]
    }>
      <div className="mx-auto max-w-7xl px-4 sm:px-8 pt-8 sm:pt-12 pb-20 sm:pb-32">

        {/* Header */}
        <header className="mb-5 flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-white/5 pb-5">
          <div className="space-y-1">
            <div className="flex items-center gap-2.5">
              <h1 className="text-2xl sm:text-4xl font-bold tracking-tight" style={{ color: "var(--fg)" }}>{state.name}</h1>
              <InfoButton align="left" text="A model is built from parameters. Each holds a value and, optionally, a formula for that value at each step. A formula that names its own parameter reads its previous value, so the quantity builds on what it already holds — those are marked with ↻." />
            </div>
            <ExpandableText
              text={state.description || "No system definition provided."}
              limit={280}
              className="text-sm max-w-2xl"
              style={{ color: "rgba(var(--fg-rgb),0.55)" }}
            />
          </div>

          <div className="flex flex-col gap-3 sm:items-end sm:self-stretch sm:justify-between">
            <button
              type="button"
              title="Edit model"
              onClick={() => setEditingState(true)}
              className="self-end inline-flex items-center gap-1.5 px-3 py-2 rounded-xl transition-all text-[12px] font-medium"
              style={{ background: "rgba(var(--fg-rgb),0.05)", border: "1px solid rgba(var(--fg-rgb),0.1)", color: "rgba(var(--fg-rgb),0.6)" }}
              onMouseEnter={(e) => { e.currentTarget.style.background = "rgba(var(--fg-rgb),0.09)"; e.currentTarget.style.color = "rgba(var(--fg-rgb),0.85)"; }}
              onMouseLeave={(e) => { e.currentTarget.style.background = "rgba(var(--fg-rgb),0.05)"; e.currentTarget.style.color = "rgba(var(--fg-rgb),0.6)"; }}
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>
              </svg>
            </button>
            <div className="flex items-center gap-2">
            <button
              type="button"
              title="Model graph"
              onClick={() => setShowModelGraph(true)}
              className="inline-flex items-center justify-center p-2.5 rounded-xl transition-all"
              style={{ background: "rgba(var(--fg-rgb),0.05)", border: "1px solid rgba(var(--fg-rgb),0.1)", color: "rgba(var(--fg-rgb),0.6)" }}
              onMouseEnter={(e) => { e.currentTarget.style.background = "rgba(var(--fg-rgb),0.09)"; e.currentTarget.style.color = "rgba(var(--fg-rgb),0.85)"; }}
              onMouseLeave={(e) => { e.currentTarget.style.background = "rgba(var(--fg-rgb),0.05)"; e.currentTarget.style.color = "rgba(var(--fg-rgb),0.6)"; }}
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/>
                <line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/>
              </svg>
            </button>
            <Link
              href={`/dashboard/${stateId}/playground`}
              title="Playground"
              className="inline-flex items-center justify-center p-2.5 rounded-xl transition-all"
              style={{ background: "rgba(var(--c-teal-rgb),0.10)", border: "1px solid rgba(var(--c-teal-rgb),0.45)", color: "rgba(var(--c-teal-rgb),0.95)" }}
              onMouseEnter={(e) => { e.currentTarget.style.background = "rgba(var(--c-teal-rgb),0.18)"; e.currentTarget.style.borderColor = "rgba(var(--c-teal-rgb),0.65)"; }}
              onMouseLeave={(e) => { e.currentTarget.style.background = "rgba(var(--c-teal-rgb),0.10)"; e.currentTarget.style.borderColor = "rgba(var(--c-teal-rgb),0.45)"; }}
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 2L2 7l10 5 10-5-10-5z" /><path d="M2 17l10 5 10-5" /><path d="M2 12l10 5 10-5" />
              </svg>
            </Link>
            <Link
              href={`/dashboard/${stateId}/calibration`}
              title="Calibration"
              className="inline-flex items-center justify-center p-2.5 rounded-xl transition-all"
              style={{ background: "rgba(var(--c-amber-rgb),0.10)", border: "1px solid rgba(var(--c-amber-rgb),0.40)", color: "rgba(var(--c-amber-rgb),0.95)" }}
              onMouseEnter={(e) => { e.currentTarget.style.background = "rgba(var(--c-amber-rgb),0.18)"; e.currentTarget.style.borderColor = "rgba(var(--c-amber-rgb),0.65)"; }}
              onMouseLeave={(e) => { e.currentTarget.style.background = "rgba(var(--c-amber-rgb),0.10)"; e.currentTarget.style.borderColor = "rgba(var(--c-amber-rgb),0.40)"; }}
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/>
                <line x1="12" y1="2" x2="12" y2="6"/><line x1="12" y1="18" x2="12" y2="22"/>
                <line x1="2" y1="12" x2="6" y2="12"/><line x1="18" y1="12" x2="22" y2="12"/>
              </svg>
            </Link>
            <button
              type="button"
              title="File sources"
              onClick={() => setFileSourcesOpen(true)}
              className="inline-flex items-center justify-center p-2.5 rounded-xl transition-all"
              style={{ background: "rgba(var(--fg-rgb),0.05)", border: "1px solid rgba(var(--fg-rgb),0.1)", color: "rgba(var(--fg-rgb),0.6)" }}
              onMouseEnter={(e) => { e.currentTarget.style.background = "rgba(var(--fg-rgb),0.09)"; e.currentTarget.style.color = "rgba(var(--fg-rgb),0.85)"; }}
              onMouseLeave={(e) => { e.currentTarget.style.background = "rgba(var(--fg-rgb),0.05)"; e.currentTarget.style.color = "rgba(var(--fg-rgb),0.6)"; }}
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />
              </svg>
            </button>
            </div>
          </div>
        </header>

        {/* Model graph floating panel */}
        {showModelGraph && typeof document !== "undefined" && createPortal(
          <div
            className="flex flex-col overflow-hidden dv-scale-in"
            style={{
              position: "fixed",
              left: (() => { const w = Math.min(720, window.innerWidth - 16); return graphPos?.x ?? Math.max(8, (window.innerWidth - w) / 2); })(),
              top: graphPos?.y ?? 68,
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
            <div
              onMouseDown={onGraphDragStart}
              className="flex items-center justify-between px-4 flex-shrink-0"
              style={{ height: 44, borderBottom: graphMinimized ? "none" : "1px solid rgba(var(--fg-rgb),0.07)", cursor: "grab", userSelect: "none" }}
            >
              <span className="text-[12px] font-semibold" style={{ color: "rgba(var(--fg-rgb),0.75)" }}>Model graph</span>
              <div className="flex items-center gap-1">
                <button type="button" onClick={() => setGraphMinimized(v => !v)}
                  className="h-6 w-6 flex items-center justify-center rounded transition-colors"
                  style={{ color: "rgba(var(--fg-rgb),0.3)" }}
                  onMouseEnter={e => (e.currentTarget.style.color = "rgba(var(--fg-rgb),0.7)")}
                  onMouseLeave={e => (e.currentTarget.style.color = "rgba(var(--fg-rgb),0.3)")}>
                  <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" style={{ transform: graphMinimized ? "rotate(180deg)" : undefined }}>
                    <polyline points="6 9 12 15 18 9"/>
                  </svg>
                </button>
                <button type="button" onClick={() => setShowModelGraph(false)}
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
            {!graphMinimized && (
              <div className="flex-1 overflow-auto px-2 py-2">
                <ModelStructureGraph parameters={parameters.filter(matchesSearch)} overrides={{}} onOverride={() => {}} readOnly />
              </div>
            )}
          </div>,
          document.body
        )}

        {error && (
          <div className="mb-8 flex items-center justify-between rounded-xl px-4 py-3" style={{ background: "rgba(var(--c-neg-rgb),0.08)", border: "1px solid rgba(var(--c-neg-rgb),0.15)" }}>
            <p className="text-[13px]" style={{ color: "var(--error)" }}>{error}</p>
            <button onClick={() => setError(null)} className="text-[12px] font-medium underline" style={{ color: "var(--error)", opacity: 0.8 }}>dismiss</button>
          </div>
        )}

        {/* Parameter filter — a lupa that expands inline into a search field */}
        <div className="mb-2 flex items-center justify-end">
          {searchOpen ? (
            <div className="flex items-center gap-2 rounded-lg px-2.5 py-1.5 dv-slide-right" style={{ border: "1px solid rgba(var(--fg-rgb),0.12)", background: "rgba(var(--fg-rgb),0.03)" }}>
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ color: "var(--fg)", opacity: 0.5, flexShrink: 0 }}>
                <circle cx="11" cy="11" r="7" /><line x1="21" y1="21" x2="16.65" y2="16.65" />
              </svg>
              <input
                autoFocus
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Escape") { setSearch(""); setSearchOpen(false); } }}
                placeholder="Filter parameters…"
                className="bg-transparent outline-none text-[12px] w-44 sm:w-56"
                style={{ color: "var(--fg)" }}
              />
              <span className="text-[10px] tabular-nums" style={{ color: "var(--fg)", opacity: 0.4 }}>{visibleParameters.length}</span>
              <button
                type="button"
                onClick={() => { setSearch(""); setSearchOpen(false); }}
                aria-label="Close filter"
                className="text-[12px] leading-none"
                style={{ color: "var(--fg)", opacity: 0.5, flexShrink: 0 }}
              >
                ✕
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setSearchOpen(true)}
              aria-label="Filter parameters"
              title="Filter parameters"
              className="grid place-items-center rounded-lg transition-colors hover:bg-white/[0.05]"
              style={{ width: 32, height: 32, border: "1px solid rgba(var(--fg-rgb),0.1)", color: "var(--fg)" }}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ opacity: 0.6 }}>
                <circle cx="11" cy="11" r="7" /><line x1="21" y1="21" x2="16.65" y2="16.65" />
              </svg>
            </button>
          )}
        </div>

        <section>
          <div className="cursor-pointer" data-onboarding="ob-parameters-card" onClick={() => router.push(`/dashboard/${stateId}/parameters`)}>
            <Card className="group relative flex flex-col border-white/[0.06] bg-white/[0.015] h-[380px] hover:border-amber-500/25 transition-all duration-300 overflow-hidden">
              <div className="absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-amber-500/60 to-transparent opacity-0 group-hover:opacity-100 transition-opacity duration-300" />
              <CardHeader label="Parameters" icon={
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/>
                </svg>
              } count={visibleParameters.length} tooltip="Everything the model is made of. A parameter holds a value, and a formula gives that value at each step. One whose formula names itself builds on what it already holds." />
              <div className="flex-1 overflow-y-auto pr-1 space-y-1.5 custom-scrollbar">
                {visibleParameters.length === 0 && (
                  <div className="flex flex-col items-center justify-center h-full gap-1.5 py-8">
                    <p className="text-[11px] font-medium" style={{ color: "rgba(var(--c-amber-rgb),0.45)" }}>No parameters yet</p>
                    <p className="text-[10px] text-center max-w-[180px] leading-relaxed" style={{ color: "rgba(var(--fg-rgb),0.28)" }}>Name what matters and give it a value; formulas come next.</p>
                  </div>
                )}
                {visibleParameters.map(p => {
                  const pValue = Array.isArray(p.value) ? Number(p.value[0] ?? 0) : Number(p.value ?? 0);
                  return (
                    <div
                      key={p.id}
                      className="group/row relative px-2.5 py-2 rounded-xl border border-transparent hover:border-amber-500/[0.12] hover:bg-amber-500/[0.05] transition-all duration-150"
                      onClick={(e) => { e.stopPropagation(); router.push(`/dashboard/${stateId}/parameters/${p.id}`); }}
                    >
                      <div className="absolute left-0 top-2.5 bottom-2.5 w-[2px] rounded-full bg-amber-500/0 group-hover/row:bg-amber-500/50 transition-all duration-150" />
                      <div className="flex items-center gap-2">
                        <div className="flex items-center gap-1.5 flex-1 min-w-0">
                          {p.data_source && (
                            <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" className="shrink-0" style={{ color: "rgba(var(--c-teal-rgb),1)" }}>
                              <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/>
                              <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>
                            </svg>
                          )}
                          {/* Self-reference is a mark on the row, not a category it belongs to. */}
                          {p.stateful && (
                            <span className="shrink-0 text-[10px] leading-none font-mono" style={{ color: "rgba(var(--c-amber-rgb),0.9)" }} title="Its formula names itself, so each step builds on the one before">↻</span>
                          )}
                          <span className="text-[13px] font-medium truncate leading-none" style={{ color: "rgba(var(--fg-rgb),0.85)" }}>{p.name}</span>{unitSymbol(p.unit, unitSymbols) && <span className="text-[10px] font-normal shrink-0" style={{ color: "rgba(var(--fg-rgb),0.3)" }}>({unitSymbol(p.unit, unitSymbols)})</span>}
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {!p.operation && (
                            <span className="font-mono text-[11px] tabular-nums" style={{ color: "rgba(var(--c-amber-rgb),0.9)" }}>{compactNumber(pValue)}</span>
                          )}
                          <div className="flex gap-0.5 opacity-0 group-hover/row:opacity-100 transition-opacity" onClick={(e) => e.stopPropagation()}>
                            <EditBtn onClick={() => setEditingParameter(p)} />
                            <DelBtn onClick={() => setConfirmDeleteId(p.id)} />
                          </div>
                        </div>
                      </div>
                      {p.operation && <code className="formula-code text-[9.5px] truncate block mt-1 max-w-full">{p.operation}</code>}
                    </div>
                  );
                })}
              </div>
            </Card>
          </div>
        </section>

        <button
          onClick={() => setCreating(true)}
          className="mt-4 w-full py-3.5 rounded-2xl border border-dashed border-white/[0.10] transition-all flex items-center justify-center gap-2 text-white/40"
          onMouseEnter={e => { (e.currentTarget as HTMLButtonElement).style.borderColor = "rgba(var(--fg-rgb),0.25)"; (e.currentTarget as HTMLButtonElement).style.color = "rgba(var(--fg-rgb),0.7)"; }}
          onMouseLeave={e => { (e.currentTarget as HTMLButtonElement).style.borderColor = ""; (e.currentTarget as HTMLButtonElement).style.color = ""; }}
        >
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
          <span className="text-[9px] font-bold uppercase tracking-widest">Add Parameter</span>
        </button>
      </div>

      {creating && (
        <EditVariableModal
          mode="create"
          stateId={stateId}
          parameters={parameters}
          onClose={() => setCreating(false)}
          onSaved={() => { setCreating(false); load(); }}
        />
      )}
      {editingParameter && (
        <EditVariableModal
          mode="edit"
          variable={editingParameter}
          parameters={parameters}
          onClose={() => setEditingParameter(null)}
          onSaved={() => { setEditingParameter(null); load(); }}
        />
      )}
      {editingState && state && (
        <EditStateModal
          mode="edit"
          state={state}
          onClose={() => setEditingState(false)}
          onSaved={() => { setEditingState(false); void load(); }}
        />
      )}
      {fileSourcesOpen && (
        <FileSourcesModal
          stateId={stateId}
          onClose={() => setFileSourcesOpen(false)}
          onChanged={() => void load()}
          onBuild={(file) => {
            setAgentAttachFileIds([file.id]);
            setAgentMessage(
              `Build this model from the attached file source "${file.filename}". Read it, map any cell ` +
              `formulas to operations, and where a column has only values infer the operation from the data ` +
              `itself. Create the parameters, then summarise what you built.`
            );
            setAgentTrigger((n) => n + 1);
          }}
        />
      )}
      <ConfirmModal
        open={confirmDeleteId !== null}
        title="Delete this parameter?"
        description="Formulas referencing this parameter will need to be updated."
        confirmLabel="Delete"
        onConfirm={() => {
          if (confirmDeleteId !== null) {
            deleteParameter({ path: { parameter_id: confirmDeleteId } }).then(load);
            setConfirmDeleteId(null);
          }
        }}
        onCancel={() => setConfirmDeleteId(null)}
      />

      <AIChatWidget
        stateId={stateId}
        sessionId={agentSessionId}
        onDataChanged={load}
        openTrigger={agentTrigger}
        openMessage={agentMessage}
        openAttachFileIds={agentAttachFileIds}
      />
    </Shell>
  );
}
