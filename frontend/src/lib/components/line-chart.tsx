"use client";

import dynamic from "next/dynamic";
import { useState, useEffect, type ComponentType, type CSSProperties } from "react";
import { formatNumber } from "@/lib/utils";

type PlotProps = {
  data: Array<Record<string, unknown>>;
  layout?: Record<string, unknown>;
  config?: Record<string, unknown>;
  style?: CSSProperties;
  useResizeHandler?: boolean;
};

const Plot = dynamic(() => import("react-plotly.js"), { ssr: false }) as ComponentType<PlotProps>;

/* ═══════════════════════════════════════════════════
   TYPES
   ═══════════════════════════════════════════════════ */

export type Series = {
  name: string;
  values: number[];
};

/* ═══════════════════════════════════════════════════
   CONSTANTS
   ═══════════════════════════════════════════════════ */

const COLOR_PALETTE_DARK = [
  "#34d399", // emerald
  "#818cf8", // indigo
  "#d4a843", // gold
  "#f87171", // red
  "#38bdf8", // sky
  "#a78bfa", // purple
  "#fb923c", // orange
  "#2dd4bf", // teal
];

const COLOR_PALETTE_LIGHT = [
  "#059669", // emerald  — darker
  "#4338ca", // indigo   — darker
  "#92650a", // gold     — darker
  "#dc2626", // red      — darker
  "#0284c7", // sky      — darker
  "#7c3aed", // purple   — darker
  "#c2410c", // orange   — darker
  "#0f766e", // teal     — darker
];


const DARK_LAYOUT = {
  paper_bgcolor: "transparent",
  plot_bgcolor: "transparent",
  font: { family: "inherit", size: 11, color: "rgba(255,255,255,0.85)" },
  margin: { t: 12, r: 12, b: 44, l: 56 },
  xaxis: {
    showgrid: true,
    gridcolor: "rgba(255,255,255,0.08)", gridwidth: 1,
    zerolinecolor: "rgba(255,255,255,0.15)", zerolinewidth: 1,
    tickfont: { size: 10, color: "rgba(255,255,255,0.7)" },
    showline: true, linewidth: 1, linecolor: "rgba(255,255,255,0.15)",
  },
  yaxis: {
    showgrid: true,
    gridcolor: "rgba(255,255,255,0.08)", gridwidth: 1,
    zerolinecolor: "rgba(255,255,255,0.15)", zerolinewidth: 1,
    tickfont: { size: 10, color: "rgba(255,255,255,0.7)" },
    showline: true, linewidth: 1, linecolor: "rgba(255,255,255,0.15)",
    rangemode: "normal",
  },
  legend: {
    orientation: "h" as const, y: -0.22, x: 0.5, xanchor: "center" as const,
    font: { size: 10, color: "rgba(255,255,255,0.8)" }, bgcolor: "transparent",
  },
  hoverlabel: {
    bgcolor: "#181f35",
    bordercolor: "rgba(255,255,255,0.12)",
    font: { size: 11, color: "rgba(228,229,234,0.9)", family: "inherit" },
  },
};

const LIGHT_LAYOUT = {
  paper_bgcolor: "transparent",
  plot_bgcolor: "transparent",
  font: { family: "inherit", size: 11, color: "rgba(26,22,16,0.80)" },
  margin: { t: 12, r: 12, b: 44, l: 56 },
  xaxis: {
    showgrid: true,
    gridcolor: "rgba(26,22,16,0.08)", gridwidth: 1,
    zerolinecolor: "rgba(26,22,16,0.15)", zerolinewidth: 1,
    tickfont: { size: 10, color: "rgba(26,22,16,0.55)" },
    showline: true, linewidth: 1, linecolor: "rgba(26,22,16,0.15)",
  },
  yaxis: {
    showgrid: true,
    gridcolor: "rgba(26,22,16,0.08)", gridwidth: 1,
    zerolinecolor: "rgba(26,22,16,0.15)", zerolinewidth: 1,
    tickfont: { size: 10, color: "rgba(26,22,16,0.55)" },
    showline: true, linewidth: 1, linecolor: "rgba(26,22,16,0.15)",
    rangemode: "normal",
  },
  legend: {
    orientation: "h" as const, y: -0.22, x: 0.5, xanchor: "center" as const,
    font: { size: 10, color: "rgba(26,22,16,0.65)" }, bgcolor: "transparent",
  },
  hoverlabel: {
    bgcolor: "#d8cebc",
    bordercolor: "rgba(26,22,16,0.12)",
    font: { size: 11, color: "rgba(26,22,16,0.88)", family: "inherit" },
  },
};

const PLOTLY_CONFIG = {
  displayModeBar: false,
  responsive: true,
};

/* ═══════════════════════════════════════════════════
   COMPONENT
   ═══════════════════════════════════════════════════ */

/**
 * Reusable line chart for time series data.
 *
 * - Simulation: pass each parameter as a Series (x = step, y = value)
 * - Optimization: pass target value per epoch as a single Series (x = epoch, y = value)
 */
