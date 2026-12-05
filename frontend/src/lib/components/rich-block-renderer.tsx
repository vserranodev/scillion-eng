"use client";

import { useEffect, useState } from "react";
import { LineChart } from "./line-chart";
import { formatNumber } from "@/lib/utils";

// Shimmer keyframe injected once into the page
const _shimmerStyleId = "dv-block-shimmer";
if (typeof document !== "undefined" && !document.getElementById(_shimmerStyleId)) {
  const s = document.createElement("style");
  s.id = _shimmerStyleId;
  s.textContent = `
    @keyframes dvBlockShimmer {
      0%   { background-position: 200% 0 }
      100% { background-position: -200% 0 }
    }
    @keyframes dvBlockFadeIn {
      from { opacity: 0; transform: translateY(5px) }
      to   { opacity: 1; transform: translateY(0)   }
    }
  `;
  document.head.appendChild(s);
}

const SKELETON_MS = 2300;   // how long the shimmer placeholder lasts
const ROW_STAGGER_MS = 90;  // delay between each row appearing

/** Returns true after `delayMs` from first render — drives the reveal sequence. */
function useReveal(delayMs: number): boolean {
  const [revealed, setRevealed] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setRevealed(true), delayMs);
    return () => clearTimeout(t);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return revealed;
}

function ShimmerCell({ widthPct = 60 }: { widthPct?: number }) {
  return (
    <div style={{
      height: 11,
      width: `${widthPct}%`,
      borderRadius: 3,
      background: "linear-gradient(90deg, rgba(var(--fg-rgb),0.05) 0%, rgba(var(--fg-rgb),0.1) 50%, rgba(var(--fg-rgb),0.05) 100%)",
      backgroundSize: "200% 100%",
      animation: "dvBlockShimmer 1.6s ease-in-out infinite",
    }} />
  );
}

// ── Types ─────────────────────────────────────────────────────────────────────

export type SimulationChartBlock = {
  type: "simulation_chart";
  history: Record<string, number[]>;
  steps: number;
};

export type MetricCardsBlock = {
  type: "metric_cards";
  summary: Record<string, { initial: number; final: number; min?: number; max?: number }>;
  final_parameters: Record<string, number>;
};

export type CustomChartBlock = {
  type: "custom_chart";
  title: string;
  series: { name: string; values: number[] }[];
  x_label?: string;
  y_label?: string;
};

export type CustomMetricCardsBlock = {
  type: "custom_metric_cards";
  title: string;
  cards: { label: string; value: number; delta?: number; unit?: string }[];
};

export type CustomTableBlock = {
  type: "custom_table";
  title: string;
  headers: string[];
  rows: (string | number)[][];
};

export type RichBlock =
  | SimulationChartBlock
  | MetricCardsBlock
  | CustomChartBlock
  | CustomMetricCardsBlock
  | CustomTableBlock;

// ── Shared primitives ─────────────────────────────────────────────────────────

function BlockHeader({ title }: { title: string }) {
  if (!title) return null;
  return (
    <div className="px-3 pt-2.5 pb-1">
      <p className="text-[9px] uppercase tracking-[0.14em] font-medium" style={{ color: "rgba(var(--fg-rgb),0.5)" }}>
        {title}
      </p>
    </div>
  );
}

function ChartContainer({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div
      className="mt-2.5 rounded-xl overflow-hidden"
      style={{ background: "rgba(var(--fg-rgb),0.04)", border: "1px solid rgba(var(--fg-rgb),0.10)" }}
    >
      <BlockHeader title={title} />
      <div style={{ minHeight: 180 }}>{children}</div>
    </div>
  );
}

// ── Sub-renderers ─────────────────────────────────────────────────────────────

function SimulationChartBlock({ block }: { block: SimulationChartBlock }) {
  const revealed = useReveal(SKELETON_MS);
  const series = Object.entries(block.history)
    .filter(([, vals]) => vals.length > 0)
    .map(([name, values]) => ({ name, values }));
  if (!series.length) return null;

  if (!revealed) {
    return (
      <div className="mt-2.5 rounded-xl overflow-hidden"
        style={{ background: "rgba(var(--fg-rgb),0.04)", border: "1px solid rgba(var(--fg-rgb),0.10)", minHeight: 210 }}>
        <BlockHeader title={"Simulation"} />
        <div className="px-3 pb-3 space-y-2 pt-1">
          {[70, 50, 80, 60, 45].map((w, i) => <ShimmerCell key={i} widthPct={w} />)}
        </div>
      </div>
    );
  }

  return (
    <div style={{ animation: `dvBlockFadeIn 0.4s ease both` }}>
      <ChartContainer title={"Simulation"}>
        <LineChart series={series} x_label="Step" height={180} />
      </ChartContainer>
    </div>
  );
}

