"use client";

import { useEffect, useState } from "react";
import { listCalibrations, deleteCalibration, type CalibrationRecord } from "@/lib/api";
import { ConfirmModal } from "@/lib/components/ui";

// ── helpers ───────────────────────────────────────────────────────────────────

function fmtDate(iso: string): string {
  const d = new Date(iso);
  return (
    d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) +
    " · " +
    d.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" })
  );
}

function driftColor(pct: number): string {
  if (pct <= 5) return "#4ade80";
  if (pct <= 15) return "#d97706";
  return "#f87171";
}

async function apiDeleteCalibration(stateId: number, calibrationId: number): Promise<boolean> {
  const res = await deleteCalibration({ path: { state_id: stateId, calibration_id: calibrationId } });
  return !res.error;
}

function TrashIcon() {
  return (
    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <polyline points="3 6 5 6 21 6"/>
      <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>
      <path d="M10 11v6M14 11v6"/>
      <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/>
    </svg>
  );
}

// ── detail view ───────────────────────────────────────────────────────────────

function CalibrationDetail({ rec, onBack }: { rec: CalibrationRecord; onBack: () => void }) {
  const applied = Array.isArray(rec.applied_updates) && rec.applied_updates.length > 0;
  const appliedIds = new Set(
    (rec.applied_updates ?? []).map((u) => (u as { parameter_id: number }).parameter_id)
  );
  const drifts: { name: string; rms_drift_pct: number; drift_pct: number }[] =
    Array.isArray(rec.parameter_drifts)
      ? (rec.parameter_drifts as Record<string, unknown>[]).map((d) => ({
          name: String(d.name ?? ""),
          rms_drift_pct: Number(d.rms_drift_pct ?? 0),
          drift_pct: Number((d.components as Record<string, unknown>[])?.[0]?.drift_pct ?? d.rms_drift_pct ?? 0),
        }))
      : [];
  const suggestions: { parameter_name: string; parameter_id: number; current_value: number; suggested_value: number; impact_score: number; impact_label: string }[] =
    Array.isArray(rec.suggestions) ? rec.suggestions as typeof suggestions : [];

  const overallColor = driftColor(rec.overall_drift_pct);
  const maxDrift = Math.max(...drifts.map(d => d.rms_drift_pct), 1);

  return (
    <div>
      {/* Back */}
      <button
        type="button"
        onClick={onBack}
        className="flex items-center gap-1.5 mb-4 text-[11px] transition-opacity"
        style={{ color: "rgba(var(--fg-rgb),0.4)" }}
        onMouseEnter={e => (e.currentTarget.style.opacity = "1")}
        onMouseLeave={e => (e.currentTarget.style.opacity = "0.7")}
      >
        <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
          <polyline points="15 18 9 12 15 6"/>
        </svg>
        Back to history
      </button>

      {/* Header row */}
      <div className="flex items-center gap-3 mb-4">
        <div className="text-[22px] font-bold tabular-nums" style={{ color: overallColor }}>
          {rec.overall_drift_pct.toFixed(1)}%
        </div>
        <div>
          <p className="text-[11px] font-medium" style={{ color: "rgba(var(--fg-rgb),0.7)" }}>Overall drift</p>
          <p className="text-[10px] font-mono" style={{ color: "rgba(var(--fg-rgb),0.5)" }}>{fmtDate(rec.created_at)}</p>
        </div>
        {applied && (
          <span className="ml-auto text-[8px] font-bold uppercase tracking-widest px-2 py-1 rounded flex-shrink-0"
            style={{ background: "rgba(74,222,128,0.15)", color: "#4ade80" }}>
            applied
          </span>
        )}
      </div>

      {/* Variable drifts */}
      {drifts.length > 0 && (
        <div className="mb-4">
          <p className="text-[10px] font-bold uppercase tracking-widest mb-2" style={{ color: "rgba(var(--fg-rgb),0.5)" }}>Divergence</p>
          <div className="space-y-2">
            {drifts.map(d => {
              const c = driftColor(d.rms_drift_pct);
              const bar = Math.min((d.rms_drift_pct / maxDrift) * 100, 100);
              return (
                <div key={d.name}>
                  <div className="flex items-center justify-between mb-0.5">
                    <span className="text-[11px] font-mono truncate" style={{ color: "rgba(var(--fg-rgb),0.85)" }}>{d.name}</span>
                    <span className="text-[11px] font-bold tabular-nums ml-2 flex-shrink-0" style={{ color: c }}>
                      {d.drift_pct > 0 ? "+" : ""}{d.drift_pct.toFixed(1)}%
                    </span>
                  </div>
                  <div className="h-1.5 rounded-full overflow-hidden" style={{ background: "rgba(var(--fg-rgb),0.07)" }}>
                    <div className="h-full rounded-full" style={{ width: `${bar}%`, background: c, opacity: 0.7 }} />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Suggestions */}
      {suggestions.length > 0 && (
        <div>
          <p className="text-[10px] font-bold uppercase tracking-widest mb-2" style={{ color: "rgba(var(--fg-rgb),0.5)" }}>Suggestions</p>
          <div className="space-y-1.5">
            {suggestions.map(s => {
              const pct = ((s.suggested_value - s.current_value) / (Math.abs(s.current_value) + 1e-8)) * 100;
              const wasApplied = appliedIds.has(s.parameter_id);
              return (
                <div key={s.parameter_name} className="flex items-center gap-2 rounded-lg px-3 py-2"
                  style={{
                    background: wasApplied ? "rgba(74,222,128,0.05)" : "rgba(var(--fg-rgb),0.03)",
                    border: wasApplied ? "1px solid rgba(74,222,128,0.18)" : "1px solid rgba(var(--fg-rgb),0.06)",
                  }}>
                  <span className="flex-1 text-[11px] font-mono truncate" style={{ color: "rgba(var(--fg-rgb),0.8)" }}>{s.parameter_name}</span>
                  <span className="text-[10px] tabular-nums flex-shrink-0" style={{ color: "rgba(var(--fg-rgb),0.65)" }}>
                    {s.current_value} → {s.suggested_value}
                  </span>
                  <span className="text-[10px] font-bold tabular-nums flex-shrink-0"
                    style={{ color: pct >= 0 ? "#16a34a" : "#dc2626" }}>
                    {pct > 0 ? "+" : ""}{pct.toFixed(1)}%
                  </span>
                  <span className="text-[9px] font-bold uppercase tracking-wide px-1.5 py-0.5 rounded-full flex-shrink-0"
                    style={wasApplied
                      ? { background: "rgba(74,222,128,0.15)", color: "#16a34a" }
                      : { background: "rgba(var(--fg-rgb),0.06)", color: "rgba(var(--fg-rgb),0.35)" }}>
                    {wasApplied ? "applied" : "skipped"}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

// ── main component ────────────────────────────────────────────────────────────

export type CalibrationHistoryPanelProps = {
  stateId: number;
  refreshKey?: number;
};

export function CalibrationHistoryPanel({ stateId, refreshKey }: CalibrationHistoryPanelProps) {
  const [records, setRecords] = useState<CalibrationRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState<CalibrationRecord | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [deletingId, setDeletingId] = useState<number | null>(null);

  useEffect(() => { load(); }, [stateId, refreshKey]);

  async function load() {
    setLoading(true);
    try {
      const res = await listCalibrations({ path: { state_id: stateId } });
      if (res.data) setRecords(res.data);
    } finally {
      setLoading(false);
    }
  }

  async function handleDelete(id: number) {
    setConfirmDeleteId(null);
    setDeletingId(id);
    try {
      const ok = await apiDeleteCalibration(stateId, id);
      if (ok) {
        setRecords(prev => prev.filter(r => r.id !== id));
        if (selected?.id === id) setSelected(null);
      }
    } finally {
      setDeletingId(null);
    }
  }

  if (loading) {
    return (
      <div className="flex items-center gap-2 py-3 text-[11px]" style={{ color: "rgba(var(--fg-rgb),0.4)" }}>
        <span className="inline-block w-3 h-3 border-2 border-current border-t-transparent rounded-full animate-spin" />
        Loading history…
      </div>
    );
  }

  if (selected) {
    return (
      <>
        <CalibrationDetail rec={selected} onBack={() => setSelected(null)} />
        <ConfirmModal
          open={confirmDeleteId !== null}
          title="Delete this calibration?"
          description="This calibration run will be permanently removed."
          confirmLabel="Delete"
          onConfirm={() => { if (confirmDeleteId !== null) handleDelete(confirmDeleteId); }}
          onCancel={() => setConfirmDeleteId(null)}
        />
      </>
    );
  }

  if (!records.length) {
    return (
      <p className="text-[11px] py-3" style={{ color: "rgba(var(--fg-rgb),0.3)" }}>
        No calibration runs yet. Run your first analysis to see history here.
      </p>
    );
  }

  return (
    <>
      <div className="space-y-1.5 max-h-80 overflow-y-auto">
        {records.map(rec => {
          const applied = Array.isArray(rec.applied_updates) && rec.applied_updates.length > 0;
          const nSuggestions = Array.isArray(rec.suggestions) ? rec.suggestions.length : 0;
          const color = driftColor(rec.overall_drift_pct);
          const isDeleting = deletingId === rec.id;

          return (
            <div
              key={rec.id}
              className="flex items-center gap-3 rounded-lg px-3 py-2.5 cursor-pointer transition-all"
              onClick={() => setSelected(rec)}
              style={{
                background: "rgba(var(--fg-rgb),0.03)",
                border: "1px solid rgba(var(--fg-rgb),0.06)",
                opacity: isDeleting ? 0.4 : 1,
              }}
              onMouseEnter={e => (e.currentTarget.style.background = "rgba(var(--fg-rgb),0.06)")}
              onMouseLeave={e => (e.currentTarget.style.background = "rgba(var(--fg-rgb),0.03)")}
            >
              {/* Drift badge */}
              <div
                className="flex-shrink-0 w-14 text-center text-[11px] font-bold tabular-nums rounded-md py-1"
                style={{ background: `${color}18`, color }}
              >
                {rec.overall_drift_pct.toFixed(1)}%
              </div>

              {/* Info */}
              <div className="flex-1 min-w-0">
                <p className="text-[11px] font-medium truncate" style={{ color: "rgba(var(--fg-rgb),0.8)" }}>
                  {fmtDate(rec.created_at)}
                </p>
                <p className="text-[10px] font-mono" style={{ color: "rgba(var(--fg-rgb),0.4)" }}>
                  {nSuggestions} suggestion{nSuggestions !== 1 ? "s" : ""}
                  {rec.simulation_id ? ` · sim #${rec.simulation_id}` : ""}
                </p>
              </div>

              {applied && (
                <span className="flex-shrink-0 text-[8px] font-bold uppercase tracking-widest px-2 py-1 rounded"
                  style={{ background: "rgba(74,222,128,0.15)", color: "#4ade80" }}>
                  applied
                </span>
              )}

              {/* Delete — stop propagation so it doesn't open detail */}
              <button
                type="button"
                onClick={e => { e.stopPropagation(); setConfirmDeleteId(rec.id); }}
                disabled={isDeleting}
                title="Delete"
                className="flex-shrink-0 h-6 w-6 flex items-center justify-center rounded transition-all disabled:opacity-40"
                style={{ color: "rgba(var(--fg-rgb),0.25)" }}
                onMouseEnter={e => { e.stopPropagation(); e.currentTarget.style.color = "#f87171"; }}
                onMouseLeave={e => { e.stopPropagation(); e.currentTarget.style.color = "rgba(var(--fg-rgb),0.25)"; }}
              >
                <TrashIcon />
              </button>
            </div>
          );
        })}
      </div>

      <ConfirmModal
        open={confirmDeleteId !== null}
        title="Delete this calibration?"
        description="This calibration run will be permanently removed."
        confirmLabel="Delete"
        onConfirm={() => { if (confirmDeleteId !== null) handleDelete(confirmDeleteId); }}
        onCancel={() => setConfirmDeleteId(null)}
      />
    </>
  );
}
