"use client";

import { useEffect, useState, useCallback } from "react";
import { useParams, useRouter } from "next/navigation";
import {
  getState, getParameters, deleteParameter,
  type StateRead, type ParameterRead,
} from "@/lib/api";
import { getAccessToken, clearAccessToken, logoutSession, compactNumber, tokenizeOperation, useUnitSymbols, unitSymbol } from "@/lib/utils";
import { Shell, EditVariableModal, ConfirmModal, InfoButton, AIChatWidget } from "@/lib/components";

export default function ParametersPage() {
  const params = useParams();
  const router = useRouter();
  const stateId = Number(params.stateId);

  const [state, setState] = useState<StateRead | null>(null);
  const [parameters, setParameters] = useState<ParameterRead[]>([]);
  const [editingParameter, setEditingParameter] = useState<ParameterRead | null>(null);
  const [creating, setCreating] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [query, setQuery] = useState("");
  const unitSymbols = useUnitSymbols();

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
    setState(sRes.data ?? null);
    setParameters(pRes.data ?? []);
  }, [stateId, handleAuthError]);

  useEffect(() => { void load(); }, [load]);

  if (!state) return (
    <Shell>
      <div className="h-full overflow-y-auto">
        <div className="mx-auto max-w-4xl px-4 sm:px-8 pt-8 pb-24 animate-pulse">
          <div className="flex items-end justify-between mb-8">
            <div className="space-y-2">
              <div className="h-2 w-10 rounded bg-white/[0.07]" />
              <div className="h-7 w-36 rounded-lg bg-white/[0.10]" />
              <div className="h-2 w-52 rounded bg-white/[0.05]" />
            </div>
          </div>
          <div className="rounded-2xl border border-white/[0.06]">
            {[...Array(5)].map((_, i) => (
              <div key={i} className={`grid grid-cols-[1fr_72px_1fr_56px_44px] gap-4 px-4 py-3.5 items-center ${i < 4 ? "border-b border-white/[0.04]" : ""}`}>
                <div className="h-3 rounded bg-white/[0.08]" />
                <div className="h-4 w-16 rounded-md bg-white/[0.06]" />
                <div className="h-3 rounded bg-white/[0.06]" />
                <div className="h-3 rounded bg-white/[0.05]" />
                <div className="h-3 w-8 rounded bg-white/[0.04]" />
              </div>
            ))}
          </div>
        </div>
      </div>
    </Shell>
  );

  const visible = query.trim()
    ? parameters.filter(p => p.name.toLowerCase().includes(query.toLowerCase()))
    : parameters;

  const scalarValue = (p: ParameterRead) => Array.isArray(p.value) ? Number(p.value[0] ?? 0) : Number(p.value ?? 0);
  const scalarDeviation = (p: ParameterRead) => typeof p.deviation === "number" ? p.deviation : 0;

  return (
    <Shell crumbs={[{ label: "Master Panel", href: "/os" }, { label: "Models", href: "/dashboard" }, { label: state.name, href: `/dashboard/${stateId}` }, { label: "Parameters" }]}>
      <div className="h-full overflow-y-auto">
        <div className="mx-auto max-w-4xl px-4 sm:px-8 pt-8 pb-24">

          <div className="flex items-end justify-between mb-8">
            <div>
              <span className="text-[10px] font-bold uppercase tracking-widest block mb-1.5" style={{ color: "rgba(var(--c-blue-rgb),0.7)" }}>Model</span>
              <div className="flex items-center gap-2">
                <h1 className="text-3xl font-bold text-white tracking-tight">Parameters</h1>
                <InfoButton text="A parameter has a value and, optionally, a formula for its value at each step. Without one it holds a fixed number. With one it is computed each step from the parameters it names — and if it names itself, each step builds on the one before." />
              </div>
            </div>
            <div className="text-right">
              <span className="text-2xl font-bold font-mono tabular-nums text-white/70">{parameters.length}</span>
              <p className="text-[8px] font-bold uppercase tracking-widest text-white/40 mt-0.5">Parameters</p>
            </div>
          </div>

          <div className="flex justify-end mb-3">
            <input type="text" value={query} onChange={e => setQuery(e.target.value)} placeholder="Filter…"
              className="w-36 text-[11px] bg-transparent border-b border-white/20 text-white/80 placeholder:text-white/25 focus:outline-none focus:border-white/40 transition-colors pb-0.5" />
          </div>

          <div className="grid grid-cols-[1fr_1fr_44px] sm:grid-cols-[1fr_1fr_72px_56px] gap-4 px-4 mb-2">
            <span className="text-[9px] font-bold uppercase tracking-widest text-white/40">Name</span>
            <span className="text-[9px] font-bold uppercase tracking-widest text-white/40">Value / Operation</span>
            <span className="hidden sm:block text-[9px] font-bold uppercase tracking-widest text-white/40">Deviation</span>
            <span />
          </div>

          <div className="rounded-2xl border border-white/[0.06]">
            {visible.length === 0 && (
              <div className="flex flex-col items-center gap-2 py-14 px-8 text-center">
                {query.trim() ? (
                  <p className="text-[12px]" style={{ color: "rgba(var(--fg-rgb),0.35)" }}>No parameters match "<span className="font-medium">{query}</span>"</p>
                ) : (
                  <>
                    <p className="text-[13px] font-medium" style={{ color: "rgba(var(--c-amber-rgb),0.55)" }}>No parameters yet</p>
                    <p className="text-[11px] leading-relaxed max-w-[240px]" style={{ color: "rgba(var(--fg-rgb),0.35)" }}>Name what matters, give it a value, and add formulas to describe how it moves.</p>
                  </>
                )}
              </div>
            )}
            {visible.map((parameter, index) => {
              const isComputed = !!parameter.operation;
              const referencedNames = isComputed
                ? parameters.filter(p => p.id !== parameter.id && new RegExp(`(?<![a-zA-Z0-9_])${p.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![a-zA-Z0-9_])`).test(parameter.operation!))
                : [];
              const isFirst = index === 0;
              const isLast = index === visible.length - 1;

              return (
                <div
                  key={parameter.id}
                  className={`group grid grid-cols-[1fr_1fr_44px] sm:grid-cols-[1fr_1fr_72px_56px] gap-4 items-center px-4 py-3 cursor-pointer hover:bg-white/[0.02] transition-colors
                    ${!isLast ? "border-b border-white/[0.04]" : ""}
                    ${isFirst ? "rounded-t-2xl" : ""}
                    ${isLast ? "rounded-b-2xl" : ""}`}
                  onClick={() => router.push(`/dashboard/${stateId}/parameters/${parameter.id}`)}
                >
                  <div className="min-w-0">
                    <p className="text-[13px] font-medium text-white/80 group-hover:text-white transition-colors flex items-center gap-1.5">
                      {parameter.data_source && !isComputed && (
                        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" className="shrink-0" style={{ color: "rgba(var(--c-teal-rgb),1)" }}>
                          <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/>
                          <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>
                        </svg>
                      )}
                      {/* Self-reference is a mark on the row, not a column it gets sorted into. */}
                      {parameter.stateful && (
                        <span className="shrink-0 text-[11px] leading-none font-mono" style={{ color: "rgba(var(--c-amber-rgb),0.9)" }} title="Its formula names itself, so each step builds on the one before">↻</span>
                      )}
                      <span className="truncate">{parameter.name}</span>
                      {unitSymbol(parameter.unit, unitSymbols) && (
                        <span className="text-[10px] font-normal text-white/30 shrink-0">({unitSymbol(parameter.unit, unitSymbols)})</span>
                      )}
                    </p>
                    {parameter.description && (
                      <p className="text-[10px] truncate mt-0.5" style={{ color: "rgba(var(--fg-rgb),0.65)" }}>{parameter.description}</p>
                    )}
                  </div>

                  <div className="min-w-0">
                    {isComputed ? (
                      <div className="relative group/fml">
                        <code className="text-[11px] font-mono truncate block leading-relaxed" style={{ color: "rgba(var(--c-amber-rgb),0.85)" }}>
                          {parameter.operation}
                        </code>
                        <div className="absolute left-0 top-full mt-2 z-[100] invisible opacity-0 group-hover/fml:visible group-hover/fml:opacity-100 transition-all pointer-events-none">
                          <div className="px-3 py-2.5 rounded-xl shadow-2xl shadow-black/60 max-w-sm" style={{ background: "var(--bg-raised)", border: "1px solid rgba(var(--c-amber-rgb),0.2)" }}>
                            <p className="text-[8px] font-bold uppercase tracking-widest mb-1.5" style={{ color: "rgba(var(--c-amber-rgb),0.7)" }}>Operation</p>
                            <code className="text-[11px] font-mono whitespace-pre-wrap break-all leading-relaxed" style={{ color: "rgba(var(--c-amber-rgb),0.9)" }}>
                              {tokenizeOperation(parameter.operation!, parameters).map((t: { text: string; color?: string }, i: number) => (
                                <span key={i} style={t.color ? { color: t.color } : undefined}>{t.text}</span>
                              ))}
                            </code>
                            {referencedNames.length > 0 && (
                              <div className="flex flex-wrap gap-1 mt-2 pt-2 border-t border-white/[0.08]">
                                {referencedNames.map(ref => (
                                  <span key={ref.id} className="text-[8px] px-1 py-0.5 rounded" style={{ background: "rgba(var(--c-amber-rgb),0.1)", color: "rgba(var(--c-amber-rgb),0.85)", border: "1px solid rgba(var(--c-amber-rgb),0.2)" }}>{ref.name}</span>
                                ))}
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
                    ) : (
                      <span className="text-[13px] font-mono font-semibold tabular-nums" style={{ color: "rgba(var(--c-amber-rgb),0.85)" }}>{compactNumber(scalarValue(parameter))}</span>
                    )}
                  </div>

                  <span className="hidden sm:block text-[13px] font-mono text-white/50 tabular-nums">
                    {isComputed ? <span className="text-white/20">—</span> : `±${Math.round(scalarDeviation(parameter) * 100)}%`}
                  </span>

                  <div className="flex items-center gap-1 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity justify-end">
                    <button
                      onClick={(e) => { e.stopPropagation(); setEditingParameter(parameter); }}
                      className="h-6 w-6 flex items-center justify-center rounded text-white/25 hover:text-white hover:bg-white/[0.08] transition-all"
                    >
                      <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
                    </button>
                    <button
                      onClick={(e) => { e.stopPropagation(); setConfirmDeleteId(parameter.id); }}
                      className="h-6 w-6 flex items-center justify-center rounded text-white/25 hover:text-red-400 hover:bg-red-500/[0.08] transition-all"
                    >
                      <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          <button
            onClick={() => setCreating(true)}
            className="mt-3 w-full py-3.5 rounded-2xl border border-dashed border-white/[0.10] transition-all flex items-center justify-center gap-2 text-white/40"
            onMouseEnter={e => { (e.currentTarget as HTMLButtonElement).style.borderColor = "rgba(var(--c-amber-rgb),0.35)"; (e.currentTarget as HTMLButtonElement).style.color = "rgba(var(--c-amber-rgb),0.7)"; }}
            onMouseLeave={e => { (e.currentTarget as HTMLButtonElement).style.borderColor = ""; (e.currentTarget as HTMLButtonElement).style.color = ""; }}
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
            <span className="text-[9px] font-bold uppercase tracking-widest">Add Parameter</span>
          </button>
        </div>
      </div>

      {editingParameter && (
        <EditVariableModal
          mode="edit"
          variable={editingParameter}
          parameters={parameters}
          onClose={() => setEditingParameter(null)}
          onSaved={() => { setEditingParameter(null); load(); }}
        />
      )}
      {creating && (
        <EditVariableModal
          mode="create"
          stateId={stateId}
          parameters={parameters}
          onClose={() => setCreating(false)}
          onSaved={() => { setCreating(false); load(); }}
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
      <AIChatWidget showChatManager stateId={stateId} sessionId={`state-${stateId}-params`} />
    </Shell>
  );
}