function MetricCardsBlock({ block }: { block: MetricCardsBlock }) {
  const revealed = useReveal(SKELETON_MS);
  const entries = Object.entries(block.summary);
  if (!entries.length) return null;

  if (!revealed) {
    return (
      <div className="mt-2.5 grid grid-cols-2 gap-1.5">
        {entries.map((_, i) => (
          <div key={i} className="rounded-xl px-3 py-3"
            style={{ background: "rgba(var(--fg-rgb),0.05)", border: "1px solid rgba(var(--fg-rgb),0.10)", minHeight: 60 }}>
            <ShimmerCell widthPct={50} />
            <div className="mt-2"><ShimmerCell widthPct={35} /></div>
          </div>
        ))}
      </div>
    );
  }

  return (
    <div className="mt-2.5 grid grid-cols-2 gap-1.5" style={{ animation: `dvBlockFadeIn 0.4s ease both` }}>
      {entries.map(([name, v], i) => {
        const delta = v.final - v.initial;
        const pct = v.initial !== 0 ? ((delta / Math.abs(v.initial)) * 100) : null;
        const isUp = delta >= 0;
        return (
          <div key={name} className="rounded-xl px-3 py-2"
            style={{
              background: "rgba(var(--fg-rgb),0.05)", border: "1px solid rgba(var(--fg-rgb),0.10)",
              animation: `dvBlockFadeIn ${ROW_STAGGER_MS * 1.5}ms ${i * ROW_STAGGER_MS}ms ease both`,
            }}>
            <p className="text-[9px] font-mono truncate mb-1" style={{ color: "rgba(var(--fg-rgb),0.55)" }}>{name}</p>
            <p className="text-[13px] font-semibold font-mono leading-none" style={{ color: "rgba(var(--fg-rgb),0.9)" }}>
              {formatNumber(v.final)}
            </p>
            {pct !== null && (
              <p className="text-[9px] font-mono mt-1" style={{ color: isUp ? "rgba(var(--c-pos-rgb),0.8)" : "rgba(var(--c-neg-rgb),0.8)" }}>
                {isUp ? "▲" : "▼"} {Math.abs(pct).toFixed(1)}%
              </p>
            )}
          </div>
        );
      })}
    </div>
  );
}

function CustomChartBlock({ block }: { block: CustomChartBlock }) {
  const revealed = useReveal(SKELETON_MS);
  const series = block.series.filter((s) => s.values.length > 0);
  if (!series.length) return null;

  if (!revealed) {
    return (
      <div className="mt-2.5 rounded-xl overflow-hidden"
        style={{ background: "rgba(var(--fg-rgb),0.04)", border: "1px solid rgba(var(--fg-rgb),0.10)", minHeight: 210 }}>
        <BlockHeader title={block.title} />
        <div className="px-3 pb-3 space-y-2 pt-1">
          {[65, 55, 75, 50, 60].map((w, i) => <ShimmerCell key={i} widthPct={w} />)}
        </div>
      </div>
    );
  }

  return (
    <div style={{ animation: `dvBlockFadeIn 0.4s ease both` }}>
      <ChartContainer title={block.title}>
        <LineChart series={series} x_label={block.x_label} y_label={block.y_label} height={180} />
      </ChartContainer>
    </div>
  );
}

