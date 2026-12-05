"use client";

import { useEffect, useState, type FormEvent } from "react";
import { simulateState } from "@/lib/api";
import type { StateRead, TimeConfig } from "@/lib/api/types.gen";

export interface CreateOperationModalProps {
  states: StateRead[];
  token: string;
  initialStateId?: number | null;
  onScheduled: () => void;
  onClose: () => void;
}

export function CreateOperationModal({
  states,
  token,
  initialStateId = null,
  onScheduled,
  onClose,
}: CreateOperationModalProps) {
  const now = new Date();
  now.setMinutes(0, 0, 0);
  now.setHours(now.getHours() + 1);

  const [name, setName] = useState("");
  const [stateId, setStateId] = useState<number | "">(initialStateId ?? states[0]?.id ?? "");
  const [startTime, setStartTime] = useState(() => {
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}`;
  });
  const [unit, setUnit] = useState<TimeConfig["timestep_unit"]>("week");
  const [deltaT, setDeltaT] = useState("1");
  const [steps, setSteps] = useState("12");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mounted, setMounted] = useState(false);

  useEffect(() => { requestAnimationFrame(() => setMounted(true)); }, []);

  useEffect(() => {
    if (initialStateId !== null) setStateId(initialStateId ?? "");
  }, [initialStateId]);

  const handleClose = () => {
    setMounted(false);
    setTimeout(onClose, 260);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!stateId) { setError("Select a model"); return; }
    const stepsNum = parseInt(steps, 10);
    const deltaTNum = parseFloat(deltaT);
    if (!startTime) { setError("Start time required"); return; }
    if (isNaN(stepsNum) || stepsNum < 1) { setError("Steps must be ≥ 1"); return; }
    if (isNaN(deltaTNum) || deltaTNum <= 0) { setError("Interval must be > 0"); return; }
    setLoading(true);
    try {
      const res = await simulateState({
        body: {
          state_id: stateId as number,
          name: name.trim() || null,
          steps: stepsNum,
          dt: 1,
          save: true,
          time_config: {
            start_time: new Date(startTime).toISOString(),
            timestep_unit: unit,
            delta_t: deltaTNum,
          },
        },
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.error) setError("Failed to schedule.");
      else { handleClose(); onScheduled(); }
    } catch {
      setError("Unexpected error.");
    } finally {
      setLoading(false);
    }
  };

  const inp: React.CSSProperties = {
    background: "var(--circuit-card-bg)",
    border: "1px solid var(--circuit-card-border)",
    color: "var(--fg)", borderRadius: 8, fontSize: 12,
    padding: "6px 10px", outline: "none", width: "100%",
  };
  const lbl: React.CSSProperties = {
    display: "block", fontSize: 10, fontWeight: 600,
    color: "var(--circuit-text-secondary)", marginBottom: 4,
    textTransform: "uppercase", letterSpacing: "0.06em",
  };

  const [datePart, timePart] = startTime.split("T") as [string, string];
  const handleDateChange = (d: string) => setStartTime(`${d}T${timePart ?? "00:00"}`);
  const handleTimeChange = (t: string) => setStartTime(`${datePart ?? new Date().toISOString().slice(0, 10)}T${t}`);

  return (
    <>
      {/* Backdrop */}
      <div
        onClick={handleClose}
        style={{
          position: "fixed", inset: 0, zIndex: 590,
          background: "rgba(0,0,0,0.45)",
          backdropFilter: "blur(2px)",
          opacity: mounted ? 1 : 0,
          transition: "opacity 0.25s",
        }}
      />

      {/* Panel */}
      <div style={{
        position: "fixed", left: "50%", top: "50%", zIndex: 600,
        transform: `translate(-50%, calc(-50% + ${mounted ? "0px" : "20px"}))`,
        opacity: mounted ? 1 : 0,
        transition: "transform 0.28s cubic-bezier(0.16,1,0.3,1), opacity 0.22s",
        width: "min(480px, calc(100% - 48px))",
        borderRadius: 16,
        background: "var(--bg-raised)",
        border: "1px solid var(--circuit-card-border-lit)",
        boxShadow: "0 24px 64px rgba(0,0,0,0.45), 0 4px 16px rgba(0,0,0,0.3)",
        overflow: "hidden",
        maxHeight: "calc(100dvh - 32px)",
        display: "flex",
        flexDirection: "column",
      }}>
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4"
          style={{ borderBottom: "1px solid var(--circuit-row-border)" }}>
          <div>
            <p className="text-[13px] font-semibold" style={{ color: "var(--circuit-text-primary)" }}>
              Schedule operation
            </p>
            <p className="text-[11px] mt-0.5" style={{ color: "var(--circuit-text-secondary)" }}>
              {states.find((s) => s.id === stateId)?.name ?? "Select a model"}
            </p>
          </div>
          <button onClick={handleClose}
            className="w-7 h-7 flex items-center justify-center rounded-lg transition-colors"
            style={{ color: "var(--circuit-text-secondary)", background: "var(--circuit-card-bg)", border: "1px solid var(--circuit-card-border)" }}
            onMouseEnter={(e) => { (e.currentTarget as HTMLElement).style.color = "var(--circuit-text-primary)"; }}
            onMouseLeave={(e) => { (e.currentTarget as HTMLElement).style.color = "var(--circuit-text-secondary)"; }}>
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
              <line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>

        {/* Form */}
        <form onSubmit={handleSubmit} className="px-5 py-4 space-y-4 overflow-y-auto flex-1 min-h-0">
          <div>
            <label style={lbl}>Name <span style={{ color: "var(--circuit-text-muted)", fontWeight: 400, textTransform: "none", letterSpacing: 0 }}>(optional)</span></label>
            <input type="text" value={name} onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Daily production run" style={inp} />
          </div>

          <div>
            <label style={lbl}>Model</label>
            <select value={stateId} onChange={(e) => setStateId(Number(e.target.value))}
              style={{ ...inp, cursor: "pointer" }}>
              {states.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </div>

          <div>
            <label style={lbl}>Start time</label>
            <div className="grid grid-cols-2 gap-2">
              <input type="date" value={datePart ?? ""} onChange={(e) => handleDateChange(e.target.value)}
                style={{ ...inp, fontSize: 11, colorScheme: "dark" }} />
              <input type="time" value={timePart ?? "00:00"} onChange={(e) => handleTimeChange(e.target.value)}
                style={{ ...inp, fontSize: 11, colorScheme: "dark" }} />
            </div>
          </div>

          <div>
            <label style={lbl}>Cadence</label>
            <div className="flex items-center gap-2 rounded-lg px-3 py-2"
              style={{ background: "var(--circuit-card-bg)", border: "1px solid var(--circuit-card-border)" }}>
              <span className="text-[11px]" style={{ color: "var(--circuit-text-muted)", flexShrink: 0 }}>Every</span>
              <input type="number" min="1" step="1" value={deltaT} onChange={(e) => setDeltaT(e.target.value)}
                className="w-12 text-center font-semibold tabular-nums"
                style={{ background: "rgba(var(--fg-rgb),0.06)", border: "1px solid var(--circuit-card-border)", color: "var(--fg)", borderRadius: 6, fontSize: 12, padding: "3px 6px", outline: "none" }} />
              <select value={unit} onChange={(e) => setUnit(e.target.value as TimeConfig["timestep_unit"])}
                className="flex-1"
                style={{ background: "transparent", border: "none", color: "var(--fg)", fontSize: 12, outline: "none", cursor: "pointer" }}>
                <option value="hour">Hour</option>
                <option value="day">Day</option>
                <option value="week">Week</option>
                <option value="month">Month</option>
                <option value="quarter">Quarter</option>
                <option value="year">Year</option>
              </select>
            </div>
          </div>

          <div>
            <label style={lbl}>Steps</label>
            <input type="number" min="1" step="1" value={steps} onChange={(e) => setSteps(e.target.value)} style={inp} />
          </div>

          {error && (
            <p className="text-[11px] px-3 py-2 rounded-lg" style={{ color: "var(--status-failed)", background: "color-mix(in srgb, var(--status-failed) 8%, transparent)", border: "1px solid color-mix(in srgb, var(--status-failed) 20%, transparent)" }}>{error}</p>
          )}

          <div className="flex gap-3 pt-1">
            <button type="button" onClick={handleClose}
              className="flex-1 py-2 rounded-lg text-[12px] font-medium transition-colors"
              style={{ color: "var(--circuit-text-secondary)", background: "var(--circuit-card-bg)", border: "1px solid var(--circuit-card-border)" }}>
              Cancel
            </button>
            <button type="submit" disabled={loading}
              className="flex-2 px-6 py-2 rounded-lg text-[12px] font-semibold disabled:opacity-60 transition-all"
              style={{ background: "linear-gradient(135deg, rgba(245,158,11,0.22), rgba(245,158,11,0.14))", border: "1px solid rgba(245,158,11,0.38)", color: "var(--accent)", flex: 2 }}>
              {loading ? "Scheduling…" : "Schedule operation"}
            </button>
          </div>
        </form>
      </div>
    </>
  );
}
