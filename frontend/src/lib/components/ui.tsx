"use client";

import React, { useState, useEffect, useRef, useCallback, type ReactNode } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { clearAccessToken, getAccessToken } from "@/lib/utils";
import { getCheckpoints } from "@/lib/api";
import { ScillionMark } from "./scillion-mark";
import { BlueprintPickerModal } from "./blueprint-picker-modal";
import { CheckpointPanel, anomalyHeadline, type AnomalyReport } from "./checkpoint-panel";
import { NoticeToast } from "./notice-toast";
import { ThemeToggle } from "./theme-toggle";
import { LayoutTemplate, Clock, Network } from "lucide-react";

const BG_POLL_INTERVAL_MS = 30_000;
const READ_IDS_KEY = "scillion_read_notif_ids";

function getReadIds(): Set<number> {
  if (typeof window === "undefined") return new Set();
  try { return new Set(JSON.parse(localStorage.getItem(READ_IDS_KEY) ?? "[]") as number[]); }
  catch { return new Set(); }
}

/* ═══════════════════════════════════════════════════
   TYPES
   ═══════════════════════════════════════════════════ */

export type Operand = { stateful: boolean; id: number; name: string };

/** Extract identifier names from an operation string. Supports names with spaces. */
export function extractOperandNamesFromOperation(operation: string): string[] {
  const matches = operation.match(/[a-zA-Z_][a-zA-Z0-9_ ]*/g);
  const result = matches ? [...new Set(matches)].map(m => m.trim()).filter(m => m.length > 0) : [];
  return result;
}

/* ═══════════════════════════════════════════════════
   LAYOUT
   ═══════════════════════════════════════════════════ */