function CustomMetricCardsBlock({ block }: { block: CustomMetricCardsBlock }) {
  const revealed = useReveal(SKELETON_MS);
  if (!block.cards.length) return null;

  if (!revealed) {
    return (
      <div className="mt-2.5">
        <BlockHeader title={block.title} />
        <div className="grid grid-cols-2 gap-1.5 mt-1">
          {block.cards.map((_, i) => (
            <div key={i} className="rounded-xl px-3 py-3"
              style={{ background: "rgba(var(--fg-rgb),0.05)", border: "1px solid rgba(var(--fg-rgb),0.10)", minHeight: 60 }}>
              <ShimmerCell widthPct={50} />
              <div className="mt-2"><ShimmerCell widthPct={35} /></div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="mt-2.5" style={{ animation: `dvBlockFadeIn 0.4s ease both` }}>
      <BlockHeader title={block.title} />
      <div className="grid grid-cols-2 gap-1.5 mt-1">
        {block.cards.map((card, i) => {
          const isUp = (card.delta ?? 0) >= 0;
          return (
            <div key={i} className="rounded-xl px-3 py-2"
              style={{
                background: "rgba(var(--fg-rgb),0.05)", border: "1px solid rgba(var(--fg-rgb),0.10)",
                animation: `dvBlockFadeIn ${ROW_STAGGER_MS * 1.5}ms ${i * ROW_STAGGER_MS}ms ease both`,
              }}>
              <p className="text-[9px] font-mono truncate mb-1" style={{ color: "rgba(var(--fg-rgb),0.55)" }}>{card.label}</p>
              <p className="text-[13px] font-semibold font-mono leading-none" style={{ color: "rgba(var(--fg-rgb),0.9)" }}>
                {formatNumber(card.value)}{card.unit ? <span className="text-[10px] ml-0.5" style={{ color: "rgba(var(--fg-rgb),0.5)" }}>{card.unit}</span> : null}
              </p>
              {card.delta !== undefined && (
                <p className="text-[9px] font-mono mt-1" style={{ color: isUp ? "rgba(var(--c-pos-rgb),0.8)" : "rgba(var(--c-neg-rgb),0.8)" }}>
                  {isUp ? "▲" : "▼"} {formatNumber(Math.abs(card.delta))}{card.unit ?? ""}
                </p>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// Column widths used for shimmer placeholder cells (cycles through predictable values)
const SHIMMER_WIDTHS = [55, 38, 40, 32, 28, 45, 36, 50];

function CustomTableBlock({ block }: { block: CustomTableBlock }) {
  const skeletonDone = useReveal(SKELETON_MS);
  const [visibleRows, setVisibleRows] = useState(0);

  useEffect(() => {
    if (!skeletonDone) return;
    let i = 0;
    function next() {
      i++;
      setVisibleRows(i);
      if (i < block.rows.length) setTimeout(next, ROW_STAGGER_MS);
    }
    next();
  }, [skeletonDone, block.rows.length]);

  if (!block.rows.length) return null;

  const container = (
    <div
      className="mt-2.5 rounded-xl overflow-hidden"
      style={{ background: "rgba(var(--fg-rgb),0.04)", border: "1px solid rgba(var(--fg-rgb),0.10)" }}
    >
      <BlockHeader title={block.title} />
      <div className="overflow-x-auto">
        <table className="w-full text-[11px]">
          {block.headers.length > 0 && (
            <thead>
              <tr style={{ borderBottom: "1px solid rgba(var(--fg-rgb),0.08)" }}>
                {block.headers.map((h, i) => (
                  <th key={i} className="px-2 sm:px-3 py-1.5 text-left font-medium font-mono"
                    style={{ color: "rgba(var(--fg-rgb),0.45)" }}>
                    {skeletonDone ? h : <ShimmerCell widthPct={SHIMMER_WIDTHS[i % SHIMMER_WIDTHS.length] + 15} />}
                  </th>
                ))}
              </tr>
            </thead>
          )}
          <tbody>
            {!skeletonDone
              // Shimmer skeleton rows
              ? block.rows.map((_, ri) => (
                  <tr key={ri} style={{ borderBottom: ri < block.rows.length - 1 ? "1px solid rgba(var(--fg-rgb),0.05)" : "none" }}>
                    {block.headers.map((_, ci) => (
                      <td key={ci} className="px-2 sm:px-3 py-2">
                        <ShimmerCell widthPct={SHIMMER_WIDTHS[(ri + ci) % SHIMMER_WIDTHS.length]} />
                      </td>
                    ))}
                  </tr>
                ))
              // Real rows revealed one by one
              : block.rows.map((row, ri) => (
                  <tr key={ri}
                    style={{
                      borderBottom: ri < block.rows.length - 1 ? "1px solid rgba(var(--fg-rgb),0.05)" : "none",
                      opacity: ri < visibleRows ? 1 : 0,
                      animation: ri < visibleRows ? `dvBlockFadeIn ${ROW_STAGGER_MS * 1.5}ms ease both` : "none",
                    }}>
                    {row.map((cell, ci) => (
                      <td key={ci} className="px-2 sm:px-3 py-1.5 font-mono"
                        style={{ color: ci === 0 ? "rgba(var(--fg-rgb),0.8)" : "rgba(var(--fg-rgb),0.6)" }}>
                        {typeof cell === "number" ? formatNumber(cell) : cell}
                      </td>
                    ))}
                  </tr>
                ))
            }
          </tbody>
        </table>
      </div>
    </div>
  );

  return container;
}

// ── Renderer ──────────────────────────────────────────────────────────────────

export function RichBlockRenderer({ blocks }: { blocks: RichBlock[] }) {
  if (!blocks.length) return null;
  return (
    <div className="mt-1 space-y-0">
      {blocks.map((block, i) => {
        if (block.type === "simulation_chart")    return <SimulationChartBlock key={i} block={block} />;
        if (block.type === "metric_cards")        return <MetricCardsBlock key={i} block={block} />;
        if (block.type === "custom_chart")        return <CustomChartBlock key={i} block={block} />;
        if (block.type === "custom_metric_cards") return <CustomMetricCardsBlock key={i} block={block} />;
        if (block.type === "custom_table")        return <CustomTableBlock key={i} block={block} />;
        return null;
      })}
    </div>
  );
}
