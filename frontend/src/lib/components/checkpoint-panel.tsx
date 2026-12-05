"use client";

import { useEffect, useState, useCallback, useRef } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { getCheckpoints, getAction, approveAction, rejectAction, type CheckpointItem, type ActionRead } from "@/lib/api";
import { ActionApprovalModal } from "./action-approval-modal";
import { getAccessToken } from "@/lib/utils";
import { useAskAgent, AskAgentButton, AskAgentPopup } from "./ask-agent";

/* ── helpers ──────────────────────────────────────────── */

const READ_IDS_KEY = "scillion_read_notif_ids";
const POLL_INTERVAL_MS = 15_000;

function getReadIds(): Set<number> {
  if (typeof window === "undefined") return new Set();
  try { return new Set(JSON.parse(localStorage.getItem(READ_IDS_KEY) ?? "[]") as number[]); }
  catch { return new Set(); }
}

function saveReadIds(ids: Set<number>) {
  if (typeof window === "undefined") return;
  localStorage.setItem(READ_IDS_KEY, JSON.stringify([...ids].slice(-500)));
}

function statusColor(status: string): string {
  if (status === "running") return "var(--status-running)";
  if (status === "pending") return "var(--status-pending)";
  if (status === "completed") return "var(--status-completed)";
  if (status === "failed") return "var(--status-failed)";
  return "var(--status-cancelled)";
}

function notifEventColor(event: string): string {
  if (event === "anomaly") return "var(--status-failed)";
  if (event === "operation_completed") return "var(--status-completed)";
  if (event === "action_proposed") return "rgba(251,146,60,0.9)";
  if (event === "action_executed") return "var(--status-completed)";
  if (event === "action_failed") return "var(--status-failed)";
  return "var(--status-notification)";
}

function notifEventLabel(event: string): string {
  if (event === "anomaly") return "Anomaly";
  if (event === "operation_completed") return "Completed";
  if (event === "action_proposed") return "Action";
  if (event === "action_executed") return "Executed";
  if (event === "action_failed") return "Failed";
  if (event === "action_approved") return "Approved";
  if (event === "action_rejected") return "Rejected";
  if (event === "action_created") return "Action";
  return "Signal";
}

function fmtDate(iso: string): string {
  const d = new Date(iso);
  const now = new Date();
  const diffMs = now.getTime() - d.getTime();
  const diffH = diffMs / 3600000;
  if (diffH < 1) return `${Math.max(1, Math.round(diffMs / 60000))}m ago`;
  if (diffH < 24) return `${Math.round(diffH)}h ago`;
  if (diffH < 48) return "Yesterday";
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function groupByDay(items: CheckpointItem[]): [string, CheckpointItem[]][] {
  const map = new Map<string, CheckpointItem[]>();
  for (const item of items) {
    const key = item.created_at
      ? new Date(item.created_at).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })
      : "Unknown";
    const arr = map.get(key) ?? [];
    arr.push(item);
    map.set(key, arr);
  }
  return Array.from(map.entries());
}

/* ── icons ────────────────────────────────────────────── */

function KindIcon({ kind }: { kind: string }) {
  if (kind === "operation") {
    return (
      <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
        <circle cx="12" cy="12" r="3"/>
        <path d="M12 1v4M12 19v4M4.22 4.22l2.83 2.83M16.95 16.95l2.83 2.83M1 12h4M19 12h4M4.22 19.78l2.83-2.83M16.95 7.05l2.83-2.83"/>
      </svg>
    );
  }
  if (kind === "notification") {
    return (
      <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
        <path d="M13 2L3 14h9l-1 8 10-12h-9l1-8z"/>
      </svg>
    );
  }
  return (
    <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
      <polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/>
    </svg>
  );
}

/* ── Ask-agent button (local wrapper with stop-propagation) ── */

function CheckpointAskAgentButton({ stateId, message }: { stateId: number; message: string }) {
  const { open, activate, deactivate } = useAskAgent();
  return (
    <>
      <span onClick={e => { e.preventDefault(); e.stopPropagation(); }}>
        <AskAgentButton onClick={activate} title="Ask agent to analyse this" />
      </span>
      {open && (
        <AskAgentPopup
          stateId={stateId}
          sessionId={`signal-${stateId}`}
          message={message}
          zIndex={600}
          onClose={deactivate}
        />
      )}
    </>
  );
}