/** Page shell with nav */
export function Navbar({ rightSlot, centerSlot }: { rightSlot?: ReactNode; centerSlot?: ReactNode }) {
  const router = useRouter();
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [showBlueprints, setShowBlueprints] = useState(false);
  const [showCheckpoints, setShowCheckpoints] = useState(false);
  const [notifCount, setNotifCount] = useState(0);
  const [blueprintState, setBlueprintState] = useState<{ stateId: number; stateName: string } | null>(null);
  const [toast, setToast] = useState<{ message: string; tone: "success" | "info" | "warning"; action?: { label: string; onClick: () => void } } | null>(null);
  const bgPollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const prevNotifCountRef = useRef(0);

  const pollNotifications = useCallback(async () => {
    const token = getAccessToken();
    if (!token) return;
    try {
      const res = await getCheckpoints({ query: { limit: 30, offset: 0 }, headers: { Authorization: `Bearer ${token}` } });
      if (!res.data) return;
      const readIds = getReadIds();
      const unseen = res.data.filter((it) => it.kind === "notification" && !readIds.has(it.id));
      const count = unseen.length;
      setNotifCount(count);
      if (count > prevNotifCountRef.current) {
        const newest = unseen[0];
        const nd = newest?.notification_data as Record<string, unknown> | null | undefined;
        const event = nd?.event as string | undefined;
        if (event === "anomaly") {
          const anomalies = nd?.anomalies as AnomalyReport[] | undefined;
          const opName = newest?.state_name ?? null;
          const suffix = opName ? ` · ${opName}` : "";
          let msg: string;
          if (anomalies && anomalies.length > 0) {
            // A toast fits one component — the full set is on the checkpoint it opens.
            const moved = anomalyHeadline(anomalies[0]);
            const dir = moved.change_pct > 0 ? "↑" : "↓";
            msg = `${moved.name} ${dir} ${Math.abs(moved.change_pct)}%${suffix}`;
          } else {
            msg = `Anomaly detected${suffix}`;
          }
          setToast({ message: msg, tone: "warning", action: { label: "View signals", onClick: () => setShowCheckpoints(true) } });
        }
      }
      prevNotifCountRef.current = count;
    } catch { /* silently ignore */ }
  }, []);

  useEffect(() => {
    const checkAuth = () => {
      const token = typeof window !== "undefined" ? localStorage.getItem("scillion_access_token") : null;
      setIsAuthenticated(!!(token && token !== "undefined" && token.length > 10));
    };
    checkAuth();
  }, []);

  useEffect(() => {
    if (!isAuthenticated) return;
    void pollNotifications();
    bgPollRef.current = setInterval(() => void pollNotifications(), BG_POLL_INTERVAL_MS);
    return () => { if (bgPollRef.current) clearInterval(bgPollRef.current); };
  }, [isAuthenticated, pollNotifications]);

  const handleLogout = () => {
    clearAccessToken();
    setIsAuthenticated(false);
    router.push("/");
    router.refresh();
  };

  const handleBlueprintApplied = (stateId: number, stateName: string) => {
    setShowBlueprints(false);
    setBlueprintState({ stateId, stateName });
    setToast({ message: `Blueprint "${stateName}" applied successfully`, tone: "success", action: { label: "Go to model", onClick: () => router.push(`/dashboard/${stateId}`) } });
  };



  return (
    <>
      <nav
        className="sticky top-0 z-[300] backdrop-blur-xl relative"
        style={{
          background: "rgba(var(--bg-base-rgb), 0.92)",
          borderBottom: "1px solid var(--border-subtle)",
        }}
      >
        <div className="mx-auto flex max-w-7xl items-center justify-between px-3 sm:px-8 h-[52px]">
          <Link
            href={isAuthenticated ? "/dashboard" : "/"}
            className="flex items-center gap-0.5 text-[14px] font-semibold tracking-tight transition-opacity hover:opacity-80"
            style={{ color: "var(--fg)" }}
          >
            <span style={{ color: "var(--accent)", display: "inline-flex", alignItems: "center" }}>
              <ScillionMark variant="crest" size={15} strokeWidth={1.4} />
            </span>scillion
          </Link>
          {centerSlot && (
            <div className="absolute left-1/2 -translate-x-1/2 items-center select-none hidden md:flex">
              {centerSlot}
            </div>
          )}

          <div className="flex items-center gap-3 sm:gap-6">
            {!isAuthenticated && rightSlot}
            {isAuthenticated && (
              <button
                data-onboarding="ob-blueprints-btn"
                title="Blueprints"
                onClick={() => {
                  setShowBlueprints(true);
                  window.dispatchEvent(new CustomEvent("ob:blueprints-opened"));
                }}
                className="text-white/45 hover:text-white transition-colors duration-200"
              >
                <LayoutTemplate size={15} strokeWidth={1.8} />
              </button>
            )}
            {isAuthenticated && (
              <Link
                href="/dashboard/operations"
                title="Operations"
                className="text-white/45 hover:text-white transition-colors duration-200"
              >
                <Network size={15} strokeWidth={1.8} />
              </Link>
            )}
            {isAuthenticated && (
              <button
                type="button"
                title="Checkpoints"
                onClick={() => setShowCheckpoints(true)}
                className="relative flex items-center transition-colors duration-200 text-white/45 hover:text-white"
              >
                <Clock size={15} strokeWidth={1.8} />
                {notifCount > 0 && (
                  <span
                    className="absolute flex items-center justify-center rounded-full font-bold"
                    style={{
                      top: -4, right: -6,
                      minWidth: 15, height: 15,
                      padding: "0 3px",
                      fontSize: 9,
                      background: "rgba(255,255,255,0.88)",
                      color: "#111",
                    }}
                  >
                    {notifCount > 9 ? "9+" : notifCount}
                  </span>
                )}
              </button>
            )}
            <Link
              href="/usage"
              className="text-[9px] sm:text-[11px] font-medium text-white/45 hover:text-white transition-colors duration-200"
            >
              Guide
            </Link>
            <ThemeToggle />
            {isAuthenticated && (
              <button
                onClick={handleLogout}
                className="group flex items-center gap-2.5 text-[9px] sm:text-[11px] font-medium text-white/45 hover:text-white transition-colors duration-200"
              >
                <div className="flex h-6 w-6 items-center justify-center rounded-md border border-white/5 bg-white/5 transition-all duration-200 group-hover:bg-white/10 group-hover:border-white/10">
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
                    <polyline points="16 17 21 12 16 7" />
                    <line x1="21" y1="12" x2="9" y2="12" />
                  </svg>
                </div>
              </button>
            )}
          </div>
        </div>
      </nav>
      {typeof window !== "undefined" && showBlueprints && createPortal(
        <BlueprintPickerModal
          onClose={() => setShowBlueprints(false)}
          onSuccess={handleBlueprintApplied}
          showUseButton={isAuthenticated}
        />,
        document.body
      )}
      <CheckpointPanel
        open={showCheckpoints}
        onClose={() => setShowCheckpoints(false)}
        onNotifCount={setNotifCount}
      />
      {typeof window !== "undefined" && createPortal(
        <NoticeToast
          message={toast?.message ?? null}
          onClose={() => setToast(null)}
          tone={toast?.tone ?? "info"}
          action={toast?.action}
        />,
        document.body
      )}
    </>
  );
}

