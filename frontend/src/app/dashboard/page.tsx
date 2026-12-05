"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { DelBtn, EditBtn, EditStateModal, Navbar, AIChatWidget, UserSettingsWidget, ConfirmModal, ExpandableText, InfoButton } from "@/lib/components";
import {
  getStates,
  deleteState,
  duplicateState,
  type ChatRead,
  type StateRead,
} from "@/lib/api";
import { getAccessToken, clearAccessToken } from "@/lib/utils";

function formatCreatedAt(value?: string | null): string {
  if (!value) return "—";
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return new Intl.DateTimeFormat("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  }).format(parsed);
}

function StateCard({
  state,
  onEdit,
  onDelete,
  onDuplicate,
  onClick,
  isDragging,
}: {
  state: StateRead;
  onEdit: () => void;
  onDelete: () => void;
  onDuplicate: () => void;
  onClick: () => void;
  isDragging?: boolean;
}) {
  return (
    <div
      className="group relative flex flex-col rounded-2xl p-5 cursor-pointer dv-fade-in min-h-[200px]"
      style={{
        background: "linear-gradient(180deg, rgba(255,255,255,0.022) 0%, rgba(255,255,255,0.008) 100%), var(--bg-raised)",
        border: "1px solid rgba(var(--fg-rgb),0.08)",
        boxShadow: "0 10px 30px rgba(0,0,0,0.22), inset 0 1px 0 rgba(255,255,255,0.02)",
        transition: "transform 200ms ease, box-shadow 200ms ease, border-color 200ms ease, opacity 200ms ease",
        opacity: isDragging ? 0.35 : 1,
      }}
      onClick={onClick}
      onMouseEnter={(e) => {
        if (isDragging) return;
        e.currentTarget.style.transform = "translateY(-2px)";
        e.currentTarget.style.boxShadow = "0 16px 40px rgba(0,0,0,0.35), inset 0 1px 0 rgba(255,255,255,0.04)";
        e.currentTarget.style.borderColor = "rgba(var(--fg-rgb),0.18)";
      }}
      onMouseLeave={(e) => {
        e.currentTarget.style.transform = "translateY(0)";
        e.currentTarget.style.boxShadow = "0 10px 30px rgba(0,0,0,0.22), inset 0 1px 0 rgba(255,255,255,0.02)";
        e.currentTarget.style.borderColor = "rgba(var(--fg-rgb),0.08)";
      }}
    >
      {/* Drag handle — top right, only visible on hover */}
      <div
        className="absolute top-3 right-3 opacity-0 group-hover:opacity-100 transition-opacity cursor-grab z-10"
        onClick={e => e.stopPropagation()}
        style={{ color: "rgba(var(--fg-rgb),0.25)" }}
      >
        <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor">
          <circle cx="9" cy="5" r="1.5"/><circle cx="15" cy="5" r="1.5"/>
          <circle cx="9" cy="12" r="1.5"/><circle cx="15" cy="12" r="1.5"/>
          <circle cx="9" cy="19" r="1.5"/><circle cx="15" cy="19" r="1.5"/>
        </svg>
      </div>

      {/* Top row: icon + name + actions */}
      <div className="flex items-start justify-between gap-3 mb-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <div
            className="flex-shrink-0 flex h-8 w-8 items-center justify-center rounded-lg"
            style={{
              background: "rgba(var(--fg-rgb),0.04)",
              color: "rgba(var(--fg-rgb),0.5)",
              border: "1px solid rgba(var(--fg-rgb),0.1)",
            }}
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
              <line x1="12" y1="12" x2="4" y2="5"/>
              <line x1="12" y1="12" x2="20" y2="5"/>
              <line x1="12" y1="12" x2="21" y2="13"/>
              <line x1="12" y1="12" x2="6" y2="20"/>
              <line x1="4" y1="5" x2="20" y2="5"/>
              <line x1="20" y1="5" x2="21" y2="13"/>
              <circle cx="12" cy="12" r="1.8" fill="currentColor" stroke="none"/>
              <circle cx="4" cy="5" r="1.8" fill="currentColor" stroke="none"/>
              <circle cx="20" cy="5" r="1.8" fill="currentColor" stroke="none"/>
              <circle cx="21" cy="13" r="1.8" fill="currentColor" stroke="none"/>
              <circle cx="6" cy="20" r="1.8" fill="currentColor" stroke="none"/>
            </svg>
          </div>
          <h3
            className="text-[15px] font-semibold line-clamp-2"
            style={{ color: "rgba(var(--fg-rgb),1)", letterSpacing: "-0.01em" }}
          >
            {state.name}
          </h3>
        </div>

        {/* Action buttons — visible on hover */}
        <div
          className="flex items-center gap-1 flex-shrink-0 transition-opacity duration-150 opacity-100 sm:opacity-0 sm:group-hover:opacity-100"
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            onClick={onDuplicate}
            title="Duplicate"
            className="flex items-center justify-center w-7 h-7 rounded-lg transition-all duration-150"
            style={{ color: "rgba(var(--fg-rgb),0.45)", background: "transparent" }}
            onMouseEnter={(e) => { e.currentTarget.style.background = "rgba(var(--fg-rgb),0.07)"; e.currentTarget.style.color = "rgba(var(--fg-rgb),0.75)"; }}
            onMouseLeave={(e) => { e.currentTarget.style.background = "transparent"; e.currentTarget.style.color = "rgba(var(--fg-rgb),0.45)"; }}
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <rect x="9" y="9" width="13" height="13" rx="2" ry="2"/>
              <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>
            </svg>
          </button>
          <EditBtn onClick={onEdit} />
          <DelBtn onClick={onDelete} />
        </div>
      </div>

      {/* Description */}
      <div className="flex-1">
        <ExpandableText
          text={state.description || "No description"}
          limit={130}
          className="text-[13px] leading-relaxed"
          style={{ color: "rgba(var(--fg-rgb),1)" }}
        />
      </div>

      {/* Bottom row: date + operations + arrow */}
      <div className="mt-4 flex items-center justify-between">
        <span
          className="text-[11px] font-mono tabular-nums"
          style={{ color: "var(--fg-secondary)" }}
        >
          {formatCreatedAt(state.created_at)}
        </span>
        <div className="flex items-center gap-2" onClick={e => e.stopPropagation()}>
          <Link
            href={`/dashboard/operations?state=${state.id}`}
            className="flex items-center gap-1 rounded-md px-2 py-0.5 text-[10px] font-semibold transition-all duration-150"
            style={{ color: "var(--accent)", background: "rgba(var(--accent-rgb),0.08)", border: "1px solid rgba(var(--accent-rgb),0.18)" }}
            onMouseEnter={e => { (e.currentTarget as HTMLElement).style.background = "rgba(var(--accent-rgb),0.15)"; }}
            onMouseLeave={e => { (e.currentTarget as HTMLElement).style.background = "rgba(var(--accent-rgb),0.08)"; }}
          >
            <span style={{ width: 5, height: 5, borderRadius: "50%", background: "var(--accent)", display: "inline-block" }} />
            Operations
          </Link>
        </div>
      </div>
    </div>
  );
}

export default function DashboardPage() {
  const router = useRouter();
  const [states, setStates] = useState<StateRead[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // drag-to-reorder
  const [cardOrder, setCardOrder] = useState<number[]>(() => {
    try { return JSON.parse(localStorage.getItem("dv:card-order") ?? "[]") as number[]; } catch { return []; }
  });
  const dragId = useRef<number | null>(null);
  const [draggingId, setDraggingId] = useState<number | null>(null);
  const [dropBeforeId, setDropBeforeId] = useState<number | "end" | null>(null);

  const orderedStates = [...states].sort((a, b) => {
    const ai = cardOrder.indexOf(a.id), bi = cardOrder.indexOf(b.id);
    // both in saved order: use saved positions
    if (ai !== -1 && bi !== -1) return ai - bi;
    // both absent from saved order: preserve server order (stable, both return 0)
    if (ai === -1 && bi === -1) return 0;
    // one absent: the absent one is "new" — it goes before any saved-order card
    // so server-ordered items float to top, manually-ordered trail behind
    if (ai === -1) return -1;
    return 1;
  });

  function handleDrop() {
    const srcId = dragId.current;
    if (srcId === null || dropBeforeId === null) { setDropBeforeId(null); return; }
    const ids = orderedStates.map(s => s.id).filter(id => id !== srcId);
    if (dropBeforeId === "end") {
      ids.push(srcId);
    } else {
      const to = ids.indexOf(dropBeforeId);
      ids.splice(to, 0, srcId);
    }
    setCardOrder(ids);
    localStorage.setItem("dv:card-order", JSON.stringify(ids));
    setDropBeforeId(null);
  }

  const [creatingState, setCreatingState] = useState(false);
  const [editingState, setEditingState] = useState<StateRead | null>(null);
  const [deletingStateId, setDeletingStateId] = useState<number | null>(null);
  const [agentContext, setAgentContext] = useState<{ stateId: number | null; sessionId: string }>(() => {
    const cachedId = typeof window !== "undefined" ? localStorage.getItem("lastAgentStateId") : null;
    const cachedSession = typeof window !== "undefined" ? localStorage.getItem("lastAgentSessionId") : null;
    const sessionId = cachedSession ?? `dashboard-${Date.now()}`;
    return { stateId: cachedId ? Number(cachedId) : null, sessionId };
  });
  const [selectedChat, setSelectedChat] = useState<ChatRead | null>(null);
  const chatIndicator = selectedChat ? (
    <div className="flex items-center gap-2 px-3 py-1 rounded-full bg-white/5 border border-white/10 animate-in fade-in slide-in-from-right-2">
      <div className="w-1.5 h-1.5 rounded-full bg-amber-500 shadow-[0_0_8px_rgba(245,158,11,0.4)]" />
      <span className="text-[10px] font-bold text-amber-200/80 uppercase tracking-widest">
        {selectedChat.name}
      </span>
    </div>
  ) : null;


  async function loadStates() {
    if (!getAccessToken()) {
      clearAccessToken();
      router.replace("/");
      return;
    }
    const result = await getStates();
    if (result.response?.status === 401) {
      clearAccessToken();
      router.replace("/");
      return;
    }
    if (result.error) {
      setError("Unable to load states. Please log out and retry signing in again.");
      setStates([]);
    } else {
      const loaded = result.data ?? [];
      setStates(loaded);
      // Validate cached state ID — clear it if the model no longer exists
      const cachedId = localStorage.getItem("lastAgentStateId");
      const cachedSession = localStorage.getItem("lastAgentSessionId");
      if (cachedId) {
        const exists = loaded.some((s) => s.id === Number(cachedId));
        if (exists && cachedSession) {
          setAgentContext({ stateId: Number(cachedId), sessionId: cachedSession });
        } else {
          localStorage.removeItem("lastAgentStateId");
          setAgentContext((prev) => ({ stateId: null, sessionId: prev.sessionId }));
        }
      }
    }
    setIsLoading(false);
  }

  useEffect(() => {
    void loadStates();
    const onFocus = () => void loadStates();
    const onVisible = () => { if (document.visibilityState === "visible") void loadStates(); };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisible);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);


  async function handleDeleteState(stateId: number) {
    const result = await deleteState({ path: { state_id: stateId } });
    setDeletingStateId(null);
    if (result.error) {
      setError("Failed to delete state.");
    } else {
      await loadStates();
    }
  }

  async function handleDuplicateState(stateId: number) {
    const result = await duplicateState({ path: { state_id: stateId } });
    if (result.error) {
      setError("Failed to duplicate model.");
    } else {
      await loadStates();
    }
  }

  return (
    <main className="min-h-screen overflow-x-hidden" style={{ background: "var(--bg-base)" }}>
      <Navbar />

      <div className="mx-auto max-w-6xl px-6 pt-10 pb-20">

        {/* ── Header ── */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 mb-10">
          <div>
            <div className="flex items-center gap-2">
              <h1
                className="text-[26px] font-semibold"
                style={{ color: "rgba(var(--fg-rgb),1)", letterSpacing: "-0.03em" }}
              >
                Models
              </h1>
              {/* Info tooltip */}
              <InfoButton align="left" panelWidth="w-[440px]">
                <div className="rounded-2xl overflow-hidden" style={{ background: "var(--bg-overlay)", border: "1px solid rgba(var(--fg-rgb),0.09)", boxShadow: "0 24px 64px rgba(0,0,0,0.65)" }}>
                  <div className="px-4 pt-3.5 pb-3" style={{ borderBottom: "1px solid rgba(var(--fg-rgb),0.06)" }}>
                    <p className="text-[9px] font-bold uppercase tracking-widest mb-0.5" style={{ color: "rgba(var(--fg-rgb),0.65)" }}>How it works</p>
                    <p className="text-[13px] font-semibold" style={{ color: "rgba(var(--fg-rgb),0.95)", letterSpacing: "-0.02em" }}>Build and analyze</p>
                  </div>
                  <div className="p-3 grid grid-cols-3 gap-1.5">
                    <div className="p-2.5 rounded-xl" style={{ background: "rgba(var(--fg-rgb),0.03)", border: "1px solid rgba(var(--fg-rgb),0.07)" }}>
                      <p className="text-[11px] font-semibold mb-0.5" style={{ color: "rgba(var(--fg-rgb),0.88)" }}>Model structure</p>
                      <p className="text-[10.5px] leading-relaxed" style={{ color: "rgba(var(--fg-rgb),0.65)" }}>Name your system's parameters, give it a formula, and let the engine work out how it evolves.</p>
                    </div>
                    <div className="p-2.5 rounded-xl" style={{ background: "rgba(var(--fg-rgb),0.03)", border: "1px solid rgba(var(--fg-rgb),0.07)" }}>
                      <p className="text-[11px] font-semibold mb-0.5" style={{ color: "rgba(var(--fg-rgb),0.88)" }}>Patterns from data</p>
                      <p className="text-[10.5px] leading-relaxed" style={{ color: "rgba(var(--fg-rgb),0.65)" }}>Import a dataset and let the engine suggest model elements automatically.</p>
                    </div>
                    <div className="p-2.5 rounded-xl" style={{ background: "rgba(var(--fg-rgb),0.03)", border: "1px solid rgba(var(--fg-rgb),0.07)" }}>
                      <p className="text-[11px] font-semibold mb-1" style={{ color: "rgba(var(--fg-rgb),0.88)" }}>Playground</p>
                      <div className="space-y-0.5">
                        <p className="text-[10.5px] leading-relaxed" style={{ color: "rgba(var(--fg-rgb),0.65)" }}><span className="font-semibold" style={{ color: "rgba(var(--fg-rgb),0.5)" }}>Simulate</span> — run scenarios and Monte Carlo paths.</p>
                        <p className="text-[10.5px] leading-relaxed" style={{ color: "rgba(var(--fg-rgb),0.65)" }}><span className="font-semibold" style={{ color: "rgba(var(--fg-rgb),0.5)" }}>Predict</span> — train a model to forecast future values.</p>
                        <p className="text-[10.5px] leading-relaxed" style={{ color: "rgba(var(--fg-rgb),0.65)" }}><span className="font-semibold" style={{ color: "rgba(var(--fg-rgb),0.5)" }}>Optimize</span> — tune parameters to hit a target.</p>
                      </div>
                    </div>
                  </div>
                </div>
              </InfoButton>
            </div>
            {!isLoading && (
              <p className="mt-0.5 text-[13px]" style={{ color: "rgba(var(--fg-rgb),0.68)" }}>
                {states.length === 0
                  ? "No models yet"
                  : `${states.length} model${states.length !== 1 ? "s" : ""}`}
              </p>
            )}
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={() => setCreatingState(true)}
              className="flex items-center gap-2 rounded-xl px-4 py-2 text-[13px] font-semibold transition-all duration-150"
              style={{
                background: "var(--accent)",
                color: "var(--bg-base)",
                boxShadow: "0 6px 16px rgba(var(--accent-rgb), 0.22)",
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.filter = "brightness(1.08)";
                e.currentTarget.style.transform = "translateY(-1px)";
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.filter = "none";
                e.currentTarget.style.transform = "translateY(0)";
              }}
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                <line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" />
              </svg>
              New model
            </button>
          </div>
        </div>

        {/* ── Error ── */}
        {error && (
          <div
            className="mb-6 flex items-center justify-between rounded-xl px-4 py-3 dv-slide-up"
            style={{
              background: "rgba(var(--c-neg-rgb),0.07)",
              border: "1px solid rgba(var(--c-neg-rgb),0.18)",
            }}
          >
            <p className="text-[13px]" style={{ color: "var(--error)" }}>{error}</p>
            <button
              onClick={() => setError(null)}
              className="text-[11px] font-medium transition-opacity hover:opacity-100"
              style={{ color: "var(--error)", opacity: 0.7 }}
            >
              dismiss
            </button>
          </div>
        )}

        {/* ── Content ── */}
        {isLoading ? (
          <div className="flex items-center justify-center gap-2.5 py-24 dv-fade-in" style={{ color: "rgba(var(--fg-rgb),0.62)" }}>
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" style={{ animation: "spin 0.75s linear infinite" }}>
              <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
              <path d="M12 2a10 10 0 1 0 10 10" />
            </svg>
            <span className="text-[13px]">Loading models…</span>
          </div>

        ) : states.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-24 dv-fade-in">
            <div
              className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl"
              style={{
                background: "rgba(var(--fg-rgb),0.04)",
                color: "rgba(var(--fg-rgb),0.60)",
                border: "1px solid rgba(var(--fg-rgb),0.1)",
              }}
            >
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                <line x1="12" y1="12" x2="4" y2="5"/>
                <line x1="12" y1="12" x2="20" y2="5"/>
                <line x1="12" y1="12" x2="21" y2="13"/>
                <line x1="12" y1="12" x2="6" y2="20"/>
                <line x1="4" y1="5" x2="20" y2="5"/>
                <line x1="20" y1="5" x2="21" y2="13"/>
                <circle cx="12" cy="12" r="1.8" fill="currentColor" stroke="none"/>
                <circle cx="4" cy="5" r="1.8" fill="currentColor" stroke="none"/>
                <circle cx="20" cy="5" r="1.8" fill="currentColor" stroke="none"/>
                <circle cx="21" cy="13" r="1.8" fill="currentColor" stroke="none"/>
                <circle cx="6" cy="20" r="1.8" fill="currentColor" stroke="none"/>
              </svg>
            </div>
            <p className="text-[15px] font-semibold" style={{ color: "rgba(var(--fg-rgb),1)" }}>
              No models yet
            </p>
            <p className="mt-1.5 text-[13px]" style={{ color: "rgba(var(--fg-rgb),0.68)" }}>
              Create your first model to start simulating.
            </p>
            <div className="mt-6 flex items-center gap-3 flex-wrap justify-center">
              <button
                type="button"
                onClick={() => setCreatingState(true)}
                className="flex items-center gap-2 rounded-xl px-4 py-2 text-[13px] font-semibold transition-all duration-150"
                style={{
                  background: "var(--accent)",
                  color: "var(--bg-base)",
                  boxShadow: "0 6px 16px rgba(var(--accent-rgb), 0.22)",
                }}
                onMouseEnter={(e) => { e.currentTarget.style.filter = "brightness(1.08)"; }}
                onMouseLeave={(e) => { e.currentTarget.style.filter = "none"; }}
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" />
                </svg>
                New model
              </button>
            </div>
          </div>

        ) : (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {orderedStates.map((state, i) => (
              <div
                key={state.id}
                draggable
                className="relative"
                style={{ overflow: "visible" }}
                onDragStart={e => { dragId.current = state.id; setDraggingId(state.id); e.dataTransfer.effectAllowed = "move"; }}
                onDragOver={e => {
                  e.preventDefault();
                  e.dataTransfer.dropEffect = "move";
                  const rect = e.currentTarget.getBoundingClientRect();
                  const isLeftHalf = e.clientX < rect.left + rect.width / 2;
                  const next = orderedStates[i + 1];
                  setDropBeforeId(isLeftHalf ? state.id : (next ? next.id : "end"));
                }}
                onDrop={handleDrop}
                onDragEnd={() => { dragId.current = null; setDraggingId(null); setDropBeforeId(null); }}
              >
                {/* insertion line — before this card */}
                {dropBeforeId === state.id && (
                  <div className="absolute inset-y-0 -left-[9px] w-[2px] rounded-full z-20 pointer-events-none"
                    style={{ background: "rgb(96,165,250)", boxShadow: "0 0 6px rgba(96,165,250,0.6)" }} />
                )}
                {/* insertion line — after the last card */}
                {i === orderedStates.length - 1 && dropBeforeId === "end" && (
                  <div className="absolute inset-y-0 -right-[9px] w-[2px] rounded-full z-20 pointer-events-none"
                    style={{ background: "rgb(96,165,250)", boxShadow: "0 0 6px rgba(96,165,250,0.6)" }} />
                )}
                <StateCard
                  state={state}
                  isDragging={draggingId === state.id}
                  onClick={() => { if (draggingId) return; router.push(`/dashboard/${state.id}`); }}
                  onEdit={() => setEditingState(state)}
                  onDelete={() => setDeletingStateId(state.id)}
                  onDuplicate={() => void handleDuplicateState(state.id)}
                />
              </div>
            ))}
          </div>
        )}
      </div>

      {/* ── Modals ── */}
      <ConfirmModal
        open={deletingStateId !== null}
        title="Delete this model?"
        description="All parameters and simulations will be permanently removed."
        confirmLabel="Delete"
        onConfirm={() => deletingStateId !== null && handleDeleteState(deletingStateId)}
        onCancel={() => setDeletingStateId(null)}
      />
      {creatingState && (
        <EditStateModal
          mode="create"
          onClose={() => setCreatingState(false)}
          onSaved={() => { setCreatingState(false); void loadStates(); }}
        />
      )}
      {editingState && (
        <EditStateModal
          mode="edit"
          state={editingState}
          onClose={() => setEditingState(null)}
          onSaved={() => { setEditingState(null); void loadStates(); }}
        />
      )}

      <AIChatWidget showChatManager stateId={agentContext.stateId} sessionId={agentContext.sessionId} />
      <UserSettingsWidget defaultOpen={!isLoading && states.length === 0} />
    </main>
  );
}
