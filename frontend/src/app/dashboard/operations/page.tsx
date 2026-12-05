"use client";

import React, { useEffect, useState, useCallback, useRef, Suspense } from "react";
import { createPortal } from "react-dom";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import {
  getStates,
  getOperations,
  getSimulation,
  getActions,
  approveAction,
  rejectAction,
  type StateRead,
  type SimulationRead,
  type SimulationSummary,
  type TimeConfig,
  type ActionRead,
} from "@/lib/api";
import { getAccessToken } from "@/lib/utils";
import { Shell, NoticeToast, ActionModal, ActionApprovalModal, CreateOperationModal } from "@/lib/components";
import { LineChart, type Series } from "@/lib/components/line-chart";
import { AIChatWidget } from "@/lib/components/ai-chat-widget";
import { UNIT_MS, UNIT_LABELS, nextStepMs, formatCountdown, formatLate, isActive, statusColor } from "./utils";

/* ═══════════════════════════════════════════════════
   HELPERS
   ═══════════════════════════════════════════════════ */

function operationLabel(sim: SimulationSummary): string {
  if (sim.name) return sim.name;
  if (!sim.time_config) return `Run #${sim.id}`;
  const unit = UNIT_LABELS[sim.time_config.timestep_unit] ?? sim.time_config.timestep_unit;
  return `${unit} · ${sim.steps} steps`;
}

function completedSteps(sim: SimulationSummary): number {
  if (sim.status === "completed") return sim.steps;
  return sim.current_step ?? 0;
}