/** Page shell */
type Crumb = { label: string; href?: string };

function BreadcrumbRow({ crumbs, size }: { crumbs: Crumb[]; size: "sm" | "md" }) {
  const fs = size === "sm" ? "text-[10px]" : "text-[11px]";
  const sepColor = size === "sm" ? "rgba(var(--fg-rgb),0.18)" : "rgba(var(--fg-rgb),0.2)";
  return (
    <div className={`flex items-center gap-1.5 ${fs}`}>
      {crumbs.map((c, i) => {
        const isLast = i === crumbs.length - 1;
        return (
          <React.Fragment key={i}>
            {i > 0 && <span style={{ color: sepColor }}>/</span>}
            {c.href
              ? <Link href={c.href} className="transition-colors hover:opacity-80 truncate max-w-[140px]"
                  style={{ color: isLast ? "rgba(var(--fg-rgb),0.55)" : "rgba(var(--fg-rgb),0.38)" }}>{c.label}</Link>
              : <span className={isLast ? "font-medium truncate max-w-[200px]" : "truncate max-w-[140px]"}
                  style={{ color: isLast ? "rgba(var(--fg-rgb),0.55)" : "rgba(var(--fg-rgb),0.38)" }}>{c.label}</span>
            }
          </React.Fragment>
        );
      })}
    </div>
  );
}

export function Shell({ children, crumbs, title }: { children: ReactNode; crumbs?: Crumb[]; title?: string }) {
  const activeCrumbs: Crumb[] = crumbs ?? (title ? [{ label: "Models", href: "/dashboard" }, { label: title }] : []);

  return (
    <main
      className="h-screen flex flex-col overflow-hidden"
      style={{ background: "var(--bg-base)" }}
    >
      <style>{`@keyframes shellFadeIn { from { opacity: 0 } to { opacity: 1 } }`}</style>
      <Navbar centerSlot={activeCrumbs.length ? <BreadcrumbRow crumbs={activeCrumbs} size="sm" /> : undefined} />
      {activeCrumbs.length > 0 && (
        <div className="md:hidden flex items-center gap-1.5 px-4 py-2" style={{ borderBottom: "1px solid rgba(var(--fg-rgb),0.06)" }}>
          <BreadcrumbRow crumbs={activeCrumbs} size="md" />
        </div>
      )}
      {/* Using flex-1 and overflow-hidden here is key.
         It ensures the ChatInterface takes up the rest of the screen
         without pushing the Navbar off the top.
      */}
      <div className="flex-1 overflow-y-auto overflow-x-hidden" style={{ animation: "shellFadeIn 0.7s ease both" }}>
        {children}
      </div>
    </main>
  );
}
/* ═══════════════════════════════════════════════════
   DESIGN SYSTEM — PRIMITIVES
   ═══════════════════════════════════════════════════ */

/** Section card */
export function Card({
  children,
  className,
  accentBorder,
}: {
  children: ReactNode;
  className?: string;
  accentBorder?: "emerald" | "violet";
}) {
  const borderColor =
    accentBorder === "emerald"
      ? "rgba(var(--c-pos-rgb),0.18)"
      : accentBorder === "violet"
        ? "rgba(129, 140, 248, 0.18)"
        : "var(--border-default)";
  return (
    <div
      className={`rounded-2xl p-5 transition-all duration-200 ${className ?? ""}`}
      style={{
        background: "linear-gradient(180deg, rgba(var(--fg-rgb),0.022) 0%, rgba(var(--fg-rgb),0.008) 100%), var(--bg-raised)",
        border: `1px solid ${borderColor}`,
        boxShadow: "0 10px 30px rgba(0,0,0,0.22), inset 0 1px 0 rgba(var(--fg-rgb),0.02)",
      }}
    >
      {children}
    </div>
  );
}

