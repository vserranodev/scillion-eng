"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { getSourceFiles, uploadSourceFile, detachSourceFile } from "@/lib/api";
import type { SourceFileRead } from "@/lib/api";

/**
 * "File sources" — the modal (opened from the playground's icon button) that manages a model's uploaded
 * source files: a minimal row of up to MAX_ACTIVE current slots (swap / detach) plus a collapsible
 * history/timeline of superseded files (the audit trail). Bytes are purged on supersede; rows are kept.
 */

const MAX_ACTIVE = 3; // mirrors backend settings.MAX_ACTIVE_SOURCE_FILES

const STATUS: Record<string, { label: string; rgb: string }> = {
  attached:     { label: "attached",     rgb: "var(--fg-rgb)" },
  building:     { label: "building",     rgb: "var(--c-blue-rgb)" },
  needs_review: { label: "needs review", rgb: "var(--c-amber-rgb)" },
  verified:     { label: "verified",     rgb: "var(--c-pos-rgb)" },
  stale:        { label: "stale",        rgb: "var(--c-amber-rgb)" },
  failed:       { label: "failed",       rgb: "var(--c-neg-rgb)" },
};

function formatSize(n?: number | null): string {
  if (!n) return "";
  if (n < 1024) return `${n} B`;
  if (n < 1_048_576) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1_048_576).toFixed(1)} MB`;
}

function ago(iso?: string | null): string {
  if (!iso) return "";
  const seconds = Math.floor((Date.now() - Date.parse(iso)) / 1000);
  if (Number.isNaN(seconds)) return "";
  if (seconds < 60) return "just now";
  const m = Math.floor(seconds / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

const kindIcon = (kind: string) => (kind === "excel" ? "ti-file-spreadsheet" : "ti-file-text");

export function FileSourcesModal({
  stateId, onClose, onChanged, onBuild,
}: {
  stateId: number; onClose: () => void; onChanged?: () => void;
  /** Fired by a slot's "Build" action → the host opens Prometheus to build the model from this file. */
  onBuild?: (file: SourceFileRead) => void;
}) {
  const [files, setFiles] = useState<SourceFileRead[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const replaceIdRef = useRef<number | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await getSourceFiles({ path: { state_id: stateId }, query: { include_history: true } });
      setFiles((res.data ?? []) as SourceFileRead[]);
    } catch {
      setError("Couldn't load file sources.");
    } finally {
      setLoading(false);
    }
  }, [stateId]);
  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const current = files.filter((f) => !f.superseded_at);
  const history = files.filter((f) => f.superseded_at);

  const pick = (replaceId: number | null) => { replaceIdRef.current = replaceId; inputRef.current?.click(); };

  const send = useCallback(async (file: File | undefined) => {
    if (!file) return;
    setBusy(true); setError(null);
    try {
      const { error: uploadErr } = await uploadSourceFile({
        body: { file },
        path: { state_id: stateId },
        query: replaceIdRef.current != null ? { replace_id: replaceIdRef.current } : undefined,
      });
      if (uploadErr) {
        const detail = (uploadErr as { detail?: unknown }).detail;
        setError(typeof detail === "string" ? detail : "Upload failed — check the file type or the 3-file limit.");
      } else {
        await load();
        onChanged?.();
      }
    } catch {
      setError("Upload failed.");
    } finally {
      setBusy(false);
      replaceIdRef.current = null;
      if (inputRef.current) inputRef.current.value = "";
    }
  }, [stateId, load, onChanged]);

  const detach = async (id: number) => {
    setBusy(true); setError(null);
    try { await detachSourceFile({ path: { file_id: id } }); await load(); onChanged?.(); }
    catch { setError("Couldn't detach the file."); }
    finally { setBusy(false); }
  };

  if (typeof document === "undefined") return null;

  const emptySlots = Math.max(0, MAX_ACTIVE - current.length);
  const cardStyle = { border: "1px solid rgba(var(--fg-rgb),0.1)", background: "rgba(var(--fg-rgb),0.02)" } as const;

  return createPortal(
    <div className="fixed inset-0 z-[150] flex items-center justify-center px-4" onClick={onClose}>
      <div className="absolute inset-0" style={{ background: "rgba(0,0,0,0.55)", backdropFilter: "blur(3px)" }} />
      <div
        className="relative w-[min(680px,100%)] rounded-2xl shadow-xl"
        style={{ border: "1px solid rgba(var(--fg-rgb),0.1)", background: "var(--bg-raised)", boxShadow: "0 20px 60px rgba(0,0,0,0.45)" }}
        onClick={(e) => e.stopPropagation()}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => { e.preventDefault(); replaceIdRef.current = null; send(e.dataTransfer.files?.[0]); }}
      >
        <input
          ref={inputRef}
          type="file"
          accept=".xlsx,.xls,.csv"
          className="hidden"
          onChange={(e) => send(e.target.files?.[0])}
        />

        {/* Header */}
        <div className="flex items-center justify-between px-5 pt-4 pb-3" style={{ borderBottom: "1px solid rgba(var(--fg-rgb),0.08)" }}>
          <div className="flex items-center gap-2">
            <h3 className="text-[15px] font-semibold" style={{ color: "var(--fg)" }}>File sources</h3>
            <span className="text-[11px] tabular-nums px-1.5 py-0.5 rounded" style={{ background: "rgba(var(--fg-rgb),0.06)", color: "rgba(var(--fg-rgb),0.55)" }}>
              {current.length}/{MAX_ACTIVE}
            </span>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="text-[13px]" style={{ color: "var(--fg)", opacity: 0.6 }}>✕</button>
        </div>

        {/* Body */}
        <div className="p-5">
          {loading ? (
            <div className="py-10 text-center text-[12px]" style={{ color: "rgba(var(--fg-rgb),0.5)" }}>Loading…</div>
          ) : (
            <>
              <div className="grid gap-3" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))" }}>
                {current.map((f) => {
                  const s = STATUS[f.status] ?? STATUS.attached;
                  return (
                    <div key={f.id} className="relative rounded-xl p-3" style={cardStyle}>
                      {f.is_reference && (
                        <i className="ti ti-star-filled absolute right-2 top-2 text-[11px]" style={{ color: "var(--accent)" }} aria-label="Reference" />
                      )}
                      <div className="flex items-center gap-1.5 min-w-0">
                        <i className={`ti ${kindIcon(f.kind)} text-[14px]`} style={{ color: "rgba(var(--fg-rgb),0.55)" }} aria-hidden="true" />
                        <span className="text-[12px] font-medium truncate" style={{ color: "var(--fg)" }} title={f.filename}>{f.filename}</span>
                      </div>
                      <div className="mt-1 text-[10px] uppercase tracking-wide" style={{ color: "rgba(var(--fg-rgb),0.4)" }}>
                        {f.kind}{f.size_bytes ? ` · ${formatSize(f.size_bytes)}` : ""} · {ago(f.created_at)}
                      </div>
                      <div className="mt-2 inline-flex items-center gap-1 text-[10px] font-semibold" style={{ color: `rgba(${s.rgb},0.9)` }}>
                        <span className="h-1.5 w-1.5 rounded-full" style={{ background: `rgba(${s.rgb},0.9)` }} />
                        {s.label}
                      </div>
                      <div className="mt-2.5 flex items-center gap-1.5">
                        {onBuild && (
                          <button type="button" disabled={busy} onClick={() => { onBuild(f); onClose(); }} title="Build the model from this file with Prometheus"
                            className="inline-flex items-center justify-center rounded-md disabled:opacity-40"
                            style={{ width: 22, height: 22, color: "rgba(var(--c-blue-rgb),0.95)", background: "rgba(var(--c-blue-rgb),0.16)" }}>
                            <i className="ti ti-tool text-[11px]" aria-hidden="true" />
                          </button>
                        )}
                        <button type="button" disabled={busy} onClick={() => pick(f.id)} title="Replace (swap)"
                          className="inline-flex items-center justify-center rounded-md disabled:opacity-40"
                          style={{ width: 22, height: 22, color: "var(--fg)", background: "rgba(var(--fg-rgb),0.06)" }}>
                          <i className="ti ti-arrows-exchange text-[11px]" aria-hidden="true" />
                        </button>
                        <button type="button" disabled={busy} onClick={() => detach(f.id)} title="Remove (keeps history)"
                          className="inline-flex items-center justify-center rounded-md disabled:opacity-40"
                          style={{ width: 22, height: 22, color: "rgba(var(--c-neg-rgb),0.9)", background: "rgba(var(--c-neg-rgb),0.1)" }}>
                          <i className="ti ti-trash text-[11px]" aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  );
                })}

                {Array.from({ length: emptySlots }).map((_, i) => (
                  <button
                    key={`slot-${i}`}
                    type="button"
                    disabled={busy}
                    onClick={() => pick(null)}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => { e.preventDefault(); e.stopPropagation(); replaceIdRef.current = null; send(e.dataTransfer.files?.[0]); }}
                    className="rounded-xl flex flex-col items-center justify-center gap-1 py-6 transition-colors hover:bg-white/[0.03] disabled:opacity-50"
                    style={{ border: "1px dashed rgba(var(--fg-rgb),0.18)", color: "rgba(var(--fg-rgb),0.5)", minHeight: 108 }}
                  >
                    <i className="ti ti-upload text-[16px]" aria-hidden="true" />
                    <span className="text-[11px] font-medium">Add source</span>
                    <span className="text-[9px]" style={{ opacity: 0.7 }}>drop .xlsx / .csv</span>
                  </button>
                ))}
              </div>

              {busy && <div className="mt-3 text-[11px]" style={{ color: "rgba(var(--c-blue-rgb),0.9)" }}>Working…</div>}
              {error && <div className="mt-3 text-[11px]" style={{ color: "rgba(var(--c-neg-rgb),0.9)" }}>{error}</div>}

              {history.length > 0 && (
                <div className="mt-4 pt-3" style={{ borderTop: "1px solid rgba(var(--fg-rgb),0.08)" }}>
                  <button type="button" onClick={() => setShowHistory((v) => !v)} className="inline-flex items-center gap-1 text-[11px] font-medium" style={{ color: "rgba(var(--fg-rgb),0.6)" }}>
                    <i className={`ti ti-chevron-${showHistory ? "down" : "right"} text-[11px]`} aria-hidden="true" />
                    History ({history.length})
                  </button>
                  {showHistory && (
                    <div className="mt-2 space-y-1.5">
                      {history.map((f) => (
                        <div key={f.id} className="flex items-center justify-between gap-3 text-[11px]" style={{ color: "rgba(var(--fg-rgb),0.5)" }}>
                          <span className="flex items-center gap-1.5 min-w-0">
                            <i className={`ti ${kindIcon(f.kind)} text-[11px]`} aria-hidden="true" />
                            <span className="truncate" title={f.filename}>{f.filename}</span>
                          </span>
                          <span className="shrink-0 text-[10px]" title={f.superseded_at ?? undefined}>superseded {ago(f.superseded_at)}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
