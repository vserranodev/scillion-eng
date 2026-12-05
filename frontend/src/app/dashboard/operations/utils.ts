import { type TimeConfig } from "@/lib/api";

export const UNIT_MS: Record<string, number> = {
  hour: 60 * 60 * 1000,
  day: 24 * 60 * 60 * 1000,
  week: 7 * 24 * 60 * 60 * 1000,
  month: 30.44 * 24 * 60 * 60 * 1000,
  quarter: 91.31 * 24 * 60 * 60 * 1000,
  year: 365.25 * 24 * 60 * 60 * 1000,
};

export const UNIT_LABELS: Record<string, string> = {
  hour: "Hourly", day: "Daily", week: "Weekly",
  month: "Monthly", quarter: "Quarterly", year: "Yearly",
};

export function nextStepMs(tc: TimeConfig, done: number): number {
  const deltaT = tc.delta_t ?? 1;
  const unitMs = UNIT_MS[tc.timestep_unit] ?? UNIT_MS.day;
  return new Date(tc.start_time).getTime() + done * deltaT * unitMs - Date.now();
}

export function formatCountdown(ms: number): string {
  if (ms <= 0) return "now";
  const s = Math.floor(ms / 1000);
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60), sec = s % 60;
  if (d > 0) return `${d} day${d !== 1 ? "s" : ""} ${h} hour${h !== 1 ? "s" : ""}`;
  if (h > 0) return `${h} hour${h !== 1 ? "s" : ""} ${m} minute${m !== 1 ? "s" : ""}`;
  if (m > 0) return `${m} minute${m !== 1 ? "s" : ""} ${sec} second${sec !== 1 ? "s" : ""}`;
  return `${sec} second${sec !== 1 ? "s" : ""}`;
}

export function formatLate(ms: number): string {
  const s = Math.floor(Math.abs(ms) / 1000);
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d} day${d !== 1 ? "s" : ""} overdue`;
  if (h > 0) return `${h} hour${h !== 1 ? "s" : ""} overdue`;
  if (m > 0) return `${m} minute${m !== 1 ? "s" : ""} overdue`;
  return "overdue";
}

export function isActive(status: string): boolean {
  return status === "pending" || status === "running";
}

export function statusColor(status: string): string {
  if (status === "running") return "var(--status-running)";
  if (status === "pending") return "var(--status-pending)";
  if (status === "completed") return "var(--status-completed)";
  if (status === "failed") return "var(--status-failed)";
  return "var(--status-cancelled)";
}