/** Section header */
export function CardHeader({
  label,
  count,
  icon,
  iconColor,
  tooltip,
}: {
  label: string;
  count?: number;
  icon?: React.ReactNode;
  iconColor?: string;
  tooltip?: string;
}) {
  return (
    <div className="flex items-center gap-2.5 mb-3.5">
      {icon && (
        <span className="flex items-center text-[12px]" style={{ color: iconColor ?? "var(--accent)" }}>
          {icon}
        </span>
      )}
      <h2 className="text-[10px] font-semibold uppercase tracking-[0.14em]" style={{ color: "var(--fg-secondary)" }}>
        {label}
      </h2>
      {count !== undefined && (
        <span className="rounded-full px-2 py-[1px] text-[10px] font-semibold tabular-nums" style={{ background: "rgba(var(--fg-rgb),0.06)", color: "rgba(var(--fg-rgb),1)", opacity: 0.88, border: "1px solid rgba(var(--fg-rgb),0.12)" }}>
          {count}
        </span>
      )}
      {tooltip && <span className="ml-auto"><InfoButton text={tooltip} /></span>}
    </div>
  );
}

/** Single data row */
export function Row({ 
  children, 
  last, 
  className 
}: { 
  children: ReactNode; 
  last?: boolean; 
  className?: string; 
}) {
  return (
    <div
      className={`flex items-center gap-3 px-1.5 py-2 rounded-md transition-colors duration-150 ${className ?? ""}`}
      style={{ borderBottom: last ? "none" : "1px solid rgba(var(--fg-rgb),0.05)" }}
    >
      {children}
    </div>
  );
}

/** ID badge */
export function IdBadge({ children }: { children: ReactNode }) {
  return (
    <span className="inline-flex h-5 w-5 flex-shrink-0 items-center justify-center rounded text-[9px] font-mono font-semibold" style={{ background: "rgba(var(--fg-rgb),0.06)", color: "rgba(var(--fg-rgb),1)", opacity: 0.85, border: "1px solid rgba(var(--fg-rgb),0.1)" }}>
      {children}
    </span>
  );
}

/** Edit button */
export function EditBtn({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={(e) => { e.stopPropagation(); onClick(); }}
      className="h-6 w-6 flex items-center justify-center rounded text-white/25 hover:text-white hover:bg-white/[0.08] transition-all"
    >
      <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
    </button>
  );
}

/** Delete button */
export function DelBtn({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={(e) => { e.stopPropagation(); onClick(); }}
      className="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded transition-all text-white/25 hover:text-red-400 hover:bg-red-500/[0.08]"
    >
      <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/>
      </svg>
    </button>
  );
}

/** Text input */
export function Input({
  label,
  value,
  onChange,
  placeholder,
  required,
  w,
  grow,
  maxLength,
}: {
  label: string | React.ReactNode;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  required?: boolean;
  w?: string;
  grow?: boolean;
  maxLength?: number;
}) {
  return (
    <div className={grow ? "flex-1 min-w-0" : ""}>
      <label className="mb-1.5 flex items-center justify-between text-[10px] font-semibold uppercase tracking-[0.14em]" style={{ color: "var(--fg)", opacity: 0.7 }}>
        <span>{label}</span>
        {maxLength && (
          <span className="font-mono normal-case tracking-normal" style={{ opacity: value.length >= maxLength ? 1 : 0.4, color: value.length >= maxLength ? "rgba(var(--c-neg-rgb),0.9)" : "inherit" }}>
            {value.length}/{maxLength}
          </span>
        )}
      </label>
      <input
        type="text"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        required={required}
        maxLength={maxLength}
        className={`${w ?? "w-full"} h-[36px] rounded-lg px-3 text-[12px] transition-all duration-200`}
        style={{ background: "rgba(var(--fg-rgb),0.018)", border: "1px solid rgba(var(--fg-rgb),0.12)", color: "rgba(var(--fg-rgb),1)" }}
      />
    </div>
  );
}