function fmtDate(dateStr: string): string {
  return new Date(dateStr).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/* ═══════════════════════════════════════════════════
   MINI COMPONENTS
   ═══════════════════════════════════════════════════ */

function StatusDot({ status, size = 6 }: { status: string; size?: number }) {
  const color = statusColor(status);
  return (
    <span className={status === "running" ? "animate-pulse" : ""} style={{
      display: "inline-block", width: size, height: size, borderRadius: "50%",
      background: color, flexShrink: 0,
      boxShadow: status === "running" ? `0 0 ${size + 2}px ${color}` : undefined,
    }} />
  );
}

function ActionsDisclosure({
  operationId, actions, onLoad, onAdd, onApprove, onEdit, token,
}: {
  operationId: number;
  actions: ActionRead[];
  onLoad: (actions: ActionRead[]) => void;
  onAdd: () => void;
  onApprove: (action: ActionRead) => void;
  onEdit: (action: ActionRead) => void;
  token: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    if (!expanded || loaded) return;
    getActions({ path: { operation_id: operationId }, headers: { Authorization: `Bearer ${token}` } })
      .then((res) => { if (res.data) { onLoad(res.data); setLoaded(true); } });
  }, [expanded, loaded, operationId, token, onLoad]);

  const hasPending = actions.some((a) => a.status === "pending_approval");

  return (
    <div style={{ borderBottom: "1px solid var(--circuit-row-border)" }}>
      <div className="flex items-center">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="flex items-center gap-1.5 flex-1 pl-8 pr-2 py-1.5 transition-colors"
          style={{ color: "var(--circuit-text-muted)" }}
          onMouseEnter={(e) => { (e.currentTarget as HTMLElement).style.background = "var(--circuit-row-hover)"; }}
          onMouseLeave={(e) => { (e.currentTarget as HTMLElement).style.background = "transparent"; }}
        >
          <svg width="7" height="7" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"
            style={{ transform: expanded ? "rotate(90deg)" : "none", transition: "transform 0.15s", flexShrink: 0 }}>
            <polyline points="9 18 15 12 9 6" />
          </svg>
          <span className="text-[9px]">Actions</span>
          {actions.length > 0 && (
            <span className="text-[8px] px-1 rounded-full ml-0.5" style={{
              background: hasPending ? "rgba(251,146,60,0.2)" : "rgba(var(--fg-rgb),0.08)",
              color: hasPending ? "rgba(251,146,60,0.9)" : "var(--circuit-text-muted)",
            }}>{actions.length}</span>
          )}
        </button>
        <button
          type="button"
          onClick={() => onAdd()}
          className="pr-3 pl-1 py-1.5 text-[10px] transition-colors flex-shrink-0"
          style={{ color: "var(--circuit-text-muted)" }}
          onMouseEnter={(e) => { (e.currentTarget as HTMLElement).style.color = "var(--accent)"; }}
          onMouseLeave={(e) => { (e.currentTarget as HTMLElement).style.color = "var(--circuit-text-muted)"; }}
        >+</button>
      </div>
      {expanded && (
        <div className="pb-1">
          {actions.length === 0 ? (
            <p className="pl-10 py-1.5 text-[9px]" style={{ color: "var(--circuit-text-muted)" }}>No actions yet</p>
          ) : (
            actions.map((action) => (
              <button
                key={action.id}
                type="button"
                onClick={() => action.status === "pending_approval" ? onApprove(action) : onEdit(action)}
                className="flex items-center gap-2 w-full pl-10 pr-3 py-1.5 text-left transition-colors"
                style={{ color: "var(--circuit-text-secondary)" }}
                onMouseEnter={(e) => { (e.currentTarget as HTMLElement).style.background = "var(--circuit-row-hover)"; }}
                onMouseLeave={(e) => { (e.currentTarget as HTMLElement).style.background = "transparent"; }}
              >
                <StatusDot status={
                  action.status === "executed" ? "completed"
                  : action.status === "pending_approval" ? "running"
                  : action.status === "failed" ? "failed"
                  : "pending"
                } size={4} />
                <span className="text-[9px] truncate flex-1">{action.name}</span>
                <span className="text-[8px] uppercase tracking-wide flex-shrink-0" style={{
                  color: action.status === "pending_approval" ? "rgba(251,146,60,0.8)" : "var(--circuit-text-muted)",
                }}>{String(action.config?.method ?? "POST")}</span>
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
}

function Ticker({ tc, done, small }: { tc: TimeConfig; done: number; small?: boolean }) {
  const [ms, setMs] = useState(() => nextStepMs(tc, done));
  useEffect(() => {
    const iv = setInterval(() => setMs(nextStepMs(tc, done)), 1000);
    return () => clearInterval(iv);
  }, [tc, done]);
  const overdue = ms <= 0;
  return (
    <span className={`font-mono tabular-nums ${small ? "text-[9px]" : "text-[10px]"}`}
      style={{ color: overdue ? "var(--status-failed)" : "var(--fg-secondary)" }}>
      {overdue ? formatLate(ms) : `next in ${formatCountdown(ms)}`}
    </span>
  );
}

/* ═══════════════════════════════════════════════════
   CREATE PANEL (animated slide-up overlay on canvas)
   ═══════════════════════════════════════════════════ */

/* ═══════════════════════════════════════════════════
   SIDEBAR
   ═══════════════════════════════════════════════════ */

function Sidebar({
  states,
  opsByState,
  filterStateId,
  onHoverState,
  onCreateFor,
  mobile,
  onClose,
  actionsByOp,
  setActionsByOp,
  setActionModalForOpId,
  setApprovalAction,
  setEditingAction,
  token,
}: {
  states: StateRead[];
  opsByState: Record<number, SimulationSummary[]>;
  filterStateId: number | null;
  onHoverState: (id: number | null) => void;
  onCreateFor: (stateId: number) => void;
  mobile?: boolean;
  onClose?: () => void;
  actionsByOp: Record<number, ActionRead[]>;
  setActionsByOp: React.Dispatch<React.SetStateAction<Record<number, ActionRead[]>>>;
  setActionModalForOpId: (id: number | null) => void;
  setApprovalAction: (action: ActionRead | null) => void;
  setEditingAction: (action: ActionRead | null) => void;
  token: string;
}) {
  const [opsOpen, setOpsOpen] = useState(true);
  const [expandedModels, setExpandedModels] = useState<Set<number>>(new Set());
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);

  const toggleModel = (id: number) => {
    setExpandedModels((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleSearchToggle = (e: React.MouseEvent) => {
    e.stopPropagation();
    setSearchOpen((v) => {
      if (v) { setSearchQuery(""); return false; }
      setTimeout(() => searchRef.current?.focus(), 50);
      return true;
    });
  };

  const totalActive = Object.values(opsByState).reduce(
    (n, ops) => n + ops.filter((s) => isActive(s.status)).length, 0
  );

  const q = searchQuery.toLowerCase().trim();
  const visibleStates = q ? states.filter((s) => s.name.toLowerCase().includes(q)) : states;

  return (
    <aside className="flex flex-col" style={{
      width: mobile ? "100%" : 256, height: "100%",
      background: mobile ? "var(--bg-raised)" : "var(--circuit-sidebar-bg)",
      borderRight: mobile ? "none" : "1px solid var(--circuit-sidebar-border)",
      overflow: "hidden", flexShrink: 0,
    }}>
      {/* ── Mobile top bar — close button ── */}
      {mobile && onClose && (
        <div className="flex-shrink-0 flex items-center justify-between px-3.5 pt-3.5 pb-2.5"
          style={{ borderBottom: "1px solid var(--circuit-sidebar-border)" }}>
          <span style={{ fontSize: 11, fontWeight: 700, color: "var(--circuit-text-secondary)", letterSpacing: "-0.01em" }}>
            Operations
          </span>
          <button
            type="button"
            onClick={onClose}
            className="flex items-center justify-center rounded-lg transition-all"
            style={{
              width: 30, height: 30,
              background: "var(--circuit-card-bg-lit)",
              border: "1px solid var(--circuit-card-border-lit)",
              color: "var(--circuit-text-secondary)",
            }}>
            <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
              <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
            </svg>
          </button>
        </div>
      )}

      {/* ── Operations collapsible section ── */}
      <div className="flex flex-col flex-1 overflow-hidden" style={{ marginTop: mobile ? 8 : 0 }}>
        {/* Operations header row */}
        <div className="flex-shrink-0 flex items-center gap-1.5 px-3"
          style={{ borderBottom: "1px solid var(--circuit-sidebar-border)", height: 36 }}>

          {/* Chevron — always toggles section open/closed */}
          <button type="button" onClick={() => setOpsOpen((v) => !v)}
            className="flex-shrink-0 flex items-center justify-center transition-colors"
            style={{ background: "none", border: "none", padding: "4px 2px", cursor: "pointer",
              color: opsOpen ? "var(--circuit-text-primary)" : "var(--circuit-text-muted)" }}>
            <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor"
              strokeWidth="2.5" strokeLinecap="round"
              style={{ transition: "transform 0.2s", transform: opsOpen ? "rotate(0deg)" : "rotate(-90deg)" }}>
              <polyline points="6 9 12 15 18 9" />
            </svg>
          </button>

          {/* Middle zone: label OR inline search input */}
          {searchOpen ? (
            <input
              ref={searchRef}
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Escape") { setSearchQuery(""); setSearchOpen(false); } }}
              placeholder="Filter models…"
              className="flex-1 min-w-0"
              style={{
                background: "transparent", border: "none", outline: "none",
                fontSize: 11, color: "var(--fg)", caretColor: "var(--accent)",
              }}
            />
          ) : (
            <button type="button" onClick={() => setOpsOpen((v) => !v)}
              className="flex-1 flex items-center gap-2 min-w-0 transition-colors"
              style={{ background: "none", border: "none", padding: 0, cursor: "pointer",
                color: opsOpen ? "var(--circuit-text-primary)" : "var(--circuit-text-secondary)", textAlign: "left" }}>
              <span className="flex-1 text-[10px] font-bold uppercase tracking-widest truncate">Operations</span>
              {filterStateId && (
                <Link href="/dashboard/operations" onClick={(e) => e.stopPropagation()}
                  className="text-[9px] px-1.5 py-0.5 rounded flex-shrink-0"
                  style={{ color: "var(--circuit-text-secondary)", background: "var(--circuit-card-bg)", border: "1px solid var(--circuit-card-border)" }}>
                  All
                </Link>
              )}
              {totalActive > 0 && (
                <div className="flex items-center gap-1 flex-shrink-0">
                  <span className="w-1.5 h-1.5 rounded-full animate-pulse"
                    style={{ background: "var(--status-running)", boxShadow: "0 0 4px var(--status-running)" }} />
                  <span className="text-[9px] font-semibold" style={{ color: "var(--status-running)" }}>{totalActive}</span>
                </div>
              )}
            </button>
          )}

          {/* Search icon */}
          <button type="button" onClick={handleSearchToggle}
            className="flex-shrink-0 w-5 h-5 flex items-center justify-center rounded transition-all"
            style={{
              color: searchOpen ? "var(--accent)" : "var(--circuit-text-muted)",
              background: searchOpen ? "rgba(245,158,11,0.1)" : "transparent",
              border: `1px solid ${searchOpen ? "rgba(245,158,11,0.25)" : "transparent"}`,
            }}>
            <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
              <circle cx="11" cy="11" r="8" /><line x1="21" y1="21" x2="16.65" y2="16.65" />
            </svg>
          </button>
        </div>

        {/* Models list — inside Operations, scrollable */}
        <div className="overflow-y-auto transition-all duration-200"
          style={{ flex: opsOpen ? "1 1 0" : "0 0 0", overflow: opsOpen ? "auto" : "hidden", scrollbarWidth: "thin" }}
          onMouseLeave={() => onHoverState(null)}>

          {visibleStates.map((state) => {
            const ops = opsByState[state.id] ?? [];
            const active = ops.filter((s) => isActive(s.status)).length;
            const isExpanded = expandedModels.has(state.id);

            return (
              <div key={state.id} onMouseEnter={() => onHoverState(state.id)}>
                {/* Model row */}
                <div className="flex items-center gap-2 px-3 py-2.5 group"
                  style={{ borderBottom: "1px solid var(--circuit-row-border)" }}>

                  {/* Expand/collapse chevron */}
                  <button onClick={() => toggleModel(state.id)}
                    className="flex-shrink-0 flex items-center gap-1.5 min-w-0 flex-1"
                    style={{ background: "none", border: "none", padding: 0, textAlign: "left", cursor: "pointer" }}>
                    {active > 0 ? (
                      <span className="w-1.5 h-1.5 rounded-full animate-pulse flex-shrink-0"
                        style={{ background: "var(--status-running)", boxShadow: "0 0 4px var(--status-running)" }} />
                    ) : (
                      <span className="w-1.5 h-1.5 rounded-full flex-shrink-0"
                        style={{ background: "var(--circuit-card-border)" }} />
                    )}
                    <span className="flex-1 text-[11px] font-semibold truncate"
                      style={{ color: active > 0 ? "var(--circuit-text-primary)" : "var(--circuit-text-secondary)" }}>
                      {state.name}
                    </span>
                    <svg width="8" height="8" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                      strokeWidth="2.5" strokeLinecap="round" className="flex-shrink-0"
                      style={{ color: "var(--circuit-text-muted)", transition: "transform 0.18s", transform: isExpanded ? "rotate(180deg)" : "none" }}>
                      <polyline points="6 9 12 15 18 9" />
                    </svg>
                  </button>

                  {/* Active badge */}
                  {active > 0 && (
                    <span className="text-[9px] font-semibold px-1.5 py-0.5 rounded-full flex-shrink-0"
                      style={{ color: "var(--status-running)", background: "color-mix(in srgb, var(--status-running) 12%, transparent)", border: "1px solid color-mix(in srgb, var(--status-running) 24%, transparent)" }}>
                      {active}
                    </span>
                  )}

                  {/* Always-visible + button */}
                  <button onClick={() => onCreateFor(state.id)}
                    title="Schedule operation"
                    className="flex-shrink-0 w-5 h-5 flex items-center justify-center rounded transition-all"
                    style={{
                      color: "var(--circuit-text-secondary)",
                      background: "var(--circuit-card-bg)",
                      border: "1px solid var(--circuit-card-border)",
                    }}
                    onMouseEnter={(e) => {
                      (e.currentTarget as HTMLElement).style.color = "var(--accent)";
                      (e.currentTarget as HTMLElement).style.background = "rgba(245,158,11,0.12)";
                      (e.currentTarget as HTMLElement).style.borderColor = "rgba(245,158,11,0.28)";
                    }}
                    onMouseLeave={(e) => {
                      (e.currentTarget as HTMLElement).style.color = "var(--circuit-text-secondary)";
                      (e.currentTarget as HTMLElement).style.background = "var(--circuit-card-bg)";
                      (e.currentTarget as HTMLElement).style.borderColor = "var(--circuit-card-border)";
                    }}>
                    <svg width="8" height="8" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
                      <line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" />
                    </svg>
                  </button>
                </div>

                {/* Ops list for this model — collapsible */}
                <div className="overflow-hidden transition-all duration-200"
                  style={{ maxHeight: isExpanded ? Math.max(ops.length, 1) * 120 + 16 : 0, opacity: isExpanded ? 1 : 0 }}>
                  {ops.map((sim) => {
                    const done = completedSteps(sim);
                    const tc = sim.time_config;
                    const muted = sim.status === "completed" || sim.status === "failed";
                    return (
                      <div key={sim.id}>
                        <Link href={`/dashboard/operations/${sim.id}`}
                          className="flex items-center gap-2 pl-6 pr-3 py-2.5 transition-colors"
                          style={{ borderBottom: "1px solid var(--circuit-row-border)", opacity: muted ? 0.5 : 1 }}
                          onMouseEnter={(e) => { (e.currentTarget as HTMLElement).style.background = "var(--circuit-row-hover)"; }}
                          onMouseLeave={(e) => { (e.currentTarget as HTMLElement).style.background = "transparent"; }}>
                          <StatusDot status={sim.status} size={5} />
                          <div className="flex-1 min-w-0">
                            <div className="text-[10px] truncate"
                              style={{ color: muted ? "var(--circuit-text-muted)" : "var(--circuit-text-secondary)" }}>
                              {operationLabel(sim)}
                            </div>
                            {isActive(sim.status) && tc
                              ? <Ticker tc={tc} done={done} small />
                              : sim.created_at
                                ? <span className="text-[9px]" style={{ color: "var(--circuit-text-muted)" }}>{fmtDate(sim.created_at)}</span>
                                : null}
                          </div>
                          <span className="font-mono text-[9px] flex-shrink-0" style={{ color: "var(--circuit-text-muted)" }}>
                            {done} of {sim.steps}
                          </span>
                        </Link>
                        <ActionsDisclosure
                          operationId={sim.id}
                          actions={actionsByOp[sim.id] ?? []}
                          onLoad={(loaded) => setActionsByOp((prev) => ({ ...prev, [sim.id]: loaded }))}
                          onAdd={() => setActionModalForOpId(sim.id)}
                          onApprove={(action) => setApprovalAction(action)}
                          onEdit={(action) => setEditingAction(action)}
                          token={token}
                        />
                      </div>
                    );
                  })}
                  {ops.length === 0 && (
                    <div className="pl-6 pr-3 py-3.5" style={{ borderBottom: "1px solid var(--circuit-row-border)" }}>
                      <p className="text-[10px]" style={{ color: "var(--circuit-text-muted)" }}>No operations yet</p>
                      <p className="text-[9px] mt-0.5" style={{ color: "var(--circuit-text-muted)", opacity: 0.6 }}>Use + to schedule one</p>
                    </div>
                  )}
                </div>
              </div>
            );
          })}

          {visibleStates.length === 0 && (
            <div className="px-4 py-6 text-center">
              <p className="text-[11px]" style={{ color: "var(--circuit-text-muted)" }}>
                {q ? `No models matching "${searchQuery}"` : "No models found"}
              </p>
            </div>
          )}
        </div>
      </div>
    </aside>
  );
}

/* ═══════════════════════════════════════════════════
   CIRCUIT CANVAS
   ═══════════════════════════════════════════════════ */

interface Vec2 { x: number; y: number; }

// Minimum px between adjacent op card centres on the ring arc
const OP_MIN_ARC_SPACING = 210;
// Base ring radius — must exceed hub_half_width + op_half_width + gap (110+93+40=243)
const OP_BASE_RADIUS = 250;

function opRingRadius(count: number): number {
  if (count <= 1) return OP_BASE_RADIUS;
  // Ensure arc length between neighbours ≥ OP_MIN_ARC_SPACING
  return Math.max(OP_BASE_RADIUS, (OP_MIN_ARC_SPACING * count) / (2 * Math.PI));
}

function hubGrid(count: number, W: number, H: number): Vec2[] {
  if (count === 0) return [];
  // Cell must fit the full ring around each hub + half an op-card margin + inter-hub gap
  const cellSize = OP_BASE_RADIUS + OP_W / 2 + 60;
  const cols = count === 1 ? 1 : count <= 4 ? Math.min(count, 2) : Math.ceil(Math.sqrt(count * 1.2));
  const rows = Math.ceil(count / cols);
  // Centre the entire grid in the viewport
  const gridW = cols * cellSize;
  const gridH = rows * cellSize;
  const startX = Math.max(cellSize / 2, W / 2 - gridW / 2 + cellSize / 2);
  const startY = Math.max(cellSize / 2, H / 2 - gridH / 2 + cellSize / 2);
  return Array.from({ length: count }, (_, i) => ({
    x: startX + (i % cols) * cellSize,
    y: startY + Math.floor(i / cols) * cellSize,
  }));
}

function opRing(hub: Vec2, count: number): Vec2[] {
  if (count === 0) return [];
  const r = opRingRadius(count);
  if (count === 1) {
    // Single op sits to the right
    return [{ x: hub.x + r, y: hub.y }];
  }
  // Full 360° distribution, starting at the top (−90°) so layout feels balanced
  const step = (2 * Math.PI) / count;
  const start = -Math.PI / 2;
  return Array.from({ length: count }, (_, i) => {
    const a = start + step * i;
    return { x: hub.x + Math.cos(a) * r, y: hub.y + Math.sin(a) * r };
  });
}

function DotPattern({ id }: { id: string }) {
  return (
    <defs>
      <pattern id={id} width="28" height="28" patternUnits="userSpaceOnUse">
        <circle cx="14" cy="14" r="1" fill="var(--circuit-dot)" />
      </pattern>
    </defs>
  );
}

function Trace({ from, to, active }: { from: Vec2; to: Vec2; active: boolean }) {
  const mx = (from.x + to.x) / 2;
  const d = `M ${from.x} ${from.y} C ${mx} ${from.y}, ${mx} ${to.y}, ${to.x} ${to.y}`;
  const dash = 10, gap = 120;
  return (
    <g>
      {/* Base track */}
      <path d={d} fill="none"
        stroke={active ? "rgba(34,197,94,0.18)" : "var(--circuit-trace-idle)"}
        strokeWidth={active ? 2 : 1} />
      {/* Glow layer for active */}
      {active && (
        <path d={d} fill="none" stroke="rgba(34,197,94,0.08)" strokeWidth="6" />
      )}
      {/* Travelling pulse */}
      {active && (
        <path d={d} fill="none" stroke="#22c55e" strokeWidth="2"
          strokeDasharray={`${dash} ${gap}`} strokeLinecap="round"
          style={{ filter: "drop-shadow(0 0 3px rgba(34,197,94,0.9))" }}>
          <animate attributeName="stroke-dashoffset" from={dash + gap} to="0" dur="1.6s" repeatCount="indefinite" />
        </path>
      )}
    </g>
  );
}

function HubCard({ state, ops, pos, hovered }: { state: StateRead; ops: SimulationSummary[]; pos: Vec2; hovered: boolean }) {
  const W = 220, H = 108;
  const active = ops.filter((s) => isActive(s.status)).length;
  const completed = ops.filter((s) => s.status === "completed").length;
  const isLive = active > 0;

  return (
    <Link
      href={`/dashboard/${state.id}?from=operations`}
      className={isLive ? "circuit-card-active" : ""}
      style={{
        position: "absolute", left: pos.x - W / 2, top: pos.y - H / 2, width: W, height: H,
        borderRadius: 16, overflow: "hidden",
        background: isLive
          ? "linear-gradient(145deg, color-mix(in srgb, var(--status-running) 10%, transparent) 0%, var(--circuit-card-bg-lit) 60%)"
          : "var(--circuit-card-bg-lit)",
        border: `1px solid ${isLive ? "color-mix(in srgb, var(--status-running) 55%, transparent)" : "var(--circuit-card-border-lit)"}`,
        boxShadow: isLive
          ? "0 0 0 1px color-mix(in srgb, var(--status-running) 16%, transparent), 0 0 40px color-mix(in srgb, var(--status-running) 22%, transparent), 0 8px 32px rgba(0,0,0,0.2)"
          : "0 4px 24px rgba(0,0,0,0.16)",
        display: "flex", flexDirection: "column", padding: "14px 17px 15px", gap: 0,
        textDecoration: "none",
        transition: "transform 0.2s cubic-bezier(0.16,1,0.3,1), box-shadow 0.2s",
        backdropFilter: "blur(16px)",
        pointerEvents: "all", zIndex: 2,
      }}
      onMouseEnter={(e) => {
        const el = e.currentTarget as HTMLElement;
        el.style.transform = "scale(1.045) translateY(-2px)";
        el.style.boxShadow = isLive
          ? "0 0 0 1px color-mix(in srgb, var(--status-running) 26%, transparent), 0 0 60px color-mix(in srgb, var(--status-running) 32%, transparent), 0 16px 48px rgba(0,0,0,0.28)"
          : "0 12px 40px rgba(0,0,0,0.24)";
      }}
      onMouseLeave={(e) => {
        const el = e.currentTarget as HTMLElement;
        el.style.transform = "";
        el.style.boxShadow = isLive
          ? "0 0 0 1px color-mix(in srgb, var(--status-running) 16%, transparent), 0 0 40px color-mix(in srgb, var(--status-running) 22%, transparent), 0 8px 32px rgba(0,0,0,0.2)"
          : "0 4px 24px rgba(0,0,0,0.16)";
      }}
    >
      {/* Scan line on active */}
      {isLive && (
        <div style={{
          position: "absolute", left: 0, right: 0, top: 0, height: 2, zIndex: 10,
          background: "linear-gradient(90deg, transparent 0%, rgba(34,197,94,0.7) 40%, rgba(34,197,94,0.9) 50%, rgba(34,197,94,0.7) 60%, transparent 100%)",
          animation: "circuit-scan 3.5s ease-in-out infinite",
          pointerEvents: "none",
        }} />
      )}

      {/* Ping ring behind card (drawn outside, absolute to parent) */}
      {isLive && (
        <span className="circuit-ping" style={{
          position: "absolute", inset: -1, borderRadius: 17, zIndex: -1, pointerEvents: "none",
          border: "1.5px solid color-mix(in srgb, var(--status-running) 55%, transparent)",
        }} />
      )}

      {/* Header row: badge + live dot */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
        <div style={{
          display: "inline-flex", alignItems: "center", gap: 4,
          background: isLive ? "color-mix(in srgb, var(--status-running) 12%, transparent)" : "rgba(var(--fg-rgb),0.06)",
          border: `1px solid ${isLive ? "color-mix(in srgb, var(--status-running) 35%, transparent)" : "rgba(var(--fg-rgb),0.1)"}`,
          borderRadius: 6, padding: "2px 7px 2px 5px",
        }}>
          {/* CPU/chip icon */}
          <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke={isLive ? "var(--status-running)" : "currentColor"} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ color: "var(--circuit-text-muted)", flexShrink: 0 }}>
            <rect x="7" y="7" width="10" height="10" rx="1"/>
            <path d="M10 7V4M14 7V4M10 20v-3M14 20v-3M7 10H4M7 14H4M20 10h-3M20 14h-3"/>
          </svg>
          <span style={{ fontSize: 8, fontWeight: 700, letterSpacing: "0.1em", textTransform: "uppercase", color: isLive ? "var(--status-running)" : "var(--circuit-text-muted)" }}>
            Model
          </span>
        </div>
        {isLive && (
          <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
            <span style={{ fontSize: 9, fontWeight: 600, color: "var(--status-running)", letterSpacing: "0.05em" }}>LIVE</span>
            <span className="animate-pulse" style={{ width: 6, height: 6, borderRadius: "50%", background: "var(--status-running)", boxShadow: "0 0 8px var(--status-running)", display: "inline-block" }} />
          </div>
        )}
      </div>

      {/* Model name */}
      <span style={{ fontSize: 14, fontWeight: 700, color: "var(--circuit-text-primary)", lineHeight: 1.25, letterSpacing: "-0.015em", flex: 1 }}>
        {state.name}
      </span>

      {/* Footer */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginTop: 8 }}>
        <span style={{ fontSize: 10, color: "var(--circuit-text-muted)" }}>
          {ops.length} operation{ops.length !== 1 ? "s" : ""}
          {completed > 0 ? ` · ${completed} done` : ""}
        </span>
        {isLive && (
          <span style={{ fontSize: 10, fontWeight: 600, color: "var(--status-running)" }}>{active} running</span>
        )}
      </div>
    </Link>
  );
}

function OpCard({ sim, pos }: { sim: SimulationSummary; pos: Vec2 }) {
  const done = completedSteps(sim);
  const tc = sim.time_config;
  const active = isActive(sim.status);
  const muted = sim.status === "completed" || sim.status === "failed" || sim.status === "cancelled";
  const progress = sim.steps > 0 ? done / sim.steps : 0;
  const color = statusColor(sim.status);
  const cadence = tc ? (UNIT_LABELS[tc.timestep_unit] ?? tc.timestep_unit) : "Manual";
  const displayText = sim.name || `${cadence} — ${sim.steps} steps`;
  const W = Math.max(186, Math.min(320, displayText.length * 9 + 40));
  const H = 116;

  const statusLabel: Record<string, string> = {
    running: "Running", pending: "Scheduled", completed: "Complete",
    failed: "Failed", cancelled: "Stopped",
  };

  return (
    <Link
      href={`/dashboard/operations/${sim.id}`}
      style={{
        position: "absolute", left: pos.x - W / 2, top: pos.y - H / 2, width: W, height: H,
        borderRadius: 12, overflow: "hidden",
        background: active
          ? `linear-gradient(145deg, color-mix(in srgb, ${color} 6%, transparent) 0%, var(--circuit-card-bg) 70%)`
          : "var(--circuit-card-bg)",
        border: `1px solid ${active ? `color-mix(in srgb, ${color} 45%, transparent)` : muted ? "var(--circuit-card-border)" : "var(--circuit-card-border-lit)"}`,
        boxShadow: active
          ? `0 0 0 1px color-mix(in srgb, ${color} 10%, transparent), 0 0 24px color-mix(in srgb, ${color} 18%, transparent), 0 4px 16px rgba(0,0,0,0.22)`
          : "0 2px 16px rgba(0,0,0,0.18)",
        display: "flex", flexDirection: "column",
        padding: "13px 15px 14px", gap: 0,
        opacity: muted ? 0.6 : 1,
        textDecoration: "none",
        transition: "transform 0.18s cubic-bezier(0.16,1,0.3,1), box-shadow 0.18s, opacity 0.18s",
        backdropFilter: "blur(10px)",
        pointerEvents: "all", zIndex: 2,
      }}
      onMouseEnter={(e) => {
        const el = e.currentTarget as HTMLElement;
        el.style.transform = "scale(1.04) translateY(-2px)";
        el.style.boxShadow = active
          ? `0 0 0 1px color-mix(in srgb, ${color} 20%, transparent), 0 0 36px color-mix(in srgb, ${color} 28%, transparent), 0 12px 32px rgba(0,0,0,0.28)`
          : "0 8px 28px rgba(0,0,0,0.22)";
      }}
      onMouseLeave={(e) => {
        const el = e.currentTarget as HTMLElement;
        el.style.transform = "";
        el.style.boxShadow = active
          ? `0 0 0 1px color-mix(in srgb, ${color} 10%, transparent), 0 0 24px color-mix(in srgb, ${color} 18%, transparent), 0 4px 16px rgba(0,0,0,0.22)`
          : "0 2px 16px rgba(0,0,0,0.18)";
      }}
    >
      {/* Header: operation badge + status pill */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
        {/* Operation badge */}
        <div style={{
          display: "inline-flex", alignItems: "center", gap: 4,
          background: "var(--chip-bg)",
          border: "1px solid var(--chip-border)",
          borderRadius: 5, padding: "2px 6px 2px 5px",
        }}>
          <svg width="8" height="8" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" style={{ color: "var(--chip-fg)" }}>
            <circle cx="12" cy="12" r="3"/><path d="M12 1v4M12 19v4M4.22 4.22l2.83 2.83M16.95 16.95l2.83 2.83M1 12h4M19 12h4M4.22 19.78l2.83-2.83M16.95 7.05l2.83-2.83"/>
          </svg>
          <span style={{ fontSize: 8, fontWeight: 700, letterSpacing: "0.1em", textTransform: "uppercase", color: "var(--chip-fg)" }}>
            Operation
          </span>
        </div>

        {/* Status pill */}
        <div style={{
          display: "inline-flex", alignItems: "center", gap: 4,
          background: `color-mix(in srgb, ${color} 12%, transparent)`,
          border: `1px solid color-mix(in srgb, ${color} 32%, transparent)`,
          borderRadius: 20, padding: "2px 7px",
        }}>
          <StatusDot status={sim.status} size={4} />
          <span style={{ fontSize: 8, fontWeight: 700, color, letterSpacing: "0.06em" }}>
            {statusLabel[sim.status] ?? sim.status}
          </span>
        </div>
      </div>

      {/* Name / Cadence */}
      <div style={{ fontSize: 13, fontWeight: 700, color: "var(--fg)", letterSpacing: "-0.01em", lineHeight: 1.2, marginBottom: 2, whiteSpace: "nowrap" }}>
        {sim.name || `${cadence} — ${sim.steps} steps`}
      </div>
      {sim.name && (
        <div style={{ fontSize: 9, color: "var(--circuit-text-muted)", marginBottom: 6 }}>
          {cadence} — {sim.steps} steps total
        </div>
      )}

      {/* Progress bar */}
      <div style={{ height: 4, background: "rgba(var(--fg-rgb),0.07)", borderRadius: 2, overflow: "hidden", marginBottom: 7 }}>
        <div
          className={active && progress > 0 && progress < 1 ? "circuit-shimmer-bar" : ""}
          style={{
            width: `${Math.max(progress * 100, progress > 0 ? 4 : 0)}%`,
            height: "100%", borderRadius: 2, transition: "width 0.6s cubic-bezier(0.16,1,0.3,1)",
            background: active ? color : muted ? "rgba(var(--fg-rgb),0.18)" : color,
            color: active ? color : undefined,
          }}
        />
      </div>

      {/* Footer: step count + next tick */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <span style={{ fontFamily: "monospace", fontSize: 10, fontWeight: 600, color: "var(--circuit-text-secondary)", letterSpacing: "0.02em" }}>
          {done}<span style={{ opacity: 0.45 }}> of {sim.steps} steps</span>
        </span>
        {active && tc
          ? <Ticker tc={tc} done={done} small />
          : sim.status === "completed"
            ? <span style={{ fontSize: 9, fontWeight: 600, color: "var(--status-completed)" }}>Completed</span>
            : sim.created_at
              ? <span style={{ fontSize: 9, color: "var(--circuit-text-muted)" }}>{fmtDate(sim.created_at)}</span>
              : null}
      </div>
    </Link>
  );
}

function ActionsBadge({ pos, actions, opId }: { pos: Vec2; actions: ActionRead[]; opId: number }) {
  const [open, setOpen] = useState(false);
  const hasPending = actions.some((a) => a.status === "pending_approval");
  const badgeColor = hasPending ? "rgba(251,146,60,0.9)" : "var(--circuit-text-muted)";
  const badgeBg = hasPending ? "rgba(251,146,60,0.15)" : "rgba(var(--fg-rgb),0.08)";
  const badgeBorder = hasPending ? "rgba(251,146,60,0.35)" : "rgba(var(--fg-rgb),0.14)";

  return (
    <div style={{ position: "absolute", left: pos.x + OP_W / 2 - 10, top: pos.y - OP_H / 2 - 8, zIndex: 5, pointerEvents: "all" }}>
      <button
        type="button"
        onClick={(e) => { e.preventDefault(); e.stopPropagation(); setOpen((v) => !v); }}
        style={{
          display: "flex", alignItems: "center", justifyContent: "center",
          minWidth: 18, height: 18, borderRadius: 6, padding: "0 5px",
          fontSize: 8, fontWeight: 800, letterSpacing: "0.04em",
          background: "var(--bg-raised)", border: `1px solid ${badgeBorder}`, color: badgeColor,
          cursor: "pointer",
          boxShadow: hasPending ? `0 0 8px rgba(251,146,60,0.25)` : "none",
          backdropFilter: "blur(8px)",
        }}
      >
        {actions.length}
      </button>

      {open && (
        <>
          {/* click-away */}
          <div style={{ position: "fixed", inset: 0, zIndex: 4 }} onClick={() => setOpen(false)} />
          <div style={{
            position: "absolute", right: 0, top: 24, zIndex: 10,
            minWidth: 220,
            background: "var(--bg-raised)",
            border: "1px solid var(--circuit-card-border-lit)",
            borderRadius: 8, overflow: "hidden",
            boxShadow: "0 4px 20px rgba(0,0,0,0.28)",
          }}>
            {actions.map((action, i) => {
              const isPending = action.status === "pending_approval";
              const dotColor = isPending ? "rgba(251,146,60,0.9)"
                : action.status === "executed" ? "var(--status-completed)"
                : action.status === "failed" ? "var(--status-failed)"
                : "rgba(var(--fg-rgb),0.25)";
              return (
                <Link
                  key={action.id}
                  href={`/dashboard/operations/${opId}`}
                  onClick={() => setOpen(false)}
                  style={{
                    display: "flex", alignItems: "center", gap: 8,
                    padding: "7px 12px",
                    borderBottom: i < actions.length - 1 ? "1px solid rgba(var(--fg-rgb),0.05)" : "none",
                    textDecoration: "none",
                    transition: "background 0.12s",
                  }}
                  onMouseEnter={(e) => { (e.currentTarget as HTMLElement).style.background = "var(--circuit-row-hover)"; }}
                  onMouseLeave={(e) => { (e.currentTarget as HTMLElement).style.background = "transparent"; }}
                >
                  <span style={{ width: 5, height: 5, borderRadius: "50%", background: dotColor, flexShrink: 0, boxShadow: isPending ? `0 0 5px ${dotColor}` : "none" }} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 10, fontWeight: 600, color: "var(--fg)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                      {action.name}
                    </div>
                    <div style={{ fontSize: 8, color: "var(--circuit-text-muted)", marginTop: 1 }}>
                      {String((action.config as Record<string, unknown>)?.method ?? "POST")} · {action.status}
                    </div>
                  </div>
                  {isPending && (
                    <span style={{ fontSize: 7, fontWeight: 700, letterSpacing: "0.06em", textTransform: "uppercase", color: "rgba(251,146,60,0.9)", flexShrink: 0 }}>
                      Pending
                    </span>
                  )}
                </Link>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}

function CanvasStatusBar({ states, opsByState }: { states: StateRead[]; opsByState: Record<number, SimulationSummary[]> }) {
  const [expanded, setExpanded] = useState(false);
  const allOps = states.flatMap((s) => opsByState[s.id] ?? []);
  const active = allOps.filter((o) => isActive(o.status));
  const totalActive = active.length;
  const isLive = totalActive > 0;
  const hasMultiple = allOps.length > 1;

  // Ops sorted: active first, then by created_at desc
  const sortedOps = [...allOps].sort((a, b) => {
    if (isActive(a.status) && !isActive(b.status)) return -1;
    if (!isActive(a.status) && isActive(b.status)) return 1;
    return new Date(b.created_at ?? 0).getTime() - new Date(a.created_at ?? 0).getTime();
  });

  return (
    <div style={{ position: "absolute", left: 16, bottom: 16, zIndex: 2, pointerEvents: "all" }}>
      {/* Dropdown list — appears above the pill */}
      {expanded && hasMultiple && (
        <div style={{
          marginBottom: 6,
          background: "var(--circuit-card-bg-lit)",
          border: "1px solid var(--circuit-card-border-lit)",
          borderRadius: 8,
          backdropFilter: "blur(12px)",
          boxShadow: "0 4px 20px rgba(0,0,0,0.22)",
          overflow: "hidden",
          maxHeight: 220,
          overflowY: "auto",
          minWidth: 280,
        }}>
          {sortedOps.map((op, i) => {
            const color = statusColor(op.status);
            const active = isActive(op.status);
            const tc = op.time_config as TimeConfig | null;
            const done = completedSteps(op);
            return (
              <Link
                key={op.id}
                href={`/dashboard/operations/${op.id}`}
                style={{
                  display: "flex", alignItems: "center", gap: 8,
                  padding: "7px 12px",
                  borderBottom: i < sortedOps.length - 1 ? "1px solid rgba(var(--fg-rgb),0.05)" : "none",
                  textDecoration: "none",
                  transition: "background 0.12s",
                }}
                onMouseEnter={(e) => { (e.currentTarget as HTMLElement).style.background = "var(--circuit-row-hover)"; }}
                onMouseLeave={(e) => { (e.currentTarget as HTMLElement).style.background = "transparent"; }}
              >
                <StatusDot status={op.status} size={5} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 10, fontWeight: 600, color: "var(--fg)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                    {op.name || operationLabel(op)}
                  </div>
                  {active && tc
                    ? <Ticker tc={tc} done={done} small />
                    : <span style={{ fontSize: 9, color: "var(--circuit-text-muted)" }}>{done} of {op.steps} steps</span>
                  }
                </div>
                <span style={{ fontSize: 8, fontWeight: 700, letterSpacing: "0.05em", textTransform: "uppercase", color, flexShrink: 0 }}>
                  {op.status}
                </span>
              </Link>
            );
          })}
        </div>
      )}

      {/* Status pill */}
      <button
        type="button"
        onClick={() => hasMultiple && setExpanded((v) => !v)}
        style={{
          display: "flex", alignItems: "center", gap: 8,
          background: "var(--circuit-card-bg-lit)",
          border: `1px solid ${isLive ? "color-mix(in srgb, var(--status-running) 30%, transparent)" : "var(--circuit-card-border-lit)"}`,
          borderRadius: 8, padding: "5px 10px",
          backdropFilter: "blur(12px)",
          boxShadow: isLive ? "0 0 16px color-mix(in srgb, var(--status-running) 10%, transparent)" : "0 2px 8px rgba(0,0,0,0.12)",
          cursor: hasMultiple ? "pointer" : "default",
          transition: "border-color 0.15s",
        }}
      >
        {/* Live indicator */}
        <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
          {isLive
            ? <span className="animate-pulse" style={{ width: 5, height: 5, borderRadius: "50%", background: "var(--status-running)", boxShadow: "0 0 6px var(--status-running)", display: "inline-block", flexShrink: 0 }} />
            : <span style={{ width: 5, height: 5, borderRadius: "50%", background: "var(--circuit-card-border)", display: "inline-block", flexShrink: 0 }} />
          }
          <span style={{ fontSize: 9, fontWeight: 700, letterSpacing: "0.06em", color: isLive ? "var(--status-running)" : "var(--circuit-text-muted)", textTransform: "uppercase", whiteSpace: "nowrap" }}>
            {isLive ? `${totalActive} operation${totalActive !== 1 ? "s" : ""} running` : "Standing by"}
          </span>
        </div>

        {allOps.length > 0 && (
          <>
            <span style={{ width: 1, height: 10, background: "rgba(var(--fg-rgb),0.1)", flexShrink: 0 }} />
            <span style={{ fontSize: 9, color: "var(--circuit-text-muted)", whiteSpace: "nowrap" }}>
              {allOps.length} operation{allOps.length !== 1 ? "s" : ""} · {states.length} model{states.length !== 1 ? "s" : ""}
            </span>
          </>
        )}

        {hasMultiple && (
          <svg width="8" height="8" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"
            style={{ color: "var(--circuit-text-muted)", transform: expanded ? "rotate(180deg)" : "none", transition: "transform 0.15s", flexShrink: 0 }}>
            <polyline points="6 9 12 15 18 9" />
          </svg>
        )}
      </button>
    </div>
  );
}

function CircuitEmpty({ hasModels }: { hasModels: boolean }) {
  return (
    <div style={{ position: "absolute", inset: 0, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 28, pointerEvents: "none" }}>
      <svg width="160" height="160" viewBox="0 0 160 160" fill="none" style={{ overflow: "visible" }}>
        {[0, 0.9, 1.8].map((delay, i) => (
          <circle key={i} cx="80" cy="80" r="28" stroke="var(--circuit-card-border-lit)" strokeWidth="1">
            <animate attributeName="r" values="28;72" dur="2.7s" begin={`${delay}s`} repeatCount="indefinite" calcMode="spline" keySplines="0.4 0 0.6 1" />
            <animate attributeName="opacity" values="0.55;0" dur="2.7s" begin={`${delay}s`} repeatCount="indefinite" calcMode="spline" keySplines="0.4 0 0.6 1" />
          </circle>
        ))}
        <circle cx="80" cy="80" r="50" stroke="var(--circuit-trace-idle)" strokeWidth="0.75" strokeDasharray="5 7" />
        <circle cx="80" cy="30" r="3.5" fill="var(--circuit-card-border-lit)">
          <animateTransform attributeName="transform" type="rotate" from="0 80 80" to="360 80 80" dur="6s" repeatCount="indefinite" />
        </circle>
        <circle cx="80" cy="30" r="3.5" fill="var(--circuit-card-border)">
          <animateTransform attributeName="transform" type="rotate" from="180 80 80" to="540 80 80" dur="9s" repeatCount="indefinite" />
        </circle>
        <circle cx="80" cy="80" r="28" fill="var(--circuit-card-bg-lit)" stroke="var(--circuit-card-border-lit)" strokeWidth="1" />
        <circle cx="80" cy="80" r="20" stroke="var(--circuit-card-border)" strokeWidth="0.75" strokeDasharray="3 5" />
        <line x1="80" y1="80" x2="80" y2="67" stroke="var(--circuit-text-secondary)" strokeWidth="1.75" strokeLinecap="round">
          <animateTransform attributeName="transform" type="rotate" from="0 80 80" to="360 80 80" dur="10s" repeatCount="indefinite" />
        </line>
        <line x1="80" y1="80" x2="89" y2="84" stroke="var(--circuit-text-muted)" strokeWidth="1.25" strokeLinecap="round">
          <animateTransform attributeName="transform" type="rotate" from="0 80 80" to="360 80 80" dur="60s" repeatCount="indefinite" />
        </line>
        <circle cx="80" cy="80" r="2.5" fill="var(--circuit-text-secondary)" />
      </svg>
      <div className="text-center space-y-2" style={{ pointerEvents: "all" }}>
        <p className="text-[14px] font-semibold tracking-tight" style={{ color: "var(--circuit-text-secondary)" }}>
          {hasModels ? "No operations yet" : "No models yet"}
        </p>
        <p className="text-[11px] leading-relaxed" style={{ color: "var(--circuit-text-muted)", maxWidth: 220 }}>
          {hasModels
            ? "Hit + on any model in the sidebar to schedule a recurring simulation"
            : "Build a model first, then schedule operations to run it automatically over time"}
        </p>
        {!hasModels && (
          <Link href="/dashboard"
            className="inline-flex items-center gap-1.5 mt-2 px-3.5 py-1.5 rounded-lg text-[12px] font-semibold"
            style={{ color: "var(--circuit-text-secondary)", background: "var(--circuit-card-bg-lit)", border: "1px solid var(--circuit-card-border-lit)", pointerEvents: "all" }}>
            Go to models
          </Link>
        )}
      </div>
    </div>
  );
}

const HUB_W = 220, HUB_H = 108, OP_W = 186, OP_H = 116, CANVAS_PAD = 120;
const MIN_ZOOM = 0.1, MAX_ZOOM = 3, ZOOM_STEP = 0.12;

/* ═══════════════════════════════════════════════════
   COMPARE VIEW
   ═══════════════════════════════════════════════════ */

const COMPARE_COLORS = [
  "#34d399", "#818cf8", "#d4a843", "#f87171",
  "#38bdf8", "#a78bfa", "#fb923c", "#2dd4bf",
];

const MAX_COMPARE = 5;

type SimCache = { opId: number; opLabel: string; stateName: string; history: Record<string, number[]> } | "loading" | "error";
type CompareSlot = { stateId: number; opId: number };

function toFlat(raw: unknown[]): number[] {
  return raw.map((v) => {
    if (typeof v === "number") return v;
    if (Array.isArray(v)) { const a = v as number[]; return a.reduce((s, x) => s + x, 0) / (a.length || 1); }
    return Number(v);
  });
}

function varianceOf(arr: number[]): number {
  if (!arr.length) return 0;
  const m = arr.reduce((s, x) => s + x, 0) / arr.length;
  return arr.reduce((s, x) => s + (x - m) ** 2, 0) / arr.length;
}

function MiniDot({ color, glow }: { color: string; glow?: boolean }) {
  return (
    <span style={{
      width: 8, height: 8, borderRadius: "50%", flexShrink: 0,
      background: color,
      boxShadow: glow ? `0 0 6px ${color}99` : undefined,
      display: "inline-block",
    }} />
  );
}

function CompareView({ states, opsByState }: { states: StateRead[]; opsByState: Record<number, SimulationSummary[]> }) {
  const [slots, setSlots] = useState<CompareSlot[]>([]);
  const [cache, setCache] = useState<Record<number, SimCache>>({});
  const [activeVar, setActiveVar] = useState<string | null>(null);
  const [hiddenOpIds, setHiddenOpIds] = useState<Set<number>>(new Set());
  const toggleSeries = (opId: number) => setHiddenOpIds(prev => { const next = new Set(prev); next.has(opId) ? next.delete(opId) : next.add(opId); return next; });
  const [isMobile, setIsMobile] = useState(false);
  const [panelOpen, setPanelOpen] = useState(true);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width ?? window.innerWidth;
      const mobile = w < 640;
      setIsMobile(mobile);
      if (mobile) setPanelOpen(false);
      else setPanelOpen(true);
    });
    ro.observe(el);
    const mobile = (el.clientWidth || window.innerWidth) < 640;
    setIsMobile(mobile);
    if (mobile) setPanelOpen(false);
    return () => ro.disconnect();
  }, []);

  const modelsWithOps = states.filter((s) => (opsByState[s.id] ?? []).length > 0);
  const usedOpIds = new Set(slots.map((s) => s.opId));
  // A model appears in the add-panel if it has at least one op not already in a slot
  const addable = modelsWithOps.filter((s) =>
    (opsByState[s.id] ?? []).some((o) => !usedOpIds.has(o.id))
  );
  // Duplicate stateIds — used to decide whether to show op label in the chart/cards
  const stateIdCounts = slots.reduce<Record<number, number>>((acc, s) => {
    acc[s.stateId] = (acc[s.stateId] ?? 0) + 1;
    return acc;
  }, {});

  const fetchOp = useCallback(async (opId: number, stateName: string, opLabel: string) => {
    setCache((prev) => ({ ...prev, [opId]: "loading" }));
    try {
      const res = await getSimulation({ path: { simulation_id: opId } });
      const sim = res.data as SimulationRead;
      const rawHist = ((sim.results as Record<string, unknown> | null)?.history ?? {}) as Record<string, unknown[]>;
      const history: Record<string, number[]> = {};
      for (const [k, v] of Object.entries(rawHist)) {
        if (!k.startsWith("_")) history[k] = toFlat(v);
      }
      setCache((prev) => ({ ...prev, [opId]: { opId, opLabel, stateName, history } }));
    } catch {
      setCache((prev) => ({ ...prev, [opId]: "error" }));
    }
  }, []);

  function addModel(stateId: number) {
    if (slots.length >= MAX_COMPARE) return;
    const ops = opsByState[stateId] ?? [];
    // Pick first unused completed op, then first unused op of any status
    const bestOp =
      ops.find((o) => o.status === "completed" && !usedOpIds.has(o.id)) ??
      ops.find((o) => !usedOpIds.has(o.id));
    if (!bestOp) return;
    const state = states.find((s) => s.id === stateId);
    setSlots((prev) => [...prev, { stateId, opId: bestOp.id }]);
    if (!cache[bestOp.id] || cache[bestOp.id] === "error") {
      void fetchOp(bestOp.id, state?.name ?? "", operationLabel(bestOp));
    }
    if (isMobile) setPanelOpen(false);
  }

  function removeSlot(opId: number) {
    setSlots((prev) => prev.filter((s) => s.opId !== opId));
  }

  function changeOp(slotIdx: number, opId: number) {
    const slot = slots[slotIdx];
    if (!slot) return;
    setSlots((prev) => prev.map((s, i) => i === slotIdx ? { ...s, opId } : s));
    const state = states.find((s) => s.id === slot.stateId);
    const op = (opsByState[slot.stateId] ?? []).find((o) => o.id === opId);
    if (op && (!cache[opId] || cache[opId] === "error")) {
      void fetchOp(opId, state?.name ?? "", operationLabel(op));
    }
  }

  // Loaded slot entries — null for loading/error; color derived from slot index so it matches LineChart trace index
  const loadedSlots = slots
    .map((slot, i) => {
      const entry = cache[slot.opId];
      if (!entry || entry === "loading" || entry === "error") return null;
      const state = states.find((s) => s.id === slot.stateId);
      const op = (opsByState[slot.stateId] ?? []).find((o) => o.id === slot.opId);
      return {
        slotIdx: i,
        stateId: slot.stateId,
        opId: slot.opId,
        stateName: state?.name ?? entry.stateName,
        opLabel: op ? operationLabel(op) : entry.opLabel,
        history: entry.history,
        color: COMPARE_COLORS[i % COMPARE_COLORS.length],
      };
    })
    .filter((e): e is NonNullable<typeof e> => e !== null);

  const anyLoading = slots.some((s) => cache[s.opId] === "loading");

  // Only use slots that actually have recorded history (pending ops have 0 steps → empty history)
  const slotsWithData = loadedSlots.filter((m) => Object.keys(m.history).length > 0);
  const hasNoDataSlots = loadedSlots.length > 0 && slotsWithData.length < loadedSlots.length;

  const commonVars = slotsWithData.length >= 2
    ? Object.keys(slotsWithData[0].history)
        .filter((v) => slotsWithData.every((m) => v in m.history))
        .sort((a, b) => {
          const avg = (v: string) => slotsWithData.reduce((s, m) => s + varianceOf(m.history[v]), 0) / slotsWithData.length;
          return avg(b) - avg(a);
        })
        .slice(0, 20)
    : slotsWithData.length === 1
      ? Object.keys(slotsWithData[0].history)
          .sort((a, b) => varianceOf(slotsWithData[0].history[b]) - varianceOf(slotsWithData[0].history[a]))
          .slice(0, 20)
      : [];

  const displayVar = activeVar && commonVars.includes(activeVar) ? activeVar : (commonVars[0] ?? null);

  // Pad series to slot count so chart trace indices match slot indices (colors stay aligned)
  const series: Series[] = displayVar
    ? slots.map((slot, i) => {
        const entry = cache[slot.opId];
        const state = states.find((s) => s.id === slot.stateId);
        const modelName = state?.name ?? (entry && entry !== "loading" && entry !== "error" ? entry.stateName : "");
        const isDuplicated = (stateIdCounts[slot.stateId] ?? 0) > 1;
        const opLabel = entry && entry !== "loading" && entry !== "error" ? entry.opLabel : "";
        const label = isDuplicated ? `${modelName} · ${opLabel}` : modelName;
        if (!entry || entry === "loading" || entry === "error") {
          return { name: label, values: [] };
        }
        return { name: label, values: hiddenOpIds.has(slot.opId) ? [] : ((entry as Exclude<SimCache, "loading" | "error">).history[displayVar] ?? []) };
      })
    : [];

  const readyToChart = !anyLoading && slotsWithData.length >= 1 && commonVars.length > 0 && displayVar !== null;

  return (
    <div ref={rootRef} className="absolute inset-0 flex" style={{ background: "var(--bg)" }}>

      {/* Mobile backdrop */}
      {isMobile && panelOpen && (
        <div
          onClick={() => setPanelOpen(false)}
          style={{
            position: "absolute", inset: 0, zIndex: 19,
            background: "rgba(0,0,0,0.72)", backdropFilter: "blur(4px)",
          }}
        />
      )}

      {/* ══════════════════════════════════════
          LEFT PANEL — model selector
         ══════════════════════════════════════ */}
      <div style={{
        width: 248, flexShrink: 0, height: "100%",
        borderRight: "1px solid var(--circuit-card-border)",
        display: "flex", flexDirection: "column",
        background: "var(--circuit-sidebar-bg)",
        // Mobile: slide in as overlay
        ...(isMobile ? {
          position: "absolute", top: 0, left: 0, bottom: 0,
          zIndex: 20,
          width: "min(88vw, 280px)",
          background: "var(--bg-surface)",
          transform: panelOpen ? "translateX(0)" : "translateX(-100%)",
          transition: "transform 0.26s cubic-bezier(0.16,1,0.3,1)",
          boxShadow: panelOpen ? "4px 0 32px rgba(0,0,0,0.45)" : "none",
        } : {}),
      }}>
        {/* Header */}
        <div style={{ padding: "16px 16px 12px", borderBottom: "1px solid var(--circuit-row-border)", flexShrink: 0 }}>
          <div className="flex items-center justify-between mb-0.5">
            <p style={{ fontSize: 9, fontWeight: 700, letterSpacing: "0.08em", textTransform: "uppercase", color: "var(--circuit-text-muted)" }}>
              Compare models
            </p>
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <span style={{
                fontSize: 9, fontWeight: 700, padding: "2px 7px", borderRadius: 20,
                background: slots.length > 0 ? "rgba(var(--fg-rgb),0.07)" : "transparent",
                border: slots.length > 0 ? "1px solid rgba(var(--fg-rgb),0.12)" : "1px solid transparent",
                color: "var(--circuit-text-muted)",
              }}>
                {slots.length} / {MAX_COMPARE}
              </span>
              {/* Mobile close button */}
              {isMobile && (
                <button type="button" onClick={() => setPanelOpen(false)}
                  style={{
                    width: 22, height: 22, borderRadius: 6, cursor: "pointer",
                    display: "flex", alignItems: "center", justifyContent: "center",
                    background: "rgba(var(--fg-rgb),0.06)", border: "1px solid rgba(var(--fg-rgb),0.10)",
                    color: "var(--circuit-text-muted)",
                  }}>
                  <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
                    <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
                  </svg>
                </button>
              )}
            </div>
          </div>
          <p style={{ fontSize: 12, fontWeight: 600, color: "var(--circuit-text-secondary)", lineHeight: 1.3, marginTop: 4 }}>
            {slots.length === 0
              ? "Select runs to overlay"
              : slots.length === 1
              ? "Add one more to compare"
              : `Comparing ${slots.length} runs`}
          </p>
        </div>

        {/* Scrollable content */}
        <div className="flex-1 overflow-y-auto" style={{ scrollbarWidth: "thin", scrollbarColor: "var(--circuit-card-border) transparent" }}>

          {/* Selected model cards */}
          {slots.length > 0 && (
            <div style={{ padding: "10px 10px 4px" }}>
              {slots.map((slot, i) => {
                const state = states.find((s) => s.id === slot.stateId);
                const ops = opsByState[slot.stateId] ?? [];
                const color = COMPARE_COLORS[i % COMPARE_COLORS.length];
                const cacheEntry = cache[slot.opId];
                const isLoading = cacheEntry === "loading";
                const isError = cacheEntry === "error";
                const isDuplicated = (stateIdCounts[slot.stateId] ?? 0) > 1;
                // Ops available in the select: current op + ops not used by other slots
                const selectableOps = ops.filter((o) => o.id === slot.opId || !usedOpIds.has(o.id));

                return (
                  <div key={slot.opId} style={{
                    borderRadius: 10, marginBottom: 8, overflow: "hidden",
                    background: `${color}0c`,
                    border: `1px solid ${color}2e`,
                    position: "relative",
                  }}>
                    {/* Colored left accent */}
                    <div style={{
                      position: "absolute", left: 0, top: 0, bottom: 0, width: 3,
                      background: `linear-gradient(180deg, ${color}cc, ${color}55)`,
                    }} />

                    <div style={{ padding: "9px 10px 9px 14px" }}>
                      {/* Row 1: dot + name + ✕ */}
                      <div className="flex items-center gap-2 mb-1.5">
                        <MiniDot color={color} glow />
                        <div className="flex-1 min-w-0">
                          <span style={{
                            display: "block", fontSize: 12, fontWeight: 700,
                            color: "var(--circuit-text-primary)",
                            overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
                          }}>
                            {state?.name ?? `Model ${slot.stateId}`}
                          </span>
                          {isDuplicated && (
                            <span style={{ display: "block", fontSize: 9, color: "var(--circuit-text-muted)", marginTop: 1 }}>
                              {ops.find((o) => o.id === slot.opId) ? operationLabel(ops.find((o) => o.id === slot.opId)!) : ""}
                            </span>
                          )}
                        </div>
                        {isLoading && (
                          <span className="w-3 h-3 border border-current border-t-transparent rounded-full animate-spin flex-shrink-0"
                            style={{ color, borderWidth: 1.5 }} />
                        )}
                        {isError && (
                          <span title="Failed to load" style={{ fontSize: 9, color: "var(--status-failed)", flexShrink: 0, fontWeight: 700 }}>ERR</span>
                        )}
                        <button type="button" onClick={() => removeSlot(slot.opId)}
                          title="Remove"
                          style={{
                            width: 17, height: 17, borderRadius: 5, flexShrink: 0, cursor: "pointer",
                            display: "flex", alignItems: "center", justifyContent: "center",
                            background: "rgba(var(--fg-rgb),0.06)", border: "1px solid rgba(var(--fg-rgb),0.10)",
                            color: "var(--circuit-text-muted)", transition: "all 0.12s",
                          }}
                          onMouseEnter={(e) => {
                            (e.currentTarget as HTMLElement).style.background = "rgba(248,113,113,0.14)";
                            (e.currentTarget as HTMLElement).style.borderColor = "rgba(248,113,113,0.3)";
                            (e.currentTarget as HTMLElement).style.color = "#f87171";
                          }}
                          onMouseLeave={(e) => {
                            (e.currentTarget as HTMLElement).style.background = "rgba(var(--fg-rgb),0.06)";
                            (e.currentTarget as HTMLElement).style.borderColor = "rgba(var(--fg-rgb),0.10)";
                            (e.currentTarget as HTMLElement).style.color = "var(--circuit-text-muted)";
                          }}>
                          <svg width="7" height="7" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
                            <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
                          </svg>
                        </button>
                      </div>

                      {/* Row 2: operation selector */}
                      {selectableOps.length > 1 ? (
                        <select
                          value={slot.opId}
                          onChange={(e) => changeOp(i, Number(e.target.value))}
                          style={{
                            width: "100%", fontSize: 10, padding: "3px 6px",
                            background: "var(--circuit-card-bg)",
                            border: "1px solid var(--circuit-card-border)",
                            borderRadius: 6, color: "var(--circuit-text-secondary)",
                            outline: "none", cursor: "pointer",
                          }}>
                          {selectableOps.map((op) => (
                            <option key={op.id} value={op.id}>
                              {operationLabel(op)} — {op.status}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <p style={{ fontSize: 10, color: "var(--circuit-text-muted)" }}>
                          {ops.find((o) => o.id === slot.opId)
                            ? `${operationLabel(ops.find((o) => o.id === slot.opId)!)} — ${ops.find((o) => o.id === slot.opId)!.status}`
                            : "No operation"}
                        </p>
                      )}
                      {/* No-data warning for pending/empty operations */}
                      {!isLoading && !isError && (() => {
                        const entry = cache[slot.opId];
                        const noData = entry && entry !== "loading" && entry !== "error" && Object.keys(entry.history).length === 0;
                        return noData ? (
                          <div style={{
                            display: "flex", alignItems: "center", gap: 5, marginTop: 5,
                            padding: "4px 7px", borderRadius: 6,
                            background: "rgba(245,158,11,0.08)", border: "1px solid rgba(245,158,11,0.20)",
                          }}>
                            <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="rgba(245,158,11,0.85)" strokeWidth="2" strokeLinecap="round">
                              <circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/>
                            </svg>
                            <span style={{ fontSize: 9, color: "rgba(245,158,11,0.85)", fontWeight: 600 }}>
                              This operation has not run any steps yet
                            </span>
                          </div>
                        ) : null;
                      })()}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Divider + available models */}
          {addable.length > 0 && slots.length < MAX_COMPARE && (
            <div style={{ padding: "6px 10px 10px" }}>
              {slots.length > 0 && (
                <p style={{
                  fontSize: 8, fontWeight: 700, letterSpacing: "0.08em", textTransform: "uppercase",
                  color: "var(--circuit-text-muted)", padding: "4px 2px 8px",
                }}>
                  Add to comparison
                </p>
              )}
              <div className="flex flex-col gap-1.5">
                {addable.map((state) => {
                  const ops = opsByState[state.id] ?? [];
                  const unusedOps = ops.filter((o) => !usedOpIds.has(o.id));
                  const nextColor = COMPARE_COLORS[slots.length % COMPARE_COLORS.length];
                  return (
                    <button key={state.id} type="button" onClick={() => addModel(state.id)}
                      style={{
                        display: "flex", alignItems: "center", gap: 9,
                        padding: "8px 10px", borderRadius: 8,
                        background: "var(--circuit-card-bg)", border: "1px solid var(--circuit-card-border)",
                        cursor: "pointer", transition: "all 0.14s", textAlign: "left",
                      }}
                      onMouseEnter={(e) => {
                        const el = e.currentTarget as HTMLElement;
                        el.style.background = `${nextColor}0d`;
                        el.style.borderColor = `${nextColor}35`;
                      }}
                      onMouseLeave={(e) => {
                        const el = e.currentTarget as HTMLElement;
                        el.style.background = "var(--circuit-card-bg)";
                        el.style.borderColor = "var(--circuit-card-border)";
                      }}>
                      <div style={{
                        width: 18, height: 18, borderRadius: 5, flexShrink: 0,
                        display: "flex", alignItems: "center", justifyContent: "center",
                        background: "rgba(var(--fg-rgb),0.06)", border: "1px solid rgba(var(--fg-rgb),0.10)",
                        color: "var(--circuit-text-muted)",
                      }}>
                        <svg width="8" height="8" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
                          <line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>
                        </svg>
                      </div>
                      <div className="flex-1 min-w-0">
                        <p style={{ fontSize: 11, fontWeight: 600, color: "var(--circuit-text-secondary)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {state.name}
                        </p>
                        <p style={{ fontSize: 9, color: "var(--circuit-text-muted)" }}>
                          {unusedOps.length} operation{unusedOps.length !== 1 ? "s" : ""} available to compare
                        </p>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* At capacity */}
          {slots.length === MAX_COMPARE && (
            <div style={{ padding: "6px 16px 12px", textAlign: "center" }}>
              <p style={{ fontSize: 9, color: "var(--circuit-text-muted)" }}>
                Max {MAX_COMPARE} slots. Remove one to add another.
              </p>
            </div>
          )}

          {/* No models with ops at all */}
          {modelsWithOps.length === 0 && (
            <div style={{ padding: "40px 16px", textAlign: "center" }}>
              <p style={{ fontSize: 12, fontWeight: 600, color: "var(--circuit-text-muted)" }}>No operations yet</p>
              <p style={{ fontSize: 10, color: "var(--circuit-text-muted)", opacity: 0.6, marginTop: 4, lineHeight: 1.5 }}>
                Schedule operations on your models, then compare their results here.
              </p>
            </div>
          )}
        </div>
      </div>

      {/* ══════════════════════════════════════
          RIGHT AREA — variable tabs + chart + stat cards
         ══════════════════════════════════════ */}
      <div className="flex-1 flex flex-col overflow-hidden">

        {/* ── EMPTY STATE ── */}
        {slots.length < 2 ? (
          <div style={{
            flex: 1, display: "flex", flexDirection: "column",
            alignItems: "center", justifyContent: "center", gap: 18,
            padding: 32,
          }}>
            {/* Mobile models toggle — shown when panel is closed */}
            {isMobile && !panelOpen && (
              <button type="button" onClick={() => setPanelOpen(true)}
                style={{
                  position: "absolute", top: 12, left: 12,
                  display: "flex", alignItems: "center", gap: 6,
                  padding: "6px 11px", borderRadius: 8, cursor: "pointer",
                  background: "var(--circuit-card-bg-lit)", border: "1px solid var(--circuit-card-border-lit)",
                  color: "var(--circuit-text-secondary)", fontSize: 11, fontWeight: 600,
                }}>
                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="7" y="7" width="10" height="10" rx="1"/>
                  <path d="M10 7V4M14 7V4M10 20v-3M14 20v-3M7 10H4M7 14H4M20 10h-3M20 14h-3"/>
                </svg>
                Models
              </button>
            )}
            <div style={{
              width: 56, height: 56, borderRadius: 16,
              display: "flex", alignItems: "center", justifyContent: "center",
              background: "var(--circuit-card-bg-lit)", border: "1px solid var(--circuit-card-border-lit)",
              color: "var(--circuit-text-muted)",
            }}>
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                <rect x="3" y="3" width="7" height="18" rx="1"/>
                <rect x="14" y="3" width="7" height="18" rx="1"/>
              </svg>
            </div>
            <div style={{ textAlign: "center", maxWidth: 280 }}>
              <p style={{ fontSize: 14, fontWeight: 700, color: "var(--circuit-text-secondary)", marginBottom: 6, letterSpacing: "-0.01em" }}>
                {slots.length === 0 ? "Select two or more operations to compare" : "Add one more operation"}
              </p>
              <p style={{ fontSize: 12, color: "var(--circuit-text-muted)", lineHeight: 1.6 }}>
                {slots.length === 0
                  ? isMobile
                    ? "Tap Models above to pick operations to compare."
                    : "Choose operations from the panel on the left to overlay their results side by side."
                  : `${(states.find((s) => s.id === slots[0].stateId))?.name ?? "Model"} is ready. ${isMobile ? "Tap Models to add one more." : "Pick a second operation to compare trajectories."}`}
              </p>
            </div>
            {slots.length === 0 && modelsWithOps.length > 0 && (
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap", justifyContent: "center", maxWidth: 420 }}>
                {modelsWithOps.slice(0, 4).map((s) => (
                  <button key={s.id} type="button" onClick={() => addModel(s.id)}
                    style={{
                      display: "flex", alignItems: "center", gap: 6,
                      padding: "6px 12px", borderRadius: 20, cursor: "pointer",
                      fontSize: 11, fontWeight: 600, transition: "all 0.14s",
                      background: "var(--circuit-card-bg)",
                      border: "1px solid var(--circuit-card-border-lit)",
                      color: "var(--circuit-text-secondary)",
                    }}
                    onMouseEnter={(e) => {
                      const el = e.currentTarget as HTMLElement;
                      el.style.background = "var(--circuit-card-bg-lit)";
                      el.style.color = "var(--circuit-text-primary)";
                    }}
                    onMouseLeave={(e) => {
                      const el = e.currentTarget as HTMLElement;
                      el.style.background = "var(--circuit-card-bg)";
                      el.style.color = "var(--circuit-text-secondary)";
                    }}>
                    <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" style={{ flexShrink: 0, opacity: 0.6 }}>
                      <line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>
                    </svg>
                    {s.name}
                  </button>
                ))}
              </div>
            )}
          </div>

        /* ── LOADING ── */
        ) : anyLoading ? (
          <div style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 12 }}>
            <div style={{ display: "flex", gap: 6 }}>
              {slots.map((slot, i) => {
                const isLoading = cache[slot.opId] === "loading";
                const color = COMPARE_COLORS[i % COMPARE_COLORS.length];
                return (
                  <div key={slot.opId} style={{
                    width: 8, height: 8, borderRadius: "50%",
                    background: isLoading ? "transparent" : color,
                    border: `2px solid ${color}`,
                    animation: isLoading ? "spin 0.8s linear infinite" : undefined,
                  }} />
                );
              })}
            </div>
            <p style={{ fontSize: 12, color: "var(--circuit-text-muted)" }}>Loading operation data…</p>
          </div>

        /* ── NO DATA / NO SHARED VARIABLES ── */
        ) : commonVars.length === 0 ? (
          <div style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 10, padding: 32 }}>
            {slotsWithData.length < 2 ? (
              <>
                <div style={{
                  width: 44, height: 44, borderRadius: 13, display: "flex", alignItems: "center", justifyContent: "center",
                  background: "rgba(245,158,11,0.10)", border: "1px solid rgba(245,158,11,0.25)", color: "rgba(245,158,11,0.8)",
                }}>
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                    <circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/>
                  </svg>
                </div>
                <p style={{ fontSize: 14, fontWeight: 700, color: "var(--circuit-text-secondary)" }}>Operations haven't run yet</p>
                <p style={{ fontSize: 12, color: "var(--circuit-text-muted)", textAlign: "center", maxWidth: 320, lineHeight: 1.6 }}>
                  {loadedSlots.filter((m) => Object.keys(m.history).length === 0).map((m) => m.stateName).join(" and ")}{" "}
                  {loadedSlots.filter((m) => Object.keys(m.history).length === 0).length === 1 ? "has" : "have"} no recorded steps yet.
                  Comparison is available once the operations start executing.
                </p>
              </>
            ) : (
              <>
                <p style={{ fontSize: 14, fontWeight: 700, color: "var(--circuit-text-secondary)" }}>No shared variables</p>
                <p style={{ fontSize: 12, color: "var(--circuit-text-muted)", textAlign: "center", maxWidth: 300, lineHeight: 1.6 }}>
                  The selected models don't share any variable names. Try models built from the same blueprint.
                </p>
              </>
            )}
          </div>

        /* ── MAIN CONTENT ── */
        ) : (
          <div className="flex-1 flex flex-col" style={{ padding: "16px 20px 20px", overflowY: isMobile ? "auto" : "hidden", overflowX: "hidden" }}>

            {/* Variable tab bar */}
            <div style={{
              display: "flex", alignItems: "center", gap: 8,
              marginBottom: 14, flexShrink: 0,
            }}>
              {/* Mobile: models toggle button */}
              {isMobile && (
                <button type="button" onClick={() => setPanelOpen(true)}
                  style={{
                    flexShrink: 0, display: "flex", alignItems: "center", gap: 5,
                    padding: "4px 9px", borderRadius: 7, cursor: "pointer",
                    background: "var(--circuit-card-bg)", border: "1px solid var(--circuit-card-border-lit)",
                    color: "var(--circuit-text-secondary)", fontSize: 10, fontWeight: 600,
                    transition: "all 0.14s",
                  }}
                  onMouseEnter={(e) => { (e.currentTarget as HTMLElement).style.background = "var(--circuit-card-bg-lit)"; }}
                  onMouseLeave={(e) => { (e.currentTarget as HTMLElement).style.background = "var(--circuit-card-bg)"; }}>
                  <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <rect x="7" y="7" width="10" height="10" rx="1"/>
                    <path d="M10 7V4M14 7V4M10 20v-3M14 20v-3M7 10H4M7 14H4M20 10h-3M20 14h-3"/>
                  </svg>
                  Models
                  {slots.length > 0 && (
                    <span style={{
                      fontSize: 8, fontWeight: 700, padding: "1px 5px", borderRadius: 10,
                      background: "rgba(var(--fg-rgb),0.08)", color: "var(--circuit-text-muted)",
                    }}>
                      {slots.length}
                    </span>
                  )}
                </button>
              )}
              <span style={{
                fontSize: 8, fontWeight: 700, letterSpacing: "0.08em", textTransform: "uppercase",
                color: "var(--circuit-text-muted)", flexShrink: 0, paddingRight: 4,
                borderRight: "1px solid var(--circuit-row-border)",
              }}>
                Variable
              </span>
              <div style={{
                flex: 1, display: "flex", gap: 5, overflowX: "auto",
                scrollbarWidth: "none",
                WebkitOverflowScrolling: "touch",
              } as React.CSSProperties}>
                {commonVars.map((v) => {
                  const isActive = v === displayVar;
                  return (
                    <button key={v} type="button" onClick={() => setActiveVar(v)}
                      style={{
                        flexShrink: 0, padding: "4px 10px", borderRadius: 7,
                        cursor: "pointer", transition: "all 0.14s",
                        fontSize: 11, fontWeight: isActive ? 700 : 500,
                        background: isActive ? "rgba(var(--fg-rgb),0.10)" : "transparent",
                        border: `1px solid ${isActive ? "rgba(var(--fg-rgb),0.22)" : "var(--circuit-card-border)"}`,
                        color: isActive ? "var(--fg)" : "var(--circuit-text-muted)",
                        letterSpacing: isActive ? "-0.01em" : undefined,
                        whiteSpace: "nowrap",
                      }}>
                      {v}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Chart container */}
            {readyToChart && (
              <div style={{
                ...(isMobile ? { height: 380, flexGrow: 0, flexShrink: 0, flexBasis: "auto" } : { flexGrow: 1, flexShrink: 1, flexBasis: 0, minHeight: 0 }),
                borderRadius: 14, overflow: "hidden",
                background: "var(--circuit-card-bg)", border: "1px solid var(--circuit-card-border)",
                display: "flex", flexDirection: "column", marginBottom: 14,
              }}>
                {/* Chart header: variable name + inline legend */}
                <div style={{
                  display: "flex", alignItems: "center", justifyContent: "space-between",
                  padding: "11px 16px 6px", flexShrink: 0,
                  borderBottom: "1px solid var(--circuit-row-border)",
                }}>
                  <span style={{ fontSize: 13, fontWeight: 700, color: "var(--fg)", letterSpacing: "-0.01em" }}>
                    {displayVar}
                  </span>
                  <div style={{ display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap", justifyContent: "flex-end" }}>
                    {!isMobile && loadedSlots.map((m) => {
                      const hidden = hiddenOpIds.has(m.opId);
                      return (
                        <button key={m.opId} type="button" onClick={() => toggleSeries(m.opId)}
                          style={{ display: "flex", alignItems: "center", gap: 5, opacity: hidden ? 0.35 : 1, transition: "opacity 0.15s", cursor: "pointer", background: "none", border: "none", padding: 0 }}>
                          <span style={{
                            width: 18, height: 2.5, borderRadius: 2,
                            background: m.color, display: "inline-block",
                            boxShadow: hidden ? "none" : `0 0 4px ${m.color}66`,
                          }} />
                          <span style={{ fontSize: 10, fontWeight: 600, color: "var(--circuit-text-secondary)", maxWidth: 110, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {m.stateName}
                          </span>
                        </button>
                      );
                    })}
                    <span style={{
                      fontSize: 9, color: "var(--circuit-text-muted)",
                      borderLeft: isMobile ? "none" : "1px solid var(--circuit-row-border)", paddingLeft: isMobile ? 0 : 14,
                    }}>
                      {Math.max(...series.filter((s) => s.values.length > 0).map((s) => s.values.length), 0)} steps
                    </span>
                  </div>
                </div>
                {/* Chart — fills remaining space with a target height */}
                <div style={{ flex: 1, minHeight: 0, padding: "4px 0 0" }}>
                  <LineChart series={series} height={260} showLegend={false} />
                </div>
                {/* Mobile legend — 2×2 grid below chart */}
                {isMobile && loadedSlots.length > 0 && (
                  <div style={{
                    display: "grid",
                    gridTemplateColumns: "1fr 1fr",
                    gap: "6px 10px",
                    padding: "8px 14px 10px",
                    borderTop: "1px solid var(--circuit-row-border)",
                  }}>
                    {loadedSlots.map((m) => {
                      const hidden = hiddenOpIds.has(m.opId);
                      return (
                        <button key={m.opId} type="button" onClick={() => toggleSeries(m.opId)}
                          style={{ display: "flex", alignItems: "center", gap: 6, opacity: hidden ? 0.35 : 1, transition: "opacity 0.15s", cursor: "pointer", background: "none", border: "none", padding: 0, minWidth: 0 }}>
                          <span style={{
                            width: 16, height: 2.5, borderRadius: 2, flexShrink: 0,
                            background: m.color, display: "inline-block",
                            boxShadow: hidden ? "none" : `0 0 4px ${m.color}66`,
                          }} />
                          <span style={{ fontSize: 10, fontWeight: 600, color: "var(--circuit-text-secondary)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {m.stateName}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* ── Stat cards row ── */}
            {displayVar && loadedSlots.length > 0 && (
              <div style={{
                display: isMobile ? "flex" : "grid",
                gridTemplateColumns: isMobile ? undefined : `repeat(${Math.min(loadedSlots.length, MAX_COMPARE)}, minmax(0, 1fr))`,
                flexDirection: isMobile ? "row" : undefined,
                overflowX: isMobile ? "auto" : undefined,
                gap: 6, flexShrink: 0,
                paddingBottom: isMobile ? 4 : 0,
              }}>
                {loadedSlots.map((m) => {
                  const hasData = Object.keys(m.history).length > 0;
                  const vals = hasData ? (m.history[displayVar] ?? []) : [];
                  const last = vals[vals.length - 1] ?? 0;
                  const first = vals[0] ?? 0;
                  const pct = first !== 0 ? ((last - first) / Math.abs(first)) * 100 : 0;
                  const min = vals.length ? Math.min(...vals) : 0;
                  const max = vals.length ? Math.max(...vals) : 0;
                  const trending = pct > 0;
                  const trendColor = trending ? "#34d399" : "#f87171";

                  const absChange = last - first;
                  const fmt = (v: number) => v.toLocaleString("en-US", { maximumFractionDigits: 2, notation: Math.abs(v) >= 1e6 ? "compact" : "standard" } as Intl.NumberFormatOptions);

                  return (
                    <div key={m.opId} style={{
                      borderRadius: 12, overflow: "hidden",
                      background: hasData ? `${m.color}08` : "rgba(var(--fg-rgb),0.03)",
                      border: `1px solid ${hasData ? `${m.color}22` : "rgba(var(--fg-rgb),0.08)"}`,
                      opacity: hasData ? 1 : 0.6,
                      ...(isMobile ? { minWidth: 220, flex: "0 0 220px" } : {}),
                    }}>
                      {/* Top accent bar */}
                      <div style={{
                        height: 3,
                        background: hasData
                          ? `linear-gradient(90deg, ${m.color}, ${m.color}33)`
                          : "rgba(var(--fg-rgb),0.06)",
                      }} />

                      <div style={{ padding: isMobile ? "10px 14px 12px" : "8px 10px 9px" }}>
                        {/* Identity row */}
                        <div style={{ display: "flex", alignItems: "center", gap: 5, marginBottom: 7 }}>
                          <MiniDot color={m.color} glow={hasData} />
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <p style={{
                              fontSize: 10, fontWeight: 700, lineHeight: 1.2,
                              color: "var(--circuit-text-primary)",
                              overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
                            }}>
                              {m.stateName}
                            </p>
                            <p style={{
                              fontSize: 8.5, color: "var(--circuit-text-muted)", marginTop: 1,
                              overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
                            }}>
                              {m.opLabel}
                            </p>
                          </div>
                        </div>

                        {hasData ? (
                          <>
                            {/* Final value + % change */}
                            <div style={{ display: "flex", alignItems: "baseline", gap: 6, marginBottom: 2 }}>
                              <span style={{
                                fontSize: isMobile ? 22 : 18, fontWeight: 800, letterSpacing: "-0.03em", lineHeight: 1,
                                color: "var(--fg)", fontVariantNumeric: "tabular-nums",
                              }}>
                                {fmt(last)}
                              </span>
                              <span style={{ fontSize: isMobile ? 11 : 10, fontWeight: 700, color: trendColor, flexShrink: 0 }}>
                                {trending ? "▲" : "▼"} {trending ? "+" : ""}{pct.toFixed(1)}%
                              </span>
                            </div>

                            {/* Change from initial value */}
                            <p style={{ fontSize: isMobile ? 10 : 9, color: "var(--circuit-text-muted)", marginBottom: 8, fontVariantNumeric: "tabular-nums" }}>
                              <span style={{ color: trendColor, fontWeight: 600 }}>{absChange >= 0 ? "+" : ""}{fmt(absChange)} change</span>
                              {" from starting value of "}{fmt(first)}
                            </p>

                            {/* Footer: 2×2 grid on mobile, single row on desktop */}
                            <div style={{ borderTop: `1px solid ${m.color}15`, paddingTop: 6, display: "grid", gridTemplateColumns: "1fr 1fr", gap: isMobile ? "6px 8px" : undefined, ...(isMobile ? {} : { display: "flex" }) }}>
                              {[
                                { label: "Start", val: fmt(first) },
                                { label: "Lowest", val: fmt(min) },
                                { label: "Highest", val: fmt(max) },
                                { label: "Steps", val: String(vals.length - 1) },
                              ].map(({ label, val }, idx, arr) => (
                                <div key={label} style={{
                                  ...(!isMobile ? { flex: 1, paddingRight: idx < arr.length - 1 ? 5 : 0, borderRight: idx < arr.length - 1 ? `1px solid ${m.color}15` : "none", marginRight: idx < arr.length - 1 ? 5 : 0 } : {}),
                                }}>
                                  <p style={{ fontSize: isMobile ? 8.5 : 7.5, fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.07em", color: "var(--circuit-text-muted)", marginBottom: 1.5 }}>{label}</p>
                                  <p style={{ fontSize: isMobile ? 11 : 9.5, fontWeight: 600, color: "var(--circuit-text-secondary)", fontVariantNumeric: "tabular-nums", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{val}</p>
                                </div>
                              ))}
                            </div>
                          </>
                        ) : (
                          <div style={{ paddingBottom: 2 }}>
                            <p style={{ fontSize: 10, fontWeight: 600, color: "var(--circuit-text-muted)", marginBottom: 2 }}>Waiting to run</p>
                            <p style={{ fontSize: 8.5, color: "var(--circuit-text-muted)", opacity: 0.55, lineHeight: 1.5 }}>
                              This operation has not recorded any steps yet. Results will appear once the first step runs.
                            </p>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/* ═══════════════════════════════════════════════════
   CIRCUIT CANVAS
   ═══════════════════════════════════════════════════ */

function CircuitCanvas({
  states, opsByState, actionsByOp, hoveredStateId, sidebarOpen, onToggleSidebar, createPanel,
}: {
  states: StateRead[];
  opsByState: Record<number, SimulationSummary[]>;
  actionsByOp: Record<number, ActionRead[]>;
  hoveredStateId: number | null;
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  createPanel: React.ReactNode;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<"circuit" | "compare">("circuit");
  const [viewport, setViewport] = useState({ W: 900, H: 600 });
  const [zoom, setZoom] = useState(1);
  const [infoOpen, setInfoOpen] = useState(false);
  const [openSections, setOpenSections] = useState<Set<string>>(new Set());
  const pinchRef = useRef<number | null>(null);
  const dragRef = useRef<{ startX: number; startY: number; scrollX: number; scrollY: number } | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const centeredRef = useRef(false);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const r = entries[0]?.contentRect;
      if (r) setViewport({ W: r.width, H: r.height });
    });
    ro.observe(el);
    setViewport({ W: el.clientWidth, H: el.clientHeight });
    return () => ro.disconnect();
  }, []);

  // Wheel → pan (trackpad scroll) or zoom (pinch / Ctrl+scroll) — matches d3-zoom convention
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) {
        // Pinch-to-zoom or Ctrl+scroll → zoom toward cursor
        const lineH = 16;
        const dy = e.deltaMode === 1 ? e.deltaY * lineH : e.deltaMode === 2 ? e.deltaY * 400 : e.deltaY;
        const factor = Math.exp(-dy / 300);
        setZoom((z) => {
          const next = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z * factor));
          const rect = el.getBoundingClientRect();
          const cx = e.clientX - rect.left;
          const cy = e.clientY - rect.top;
          const ratio = next / z;
          el.scrollLeft = (el.scrollLeft + cx) * ratio - cx;
          el.scrollTop  = (el.scrollTop  + cy) * ratio - cy;
          return next;
        });
      } else {
        // Plain trackpad scroll → pan
        el.scrollLeft += e.deltaX;
        el.scrollTop  += e.deltaY;
      }
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  // Pinch-to-zoom (touch)
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length !== 2) return;
      e.preventDefault();
      const d = Math.hypot(
        e.touches[0].clientX - e.touches[1].clientX,
        e.touches[0].clientY - e.touches[1].clientY,
      );
      if (pinchRef.current !== null) {
        const ratio = d / pinchRef.current;
        setZoom((z) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z * ratio)));
      }
      pinchRef.current = d;
    };
    const onTouchEnd = () => { pinchRef.current = null; };
    el.addEventListener("touchmove", onTouchMove, { passive: false });
    el.addEventListener("touchend", onTouchEnd);
    return () => {
      el.removeEventListener("touchmove", onTouchMove);
      el.removeEventListener("touchend", onTouchEnd);
    };
  }, []);

  // Mouse drag → pan
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onMouseDown = (e: MouseEvent) => {
      if (e.button !== 0) return;
      // Don't hijack clicks on interactive children
      if ((e.target as HTMLElement).closest("a,button,[data-interactive]")) return;
      dragRef.current = { startX: e.clientX, startY: e.clientY, scrollX: el.scrollLeft, scrollY: el.scrollTop };
      setIsDragging(true);
    };
    const onMouseMove = (e: MouseEvent) => {
      if (!dragRef.current) return;
      e.preventDefault();
      el.scrollLeft = dragRef.current.scrollX - (e.clientX - dragRef.current.startX);
      el.scrollTop  = dragRef.current.scrollY - (e.clientY - dragRef.current.startY);
    };
    const onMouseUp = () => { dragRef.current = null; setIsDragging(false); };
    el.addEventListener("mousedown", onMouseDown);
    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
    return () => {
      el.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
    };
  }, []);

  const activeStates = states.filter((s) => (opsByState[s.id] ?? []).length > 0);
  const { W: VW, H: VH } = viewport;
  const hubs = hubGrid(activeStates.length, VW, VH);

  // Fit-and-center on first load once data + viewport are ready
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || centeredRef.current || activeStates.length === 0 || VW === 0 || VH === 0) return;
    const localHubs = hubGrid(activeStates.length, VW, VH);
    let cw = 0, ch = 0;
    activeStates.forEach((state, si) => {
      const hub = localHubs[si];
      if (!hub) return;
      cw = Math.max(cw, hub.x + HUB_W / 2 + CANVAS_PAD);
      ch = Math.max(ch, hub.y + HUB_H / 2 + CANVAS_PAD);
      opRing(hub, (opsByState[state.id] ?? []).length).forEach((p) => {
        cw = Math.max(cw, p.x + OP_W / 2 + CANVAS_PAD);
        ch = Math.max(ch, p.y + OP_H / 2 + CANVAS_PAD);
      });
    });
    // Fit zoom: scale so all content fits, with a small breathing margin
    const fitZoom = Math.min(VW / cw, VH / ch) * 0.88;
    const initialZoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, fitZoom));
    setZoom(initialZoom);
    // After zoom state settles, center the scroll
    requestAnimationFrame(() => {
      el.scrollLeft = Math.max(0, (cw * initialZoom - VW) / 2);
      el.scrollTop  = Math.max(0, (ch * initialZoom - VH) / 2);
    });
    centeredRef.current = true;
  }, [activeStates, opsByState, VW, VH]);

  // Virtual canvas bounding box (unscaled)
  let cw = VW, ch = VH;
  if (activeStates.length > 0) {
    activeStates.forEach((state, si) => {
      const hub = hubs[si];
      if (!hub) return;
      cw = Math.max(cw, hub.x + HUB_W / 2 + CANVAS_PAD);
      ch = Math.max(ch, hub.y + HUB_H / 2 + CANVAS_PAD);
      opRing(hub, (opsByState[state.id] ?? []).length).forEach((p) => {
        cw = Math.max(cw, p.x + OP_W / 2 + CANVAS_PAD);
        ch = Math.max(ch, p.y + OP_H / 2 + CANVAS_PAD);
      });
    });
  }

  // Spacer dims tell the browser the true scrollable extent at current zoom
  const spacerW = Math.max(cw * zoom, VW);
  const spacerH = Math.max(ch * zoom, VH);

  const btnStyle = (lit: boolean): React.CSSProperties => ({
    width: 28, height: 28,
    display: "flex", alignItems: "center", justifyContent: "center",
    borderRadius: 7, cursor: "pointer", transition: "background 0.15s",
    background: lit ? "var(--circuit-card-bg-lit)" : "transparent",
    border: "1px solid var(--circuit-card-border-lit)",
    color: "var(--circuit-text-secondary)",
  });

  return (
    <div className="flex-1 flex flex-col overflow-hidden" style={{ background: "transparent" }}>

      {/* ── Shared top bar: hamburger + view toggle, always above content ── */}
      <div style={{
        height: 50, flexShrink: 0,
        display: "flex", alignItems: "center",
        padding: "0 14px", gap: 8,
        background: view === "compare" ? "var(--circuit-sidebar-bg)" : "transparent",
        borderBottom: `1px solid ${view === "compare" ? "var(--circuit-card-border)" : "transparent"}`,
        zIndex: 10, position: "relative",
      }}>
        {/* Hamburger */}
        <button
          onClick={onToggleSidebar}
          className="flex items-center justify-center rounded-lg transition-all"
          style={{
            width: 32, height: 32, flexShrink: 0,
            background: sidebarOpen ? "var(--circuit-card-bg-lit)" : "var(--circuit-card-bg)",
            border: "1px solid var(--circuit-card-border-lit)",
            color: "var(--circuit-text-secondary)",
            boxShadow: "0 1px 4px rgba(0,0,0,0.12)",
          }}
          onMouseEnter={(e) => { (e.currentTarget as HTMLElement).style.background = "var(--circuit-card-bg-lit)"; }}
          onMouseLeave={(e) => { (e.currentTarget as HTMLElement).style.background = sidebarOpen ? "var(--circuit-card-bg-lit)" : "var(--circuit-card-bg)"; }}>
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <line x1="3" y1="6" x2="21" y2="6" /><line x1="3" y1="12" x2="21" y2="12" /><line x1="3" y1="18" x2="21" y2="18" />
          </svg>
        </button>

        <div style={{ flex: 1 }} />

        {/* View toggle — Circuit ↔ Compare */}
        <div style={{
          display: "flex", gap: 2, flexShrink: 0,
          background: "var(--circuit-card-bg-lit)",
          border: "1px solid var(--circuit-card-border-lit)",
          borderRadius: 9, padding: 3,
          boxShadow: "0 1px 4px rgba(0,0,0,0.10)",
        }}>
          {(["circuit", "compare"] as const).map((v) => (
            <button key={v} type="button" title={v === "circuit" ? "Circuit view" : "Compare view"}
              onClick={() => setView(v)}
              style={{
                width: 28, height: 26, display: "flex", alignItems: "center", justifyContent: "center",
                borderRadius: 6, cursor: "pointer", transition: "background 0.15s, color 0.15s",
                background: view === v ? "var(--circuit-card-bg)" : "transparent",
                border: `1px solid ${view === v ? "var(--circuit-card-border-lit)" : "transparent"}`,
                color: view === v ? "var(--fg)" : "var(--circuit-text-muted)",
                boxShadow: view === v ? "0 1px 3px rgba(0,0,0,0.18)" : "none",
              }}>
              {v === "circuit" ? (
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="7" y="7" width="10" height="10" rx="1"/>
                  <path d="M10 7V4M14 7V4M10 20v-3M14 20v-3M7 10H4M7 14H4M20 10h-3M20 14h-3"/>
                </svg>
              ) : (
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="3" y="3" width="7" height="18" rx="1"/>
                  <rect x="14" y="3" width="7" height="18" rx="1"/>
                </svg>
              )}
            </button>
          ))}
        </div>

        {/* Info button */}
        <button
          type="button"
          onClick={() => setInfoOpen((v) => !v)}
          title="How Operations works"
          style={{
            ...btnStyle(infoOpen),
            flexShrink: 0,
            background: infoOpen ? "var(--circuit-card-bg-lit)" : "var(--circuit-card-bg)",
            color: infoOpen ? "var(--fg)" : "var(--circuit-text-muted)",
          }}
          onMouseEnter={(e) => { (e.currentTarget as HTMLElement).style.background = "var(--circuit-card-bg-lit)"; }}
          onMouseLeave={(e) => { (e.currentTarget as HTMLElement).style.background = infoOpen ? "var(--circuit-card-bg-lit)" : "var(--circuit-card-bg)"; }}>
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="10"/>
            <line x1="12" y1="16" x2="12" y2="12"/>
            <line x1="12" y1="8" x2="12.01" y2="8"/>
          </svg>
        </button>
      </div>

      {/* ── Info panel ── */}
      {infoOpen && (
        <>
          <div onClick={() => setInfoOpen(false)} style={{ position: "fixed", inset: 0, zIndex: 49 }} />
          <div style={{
            position: "fixed", top: "50%", left: "50%", transform: "translate(-50%, -50%)", zIndex: 50,
            width: "min(400px, calc(100vw - 32px))",
            background: "var(--bg-raised)",
            border: "1px solid var(--border-default)",
            borderRadius: 14,
            boxShadow: "0 16px 48px rgba(0,0,0,0.36)",
            overflow: "hidden",
            animation: "dv-slide-down 0.18s cubic-bezier(0.16,1,0.3,1)",
          }}>
            {/* Header */}
            <div style={{
              display: "flex", alignItems: "center", justifyContent: "space-between",
              padding: "12px 14px 10px",
              borderBottom: "1px solid var(--border-subtle)",
            }}>
              <div style={{ display: "flex", alignItems: "center", gap: 7 }}>
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="var(--accent)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>
                </svg>
                <span style={{ fontSize: 12, fontWeight: 700, color: "var(--fg)", letterSpacing: "-0.01em" }}>
                  How Operations works
                </span>
              </div>
              <button type="button" onClick={() => setInfoOpen(false)}
                style={{ background: "none", border: "none", cursor: "pointer", color: "var(--fg-tertiary)", fontSize: 14, lineHeight: 1, padding: 2 }}
                onMouseEnter={(e) => { (e.currentTarget as HTMLElement).style.color = "var(--fg)"; }}
                onMouseLeave={(e) => { (e.currentTarget as HTMLElement).style.color = "var(--fg-tertiary)"; }}>
                ✕
              </button>
            </div>

            {/* Body */}
            <div style={{ padding: "12px 14px 4px" }}>
              <p style={{ fontSize: 11, color: "var(--fg-secondary)", lineHeight: 1.65, margin: "0 0 10px" }}>
                Operations let you schedule your models to run automatically on a real-world clock. Each run steps the model forward once and records the result.
              </p>
            </div>

            {/* Accordion sections */}
            {[
              {
                icon: (<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="7" y="7" width="10" height="10" rx="1"/><path d="M10 7V4M14 7V4M10 20v-3M14 20v-3M7 10H4M7 14H4M20 10h-3M20 14h-3"/></svg>),
                title: "Circuit view",
                body: "A live map of all your models and their scheduled operations. Each model is a hub; its operations orbit around it. Running operations glow and pulse. Click any operation card to open its detail page with full trajectory and variable history.",
              },
              {
                icon: (<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/></svg>),
                title: "Compare view",
                body: "Overlay the output trajectories of up to five operations side by side on a shared chart. You can compare different models, or multiple runs of the same model. The stat cards below the chart show final value, change from start, and range for each operation.",
              },
              {
                icon: (<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>),
                title: "Checkpoints and signals",
                body: "Every time a step runs, a checkpoint is recorded. If any variable changes by more than 30% in a single step, an anomaly signal is raised. You will see these in the clock icon in the top navigation bar.",
              },
              {
                icon: (<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>),
                title: "Scheduling an operation",
                body: "Press the + button next to any model in the left sidebar. Choose a cadence (hourly through yearly), a start date, and the number of steps to run. The background worker picks up each step at the right real-world time.",
              },
            ].map(({ icon, title, body }, idx, arr) => {
              const isOpen = openSections.has(title);
              const isLast = idx === arr.length - 1;
              return (
                <div key={title} style={{ borderTop: "1px solid var(--border-subtle)" }}>
                  <button
                    type="button"
                    onClick={() => setOpenSections((prev) => {
                      const next = new Set(prev);
                      isOpen ? next.delete(title) : next.add(title);
                      return next;
                    })}
                    style={{
                      width: "100%", display: "flex", alignItems: "center", gap: 9,
                      padding: "9px 14px", background: "none", border: "none", cursor: "pointer",
                      textAlign: "left",
                    }}
                    onMouseEnter={(e) => { (e.currentTarget as HTMLElement).style.background = "rgba(var(--fg-rgb),0.03)"; }}
                    onMouseLeave={(e) => { (e.currentTarget as HTMLElement).style.background = "none"; }}>
                    <div style={{
                      width: 24, height: 24, borderRadius: 6, flexShrink: 0,
                      display: "flex", alignItems: "center", justifyContent: "center",
                      background: "rgba(var(--fg-rgb),0.05)", border: "1px solid var(--border-subtle)",
                      color: "var(--fg-secondary)",
                    }}>
                      {icon}
                    </div>
                    <span style={{ flex: 1, fontSize: 11, fontWeight: 700, color: "var(--fg)" }}>{title}</span>
                    <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"
                      style={{ color: "var(--fg-tertiary)", transition: "transform 0.15s", transform: isOpen ? "rotate(180deg)" : "rotate(0deg)", flexShrink: 0 }}>
                      <polyline points="6 9 12 15 18 9"/>
                    </svg>
                  </button>
                  {isOpen && (
                    <div style={{ padding: `0 14px ${isLast ? 14 : 10}px 47px` }}>
                      <p style={{ fontSize: 10.5, color: "var(--fg-secondary)", lineHeight: 1.6, margin: 0 }}>{body}</p>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}

      {/* ── Content area: compare or canvas, below the top bar ── */}
      <div className="flex-1 relative overflow-hidden">

        {/* Compare view */}
        {view === "compare" && (
          <CompareView states={states} opsByState={opsByState} />
        )}

        {/* Scrollable + zoomable canvas */}
        <div
          ref={scrollRef}
          style={{
            position: "absolute", inset: 0,
            overflow: "auto",
            scrollbarWidth: "thin",
            scrollbarColor: "var(--circuit-card-border) transparent",
            cursor: isDragging ? "grabbing" : "grab",
            display: view === "compare" ? "none" : undefined,
          }}
        >
          {/* Spacer — sets scrollbar extent to zoomed size */}
          <div style={{ width: spacerW, height: spacerH, position: "relative", flexShrink: 0 }}>
            {/* Scaled content layer */}
            <div style={{
              position: "absolute", top: 0, left: 0,
              width: cw, height: ch,
              transform: `scale(${zoom})`,
              transformOrigin: "top left",
            }}>
              {activeStates.length === 0 ? (
                <CircuitEmpty hasModels={states.length > 0} />
              ) : (
                <>
                  <svg width={cw} height={ch} style={{ position: "absolute", inset: 0, pointerEvents: "none" }}>
                    <DotPattern id="circuit-dots" />
                    <rect width={cw} height={ch} fill="url(#circuit-dots)" />
                    {activeStates.map((state, si) => {
                      const hub = hubs[si];
                      if (!hub) return null;
                      const ops = opsByState[state.id] ?? [];
                      return ops.map((op, oi) => {
                        const opPos = opRing(hub, ops.length)[oi];
                        if (!opPos) return null;
                        return <Trace key={op.id} from={hub} to={opPos} active={isActive(op.status)} />;
                      });
                    })}
                  </svg>

                  <div style={{ position: "absolute", inset: 0, pointerEvents: "none" }}>
                    {activeStates.map((state, si) => {
                      const hub = hubs[si];
                      if (!hub) return null;
                      const ops = opsByState[state.id] ?? [];
                      const opPositions = opRing(hub, ops.length);
                      return (
                        <div key={state.id}>
                          <HubCard state={state} ops={ops} pos={hub} hovered={hoveredStateId === state.id} />
                          {ops.map((op, oi) => {
                            const opPos = opPositions[oi];
                            if (!opPos) return null;
                            const opActions = actionsByOp[op.id] ?? [];
                          return (
                            <React.Fragment key={op.id}>
                              <OpCard sim={op} pos={opPos} />
                              {opActions.length > 0 && <ActionsBadge pos={opPos} actions={opActions} opId={op.id} />}
                            </React.Fragment>
                          );
                          })}
                        </div>
                      );
                    })}
                  </div>

                  <CanvasStatusBar states={activeStates} opsByState={opsByState} />
                </>
              )}
            </div>
          </div>
        </div>

        {/* Zoom controls — circuit view only, bottom-right */}
        {view === "circuit" && (
          <div style={{
            position: "absolute", bottom: 16, right: 16, zIndex: 10,
            display: "flex", flexDirection: "column", gap: 4,
            background: "var(--circuit-card-bg-lit)",
            border: "1px solid var(--circuit-card-border-lit)",
            borderRadius: 10, padding: 4,
            boxShadow: "0 2px 12px rgba(0,0,0,0.14)",
            backdropFilter: "blur(10px)",
          }}>
            <button type="button" title="Zoom in" style={btnStyle(false)}
              onClick={() => setZoom((z) => Math.min(MAX_ZOOM, parseFloat((z + ZOOM_STEP).toFixed(2))))}>
              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
                <line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>
              </svg>
            </button>
            <button type="button" title="Reset zoom" style={{ ...btnStyle(false), fontSize: 9, fontWeight: 700, fontFamily: "monospace", letterSpacing: "-0.02em" }}
              onClick={() => setZoom(1)}>
              {Math.round(zoom * 100)}%
            </button>
            <button type="button" title="Zoom out" style={btnStyle(false)}
              onClick={() => setZoom((z) => Math.max(MIN_ZOOM, parseFloat((z - ZOOM_STEP).toFixed(2))))}>
              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
                <line x1="5" y1="12" x2="19" y2="12"/>
              </svg>
            </button>
          </div>
        )}

        {/* Create panel — overlays the content area */}
        {createPanel}
      </div>
    </div>
  );
}

/* ═══════════════════════════════════════════════════
   PAGE
   ═══════════════════════════════════════════════════ */

function GlobalOperationsPageInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const filterStateId = searchParams.get("state") ? Number(searchParams.get("state")) : null;

  const [agentSessionId] = useState(() => Math.random().toString(36).slice(2));
  const [states, setStates] = useState<StateRead[]>([]);
  const [opsByState, setOpsByState] = useState<Record<number, SimulationSummary[]>>({});
  const [loading, setLoading] = useState(true);
  const [toast, setToast] = useState<{ message: string; tone: "success" | "error" } | null>(null);
  const [hoveredStateId, setHoveredStateId] = useState<number | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [isMobile, setIsMobile] = useState(false);
  const [createForId, setCreateForId] = useState<number | null>(null);
  const [actionModalForOpId, setActionModalForOpId] = useState<number | null>(null);
  const [editingAction, setEditingAction] = useState<ActionRead | null>(null);
  const [approvalAction, setApprovalAction] = useState<ActionRead | null>(null);
  const [actionsByOp, setActionsByOp] = useState<Record<number, ActionRead[]>>({});
  const pollingRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const loadAbortRef = useRef<AbortController | null>(null);

  const token = typeof window !== "undefined" ? (getAccessToken() ?? "") : "";

  useEffect(() => {
    const check = () => {
      const mobile = window.innerWidth < 768;
      setIsMobile(mobile);
      if (mobile) setSidebarOpen(false);
    };
    check();
    window.addEventListener("resize", check);
    return () => window.removeEventListener("resize", check);
  }, []);

  useEffect(() => {
    if (!getAccessToken()) router.replace("/");
  }, [router]);

  const load = useCallback(async () => {
    if (!token) return;
    loadAbortRef.current?.abort();
    loadAbortRef.current = new AbortController();
    const { signal } = loadAbortRef.current;
    const [statesRes, opsRes] = await Promise.all([
      getStates({ headers: { Authorization: `Bearer ${token}` }, cache: "no-store", signal }),
      getOperations({ headers: { Authorization: `Bearer ${token}` }, cache: "no-store", signal }),
    ]);
    if (signal.aborted) return;
    if (statesRes.response?.status === 401) { router.replace("/"); return; }
    const loaded = statesRes.data ?? [];
    setStates(loaded);
    const allOps = (opsRes.data ?? []) as SimulationSummary[];
    const byState: Record<number, SimulationSummary[]> = {};
    for (const op of allOps) {
      if (!byState[op.state_id]) byState[op.state_id] = [];
      byState[op.state_id].push(op);
    }
    for (const stateId of Object.keys(byState)) {
      byState[Number(stateId)].sort((a, b) =>
        (b.created_at ? new Date(b.created_at).getTime() : 0) - (a.created_at ? new Date(a.created_at).getTime() : 0)
      );
    }
    const pendingUpdate = typeof window !== "undefined" ? sessionStorage.getItem("dv_op_name_update") : null;
    if (pendingUpdate) {
      sessionStorage.removeItem("dv_op_name_update");
      try {
        const { id, name } = JSON.parse(pendingUpdate) as { id: number; name: string };
        for (const ops of Object.values(byState)) {
          const op = ops.find((o) => o.id === id);
          if (op) { op.name = name; break; }
        }
      } catch {}
    }
    setOpsByState(byState);
    setLoading(false);
    // Eagerly load action counts for all operations so the circuit view can show chips
    const allOpIds = Object.values(byState).flat().map((op) => op.id);
    if (allOpIds.length > 0 && token) {
      Promise.all(
        allOpIds.map((opId) =>
          getActions({ path: { operation_id: opId }, headers: { Authorization: `Bearer ${token}` } })
            .then((res) => ({ opId, actions: res.data ?? [] }))
            .catch(() => ({ opId, actions: [] }))
        )
      ).then((results) => {
        if (signal.aborted) return;
        setActionsByOp((prev) => {
          const next = { ...prev };
          for (const { opId, actions } of results) next[opId] = actions;
          return next;
        });
      });
    }
  }, [token, router]);

  useEffect(() => {
    void load();
    pollingRef.current = setInterval(() => void load(), 30000);
    return () => {
      if (pollingRef.current) clearInterval(pollingRef.current);
      loadAbortRef.current?.abort();
    };
  }, [load]);

  // Reload on tab focus.
  useEffect(() => {
    const onVisible = () => { if (document.visibilityState === "visible") void load(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [load]);


  const displayedStates = filterStateId ? states.filter((s) => s.id === filterStateId) : states;

  const handleScheduled = () => {
    setToast({ message: "Operation scheduled.", tone: "success" });
    void load();
  };

  if (loading) {
    return (
      <Shell crumbs={[{ label: "Master Panel", href: "/os" }, { label: "Models", href: "/dashboard" }, { label: "Operations" }]}>
        <div className="flex items-center justify-center py-32">
          <div className="flex items-center gap-2.5" style={{ color: "var(--circuit-text-muted)" }}>
            <svg className="animate-spin" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
              <path d="M12 2a10 10 0 0 1 10 10" />
            </svg>
            <span className="text-[12px]">Loading…</span>
          </div>
        </div>
      </Shell>
    );
  }

  const createPanel = createForId !== null ? (
    <CreateOperationModal
      key={createForId}
      states={displayedStates}
      token={token}
      initialStateId={createForId}
      onScheduled={() => { setCreateForId(null); handleScheduled(); }}
      onClose={() => setCreateForId(null)}
    />
  ) : null;

  return (
    <Shell crumbs={[{ label: "Models", href: "/dashboard" }, { label: "Operations" }]}>
      <div style={{ display: "flex", height: "100%", position: "relative", overflow: "hidden" }}>

        {/* Desktop sidebar */}
        {!isMobile && (
          <div style={{ maxWidth: sidebarOpen ? 256 : 0, overflow: "hidden", transition: "max-width 0.25s cubic-bezier(0.16,1,0.3,1)", flexShrink: 0 }}>
            <Sidebar
              states={displayedStates}
              opsByState={opsByState}
              filterStateId={filterStateId}
              onHoverState={setHoveredStateId}
              onCreateFor={(id) => { setCreateForId(id); if (isMobile) setSidebarOpen(false); }}
              actionsByOp={actionsByOp}
              setActionsByOp={setActionsByOp}
              setActionModalForOpId={setActionModalForOpId}
              setApprovalAction={setApprovalAction}
              setEditingAction={setEditingAction}
              token={token}
            />
          </div>
        )}

        {/* Mobile backdrop */}
        {isMobile && sidebarOpen && (
          <div onClick={() => setSidebarOpen(false)} style={{
            position: "absolute", inset: 0, zIndex: 19,
            background: "rgba(0,0,0,0.72)", backdropFilter: "blur(4px)",
          }} />
        )}

        {/* Mobile drawer — partial width so backdrop is visible and tappable */}
        {isMobile && (
          <div style={{
            position: "absolute", top: 0, left: 0, bottom: 0, zIndex: 20,
            width: "min(82vw, 280px)",
            transform: sidebarOpen ? "translateX(0)" : "translateX(-100%)",
            transition: "transform 0.25s cubic-bezier(0.16,1,0.3,1)",
            boxShadow: sidebarOpen ? "4px 0 24px rgba(0,0,0,0.25)" : "none",
          }}>
            <Sidebar
              states={displayedStates}
              opsByState={opsByState}
              filterStateId={filterStateId}
              onHoverState={setHoveredStateId}
              onCreateFor={(id) => { setSidebarOpen(false); setCreateForId(id); }}
              mobile
              onClose={() => setSidebarOpen(false)}
              actionsByOp={actionsByOp}
              setActionsByOp={setActionsByOp}
              setActionModalForOpId={setActionModalForOpId}
              setApprovalAction={setApprovalAction}
              setEditingAction={setEditingAction}
              token={token}
            />
          </div>
        )}

        {/* Circuit canvas — create panel rendered inside */}
        <CircuitCanvas
          states={displayedStates}
          opsByState={opsByState}
          actionsByOp={actionsByOp}
          hoveredStateId={hoveredStateId}
          sidebarOpen={sidebarOpen}
          onToggleSidebar={() => setSidebarOpen((v) => !v)}
          createPanel={createPanel}
        />
      </div>

      {typeof window !== "undefined" && toast && createPortal(
        <NoticeToast message={toast.message} tone={toast.tone} onClose={() => setToast(null)} autoCloseMs={4000} />,
        document.body
      )}

      {actionModalForOpId !== null && (
        <ActionModal
          operationId={actionModalForOpId}
          stateId={Object.entries(opsByState).find(([, ops]) => ops.some((o) => o.id === actionModalForOpId))?.[0] ? Number(Object.entries(opsByState).find(([, ops]) => ops.some((o) => o.id === actionModalForOpId))![0]) : undefined}
          operationName={states.find((s) => (opsByState[s.id] ?? []).some((o) => o.id === actionModalForOpId))?.name ?? "Operation"}
          onSaved={(action) => {
            setActionsByOp((prev) => ({ ...prev, [actionModalForOpId]: [...(prev[actionModalForOpId] ?? []), action] }));
            setActionModalForOpId(null);
          }}
          onClose={() => setActionModalForOpId(null)}
        />
      )}

      {editingAction !== null && (
        <ActionModal
          operationId={editingAction.operation_id}
          stateId={Object.entries(opsByState).find(([, ops]) => ops.some((o) => o.id === editingAction.operation_id))?.[0] ? Number(Object.entries(opsByState).find(([, ops]) => ops.some((o) => o.id === editingAction.operation_id))![0]) : undefined}
          operationName={states.find((s) => (opsByState[s.id] ?? []).some((o) => o.id === editingAction.operation_id))?.name ?? "Operation"}
          existingAction={editingAction}
          onSaved={(updated) => {
            setActionsByOp((prev) => ({
              ...prev,
              [editingAction.operation_id]: (prev[editingAction.operation_id] ?? []).map((a) =>
                a.id === updated.id ? updated : a
              ),
            }));
            setEditingAction(null);
          }}
          onClose={() => setEditingAction(null)}
        />
      )}

      {approvalAction !== null && (
        <ActionApprovalModal
          action={approvalAction}
          stateId={Object.entries(opsByState).find(([, ops]) => ops.some(o => o.id === approvalAction.operation_id))?.[0] ? Number(Object.entries(opsByState).find(([, ops]) => ops.some(o => o.id === approvalAction.operation_id))![0]) : undefined}
          onApproved={() => {
            setActionsByOp((prev) => ({
              ...prev,
              [approvalAction.operation_id]: (prev[approvalAction.operation_id] ?? []).map((a) =>
                a.id === approvalAction.id ? { ...a, status: "approved" } : a
              ),
            }));
            setApprovalAction(null);
          }}
          onRejected={() => {
            setActionsByOp((prev) => ({
              ...prev,
              [approvalAction.operation_id]: (prev[approvalAction.operation_id] ?? []).map((a) =>
                a.id === approvalAction.id ? { ...a, status: "rejected" } : a
              ),
            }));
            setApprovalAction(null);
          }}
          onClose={() => setApprovalAction(null)}
        />
      )}

      <AIChatWidget stateId={null} sessionId={agentSessionId} />
    </Shell>
  );
}

export default function GlobalOperationsPage() {
  return (
    <Suspense>
      <GlobalOperationsPageInner />
    </Suspense>
  );
}