export function LineChart({
  series,
  x_label,
  y_label,
  xLabels,
  height = 260,
  yMin,
  yMax,
  color,
  showLegend,
  minRef,
  maxRef,
}: {
  series: Series[];
  x_label?: string;
  y_label?: string;
  xLabels?: string[];
  height?: number;
  yMin?: number;
  yMax?: number;
  color?: string;
  showLegend?: boolean;
  minRef?: number;
  maxRef?: number;
}) {
  const [isLight, setIsLight] = useState(false);
  useEffect(() => {
    const check = () => setIsLight(document.documentElement.dataset.theme === "light");
    check();
    const obs = new MutationObserver(check);
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => obs.disconnect();
  }, []);

  if (series.length === 0) return null;

  const BASE_LAYOUT = isLight ? LIGHT_LAYOUT : DARK_LAYOUT;
  const legendVisible = showLegend !== undefined ? showLegend : series.length <= 8;

  const traces = series.map((single_series, index) => ({
    x: xLabels
      ? Array.from({ length: single_series.values.length }, (_, i) => xLabels[i] ?? String(i))
      : Array.from({ length: single_series.values.length }, (_, step) => step),
    y: single_series.values,
    customdata: single_series.values.map(v => formatNumber(v)),
    name: single_series.name,
    type: "scatter" as const,
    mode: "lines" as const,
    line: {
      color: color || (isLight ? COLOR_PALETTE_LIGHT : COLOR_PALETTE_DARK)[index % COLOR_PALETTE_DARK.length],
      width: 1.5,
    },
    hovertemplate: `%{x}: %{customdata}<extra>${single_series.name}</extra>`,
  }));

  // Calculate Y-axis bounds with padding if not provided
  let yAxisConfig: Record<string, unknown> = {
    ...BASE_LAYOUT.yaxis,
  };

  if (yMin !== undefined && yMax !== undefined) {
    const range = yMax - yMin;
    const padding = range * 0.1; // 10% padding
    yAxisConfig.range = [yMin - padding, yMax + padding];
    yAxisConfig.autorange = false;
  } else {
    yAxisConfig.autorange = true;
  }

  if (y_label) {
    yAxisConfig.title = { text: y_label, standoff: 8, font: { size: 10, color: "rgba(255, 255, 255, 0.65)" } };
  }

  const refShapes: unknown[] = [];
  const refAnnotations: unknown[] = [];
  if (minRef !== undefined) {
    refShapes.push({ type: "line", x0: 0, x1: 1, xref: "paper", y0: minRef, y1: minRef, yref: "y", line: { color: "rgba(var(--c-neg-rgb),0.45)", width: 1, dash: "dash" } });
    refAnnotations.push({ x: 1, xref: "paper", xanchor: "left", y: minRef, yref: "y", text: "min", showarrow: false, font: { size: 9, color: "rgba(var(--c-neg-rgb),0.7)" }, bgcolor: "transparent" });
  }
  if (maxRef !== undefined) {
    refShapes.push({ type: "line", x0: 0, x1: 1, xref: "paper", y0: maxRef, y1: maxRef, yref: "y", line: { color: "rgba(var(--c-pos-rgb),0.45)", width: 1, dash: "dash" } });
    refAnnotations.push({ x: 1, xref: "paper", xanchor: "left", y: maxRef, yref: "y", text: "max", showarrow: false, font: { size: 9, color: "rgba(var(--c-pos-rgb),0.7)" }, bgcolor: "transparent" });
  }

  const layout = {
    ...BASE_LAYOUT,
    height,
    showlegend: legendVisible,
    margin: { ...BASE_LAYOUT.margin, b: legendVisible ? 44 : 24, r: minRef !== undefined || maxRef !== undefined ? 36 : 12 },
    xaxis: {
      ...BASE_LAYOUT.xaxis,
      ...(xLabels ? { type: "category" as const } : {}),
      title: x_label
        ? { text: x_label, standoff: 8, font: { size: 10, color: "rgba(255, 255, 255, 0.65)" } }
        : undefined,
    },
    yaxis: yAxisConfig,
    shapes: refShapes.length > 0 ? refShapes : undefined,
    annotations: refAnnotations.length > 0 ? refAnnotations : undefined,
  };

  return (
    <div className="rounded-xl overflow-hidden" style={{ background: "rgba(0, 0, 0, 0.12)" }}>
      <Plot
        data={traces}
        layout={layout}
        config={PLOTLY_CONFIG}
        useResizeHandler
        style={{ width: "100%", height }}
      />
    </div>
  );
}

/** Horizontal bar chart — used for gradient sensitivity */
export function BarChart({
  items,
  height = 200,
}: {
  items: { label: string; value: number }[];
  height?: number;
}) {
  const [isLight, setIsLight] = useState(false);
  useEffect(() => {
    const check = () => setIsLight(document.documentElement.dataset.theme === "light");
    check();
    const obs = new MutationObserver(check);
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => obs.disconnect();
  }, []);

  if (items.length === 0) return null;

  const BASE_LAYOUT = isLight ? LIGHT_LAYOUT : DARK_LAYOUT;

  const traces = [{
    x: items.map((i) => i.value),
    y: items.map((i) => i.label),
    customdata: items.map((i) => formatNumber(i.value)),
    type: "bar" as const,
    orientation: "h" as const,
    marker: { color: items.map((_, i) => (isLight ? COLOR_PALETTE_LIGHT : COLOR_PALETTE_DARK)[i % COLOR_PALETTE_DARK.length]), opacity: 0.82 },
    hovertemplate: "%{customdata}<extra></extra>",
  }];

  const layout = {
    ...BASE_LAYOUT,
    height,
    margin: { t: 8, r: 16, b: 36, l: 110 },
    xaxis: { ...BASE_LAYOUT.xaxis },
    yaxis: { ...BASE_LAYOUT.yaxis, automargin: true },
  };

  return (
    <div className="rounded-xl overflow-hidden" style={{ background: "rgba(0, 0, 0, 0.12)" }}>
      <Plot
        data={traces}
        layout={layout}
        config={PLOTLY_CONFIG}
        useResizeHandler
        style={{ width: "100%", height }}
      />
    </div>
  );
}