/** Gold button */
export function GoldBtn({
  children,
  type,
  onClick,
  disabled,
  className,
  size = "default",
}: {
  children: ReactNode;
  type?: "submit" | "button";
  onClick?: () => void;
  disabled?: boolean;
  className?: string;
  size?: "small" | "default";
}) {
  const sizeClasses = {
    small: "h-6 px-2 py-1 text-xs",
    default: "h-[36px] px-4 text-[11px]",
  };

  return (
    <button
      type={type ?? "button"}
      onClick={onClick}
      disabled={disabled}
      className={`${sizeClasses[size]} rounded-lg font-semibold transition-all duration-200 disabled:opacity-40 ${className || ""}`}
      style={{ background: "var(--accent)", color: "var(--bg-base)", boxShadow: "0 6px 16px rgba(var(--accent-rgb), 0.22)" }}
    >
      {children}
    </button>
  );
}

/* ── Result display primitives ── */

export function ResultPanel({ 
  children, 
  className 
}: { 
  children: ReactNode; 
  className?: string; 
}) {
  return (
    <div
      className={`mt-4 rounded-xl p-3.5 space-y-2 ${className ?? ""}`}
      style={{
        background: "rgba(var(--fg-rgb),0.02)",
        border: "1px solid rgba(var(--fg-rgb),0.1)",
        boxShadow: "inset 0 1px 0 rgba(255,255,255,0.03)",
      }}
    >
      {children}
    </div>
  );
}

export function ResultKV({ label, value, accent }: { label: string; value: string; accent?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-4">
      <span className="text-[11px] truncate" style={{ color: "var(--fg)", opacity: accent ? 1 : 0.85 }}>{label}</span>
      <span className="text-[11px] font-mono tabular-nums text-right flex-shrink-0" style={{ color: accent ? "var(--accent)" : "var(--fg)" }}>{value}</span>
    </div>
  );
}

export function ResultGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="space-y-1.5">
      <p className="text-[10px] font-semibold uppercase tracking-[0.1em]" style={{ color: "var(--fg)", opacity: 0.7 }}>{label}</p>
      {children}
    </div>
  );
}

export function ResultDivider() {
  return <div style={{ height: "1px", background: "rgba(var(--fg-rgb),0.05)" }} />;
}