/* ── Signal row ───────────────────────────────────────── */

function fmtVal(n: number): string {
  if (Math.abs(n) >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (Math.abs(n) >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return n.toLocaleString(undefined, { maximumFractionDigits: 3 });
}

/** An anomalous parameter as reported under an anomaly notification. The values carry the
 *  parameter's own shape: a plain number for a single-component parameter, one entry per component
 *  otherwise. */
export type AnomalyReport = {
  parameter: string;
  prev_value: number | number[];
  value: number | number[];
  change_pct: number | number[];
};

/** Every component of an anomalous parameter, in component order — a single-component parameter
 *  yields one entry. Nothing is dropped: the values are what the reader came for. */
export function anomalyComponents(anomaly: AnomalyReport) {
  const perComponent = (value: number | number[]) => (Array.isArray(value) ? value : [value]);
  const changes = perComponent(anomaly.change_pct);
  const previous = perComponent(anomaly.prev_value);
  const current = perComponent(anomaly.value);
  return changes.map((change_pct, index) => ({
    index,
    name: changes.length > 1 ? `${anomaly.parameter}[${index}]` : anomaly.parameter,
    prev_value: previous[index] ?? 0,
    value: current[index] ?? 0,
    change_pct,
  }));
}

/** The component that moved most — for the places with room for exactly one, such as a toast. */
export function anomalyHeadline(anomaly: AnomalyReport) {
  const components = anomalyComponents(anomaly);
  return components.reduce(
    (worst, component) => (Math.abs(component.change_pct) > Math.abs(worst.change_pct) ? component : worst),
    components[0] ?? { index: 0, name: anomaly.parameter, prev_value: 0, value: 0, change_pct: 0 },
  );
}

function renderNotificationBody(
  event: string,
  nd: Record<string, unknown> | null,
  message: string,
  isUnread: boolean,
) {
  const textColor = isUnread ? "var(--fg)" : "var(--fg-secondary)";
  const step = nd?.step as number | undefined;
  const total = nd?.total_steps as number | undefined;
  const parameter_values = nd?.parameters as Record<string, number | string> | undefined;
  const anomalies = nd?.anomalies as AnomalyReport[] | undefined;

  if (event === "step_completed" && step != null && total != null) {
    const pct = Math.round((step / total) * 100);
    return (
      <div className="mb-1.5">
        <p className="text-[11px] font-semibold mb-1.5" style={{ color: textColor }}>
          Step <span style={{ color: "var(--fg)", fontVariantNumeric: "tabular-nums" }}>{step}</span>
          <span style={{ color: "var(--fg-tertiary)" }}> / {total}</span>
          {" "}complete
        </p>
        <div style={{ height: 3, borderRadius: 2, background: "var(--border-subtle)", overflow: "hidden", marginBottom: 3 }}>
          <div style={{ height: "100%", width: `${pct}%`, background: "var(--status-notification)", borderRadius: 2 }} />
        </div>
        <span className="text-[9px]" style={{ color: "var(--fg-tertiary)" }}>{pct}% done</span>
      </div>
    );
  }

  if (event === "operation_completed") {
    const stockEntries = parameter_values ? Object.entries(parameter_values).slice(0, 3) : [];
    return (
      <div className="mb-1.5">
        <p className="text-[11px] font-semibold mb-1.5" style={{ color: textColor }}>
          All {step ?? total ?? "?"} steps complete
        </p>
        {stockEntries.length > 0 && (
          <div className="flex flex-col gap-0.5">
            {stockEntries.map(([k, v]) => (
              <div key={k} className="flex items-center justify-between gap-3">
                <span className="text-[10px] truncate" style={{ color: "var(--fg-tertiary)" }}>{k}</span>
                <span className="text-[10px] font-mono font-semibold flex-shrink-0" style={{ color: "var(--fg-secondary)" }}>
                  {typeof v === "number" ? fmtVal(v) : String(v)}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  if (event === "anomaly" && anomalies && anomalies.length > 0) {
    const top = anomalies[0];
    const components = anomalyComponents(top);
    const anomalyColor = "var(--status-failed)";
    return (
      <div className="mb-1.5">
        <div className="flex items-baseline gap-1.5 mb-0.5">
          <span className="text-[11px] font-semibold" style={{ color: "var(--fg)" }}>{top.parameter}</span>
          {components.length > 1 && (
            <span className="text-[10px]" style={{ color: "var(--fg-tertiary)" }}>
              {components.length} components
            </span>
          )}
        </div>
        {/* Every component, scrolling within the card rather than being cut short — a wide
            parameter's other components are exactly what tells you how far the move spread. */}
        <div className="flex flex-col gap-0.5" style={{ maxHeight: 132, overflowY: "auto" }}>
          {components.map((component) => (
            <div key={component.index} className="flex items-center gap-1 text-[10px]" style={{ color: "var(--fg-tertiary)" }}>
              {components.length > 1 && (
                <span style={{ minWidth: 30, fontVariantNumeric: "tabular-nums" }}>[{component.index}]</span>
              )}
              <span>{fmtVal(component.prev_value)}</span>
              <span>→</span>
              <span style={{ color: "var(--fg-secondary)" }}>{fmtVal(component.value)}</span>
              <span className="font-bold" style={{ color: anomalyColor }}>
                {component.change_pct > 0 ? "↑" : "↓"} {Math.abs(component.change_pct)}%
              </span>
            </div>
          ))}
        </div>
        <div className="flex items-center gap-1 text-[10px]" style={{ color: "var(--fg-tertiary)" }}>
          {anomalies.length > 1 && <span>· +{anomalies.length - 1} more</span>}
        </div>
        {step != null && (
          <p className="text-[9px] mt-0.5" style={{ color: "var(--fg-tertiary)" }}>at step {step}</p>
        )}
      </div>
    );
  }

  if (event === "action_executed") {
    const responseStatus = nd?.response_status as number | undefined;
    const ok = responseStatus && responseStatus < 400;
    return (
      <div className="mb-1.5">
        <div className="flex items-center gap-2">
          <span style={{ fontSize: 11, fontWeight: 600, color: ok ? "var(--status-completed)" : "var(--status-failed)" }}>
            HTTP {responseStatus ?? "—"}
          </span>
          <span style={{ fontSize: 10, color: "rgba(var(--fg-rgb),0.45)" }}>{ok ? "Success" : "Error"}</span>
        </div>
      </div>
    );
  }

  if (event === "action_failed") {
    const error = nd?.error as string | undefined;
    return (
      <div className="mb-1.5">
        <p style={{ fontSize: 11, fontWeight: 600, color: "var(--status-failed)", marginBottom: 2 }}>Execution failed</p>
        {error && <p style={{ fontSize: 10, color: "rgba(var(--fg-rgb),0.45)", wordBreak: "break-word" }}>{error}</p>}
      </div>
    );
  }

  // Fallback for unknown events or missing structured data
  const cleanMessage = message
    .replace(/\.\s+\w[\w_ ]*\s*=\s*[\d,. ]+(?:,\s*\w[\w_ ]*\s*=\s*[\d,. ]+)*\.?\s*$/, "")
    .trim();
  return (
    <p className="text-[11px] font-medium leading-snug mb-1.5" style={{ color: textColor }}>
      {cleanMessage || message}
    </p>
  );
}

function ActionProposedBody({
  nd,
  isUnread,
  stateId,
}: {
  nd: Record<string, unknown> | null;
  isUnread: boolean;
  stateId: number;
}) {
  const actionId = nd?.action_id as number | undefined;
  const actionName = nd?.action_name as string | undefined;
  const triggerNote = nd?.trigger_note as string | undefined;
  const [outcome, setOutcome] = useState<"approved" | "rejected" | null>(null);
  const [busy, setBusy] = useState(false);
  const [configAction, setConfigAction] = useState<ActionRead | null>(null);
  const [loadingConfig, setLoadingConfig] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);

  const textColor = isUnread ? "var(--fg)" : "var(--fg-secondary)";
  const reviewPrompt = `An action${actionName ? ` "${actionName}"` : ""} has been proposed for approval${triggerNote ? ` — ${triggerNote}` : ""}. Can you explain what this action will do, whether I should approve it, and what the impact will be?`;

  async function handleViewConfig() {
    if (!actionId || loadingConfig) return;
    setLoadingConfig(true);
    try {
      const token = getAccessToken();
      const res = await getAction({
        path: { action_id: actionId },
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (res.data) setConfigAction(res.data);
    } finally {
      setLoadingConfig(false);
    }
  }

  if (outcome) {
    return (
      <p className="text-[11px] font-medium leading-snug mb-1.5" style={{ color: outcome === "approved" ? "var(--status-completed)" : "var(--fg-tertiary)" }}>
        {outcome === "approved" ? "Approved — executing" : "Rejected"}
      </p>
    );
  }

  return (
    <>
      <div className="mb-1.5">
        {triggerNote && (
          <p className="text-[11px] font-medium leading-snug mb-2" style={{ color: textColor }}>
            {triggerNote}
          </p>
        )}
        <div className="flex items-center gap-1.5 flex-wrap">
          {/* Review — opens agent chat with context */}
          <button
            type="button"
            onClick={(e) => { e.preventDefault(); e.stopPropagation(); setReviewOpen(true); }}
            className="flex items-center gap-1 px-2 py-0.5 rounded-md transition-all"
            style={{
              color: "var(--status-notification)",
              background: "color-mix(in srgb, var(--status-notification) 10%, transparent)",
              border: "1px solid color-mix(in srgb, var(--status-notification) 25%, transparent)",
              fontSize: 9, fontWeight: 700, letterSpacing: "0.06em", textTransform: "uppercase",
            }}
            onMouseEnter={e => { (e.currentTarget as HTMLElement).style.background = "color-mix(in srgb, var(--status-notification) 20%, transparent)"; }}
            onMouseLeave={e => { (e.currentTarget as HTMLElement).style.background = "color-mix(in srgb, var(--status-notification) 10%, transparent)"; }}
          >
            <svg width="8" height="8" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <path d="M13 2L3 14h9l-1 8 10-12h-9l1-8z"/>
            </svg>
            Ask agent
          </button>

          {/* View full config — spaced right */}
          <button
            type="button"
            disabled={loadingConfig}
            onClick={(e) => { e.preventDefault(); e.stopPropagation(); handleViewConfig(); }}
            className="flex items-center gap-1 px-2 py-0.5 rounded-md transition-all"
            style={{
              color: "rgba(var(--fg-rgb),0.55)",
              background: "rgba(var(--fg-rgb),0.05)",
              border: "1px solid rgba(var(--fg-rgb),0.1)",
              fontSize: 9, fontWeight: 700, letterSpacing: "0.06em", textTransform: "uppercase",
              opacity: loadingConfig ? 0.5 : 1,
              marginLeft: "auto",
            }}
            onMouseEnter={e => { (e.currentTarget as HTMLElement).style.background = "rgba(var(--fg-rgb),0.09)"; }}
            onMouseLeave={e => { (e.currentTarget as HTMLElement).style.background = "rgba(var(--fg-rgb),0.05)"; }}
          >
            <svg width="8" height="8" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/>
            </svg>
            {loadingConfig ? "…" : "View"}
          </button>

          <button
            type="button" disabled={busy}
            onClick={async (e) => {
              e.preventDefault(); e.stopPropagation();
              if (!actionId || busy) return;
              setBusy(true);
              try { await approveAction({ path: { action_id: actionId } }); setOutcome("approved"); }
              finally { setBusy(false); }
            }}
            className="text-[10px] px-2.5 py-1 rounded-lg transition-all"
            style={{ background: "rgba(var(--c-pos-rgb),0.1)", color: "rgba(var(--c-pos-rgb),0.9)", border: "1px solid rgba(var(--c-pos-rgb),0.2)", opacity: busy ? 0.5 : 1 }}
          >
            {busy ? "…" : "Approve"}
          </button>
          <button
            type="button" disabled={busy}
            onClick={async (e) => {
              e.preventDefault(); e.stopPropagation();
              if (!actionId || busy) return;
              setBusy(true);
              try { await rejectAction({ path: { action_id: actionId } }); setOutcome("rejected"); }
              finally { setBusy(false); }
            }}
            className="text-[10px] px-2.5 py-1 rounded-lg transition-all"
            style={{ background: "rgba(var(--c-neg-rgb),0.07)", color: "rgba(var(--c-neg-rgb),0.7)", border: "1px solid rgba(var(--c-neg-rgb),0.15)", opacity: busy ? 0.5 : 1 }}
          >
            Reject
          </button>
        </div>
      </div>

      {reviewOpen && <AskAgentPopup stateId={stateId} sessionId={`action-review-${stateId}`} message={reviewPrompt} zIndex={600} onClose={() => setReviewOpen(false)} />}

      {configAction && (
        <ActionApprovalModal
          action={configAction}
          stateId={stateId}
          onApproved={() => { setConfigAction(null); setOutcome("approved"); }}
          onRejected={() => { setConfigAction(null); setOutcome("rejected"); }}
          onClose={() => setConfigAction(null)}
        />
      )}
    </>
  );
}

function buildAgentPrompt(event: string, nd: Record<string, unknown> | null, stateName?: string | null): string {
  const opName = stateName ?? "this model";
  const step = nd?.step as number | undefined;
  const total = nd?.total_steps as number | undefined;
  if (event === "step_completed" && step != null && total != null) {
    return `I have an operation running on "${opName}" — we just finished step ${step} of ${total}. Can you pull the latest simulation results and tell me how it's progressing? Highlight anything that looks off.`;
  }
  if (event === "operation_completed") {
    return `The operation on "${opName}" just finished all its steps. Can you analyze the final simulation results and give me the key outcomes — what changed, what the trends look like, and anything worth paying attention to?`;
  }
  if (event === "anomaly") {
    return `I got an anomaly signal on "${opName}" at step ${step ?? "?"}. Something changed significantly — can you look at the simulation data, explain what happened, and tell me whether I should be concerned?`;
  }
  if (event === "action_executed") {
    return `An action on "${opName}" was just executed. Can you check the result and tell me what happened — did it succeed and what was the impact?`;
  }
  if (event === "action_failed") {
    return `An action on "${opName}" failed during execution. Can you check the error and tell me what went wrong and how to fix it?`;
  }
  return `I got a signal from "${opName}". Can you check the latest model data and tell me what's going on?`;
}

function NotificationRow({ item, isUnread, onRead }: { item: CheckpointItem; isUnread: boolean; onRead: () => void }) {
  const nd = item.notification_data as Record<string, unknown> | null;
  const event = (nd?.event as string) ?? "notification";
  const message = (nd?.message as string) ?? item.name ?? "Event recorded";
  const color = notifEventColor(event);
  const eventLabel = notifEventLabel(event);
  const agentPrompt = buildAgentPrompt(event, nd, item.state_name);

  return (
    <div
      className="flex items-start gap-3 px-4 py-3 transition-colors"
      style={{
        borderBottom: "1px solid var(--border-subtle)",
        background: isUnread
          ? event === "action_proposed"
            ? "rgba(251,146,60,0.06)"
            : "color-mix(in srgb, var(--status-notification) 4%, transparent)"
          : "transparent",
      }}
    >
      {/* Left dot — glowing when unread */}
      <div className="flex flex-col items-center flex-shrink-0 mt-0.5 gap-1">
        <div style={{
          width: 7, height: 7, borderRadius: "50%", background: color, flexShrink: 0,
          boxShadow: isUnread ? `0 0 8px ${color}` : "none",
          opacity: isUnread ? 1 : 0.4,
        }} />
      </div>

      {/* Content */}
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-1.5 mb-0.5">
          <span style={{ color, display: "flex" }}>
            <KindIcon kind="notification" />
          </span>
          <span className="text-[10px] font-bold uppercase tracking-widest" style={{ color }}>
            {eventLabel}
          </span>
          {item.state_name && (
            <span className="text-[9px]" style={{ color: "var(--fg-tertiary)" }}>· {item.state_name}</span>
          )}
        </div>
        {event === "action_proposed"
          ? <ActionProposedBody nd={nd} isUnread={isUnread} stateId={item.state_id} />
          : renderNotificationBody(event, nd, message, isUnread)
        }
        <div className="flex items-center justify-between gap-2">
          {item.created_at && (
            <span className="text-[9px]" style={{ color: "var(--fg-tertiary)" }}>{fmtDate(item.created_at)}</span>
          )}
          {event !== "action_proposed" && (
            <CheckpointAskAgentButton stateId={item.state_id} message={agentPrompt} />
          )}
        </div>
      </div>

      {/* Mark as read */}
      {isUnread && (
        <button
          type="button"
          onClick={onRead}
          title="Mark as read"
          className="flex-shrink-0 mt-0.5 transition-opacity hover:opacity-100 opacity-50"
          style={{ background: "none", border: "none", padding: 2, cursor: "pointer", color: "var(--fg-tertiary)" }}
        >
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
            <polyline points="20 6 9 17 4 12"/>
          </svg>
        </button>
      )}
    </div>
  );
}

/* ── Standard checkpoint row ──────────────────────────── */

function CheckpointRow({ item }: { item: CheckpointItem }) {
  const href = item.kind === "operation"
    ? `/dashboard/operations/${item.id}`
    : `/dashboard/${item.state_id}`;
  const color = statusColor(item.status);
  const done = item.status === "completed" ? item.steps : (item.current_step ?? 0);
  const autoLabel = (() => {
    const kind = item.kind === "operation" ? "Operation" : "Simulation";
    if (!item.created_at) return kind;
    const d = new Date(item.created_at);
    const date = d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
    const time = d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false });
    return `${kind} · ${date} · ${time}`;
  })();
  const label = item.name ?? autoLabel;
  const { open: agentOpen, activate, deactivate } = useAskAgent();
  const agentMessage = `I'm looking at the ${item.kind} "${label}"${item.state_name ? ` on model "${item.state_name}"` : ""}. Can you help me understand its results?`;

  return (
    <>
    <Link
      href={href}
      className="group flex items-start gap-3 px-4 py-3 transition-colors"
      style={{ borderBottom: "1px solid var(--border-subtle)" }}
      onMouseEnter={(e) => { (e.currentTarget as HTMLElement).style.background = "var(--bg-hover)"; }}
      onMouseLeave={(e) => { (e.currentTarget as HTMLElement).style.background = "transparent"; }}
    >
      <div className="flex flex-col items-center flex-shrink-0 mt-0.5">
        <div style={{
          width: 7, height: 7, borderRadius: "50%", background: color, flexShrink: 0,
          boxShadow: item.status === "running" ? "0 0 6px var(--status-running)" : undefined,
        }} />
      </div>

      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-1.5 mb-0.5">
          <span style={{ color: "var(--chip-fg)", display: "flex" }}>
            <KindIcon kind={item.kind} />
          </span>
          <span className="text-[10px] font-bold uppercase tracking-widest" style={{ color: "var(--chip-fg)" }}>
            {item.kind}
          </span>
          {item.status === "running" && (
            <span className="text-[8px] font-black uppercase tracking-widest" style={{ color: "#22c55e" }}>· live</span>
          )}
        </div>
        <p className="text-[12px] font-semibold truncate leading-tight mb-0.5" style={{ color: "var(--fg)" }}>
          {label}
        </p>
        <div className="flex items-center gap-2">
          <span className="text-[10px] truncate" style={{ color: "var(--fg-secondary)" }}>
            {item.state_name}
          </span>
          {item.steps > 0 && (
            <span className="text-[9px] font-mono flex-shrink-0" style={{ color: "var(--fg-tertiary)" }}>
              {done}/{item.steps}
            </span>
          )}
        </div>
        <div className="mt-2" onClick={e => { e.preventDefault(); e.stopPropagation(); }}>
          <AskAgentButton onClick={activate} title="Ask agent about this" />
        </div>
      </div>

      <div className="flex flex-col items-end flex-shrink-0 gap-1">
        {item.created_at && (
          <span className="text-[9px]" style={{ color: "var(--fg-tertiary)" }}>
            {fmtDate(item.created_at)}
          </span>
        )}
        <span className="text-[8px] font-bold uppercase tracking-widest px-1.5 py-0.5 rounded-full"
          style={{
            color,
            background: "color-mix(in srgb, currentColor 14%, transparent)",
            border: "1px solid color-mix(in srgb, currentColor 35%, transparent)",
          }}>
          {item.status}
        </span>
      </div>
    </Link>
    {agentOpen && (
      <AskAgentPopup
        stateId={item.state_id}
        sessionId={`checkpoint-${item.id}`}
        message={agentMessage}
        zIndex={600}
        onClose={deactivate}
      />
    )}
    </>
  );
}

/* ── Row dispatcher ───────────────────────────────────── */

function AnyRow({ item, readIds, onRead }: { item: CheckpointItem; readIds: Set<number>; onRead: (id: number) => void }) {
  if (item.kind === "notification") return <NotificationRow item={item} isUnread={!readIds.has(item.id)} onRead={() => onRead(item.id)} />;
  return <CheckpointRow item={item} />;
}

/* ── Panel ────────────────────────────────────────────── */

interface CheckpointPanelProps {
  open: boolean;
  onClose: () => void;
  onNotifCount?: (count: number) => void;
}

const PAGE_SIZE = 30;

export function CheckpointPanel({ open, onClose, onNotifCount }: CheckpointPanelProps) {
  const [mounted, setMounted] = useState(false);
  const [items, setItems] = useState<CheckpointItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [readIds, setReadIds] = useState<Set<number>>(() => getReadIds());
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const computeUnread = useCallback((data: CheckpointItem[], ids: Set<number>) => {
    return data.filter(it => it.kind === "notification" && !ids.has(it.id)).length;
  }, []);

  const markOneRead = useCallback((id: number) => {
    setReadIds(prev => {
      const next = new Set(prev);
      next.add(id);
      saveReadIds(next);
      return next;
    });
  }, []);

  const markAllRead = useCallback((data: CheckpointItem[]) => {
    setReadIds(prev => {
      const next = new Set(prev);
      data.filter(it => it.kind === "notification").forEach(it => next.add(it.id));
      saveReadIds(next);
      return next;
    });
    onNotifCount?.(0);
  }, [onNotifCount]);

  const load = useCallback(async (silent = false) => {
    const token = getAccessToken();
    if (!token) return;
    if (!silent) setLoading(true);
    try {
      const res = await getCheckpoints({
        query: { limit: PAGE_SIZE, offset: 0 },
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.data) {
        setItems(res.data);
        setHasMore(res.data.length === PAGE_SIZE);
        if (silent && onNotifCount) {
          const ids = getReadIds();
          onNotifCount(computeUnread(res.data, ids));
        }
      }
    } finally {
      if (!silent) setLoading(false);
    }
  }, [computeUnread, onNotifCount]);

  const loadMore = useCallback(async () => {
    const token = getAccessToken();
    if (!token) return;
    setLoadingMore(true);
    try {
      const res = await getCheckpoints({
        query: { limit: PAGE_SIZE, offset: items.length },
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.data) {
        setItems((prev) => [...prev, ...res.data!]);
        setHasMore(res.data.length === PAGE_SIZE);
      }
    } finally {
      setLoadingMore(false);
    }
  }, [items.length]);

  useEffect(() => { setMounted(true); }, []);

  useEffect(() => {
    if (open) {
      void load();
      // Poll every 15s while open
      pollRef.current = setInterval(() => void load(true), POLL_INTERVAL_MS);
      return () => {
        if (pollRef.current) clearInterval(pollRef.current);
      };
    } else {
      if (pollRef.current) clearInterval(pollRef.current);
    }
  }, [open, load]);

  // Sync unread count to navbar whenever readIds or items change
  useEffect(() => {
    onNotifCount?.(computeUnread(items, readIds));
  }, [readIds, items, computeUnread, onNotifCount]);

  useEffect(() => {
    if (!open) return;
    const handler = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [open, onClose]);

  if (!mounted) return null;

  const groups = groupByDay(items);
  const unreadCount = computeUnread(items, readIds);

  return createPortal(
    <>
      {/* Backdrop */}
      <div
        onClick={onClose}
        style={{
          position: "fixed", inset: 0, zIndex: 490,
          background: open ? "rgba(0,0,0,0.35)" : "transparent",
          backdropFilter: open ? "blur(2px)" : "none",
          pointerEvents: open ? "auto" : "none",
          transition: "background 0.22s, backdrop-filter 0.22s",
        }}
      />

      {/* Drawer */}
      <div
        style={{
          position: "fixed", top: 0, right: 0, bottom: 0, zIndex: 500,
          width: 380,
          background: "var(--bg-overlay)",
          borderLeft: "1px solid var(--border-default)",
          boxShadow: "-24px 0 64px rgba(0,0,0,0.35)",
          display: "flex", flexDirection: "column",
          transform: open ? "translateX(0)" : "translateX(100%)",
          transition: "transform 0.26s cubic-bezier(0.16,1,0.3,1)",
        }}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 flex-shrink-0"
          style={{ borderBottom: "1px solid var(--border-default)" }}>
          <div className="flex items-center gap-2.5">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" style={{ color: "var(--fg-secondary)" }}>
              <circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>
            </svg>
            <span className="text-[13px] font-bold" style={{ color: "var(--fg)" }}>Checkpoints</span>
            {unreadCount > 0 && (
              <span
                className="text-[8px] font-black px-1.5 py-0.5 rounded-full"
                style={{
                  color: "var(--status-notification)",
                  background: "color-mix(in srgb, var(--status-notification) 14%, transparent)",
                  border: "1px solid color-mix(in srgb, var(--status-notification) 30%, transparent)",
                  letterSpacing: "0.05em",
                }}
              >
                {unreadCount} unread
              </span>
            )}
            {unreadCount > 0 && (
              <button type="button" onClick={() => markAllRead(items)}
                className="text-[9px] font-semibold transition-opacity hover:opacity-100 opacity-50"
                style={{ background: "none", border: "none", padding: 0, cursor: "pointer", color: "var(--fg-secondary)" }}>
                Mark all read
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex items-center justify-center w-6 h-6 rounded-md transition-colors"
            style={{ color: "var(--fg-secondary)" }}
            onMouseEnter={(e) => { (e.currentTarget as HTMLElement).style.color = "var(--fg)"; (e.currentTarget as HTMLElement).style.background = "var(--bg-hover)"; }}
            onMouseLeave={(e) => { (e.currentTarget as HTMLElement).style.color = "var(--fg-secondary)"; (e.currentTarget as HTMLElement).style.background = "transparent"; }}
          >
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
              <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
            </svg>
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto">
          {loading && items.length === 0 ? (
            <div className="flex items-center justify-center py-16">
              <div className="w-5 h-5 rounded-full border-2 animate-spin"
                style={{ borderColor: "var(--border-default)", borderTopColor: "var(--fg-secondary)" }} />
            </div>
          ) : items.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-16 px-6 text-center">
              <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className="mb-3" style={{ color: "var(--fg-tertiary)" }}>
                <circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>
              </svg>
              <p className="text-[12px]" style={{ color: "var(--fg-secondary)" }}>No checkpoints yet</p>
              <p className="text-[11px] mt-1" style={{ color: "var(--fg-tertiary)" }}>Run a simulation or schedule an operation to get started</p>
            </div>
          ) : (
            groups.map(([day, dayItems]) => (
              <div key={day}>
                <div className="flex items-center gap-3 px-4 py-2 sticky top-0"
                  style={{ background: "var(--bg-overlay)", borderBottom: "1px solid var(--border-subtle)", zIndex: 1 }}>
                  <span className="text-[9px] font-bold uppercase tracking-widest" style={{ color: "var(--fg-tertiary)" }}>
                    {day}
                  </span>
                  <div className="flex-1 h-px" style={{ background: "var(--border-subtle)" }} />
                  <span className="text-[9px]" style={{ color: "var(--fg-tertiary)" }}>{dayItems.length}</span>
                </div>
                {dayItems.map((item) => (
                  <AnyRow key={item.id} item={item} readIds={readIds} onRead={markOneRead} />
                ))}
              </div>
            ))
          )}
        </div>

        {/* Footer */}
        {items.length > 0 && (
          <div className="flex-shrink-0 px-5 py-3 flex items-center justify-between gap-3"
            style={{ borderTop: "1px solid var(--border-default)" }}>
            <p className="text-[9px]" style={{ color: "var(--fg-tertiary)" }}>
              {items.length} checkpoint{items.length !== 1 ? "s" : ""}
            </p>
            {hasMore && (
              <button
                type="button"
                onClick={() => void loadMore()}
                disabled={loadingMore}
                className="inline-flex items-center gap-1.5 text-[9px] font-semibold px-2.5 py-1 rounded-md transition-colors"
                style={{
                  color: "var(--fg-secondary)",
                  background: "rgba(var(--fg-rgb),0.05)",
                  border: "1px solid var(--border-default)",
                  cursor: loadingMore ? "not-allowed" : "pointer",
                  opacity: loadingMore ? 0.5 : 1,
                }}
                onMouseEnter={(e) => { if (!loadingMore) (e.currentTarget as HTMLElement).style.background = "var(--bg-hover)"; }}
                onMouseLeave={(e) => { (e.currentTarget as HTMLElement).style.background = "rgba(var(--fg-rgb),0.05)"; }}
              >
                {loadingMore ? (
                  <div className="w-3 h-3 rounded-full border animate-spin"
                    style={{ borderColor: "var(--border-default)", borderTopColor: "var(--fg-secondary)" }} />
                ) : (
                  <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
                    <polyline points="6 9 12 15 18 9" />
                  </svg>
                )}
                {loadingMore ? "Loading…" : "Load more"}
              </button>
            )}
          </div>
        )}
      </div>
    </>,
    document.body
  );
}