/** Info icon with click-toggle panel. `children` for rich content, `text` for a plain string. */
export function InfoButton({ text, children, align = "left", panelWidth = "w-64" }: { text?: string; children?: React.ReactNode; align?: "left" | "right" | "center"; panelWidth?: string }) {
  const [open, setOpen] = useState(false);
  const [panelPos, setPanelPos] = useState<{ top: number; left: number } | null>(null);
  const ref = useRef<HTMLSpanElement>(null);
  const isMobile = typeof window !== "undefined" && window.innerWidth < 640;

  useEffect(() => {
    if (!open) { setPanelPos(null); return; }
    function handler(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", handler);
    if (ref.current) {
      const rect = ref.current.getBoundingClientRect();
      const PANEL_H_ESTIMATE = 360;
      const spaceBelow = window.innerHeight - rect.bottom;
      const top = spaceBelow >= PANEL_H_ESTIMATE
        ? rect.bottom + 8
        : Math.max(52 + 8, rect.top - PANEL_H_ESTIMATE - 8);
      const centerX = rect.left + rect.width / 2;
      setPanelPos({ top, left: align === "center" ? centerX : align === "right" ? rect.right : rect.left });
    }
    return () => document.removeEventListener("mousedown", handler);
  }, [open, align]);

  const panelContent = (
    <div style={{ background: "var(--bg-overlay)", border: "1px solid rgba(var(--fg-rgb),0.1)", boxShadow: "0 8px 32px rgba(0,0,0,0.5)" }} className="rounded-xl">
      {children ?? <p className="px-3.5 py-3 text-[11px] leading-relaxed" style={{ color: "rgba(var(--fg-rgb),0.65)" }}>{text}</p>}
    </div>
  );

  return (
    <span ref={ref} className="relative inline-flex items-center">
      <button
        type="button"
        onClick={(e) => { e.stopPropagation(); setOpen(v => !v); }}
        className="flex h-4 w-4 items-center justify-center rounded-full transition-all"
        style={{
          color: open ? "rgba(var(--fg-rgb),0.8)" : "rgba(var(--fg-rgb),0.45)",
          background: open ? "rgba(var(--fg-rgb),0.10)" : "rgba(var(--fg-rgb),0.04)",
          border: `1px solid ${open ? "rgba(var(--fg-rgb),0.2)" : "rgba(var(--fg-rgb),0.08)"}`,
        }}
      >
        <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/>
        </svg>
      </button>
      {open && panelPos && createPortal(
        isMobile
          ? (
            <div style={{ position: "fixed", top: panelPos.top, left: 0, right: 0, display: "flex", justifyContent: "center", padding: "0 1rem", zIndex: 99999, pointerEvents: "none" }}>
              <div style={{ pointerEvents: "auto", maxWidth: "360px", width: "100%", maxHeight: `calc(100vh - ${panelPos.top}px - 16px)`, overflowY: "auto" }}>
                {panelContent}
              </div>
            </div>
          ) : (
            <div style={{
              position: "fixed",
              top: panelPos.top,
              ...(align === "center"
                ? { left: panelPos.left, transform: "translateX(-50%)" }
                : align === "right"
                  ? { right: window.innerWidth - panelPos.left }
                  : { left: panelPos.left }),
              zIndex: 99999,
              width: "256px",
              maxHeight: `calc(100vh - ${panelPos.top}px - 16px)`,
              overflowY: "auto",
            }}>
              {panelContent}
            </div>
          ),
        document.body
      )}
    </span>
  );
}

/** Hint text */
export function Hint({ children }: { children: React.ReactNode }) {
  return (
    <p className="mt-2 text-[11px] leading-relaxed" style={{ color: "rgba(var(--fg-rgb),0.68)" }}>
      {children}
    </p>
  );
}

/** Monospace inline snippet */
export function M({ children }: { children: React.ReactNode }) {
  return (
    <code
      className="rounded px-1 py-0.5 text-[10px] font-mono font-bold"
      style={{ background: "rgba(var(--fg-rgb),0.05)", color: "var(--accent)" }}
    >
      {children}
    </code>
  );
}

/** Confirmation modal — replaces browser confirm() */
export function ConfirmModal({
  open,
  title,
  description,
  confirmLabel = "Delete",
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  description?: string;
  confirmLabel?: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center pt-[72px] px-6 pb-6">
      <div className="absolute inset-0 bg-black/60" onClick={onCancel} />
      <div
        className="relative w-full max-w-sm rounded-2xl p-6 flex flex-col gap-5 animate-fadeIn"
        style={{
          background: "var(--bg-raised)",
          border: "1px solid rgba(var(--fg-rgb),0.08)",
          boxShadow: "0 20px 60px rgba(0,0,0,0.5), inset 0 1px 0 rgba(255,255,255,0.05)",
        }}
      >
        <div className="flex flex-col gap-1.5">
          <p className="text-[15px] font-semibold" style={{ color: "rgba(var(--fg-rgb),0.95)" }}>{title}</p>
          {description && (
            <p className="text-[12px] leading-relaxed" style={{ color: "rgba(var(--fg-rgb),0.68)" }}>{description}</p>
          )}
        </div>
        <div className="flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="h-8 px-4 rounded-lg text-[12px] font-medium bg-white/[0.06] hover:bg-white/10 border border-white/10 text-white/70 transition-all duration-150"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className="h-8 px-4 rounded-lg text-[12px] font-semibold bg-red-500/[0.18] hover:bg-red-500/[0.28] border border-red-500/35 text-red-300 transition-all duration-150"
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

export function ExpandableText({
  text,
  limit,
  className,
  style,
}: {
  text: string;
  limit: number;
  className?: string;
  style?: React.CSSProperties;
}) {
  const [expanded, setExpanded] = useState(false);
  if (!text || text.length <= limit) return <span className={className} style={style}>{text}</span>;
  return (
    <span className={className} style={style}>
      {expanded ? text : text.slice(0, limit).trimEnd()}
      {!expanded && (
        <span>
          {"… "}
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); setExpanded(true); }}
            className="underline-offset-2 hover:underline cursor-pointer"
            style={{ opacity: 0.6 }}
          >
            more
          </button>
        </span>
      )}
      {expanded && (
        <button
          type="button"
          onClick={(e) => { e.stopPropagation(); setExpanded(false); }}
          className="underline-offset-2 hover:underline cursor-pointer"
          style={{ opacity: 0.6 }}
        >
          {" less"}
        </button>
      )}
    </span>
  );
}

