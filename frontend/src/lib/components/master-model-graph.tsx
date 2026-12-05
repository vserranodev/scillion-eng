"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  forceSimulation,
  forceLink,
  forceManyBody,
  forceCenter,
  forceCollide,
  type SimulationNodeDatum,
  type SimulationLinkDatum,
} from "d3-force";
import { zoom as d3zoom, zoomIdentity, type ZoomBehavior } from "d3-zoom";
import { select } from "d3-selection";
import { createPortal } from "react-dom";
import { getParameters, getSimulations, simulateState } from "@/lib/api";
import type { ModelGraph, ParameterRead, StateRead, SimulationSummary } from "@/lib/api";
import { flattenHistory, compactNumber } from "@/lib/utils";

/* ── types ────────────────────────────────────────────────────────────────── */

type NodeKind = "stateful" | "stateless" | "derived";

interface GNode extends SimulationNodeDatum {
  id: string;
  name: string;
  kind: NodeKind;
  // A setting that feeds exactly one formula and nothing else. It has no behaviour to plot — it is
  // constant — so it is drawn as a small chip beside the quantity it feeds instead of taking a full
  // node in the input column, where it would only add a long edge across the canvas.
  satellite?: boolean;
}

interface RawLink extends SimulationLinkDatum<GNode> {
  source: string;
  target: string;
  direction: "pos" | "neg" | "neutral";
  correlation: number; // |Pearson r|, 0–1, used for edge thickness
  influence: number;   // OLS β ≈ ∂target/∂source, in model units
}

/* ── helpers ──────────────────────────────────────────────────────────────── */

function extractVarNames(operation: string, known: Set<string>): string[] {
  const tokens = operation.match(/[a-zA-Z_][a-zA-Z0-9_]*/g) ?? [];
  return [...new Set(tokens.filter((t) => known.has(t)))];
}

const finite = (v: number) => isFinite(v) && !isNaN(v);


function pearsonCorr(a: number[], b: number[]): number {
  const pairs = Array.from({ length: Math.min(a.length, b.length) }, (_, i) => [a[i], b[i]])
    .filter(([x, y]) => finite(x) && finite(y));
  const n = pairs.length;
  if (n < 2) return 0;
  const mA = pairs.reduce((s, [x]) => s + x, 0) / n;
  const mB = pairs.reduce((s, [, y]) => s + y, 0) / n;
  let num = 0, dA = 0, dB = 0;
  for (const [x, y] of pairs) {
    const da = x - mA, db = y - mB;
    num += da * db; dA += da * da; dB += db * db;
  }
  const denom = Math.sqrt(dA * dB);
  return denom === 0 ? 0 : num / denom;
}

// OLS slope β = Cov(X,Y)/Var(X) ≈ ∂Y/∂X estimated from a single simulation run
function olsSlope(x: number[], y: number[]): number {
  const pairs = Array.from({ length: Math.min(x.length, y.length) }, (_, i) => [x[i], y[i]])
    .filter(([a, b]) => finite(a) && finite(b));
  const n = pairs.length;
  if (n < 2) return 0;
  const mX = pairs.reduce((s, [a]) => s + a, 0) / n;
  const mY = pairs.reduce((s, [, b]) => s + b, 0) / n;
  let cov = 0, varX = 0;
  for (const [a, b] of pairs) {
    cov += (a - mX) * (b - mY);
    varX += (a - mX) ** 2;
  }
  return varX === 0 ? 0 : cov / varX;
}

const NODE_W = 96;
const NODE_H = 58; // taller than the base graph: name · live value · behaviour sparkline
const NODE_PAD = 80; // collision radius — keeps nodes well apart

// The camera the 3D view opens at, and the one the compass returns to. Turned further off head-on
// than feels natural to pick: at a shallow angle the time axis foreshortens to almost nothing and
// the run reads as a flat picture, which defeats the whole view. Defined once because a "reset"
// that lands somewhere other than where you started is worse than no reset at all.
const DEFAULT_CAMERA = { yaw: -0.92, pitch: 0.42, roll: 0 };

// Where the chosen arrangement is remembered. A view the reader deliberately switched to should
// still be there after a reload — silently dropping them back to the default reads as the feature
// having broken, not as a setting having reset.
const LAYOUT_PREFERENCE_KEY = "scillion.masterGraph.layout";
const LANE_GAP = 34, VALUE_SPAN = 300;
// How many parameters a phone-sized canvas can hold and still be pointed at. Beyond roughly this
// many, neighbouring marks land closer together than a fingertip can separate them.
// How far apart two marks must land on screen before a fingertip can reliably choose between them.
// Sets how much of a model a small canvas can resolve at a given magnification.
const MIN_MARK_SPACING = 26;
// Whether the second-order overlay is offered. Off for now: the maths behind it is sound and still
// computed, but drawn over these arrangements it reads as decoration rather than as an answer.
const SHOW_INTERACTIONS_CONTROL = false;

/* How a value is placed on an axis shared by parameters in different units. There is no neutral
 * answer, so the choice belongs to the reader, stated rather than assumed:
 *
 *   range     where the parameter sits inside its OWN min–max. Shape is comparable, magnitude is
 *             not — a rate and a balance both use the full axis.
 *   change    percent moved from where it started. Dimensionless, so this is the one scale on
 *             which parameters in different units are honestly comparable.
 *   absolute  one true linear scale for everything. Faithful, and brutal: a single quantity in the
 *             trillions flattens every other parameter to a line.
 *   log       signed log of the magnitude, for models whose quantities span orders of magnitude.
 */
type ValueScale = "range" | "change" | "absolute" | "log";
const VALUE_SCALES: Array<{ id: ValueScale; label: string; hint: string }> = [
  { id: "range", label: "Own range", hint: "Each parameter spans the axis across its own min and max — compares shapes, not magnitudes" },
  { id: "change", label: "% change", hint: "Percent moved from its first value. Dimensionless, so parameters in different units compare honestly" },
  { id: "absolute", label: "Absolute", hint: "One true linear scale for every parameter — faithful, but the largest quantity flattens the rest" },
  { id: "log", label: "Log", hint: "Signed log of the magnitude — for models spanning many orders of magnitude" },
];
// The camera angle is a way of looking, not a property of any one model, so it outlives both a
// reload and a switch of model. Finding a good angle takes patience; handing it back is free.
const CAMERA_PREFERENCE_KEY = "scillion.masterGraph.camera";

// A node's drawn label and box width — shared by the renderer and by the edge geometry, so arrows
// always land exactly on a box edge instead of near it.
const nodeLabel = (name: string) => (name.length > 14 ? name.slice(0, 12) + "…" : name);
const nodeWidth = (name: string) => Math.max(NODE_W, nodeLabel(name).length * 7 + 24);

// Node colour carries ANALYTICAL meaning, never the authoring taxonomy (stateful/stateless):
// a node is tinted by its BEHAVIOUR over the run — rising, declining, or flat. One glance at the
// canvas answers "what's growing, what's shrinking" across the whole system.
type Trend = "up" | "down" | "flat";
const trendStyle = (trend: Trend) =>
  trend === "up"
    ? { bg: "rgba(var(--c-pos-rgb),0.22)", border: "rgb(var(--c-pos-rgb))", text: "rgb(var(--c-pos-rgb))" }
    : trend === "down"
      ? { bg: "rgba(var(--c-neg-rgb),0.22)", border: "rgb(var(--c-neg-rgb))", text: "rgb(var(--c-neg-rgb))" }
      : { bg: "rgba(var(--fg-rgb),0.10)", border: "rgba(var(--fg-rgb),0.65)", text: "rgba(var(--fg-rgb),0.9)" };

const edgeColor = (dir: RawLink["direction"]) =>
  dir === "pos" ? "rgba(var(--c-pos-rgb),0.6)" : dir === "neg" ? "rgba(var(--c-neg-rgb),0.6)" : "rgba(160,160,180,0.4)";

const arrowId = (dir: RawLink["direction"]) =>
  dir === "pos" ? "ig-a-pos" : dir === "neg" ? "ig-a-neg" : "ig-a-neu";

/* ── component ────────────────────────────────────────────────────────────── */

function MasterGraphCore({
  history: rawHistory,
  baseline: rawBaseline,
  stateful_parameters,
  parameters,
  gradientMatrix,
  graph,
  title,
  canvasHeight = 420,
  refreshing = false,
}: {
  history: Record<string, number[] | number[][]>;
  /** The pre-what-if run. When present, nodes show a ghost of it behind the live sparkline plus a
   * Δ% badge — so dragging a slider makes it EVIDENT how every other parameter responds. */
  baseline?: Record<string, number[] | number[][]> | null;
  stateful_parameters: ParameterRead[];
  parameters: ParameterRead[];
  gradientMatrix?: Record<string, Record<string, number>>;
  /** The canonical model graph from the backend (services/graph.py) — when present, trends,
   * deltas, volatility, rankings and second-order structure come from it; local math is only
   * the fallback for callers that don't provide it. */
  graph?: ModelGraph | null;
  title?: string;
  canvasHeight?: number;
  /** New values are on their way for the same model. Said quietly and in place, because the view
   * deliberately no longer tears itself down to show that something is loading. */
  refreshing?: boolean;
}) {
  const svgRef = useRef<SVGSVGElement>(null);
  const gRef = useRef<SVGGElement>(null);
  const zb = useRef<ZoomBehavior<SVGSVGElement, unknown> | null>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const [pinned, setPinned] = useState<Map<string, { x: number; y: number; w?: number; h?: number }>>(new Map);
  const [downloading, setDownloading] = useState(false);
  const [showInfo, setShowInfo] = useState(false);
  // Focus zones: clicking nodes ADDS them to the focus set (re-click removes) so two or more
  // neighbourhoods can be compared side by side. Each focused node gets its own ring colour; the
  // chips row above the canvas keeps the set visible and one-tap manageable, so it never gets
  // confusing. Background click clears everything.
  const [focusIds, setFocusIds] = useState<string[]>([]);
  // Node search — the entry point into a complex model: type, pick, the graph focuses it.
  const [searchQuery, setSearchQuery] = useState("");
  // How the model is ARRANGED. "structure" lays it out by causal depth — one column per level,
  // flow strictly left to right — so position itself carries meaning: how far downstream a
  // quantity sits, and which arrows run backwards (feedback). "organic" is the force layout,
  // kept for exploring dense clusters where columns get tall.
  const [layoutMode, setLayoutMode] = useState<"structure" | "time" | "organic">("time");
  // The camera for time mode. A simulation is the SAME graph applied over and over — structure is
  // fixed, only values move — so the honest third axis is time itself: the structure sits in the
  // X/Y plane and every parameter becomes a thread running back through the steps. Drag to orbit.
  const [rotation, setRotation] = useState(DEFAULT_CAMERA);
  const orbitRef = useRef<{ x: number; y: number; yaw: number; pitch: number; roll: number } | null>(null);
  // Navigation has two states, and moving is the resting one. A drag pans and the wheel zooms —
  // the gestures every reader already owns — while turning the camera is entered deliberately by
  // double-clicking the thing you want to look around. That double-click also answers the question
  // every orbit control has to answer somehow: what does it turn about? Whatever you pointed at.
  const [orbitPivot, setOrbitPivot] = useState<{ x: number; y: number; z: number; label: string } | null>(null);
  // How values are placed on their shared axis. Left to the reader because there is no neutral
  // answer when a model mixes rates, counts and balances — each choice answers a different
  // question, and picking one silently would be answering it for them.
  const [valueScale, setValueScale] = useState<ValueScale>("range");
  /* Which quantity decides where a parameter sits across the terrain.
   *
   * "causal" is the structural default — the order the model computes in, the one arrangement that
   * is a property of the model rather than of a measurement taken on it. Everything else is a lens
   * the backend published for this run (see `availableLenses`), strongest nearest the reader.
   *
   * This exists because the engine is deliberately agnostic about what is being modelled. This view
   * was built as though influence were always the interesting axis; for a physical model it may be
   * volatility, for a network the number of connections, for a portfolio the what-if response. The
   * reader knows which; the component should not decide for them. */
  const [laneOrder, setLaneOrder] = useState<string>("causal");
  // Whether the marks are held open into their components regardless of how far the reader has
  // zoomed. Off by default: a field of eighty-times-more marks is not a resting state.
  const [componentsOpen, setComponentsOpen] = useState(false);
  /* One step, held still.
   *
   * A cloud of marks across a whole run is hard to read as behaviour, so a reader can pin a single
   * moment: that step gets its own wall, its marks are drawn at full strength, and every other step
   * recedes. Null means the whole run at once, which is the default. */
  const [focusStep, setFocusStep] = useState<number | null>(null);
  // Whether the whole terrain is drawn at once. Off by default: seventy-seven ridges together are
  // a wall, and a view that opens overwhelming teaches the reader to look away before they have
  // found anything. Empty to begin with, and it fills with exactly what gets asked for.
  const [showAllRails, setShowAllRails] = useState(false);
  // Second-order overlay. An interaction is NOT a causal edge: it is symmetric, it connects two
  // levers rather than a cause to an effect, and it lives outside the wiring entirely. So it is
  // drawn as its own layer — arcs with no arrowheads — and is off until asked for, because a
  // model's first reading should be its causal skeleton.
  const [showInteractions, setShowInteractions] = useState(false);

  /* Whether this is being read on a phone.
   *
   * The panel was built for a desktop canvas and every part of it assumes that room: the control
   * row alone wants some twelve hundred pixels, a parameter card is wider than most phones, and a
   * hundred marks fitted to a narrow canvas land two pixels apart. None of that is fixable by
   * making things smaller — the layout has to differ, so it is decided once here and the pieces
   * that must change read this rather than each inventing their own breakpoint.
   */
  const [compact, setCompact] = useState(false);
  useEffect(() => {
    const query = window.matchMedia("(max-width: 640px)");
    const sync = () => setCompact(query.matches);
    sync();
    query.addEventListener("change", sync);
    return () => query.removeEventListener("change", sync);
  }, []);
  // On a phone the controls live behind a single button: shown inline they push the model itself
  // off the screen before it has been looked at.
  const [controlsOpen, setControlsOpen] = useState(false);
  // The live zoom and pan, reported from d3 once a frame. Only the small screen reads it, to work
  // out how many marks can be resolved at the current magnification.
  const [viewTransform, setViewTransform] = useState({ k: 1, x: 0, y: 0 });
  const viewTransformRef = useRef(viewTransform);
  const transformFrameRef = useRef<number | null>(null);
  useEffect(() => () => { if (transformFrameRef.current != null) cancelAnimationFrame(transformFrameRef.current); }, []);
  // The card behind the core. "Output" is an abstraction until the reader can see which of
  // their own parameters it stands for, so the answer is one click away rather than piled on top
  // of the cloud it is supposed to explain.
  const [resultsOpen, setResultsOpen] = useState(false);

  async function downloadPDF() {
    if (downloading || layoutNodes.length === 0) return;
    setDownloading(true);
    try {
      const { jsPDF } = await import("jspdf");

      // Compute bounds from node positions
      const pad = 60;
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const n of layoutNodes) {
        if (n.x == null || n.y == null) continue;
        const lbl = n.name.length > 14 ? n.name.slice(0, 12) + "…" : n.name;
        const nw = Math.max(NODE_W, lbl.length * 7 + 24);
        minX = Math.min(minX, n.x - nw / 2);
        maxX = Math.max(maxX, n.x + nw / 2);
        minY = Math.min(minY, n.y - NODE_H / 2);
        maxY = Math.max(maxY, n.y + NODE_H / 2);
      }
      const cw = maxX - minX + pad * 2;
      const ch = maxY - minY + pad * 2;
      const ox = -minX + pad; // offset to shift graph into canvas coords
      const oy = -minY + pad;

      // Scale to a fixed target width (4000px) — keeps canvas within browser limits
      // regardless of how large the force layout coordinate space is
      const TARGET_PX = 6000;
      const scale = TARGET_PX / cw;
      const canvas = document.createElement("canvas");
      canvas.width  = Math.round(cw * scale);
      canvas.height = Math.round(ch * scale);
      const ctx = canvas.getContext("2d")!;
      ctx.scale(scale, scale);

      // Read theme + CSS variables
      const cs = getComputedStyle(document.documentElement);
      const isLight = document.documentElement.getAttribute("data-theme") === "light";
      const parseRgb = (s: string, fb: [number,number,number]): [number,number,number] => {
        const p = s.split(",").map(v => parseInt(v.trim(), 10));
        return p.length === 3 && p.every(n => !isNaN(n)) ? (p as [number,number,number]) : fb;
      };
      const aRgb = parseRgb(cs.getPropertyValue("--c-amber-rgb").trim(), isLight ? [146,64,14]   : [212,168,67]);
      const bRgb = parseRgb(cs.getPropertyValue("--c-blue-rgb").trim(),  isLight ? [30,64,175]   : [96,165,250]);
      const pRgb = parseRgb(cs.getPropertyValue("--c-pos-rgb").trim(),   isLight ? [5,150,105]   : [52,211,153]);
      const nRgb = parseRgb(cs.getPropertyValue("--c-neg-rgb").trim(),   isLight ? [220,38,38]   : [248,113,113]);

      const bgColor    = isLight ? "#ffffff"  : "#0d0f1a";
      const nodeText   = isLight ? "#1e293b"  : "#f1f5f9";
      const titleRgb   = isLight ? [15,23,42]    : [241,245,249] as [number,number,number];
      const subRgb     = isLight ? [100,116,139] : [148,163,184] as [number,number,number];

      const colAmber = { fill: `rgba(${aRgb},0.14)`, stroke: `rgba(${aRgb},0.9)` };
      const colBlue  = { fill: `rgba(${bRgb},0.14)`, stroke: `rgba(${bRgb},0.9)` };
      const colPos   = `rgba(${pRgb},0.9)`;
      const colNeg   = `rgba(${nRgb},0.9)`;
      const colNeu   = isLight ? "#9ca3af" : "#6b7280";

      // Background
      ctx.fillStyle = bgColor;
      ctx.fillRect(0, 0, cw, ch);
      const maxInf    = Math.max(...glinks.map(l => Math.abs(l.influence)), 1e-9);
      const nById     = new Map(layoutNodes.map(n => [n.id, n]));

      // Draw edges
      for (const link of glinks) {
        const src = nById.get(link.source as string);
        const tgt = nById.get(link.target as string);
        if (!src || !tgt || src.x == null || tgt.x == null) continue;
        const dx = tgt.x! - src.x!, dy = tgt.y! - src.y!;
        const dist = Math.sqrt(dx * dx + dy * dy) || 1;
        const ux = dx / dist, uy = dy / dist;
        const snw = Math.max(NODE_W, (src.name.length > 14 ? 14 : src.name.length) * 7 + 24);
        const tnw = Math.max(NODE_W, (tgt.name.length > 14 ? 14 : tgt.name.length) * 7 + 24);
        const x1 = src.x! + ox + ux * (snw / 2 + 4);
        const y1 = src.y! + oy + uy * (NODE_H / 2 + 4);
        const x2 = tgt.x! + ox - ux * (tnw / 2 + 10);
        const y2 = tgt.y! + oy - uy * (NODE_H / 2 + 10);
        const col = link.direction === "pos" ? colPos : link.direction === "neg" ? colNeg : colNeu;
        const sw = 1 + (Math.abs(link.influence) / maxInf) * 3;

        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.strokeStyle = col;
        ctx.lineWidth = sw;
        ctx.stroke();

        // Arrowhead
        const ang = Math.atan2(y2 - y1, x2 - x1);
        const al = 8, aa = Math.PI / 6;
        ctx.beginPath();
        ctx.moveTo(x2, y2);
        ctx.lineTo(x2 - al * Math.cos(ang - aa), y2 - al * Math.sin(ang - aa));
        ctx.lineTo(x2 - al * Math.cos(ang + aa), y2 - al * Math.sin(ang + aa));
        ctx.closePath();
        ctx.fillStyle = col;
        ctx.fill();
      }

      // Draw nodes
      for (const node of layoutNodes) {
        if (node.x == null || node.y == null) continue;
        const lbl = node.name.length > 14 ? node.name.slice(0, 12) + "…" : node.name;
        const nw = Math.max(NODE_W, lbl.length * 7 + 24);
        const x = node.x + ox - nw / 2, y = node.y + oy - NODE_H / 2;
        // Uniform node colour — the master graph never separates by parameter kind.
        void colAmber; void colBlue;
        const c = { fill: isLight ? "rgba(51,65,85,0.08)" : "rgba(241,245,249,0.10)", stroke: isLight ? "rgba(51,65,85,0.9)" : "rgba(241,245,249,0.75)" };
        const r = 6;

        ctx.beginPath();
        ctx.moveTo(x + r, y);
        ctx.lineTo(x + nw - r, y);
        ctx.arcTo(x + nw, y, x + nw, y + r, r);
        ctx.lineTo(x + nw, y + NODE_H - r);
        ctx.arcTo(x + nw, y + NODE_H, x + nw - r, y + NODE_H, r);
        ctx.lineTo(x + r, y + NODE_H);
        ctx.arcTo(x, y + NODE_H, x, y + NODE_H - r, r);
        ctx.lineTo(x, y + r);
        ctx.arcTo(x, y, x + r, y, r);
        ctx.closePath();
        ctx.fillStyle = c.fill;
        ctx.fill();
        ctx.strokeStyle = c.stroke;
        ctx.lineWidth = 2;
        ctx.stroke();

        ctx.fillStyle = nodeText;
        ctx.font = "bold 10px ui-sans-serif, system-ui, sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(lbl, x + nw / 2, y + NODE_H / 2);
      }

      // Build PDF — A1 width, height proportional to graph
      const margin = 15, headerH = 28, pdfW = 841;
      const imgW = pdfW - 2 * margin;
      const imgH = imgW * (ch / cw);
      const pdfH = imgH + headerH + 2 * margin;
      const pdf = new jsPDF({ unit: "mm", format: [pdfW, pdfH] });

      // Page background for dark theme
      if (!isLight) {
        pdf.setFillColor(13, 15, 26);
        pdf.rect(0, 0, pdfW, pdfH, "F");
      }

      const docTitle = title || "Influence Graph";
      pdf.setFontSize(20);
      pdf.setTextColor(titleRgb[0], titleRgb[1], titleRgb[2]);
      pdf.text(docTitle, margin, margin + 12);
      pdf.setFontSize(9);
      pdf.setTextColor(subRgb[0], subRgb[1], subRgb[2]);
      pdf.text(
        `Generated ${new Date().toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" })} · Causal Dynamics Influence Graph`,
        margin, margin + 20
      );

      pdf.addImage(canvas.toDataURL("image/png"), "PNG", margin, headerH + margin, imgW, imgH);

      const safeName = docTitle.toLowerCase().replace(/\s+/g, "-").replace(/[^a-z0-9-]/g, "");
      pdf.save(`${safeName || "influence-graph"}.pdf`);
    } finally {
      setDownloading(false);
    }
  }

  function downloadHTML() {
    const containerEl = canvasRef.current;
    if (!containerEl || layoutNodes.length === 0) return;

    const cs = getComputedStyle(document.documentElement);
    const isLight = document.documentElement.getAttribute("data-theme") === "light";
    const cssVars = ["--c-amber-rgb","--c-blue-rgb","--c-pos-rgb","--c-neg-rgb","--fg-rgb","--bg-overlay","--border-default"]
      .map(v => `${v}: ${cs.getPropertyValue(v).trim() || (v === "--bg-overlay" ? (isLight ? "#fff" : "#1a1d2e") : "")};`)
      .join("\n      ");

    // Clone the whole container — preserves current SVG transform + any open labels
    const clone = containerEl.cloneNode(true) as HTMLDivElement;
    clone.id = "graph-container";
    clone.style.cssText = "position:relative;flex:1;min-height:0;border-radius:8px;overflow:hidden;border:1px solid rgba(var(--fg-rgb),0.07);background:rgba(var(--fg-rgb),0.01)";
    const cloneSvg = clone.querySelector("svg");
    if (cloneSvg) { cloneSvg.setAttribute("xmlns", "http://www.w3.org/2000/svg"); cloneSvg.style.cursor = "grab"; }

    const graphHTML = clone.outerHTML;

    // Node + link data so JS can build new labels on click
    const nodeData = layoutNodes.map(n => ({ id: n.id, name: n.name, kind: n.kind }));
    const linkData = glinks.map(l => ({
      source: l.source as string, target: l.target as string,
      correlation: l.correlation, influence: l.influence,
    }));
    const safe = (v: unknown) => JSON.stringify(v).replace(/<\/script>/gi, "<\\/script>");

    const bgColor  = isLight ? "#ffffff" : "#0d0f1a";
    const textCol  = isLight ? "rgba(15,23,42,0.9)" : "rgba(241,245,249,0.9)";
    const subCol   = isLight ? "rgba(100,116,139,0.7)" : "rgba(148,163,184,0.4)";
    const docTitle = title || "Influence Graph";
    const safeName = docTitle.toLowerCase().replace(/\s+/g, "-").replace(/[^a-z0-9-]/g, "");
    const dateStr  = new Date().toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" });

    const js = `(function(){
  var NODES=JSON.parse(document.getElementById('__nodes').textContent);
  var LINKS=JSON.parse(document.getElementById('__links').textContent);
  var nodeById=new Map(NODES.map(function(n){return[n.id,n];}));
  var container=document.getElementById('graph-container');
  var svgEl=container.querySelector('svg');
  var innerG=svgEl.querySelector('g');
  var pinned=new Map();

  // ── Restore zoom state from cloned transform ─────────────────────────────
  var tx=0,ty=0,sc=1;
  var tf=innerG.getAttribute('transform')||'';
  var tm=tf.match(/translate\\(([^, )]+)[, ]([^)]+)\\)/);
  var sm=tf.match(/scale\\(([^)]+)\\)/);
  if(tm){tx=+tm[1];ty=+tm[2];}if(sm)sc=+sm[1];
  function applyTfm(){innerG.setAttribute('transform','translate('+tx+','+ty+') scale('+sc+')');}

  // ── Wheel zoom (ctrl/cmd+scroll or pinch) ────────────────────────────────
  svgEl.addEventListener('wheel',function(e){
    if(!e.ctrlKey&&!e.metaKey)return;
    e.preventDefault();
    var f=e.deltaY<0?1.12:1/1.12,r=svgEl.getBoundingClientRect();
    var mx=e.clientX-r.left,my=e.clientY-r.top;
    tx=mx-(mx-tx)*f;ty=my-(my-ty)*f;sc=Math.max(0.08,Math.min(5,sc*f));applyTfm();
  },{passive:false});

  // ── Pointer pan ──────────────────────────────────────────────────────────
  svgEl.addEventListener('pointerdown',function(e){
    if(e.target.closest('[data-node-id]'))return;
    e.preventDefault();svgEl.setPointerCapture(e.pointerId);svgEl.style.cursor='grabbing';
    var sx=e.clientX,sy=e.clientY,stx=tx,sty=ty;
    function mv(me){tx=stx+me.clientX-sx;ty=sty+me.clientY-sy;applyTfm();}
    function up(){svgEl.removeEventListener('pointermove',mv);svgEl.removeEventListener('pointerup',up);svgEl.style.cursor='grab';}
    svgEl.addEventListener('pointermove',mv);svgEl.addEventListener('pointerup',up);
  });

  // ── Zoom buttons ─────────────────────────────────────────────────────────
  container.querySelectorAll('[data-zoom]').forEach(function(btn){
    btn.addEventListener('click',function(){
      var z=btn.getAttribute('data-zoom'),r=svgEl.getBoundingClientRect(),cx=r.width/2,cy=r.height/2,f;
      if(z==='+'){f=1.35;tx=cx-(cx-tx)*f;ty=cy-(cy-ty)*f;sc=Math.min(5,sc*f);}
      else if(z==='−'){f=1/1.35;tx=cx-(cx-tx)*f;ty=cy-(cy-ty)*f;sc=Math.max(0.08,sc*f);}
      else{var bb=innerG.getBBox(),w=r.width,h=r.height,pad=60;if(!bb.width)return;
        var s=Math.min((w-pad)/bb.width,(h-pad)/bb.height,1)*0.9;
        tx=(w-bb.width*s)/2-bb.x*s;ty=(h-bb.height*s)/2-bb.y*s;sc=s;}
      applyTfm();
    });
  });

  // ── Label drag + resize ──────────────────────────────────────────────────
  function attachLabel(div,nodeId){
    div.style.cursor='grab';div.style.userSelect='none';
    div.addEventListener('mousemove',function(e){
      var r=div.getBoundingClientRect(),E=8,l=e.clientX<r.left+E,rr=e.clientX>r.right-E,t=e.clientY<r.top+E,b=e.clientY>r.bottom-E;
      if(l&&t)div.style.cursor='nw-resize';else if(rr&&t)div.style.cursor='ne-resize';
      else if(l&&b)div.style.cursor='sw-resize';else if(rr&&b)div.style.cursor='se-resize';
      else if(l||rr)div.style.cursor='ew-resize';else if(t||b)div.style.cursor='ns-resize';
      else div.style.cursor='grab';
    });
    div.addEventListener('mouseleave',function(){div.style.cursor='grab';});
    div.addEventListener('pointerdown',function(e){
      if(e.target.closest('button'))return;
      var r=div.getBoundingClientRect(),E=8;
      var nL=e.clientX<r.left+E,nR=e.clientX>r.right-E,nT=e.clientY<r.top+E,nB=e.clientY>r.bottom-E;
      var isRes=nL||nR||nT||nB;
      e.preventDefault();e.stopPropagation();div.setPointerCapture(e.pointerId);
      var sx=e.clientX,sy=e.clientY,sw=r.width,sh=r.height,spx=div.offsetLeft,spy=div.offsetTop;
      function mv(me){
        var dx=me.clientX-sx,dy=me.clientY-sy,x=spx,y=spy,w=sw,h=sh;
        if(!isRes){div.style.left=(spx+dx)+'px';div.style.top=(spy+dy)+'px';}
        else{if(nR)w=Math.max(160,sw+dx);if(nL){w=Math.max(160,sw-dx);x=spx+sw-w;}
          if(nB)h=Math.max(60,sh+dy);if(nT){h=Math.max(60,sh-dy);y=spy+sh-h;}
          div.style.left=x+'px';div.style.top=y+'px';div.style.width=w+'px';div.style.height=h+'px';}
      }
      function up(){div.removeEventListener('pointermove',mv);div.removeEventListener('pointerup',up);}
      div.addEventListener('pointermove',mv);div.addEventListener('pointerup',up);
    });
    div.querySelector('button').addEventListener('click',function(e){
      e.stopPropagation();div.remove();pinned.delete(nodeId);
      var ng=container.querySelector('[data-node-id="'+nodeId+'"] rect');
      if(ng){ng.style.strokeWidth='2';ng.style.filter='';}
    });
    pinned.set(nodeId,div);
  }

  // ── Re-attach handlers to labels that came from the clone ────────────────
  container.querySelectorAll('[data-label-for]').forEach(function(div){
    attachLabel(div,div.getAttribute('data-label-for'));
  });

  // ── Create a new label ───────────────────────────────────────────────────
  function v(name){return getComputedStyle(document.documentElement).getPropertyValue(name).trim();}
  function makeLabel(nodeId,x,y){
    var node=nodeById.get(nodeId);if(!node)return;
    var fgRgb=v('--fg-rgb'),posRgb=v('--c-pos-rgb'),negRgb=v('--c-neg-rgb');
    var border='rgba('+fgRgb+',0.55)';
    var rels=LINKS.filter(function(l){return l.source===nodeId||l.target===nodeId;})
      .map(function(l){
        var isOutgoing=l.source===nodeId;
        var oid=isOutgoing?l.target:l.source,other=nodeById.get(oid);if(!other)return '';
        var oRgb=fgRgb;
        var inf=l.influence,col=inf>0?'rgba('+posRgb+',1)':inf<0?'rgba('+negRgb+',1)':'rgba(160,160,180,0.7)';
        var val=inf!==0?(inf>0?'+':'−')+Math.abs(inf).toFixed(1)+'%':'—';
        var corr=l.correlation>0?Math.round(l.correlation*100)+'%':'—';
        var dirLabel=isOutgoing?'influences':'influenced by';
        var dirBg=isOutgoing?'rgba('+posRgb+',0.10)':'rgba('+fgRgb+',0.06)';
        var dirCol=isOutgoing?'rgba('+posRgb+',0.75)':'rgba('+fgRgb+',0.45)';
        return '<div style="display:flex;flex-direction:column;gap:3px;padding:4px 0">'
          +'<div style="display:flex;align-items:center;gap:6px">'
          +'<span style="width:7px;height:7px;border-radius:50%;flex-shrink:0;background:'+col+'"></span>'
          +'<span style="font-size:10px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:rgba('+oRgb+',0.85)">'+other.name+'</span>'
          +'<div style="margin-left:auto;display:flex;flex-direction:column;align-items:flex-end;gap:1px;flex-shrink:0">'
          +'<span style="font-size:10px;font-family:monospace;font-weight:700;color:'+col+'">'+val+'</span>'
          +'<span style="font-size:8px;font-family:monospace;color:rgba('+fgRgb+',0.3)">r='+corr+'</span>'
          +'</div></div>'
          +'<span style="font-size:7px;font-weight:700;text-transform:uppercase;letter-spacing:0.07em;padding:1px 5px;border-radius:3px;align-self:flex-start;background:'+dirBg+';color:'+dirCol+'">'+dirLabel+'</span>'
          +'</div>';
      }).join('');
    var relBlock=rels?'<div style="display:flex;flex-direction:column;padding:8px 12px;gap:6px">'+rels+'</div>'
      :'<div style="padding:4px 12px 10px;font-size:9px;color:rgba('+fgRgb+',0.35)">No connections</div>';
    var div=document.createElement('div');
    div.setAttribute('data-label-for',nodeId);
    div.style.cssText='position:absolute;z-index:30;border-radius:12px;box-shadow:0 8px 32px rgba(0,0,0,0.4);left:'+x+'px;top:'+y+'px;min-width:160px;min-height:60px;overflow:auto;background:var(--bg-overlay);border:1.5px solid '+border;
    div.innerHTML='<div style="display:flex;align-items:center;gap:8px;padding:10px 12px 8px;border-bottom:1px solid rgba('+fgRgb+',0.07)">'
      +'<span style="font-size:11px;font-weight:700;color:rgba('+fgRgb+',0.92)">'+node.name+'</span>'
      +'<button style="margin-left:auto;flex-shrink:0;width:20px;height:20px;display:flex;align-items:center;justify-content:center;border-radius:4px;font-size:13px;font-weight:700;background:transparent;border:none;cursor:pointer;color:rgba('+fgRgb+',0.4)">\xd7</button>'
      +'</div>'+relBlock;
    container.appendChild(div);
    attachLabel(div,nodeId);
  }

  // ── Node click → toggle label ─────────────────────────────────────────────
  container.querySelectorAll('[data-node-id]').forEach(function(el){
    var nodeId=el.getAttribute('data-node-id');
    el.style.cursor='pointer';
    el.addEventListener('click',function(e){
      e.stopPropagation();
      if(pinned.has(nodeId)){
        pinned.get(nodeId).remove();pinned.delete(nodeId);
        var rct=el.querySelector('rect');if(rct){rct.style.strokeWidth='2';rct.style.filter='';}
      }else{
        var cr=container.getBoundingClientRect();
        makeLabel(nodeId,e.clientX-cr.left+14,e.clientY-cr.top+14);
        var rct=el.querySelector('rect');if(rct){rct.style.strokeWidth='2.5';rct.style.filter='brightness(1.15)';}
      }
    });
  });

  // Highlight nodes whose labels came from the clone
  container.querySelectorAll('[data-label-for]').forEach(function(div){
    var rct=container.querySelector('[data-node-id="'+div.getAttribute('data-label-for')+'"] rect');
    if(rct){rct.style.strokeWidth='2.5';rct.style.filter='brightness(1.15)';}
  });

  // Info panel toggle
  var infoPanel=document.querySelector('.info');
  document.getElementById('info-toggle').addEventListener('click',function(){
    var open=infoPanel.style.display==='block';
    infoPanel.style.display=open?'none':'block';
    this.style.background=open?'':'rgba(128,128,128,0.2)';
  });
})();`;

    const html = `<!DOCTYPE html>
<html lang="en" data-theme="${isLight ? "light" : "dark"}">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Scillion — ${docTitle}</title>
  <meta name="description" content="Influence graph created with Scillion. Build and simulate your own models at scillion.com">
  <style>
    :root { ${cssVars} }
    *,*::before,*::after{margin:0;padding:0;box-sizing:border-box}
    html,body{width:100%;height:100%;background:${bgColor};font-family:ui-sans-serif,system-ui,-apple-system,sans-serif}
    .page{display:flex;flex-direction:column;height:100vh;padding:20px 24px 12px}
    .hdr{margin-bottom:12px;flex-shrink:0;display:flex;align-items:baseline;justify-content:space-between;gap:16px}
    .hdr-left{display:flex;flex-direction:column;gap:3px}
    .ttl{font-size:15px;font-weight:700;color:${textCol}}
    .sub{font-size:10px;color:${subCol}}
    .brand{font-size:10px;font-weight:500;color:${subCol};white-space:nowrap;flex-shrink:0;text-decoration:none;opacity:0.7}
    .brand:hover{opacity:1}
    .info-btn{background:rgba(128,128,128,0.08);border:1px solid rgba(128,128,128,0.15);border-radius:50%;width:22px;height:22px;display:flex;align-items:center;justify-content:center;cursor:pointer;flex-shrink:0;color:${subCol};font-size:11px;font-weight:700;line-height:1;transition:background 0.15s}
    .info-btn:hover{background:rgba(128,128,128,0.18)}
    .footer{flex-shrink:0;padding-top:8px;text-align:center;font-size:9px;color:${subCol};opacity:0.6;letter-spacing:0.04em}
    .info{display:none;flex-shrink:0;margin-top:10px;border-radius:10px;padding:12px 16px;background:rgba(128,128,128,0.04);border:1px solid rgba(128,128,128,0.1)}
    .info-title{font-size:9px;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;color:${subCol};margin-bottom:8px}
    .info-grid{display:grid;grid-template-columns:auto 1fr;column-gap:12px;row-gap:5px}
    .info-label{font-size:10px;font-weight:600;white-space:nowrap;color:${textCol};opacity:0.6}
    .info-desc{font-size:10px;color:${subCol}}
  </style>
</head>
<body>
  <div class="page">
    <div class="hdr">
      <div class="hdr-left">
        <div class="ttl">${docTitle}</div>
        <div class="sub">Generated ${dateStr} · Influence Graph</div>
      </div>
      <div style="display:flex;align-items:center;gap:8px">
        <button class="info-btn" id="info-toggle" title="How to read this graph">i</button>
        <a class="brand" href="https://scillion.com" target="_blank" rel="noopener">scillion.com</a>
      </div>
    </div>
    ${graphHTML}
    <div class="info">
      <div class="info-title">How to read this graph</div>
      <div class="info-grid">
        <span class="info-label">Nodes</span><span class="info-desc">Each node is a model parameter with its trajectory embedded. Click a node to inspect its direct relationships.</span>
        <span class="info-label">Arrow direction</span><span class="info-desc">A → B means A appears directly in B's operation. Follow arrows to trace how value propagates through the model.</span>
        <span class="info-label">Arrow colour</span><span class="info-desc">Green = positive influence (A grows → B grows). Red = negative (A grows → B falls). Determined from the OLS slope across the full simulation run.</span>
        <span class="info-label">Arrow thickness</span><span class="info-desc">Proportional to |Pearson r|. Thick = strong linear co-variation. Thin = weak or indirect relationship.</span>
        <span class="info-label">% in labels</span><span class="info-desc">Share of total incoming influence on the target from this source — normalised across all inputs. Tells you which driver matters most.</span>
        <span class="info-label">r in labels</span><span class="info-desc">Pearson correlation (0–100%). High r with low % means co-movement through a shared upstream cause, not a direct link.</span>
        <span class="info-label">0% influence</span><span class="info-desc">Structurally connected but gradient was zero — common when a threshold or conditional branch was never triggered during this run.</span>
        <span class="info-label">Interact</span><span class="info-desc">Click any node to pin a detail card. Drag to reposition, resize from any edge. Ctrl+scroll or pinch to zoom. ⊙ resets the view.</span>
      </div>
    </div>
    <div class="footer">scillion.com</div>
  </div>
  <script type="application/json" id="__nodes">${safe(nodeData)}</script>
  <script type="application/json" id="__links">${safe(linkData)}</script>
  <script>${js}</script>
</body>
</html>`;

    const blob = new Blob([html], { type: "text/html" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${safeName || "influence-graph"}.html`;
    a.click();
    URL.revokeObjectURL(url);
  }

  const h = useMemo(() => flattenHistory(rawHistory), [rawHistory]);

  /* The components behind each averaged point.
   *
   * `h` is one number per step — the mean over a parameter's components — which is what the layout
   * needs to place a mark. But a parameter over 8 × 10 has eighty values behind every one of those
   * marks, and the mean alone cannot say whether they agree or disagree wildly. Kept alongside
   * rather than instead: the mark stays where it was, and the components are what it opens into. */
  const componentHistory = useMemo(() => {
    const numbersIn = (v: unknown): number[] =>
      Array.isArray(v) ? v.flatMap(numbersIn) : (typeof v === "number" && Number.isFinite(v) ? [v] : []);
    const out = new Map<string, number[][]>();
    for (const [name, series] of Object.entries(rawHistory ?? {})) {
      if (!Array.isArray(series) || series.length === 0) continue;
      const perStep = (series as unknown[]).map(numbersIn);
      if (perStep.every(step => step.length <= 1)) continue;   // a scalar parameter opens into nothing
      out.set(name, perStep);
    }
    return out;
  }, [rawHistory]);

  /* A whole ranking, exactly as the structure service published it.
   *
   * The SDK types `rankings` as an open map (the Pydantic schema is `dict[str, list[dict[str,
   * Any]]]`), so lens names are not literals in the generated types — but THE KEYS OF THE OBJECT AT
   * RUNTIME are the authoritative list of what this run could compute. That is better than any list
   * either side could hardcode: a lens the run skipped is simply absent, and a lens the backend
   * adds shows up with no frontend change.
   *
   * Declared here, above the layouts, because two very different things read it: the "top" chips,
   * and the order the terrain lays its lanes out in. */
  const rankingOf = (lens: string): { name: string; value: number }[] | null => {
    const entries = graph?.rankings?.[lens];
    if (!Array.isArray(entries) || entries.length === 0) return null;
    const usable = entries.filter((entry): entry is { name: string; value: number } =>
      typeof (entry as { name?: unknown }).name === "string" && typeof (entry as { value?: unknown }).value === "number");
    return usable.length > 0 ? usable : null;
  };

  /* A lens's name, said the way the backend says it. `sensitivity_out` → "Sensitivity out".
   * Derived rather than tabulated, so a lens nobody anticipated still gets a readable label
   * instead of a raw key — and so the interface and the mathematics use one vocabulary. */
  const lensLabel = (lens: string) =>
    lens.replace(/_/g, " ").replace(/\bdelta\b/i, "Δ").replace(/^./, first => first.toUpperCase());

  /* nodes */
  const gnodes = useMemo<GNode[]>(() => [
    ...stateful_parameters.map(stateful_parameter => ({ id: `s-${stateful_parameter.id}`, name: stateful_parameter.name, kind: "stateful" as NodeKind })),
    ...parameters.map(p => ({
      id: `p-${p.id}`,
      name: p.name,
      kind: (p.operation === null ? "stateless" : "derived") as NodeKind,
    })),
  ], [stateful_parameters, parameters]);

  /* links */
  const glinks = useMemo<RawLink[]>(() => {
    const known = new Set([...stateful_parameters.map(s => s.name), ...parameters.map(p => p.name)]);
    const nameToId = new Map<string, string>([
      ...stateful_parameters.map(s => [s.name, `s-${s.id}`] as [string, string]),
      ...parameters.map(p => [p.name, `p-${p.id}`] as [string, string]),
    ]);
    const linkMap = new Map<string, RawLink>();
    // Indexed once. Looked up per edge it would be a scan inside a loop over the same list.
    const canonicalEdges = new Map<string, { correlation?: number; partial_derivative?: number }>(
      ((graph?.edges ?? []) as Array<{ source: string; target: string; correlation?: number; partial_derivative?: number }>)
        .map(edge => [`${edge.source}→${edge.target}`, edge]),
    );

    function addEdge(inp: string, tgt: string) {
      if (inp === tgt) return;
      const srcId = nameToId.get(inp);
      const tgtId = nameToId.get(tgt);
      if (!srcId || !tgtId) return;
      const key = `${srcId}→${tgtId}`;
      if (linkMap.has(key)) return;
      // The backend's correlation is computed over the full trajectory it just ran; the local one
      // is an estimate from whatever series this component happens to hold. Prefer the real one.
      const canonicalEdge = canonicalEdges.get(`${inp}→${tgt}`);
      const corr = canonicalEdge?.correlation ?? ((h[inp] && h[tgt]) ? pearsonCorr(h[inp], h[tgt]) : 0);
      const rawGrad = gradientMatrix?.[tgt]?.[inp] ?? null;
      const influence = (rawGrad !== null && finite(rawGrad)) ? rawGrad : (h[inp] && h[tgt] ? olsSlope(h[inp], h[tgt]) : 0);
      const direction: RawLink["direction"] = influence > 0 ? "pos" : influence < 0 ? "neg" : "neutral";
      linkMap.set(key, { source: srcId, target: tgtId, direction, correlation: Math.abs(corr), influence });
    }

    /* The wiring comes from the backend when the backend sent it.
     *
     * The structure service already read every formula and returned the edges, each with its exact
     * partial derivative and its Pearson correlation. Parsing the formulas again here means a
     * second implementation of "what does this formula reference" living in another language — and
     * two implementations of one definition drift, with no way afterwards to say which is the
     * model. The local parse remains only for callers that pass no graph at all. */
    if (canonicalEdges.size > 0) {
      for (const key of canonicalEdges.keys()) {
        const [source, target] = key.split("→");
        addEdge(source, target);
      }
    } else {
      for (const param of [...parameters, ...stateful_parameters]) {
        if (!param.operation) continue;
        const inputs = extractVarNames(param.operation, known);
        for (const inp of inputs) addEdge(inp, param.name);
      }
    }

    const links = [...linkMap.values()];
    // Normalize influence per target → percentage of total absolute influence
    const targetTotals = new Map<string, number>();
    for (const l of links) targetTotals.set(l.target as string, (targetTotals.get(l.target as string) ?? 0) + Math.abs(l.influence));
    return links.map(l => {
      const total = targetTotals.get(l.target as string) ?? 0;
      return { ...l, influence: total > 0 ? (l.influence / total) * 100 : 0 };
    });
    // `graph` belongs here now that the wiring is read from it: without it, editing a formula would
    // leave the canvas drawing the previous model's edges.
  }, [stateful_parameters, parameters, h, gradientMatrix, graph]);

  /* ── Influence as a trajectory ─────────────────────────────────────────────────────────────
   *
   * One Jacobian says which parameters matter at one instant. The structure service now measures
   * it at several points along the run, and a lever that dominates early and fades is a different
   * animal from one that never mattered — a distinction a single matrix cannot express.
   *
   * A parameter's influence at a step is the backend's own `sensitivity_out`, recomputed here from
   * the sampled matrix so the two never drift: the column sum of the absolute Jacobian, restricted
   * to edges that actually exist. Summing over the whole column would count derivatives between
   * unrelated quantities that the chain rule happens to make non-zero.
   */
  const influenceSeries = useMemo(() => {
    const samples = graph?.jacobian_series;
    const names = graph?.names;
    if (!Array.isArray(samples) || !samples.length || !Array.isArray(names)) return null;

    const indexOf = new Map(names.map((name, index) => [name, index]));
    const nameOfNode = new Map(gnodes.map(node => [node.id, node.name]));
    // Which (target, source) pairs are real edges — the same mask the backend applies.
    const wired = new Set(
      glinks.map(link => {
        const source = nameOfNode.get(link.source as string);
        const target = nameOfNode.get(link.target as string);
        return `${target}→${source}`;
      }),
    );

    const byNode = new Map<string, { step: number; value: number }[]>();
    for (const sample of samples) {
      const step = Number((sample as { step?: unknown }).step);
      const matrix = (sample as { jacobian?: unknown }).jacobian as number[][] | undefined;
      if (!Array.isArray(matrix) || !Number.isFinite(step)) continue;
      for (const node of gnodes) {
        const column = indexOf.get(node.name);
        if (column == null) continue;
        let total = 0;
        for (let row = 0; row < matrix.length; row++) {
          if (!wired.has(`${names[row]}→${node.name}`)) continue;
          total += Math.abs(matrix[row]?.[column] ?? 0);
        }
        const series = byNode.get(node.id) ?? [];
        series.push({ step, value: total });
        byNode.set(node.id, series);
      }
    }
    for (const series of byNode.values()) series.sort((a, b) => a.step - b.step);

    const peak = Math.max(1e-12, ...[...byNode.values()].flatMap(s => s.map(p => p.value)));
    return { byNode, peak };
  }, [graph, gnodes, glinks]);

  /* What a parameter's influence is at a step the run was not sampled at — the samples are a
   * budget, not a resolution, so everything between them is read off the line joining two. */
  const influenceAt = (nodeId: string, step: number): number => {
    const series = influenceSeries?.byNode.get(nodeId);
    if (!series || series.length === 0) return 0;
    if (step <= series[0].step) return series[0].value;
    const last = series[series.length - 1];
    if (step >= last.step) return last.value;
    for (let i = 1; i < series.length; i++) {
      const before = series[i - 1], after = series[i];
      if (step <= after.step) {
        const span = after.step - before.step || 1;
        return before.value + (after.value - before.value) * ((step - before.step) / span);
      }
    }
    return last.value;
  };

  /* ── Structural layout — the model drawn as the thing it actually is ──────────────────────
   *
   * A model is a computation graph: constants feed derived quantities, which feed accumulators.
   * Laying it out by CAUSAL DEPTH makes that structure literal — one column per level, flow
   * strictly left to right — so the geometry answers questions on sight: how far downstream a
   * quantity sits, what shares its level (computed from the same generation of inputs), and
   * which arrows run backwards. In a force layout none of that is true: position is an artifact
   * of a physics simulation, so a reader cannot infer anything from where a node landed.
   *
   * Depth is the longest path from an input. Edges that close a cycle are found first (depth-first
   * search back edges) and left out of the depth computation, so a feedback loop cannot push its
   * own level to infinity — and those same edges become the only right-to-left curves on the
   * canvas, which is exactly what a feedback loop is. Within a level, nodes are ordered by the
   * average height of their neighbours (barycentre sweeps, the standard crossing-reduction), and
   * tall levels wrap into sub-columns so the canvas keeps a readable proportion.
   */
  const structure = useMemo(() => {
    const vertical = true;   // the only arrangement the flat positions are still used for
    const LAYER_GAP = vertical ? 190 : 300;   // between levels, along the flow
    const ROW_GAP = vertical ? 150 : 96;      // between siblings, across the flow
    const STAIR = 26;   // receding planes: each level steps slightly across the flow
    const allIds = gnodes.map(n => n.id);
    const outgoingAll = new Map<string, string[]>(allIds.map(id => [id, [] as string[]]));
    const incomingAll = new Map<string, string[]>(allIds.map(id => [id, [] as string[]]));
    for (const link of glinks) {
      const source = link.source as string, target = link.target as string;
      if (!outgoingAll.has(source) || !incomingAll.has(target)) continue;
      outgoingAll.get(source)!.push(target);
      incomingAll.get(target)!.push(source);
    }

    // Satellites: settings that nothing feeds and that feed exactly one formula. They carry no
    // behaviour — a constant does not move — so putting them in the input column only buys a long
    // edge across the canvas. Lifted out of the levels entirely and parked beside their consumer,
    // which is where a reader looks for them anyway.
    const satelliteOf = new Map<string, string>();
    for (const id of allIds) {
      if (incomingAll.get(id)!.length === 0 && outgoingAll.get(id)!.length === 1) {
        satelliteOf.set(id, outgoingAll.get(id)![0]);
      }
    }
    const ids = allIds.filter(id => !satelliteOf.has(id));
    const outgoing = new Map<string, string[]>(ids.map(id => [id, (outgoingAll.get(id) ?? []).filter(t => !satelliteOf.has(t))]));
    const incoming = new Map<string, string[]>(ids.map(id => [id, (incomingAll.get(id) ?? []).filter(s => !satelliteOf.has(s))]));

    // Strongly connected components — the model's actual cyclic subsystems. Condensing them turns
    // the graph into a true DAG, with no back-edge removal anywhere: a cycle lives INSIDE a
    // component, never between them. Every multi-node component is then drawn as a closed ring,
    // because that is precisely what it is — a part of the system that circulates instead of
    // flowing. Feedback stops being an exception drawn as a long return arc and becomes geometry.
    // Tarjan's algorithm, iterative: recursion would overflow the stack on a large model.
    const componentOf = new Map<string, number>();
    const components: string[][] = [];
    {
      const index = new Map<string, number>(), lowLink = new Map<string, number>();
      const onStack = new Set<string>(), pending: string[] = [];
      let counter = 0;
      for (const root of ids) {
        if (index.has(root)) continue;
        const work: Array<{ id: string; next: number }> = [{ id: root, next: 0 }];
        while (work.length) {
          const frame = work[work.length - 1];
          if (frame.next === 0) {
            index.set(frame.id, counter); lowLink.set(frame.id, counter); counter++;
            pending.push(frame.id); onStack.add(frame.id);
          }
          const children = outgoing.get(frame.id)!;
          let descended = false;
          while (frame.next < children.length) {
            const child = children[frame.next++];
            if (!index.has(child)) { work.push({ id: child, next: 0 }); descended = true; break; }
            if (onStack.has(child)) lowLink.set(frame.id, Math.min(lowLink.get(frame.id)!, index.get(child)!));
          }
          if (descended) continue;
          if (lowLink.get(frame.id) === index.get(frame.id)) {
            const component: string[] = [];
            for (;;) {
              const member = pending.pop()!;
              onStack.delete(member);
              component.push(member);
              if (member === frame.id) break;
            }
            for (const member of component) componentOf.set(member, components.length);
            components.push(component);
          }
          work.pop();
          if (work.length) {
            const parent = work[work.length - 1];
            lowLink.set(parent.id, Math.min(lowLink.get(parent.id)!, lowLink.get(frame.id)!));
          }
        }
      }
    }
    const componentSize = (id: string) => components[componentOf.get(id) ?? -1]?.length ?? 1;
    const inSameCycle = (source: string, target: string) =>
      componentOf.get(source) != null && componentOf.get(source) === componentOf.get(target)
      && componentSize(source) > 1;

    // The condensation: one node per component, and it is acyclic by construction.
    const componentOutgoing = components.map(() => new Set<number>());
    const componentIncoming = components.map(() => new Set<number>());
    for (const id of ids) {
      const from = componentOf.get(id)!;
      for (const child of outgoing.get(id) ?? []) {
        const to = componentOf.get(child);
        if (to == null || to === from) continue;
        componentOutgoing[from].add(to);
        componentIncoming[to].add(from);
      }
    }

    // Longest-path depth over the condensation — no cycles to guard against.
    const componentDepth = components.map(() => 0);
    const parentsLeft = components.map((_, component) => componentIncoming[component].size);
    const queue = components.map((_, component) => component).filter(component => parentsLeft[component] === 0);
    for (let cursor = 0; cursor < queue.length; cursor++) {
      const current = queue[cursor];
      for (const child of componentOutgoing[current]) {
        componentDepth[child] = Math.max(componentDepth[child], componentDepth[current] + 1);
        if (--parentsLeft[child] === 0) queue.push(child);
      }
    }
    const depthOf = new Map<string, number>(ids.map(id => [id, componentDepth[componentOf.get(id)!] ?? 0]));
    const isBackEdge = (source: string, target: string) =>
      !inSameCycle(source, target) && (depthOf.get(target) ?? 0) <= (depthOf.get(source) ?? 0);

    const levels: number[][] = [];
    components.forEach((_, component) => { (levels[componentDepth[component]] ??= []).push(component); });

    // Barycentre sweeps over the condensation — order each level by where its neighbours sit.
    const seatOf = new Map<number, number>();
    const reindex = () => { for (const level of levels) level?.forEach((component, seat) => seatOf.set(component, seat)); };
    reindex();
    for (let sweep = 0; sweep < 8; sweep++) {
      const downstream = sweep % 2 === 0;
      const order = levels.map((_, index) => (downstream ? index : levels.length - 1 - index));
      for (const levelIndex of order) {
        const level = levels[levelIndex];
        if (!level || level.length < 2) continue;
        const neighbours = downstream ? componentIncoming : componentOutgoing;
        const barycentre = new Map<number, number>();
        for (const component of level) {
          const seats = [...neighbours[component]].map(other => seatOf.get(other)).filter((seat): seat is number => seat != null);
          barycentre.set(component, seats.length
            ? seats.reduce((sum, seat) => sum + seat, 0) / seats.length
            : seatOf.get(component) ?? 0);
        }
        level.sort((a, b) => barycentre.get(a)! - barycentre.get(b)!);
        reindex();
      }
    }

    // Going around a ring should follow the loop's own direction, so members are ordered by
    // walking the cycle from wherever the rest of the model enters it.
    const ringOrder = (members: string[]): string[] => {
      const inside = new Set(members);
      const entry = members.reduce((best, id) => {
        const external = (incoming.get(id) ?? []).filter(source => !inside.has(source)).length;
        const bestExternal = (incoming.get(best) ?? []).filter(source => !inside.has(source)).length;
        return external > bestExternal ? id : best;
      }, members[0]);
      const ordered: string[] = [], seen = new Set<string>();
      let current: string | undefined = entry;
      while (current && !seen.has(current)) {
        ordered.push(current); seen.add(current);
        current = (outgoing.get(current) ?? []).find(next => inside.has(next) && !seen.has(next));
      }
      for (const member of members) if (!seen.has(member)) ordered.push(member);
      return ordered;
    };
    const RING_SPACING = 104;
    const ringRadius = (size: number) => Math.max(120, (size * RING_SPACING) / (2 * Math.PI));

    // Positions. One line per level along the flow axis; a crowded level wraps into parallel
    // sub-lines so the canvas keeps a readable proportion. `along` runs with the flow, `across`
    // runs perpendicular to it — the vertical and horizontal arrangements are the same geometry
    // with the two swapped, so nothing below has to be written twice.
    const placed = new Map<string, { x: number; y: number }>();
    const bands: Array<{ level: number; x0: number; x1: number; y0: number; y1: number; count: number }> = [];
    const rings: Array<{ id: number; cx: number; cy: number; radius: number; size: number }> = [];
    const toPoint = (along: number, across: number) => (vertical ? { x: across, y: along } : { x: along, y: across });
    let cursorAlong = 0;
    levels.forEach((level, levelIndex) => {
      if (!level?.length) return;
      const stair = levelIndex * STAIR;
      // Each component claims room across the level: a lone node one seat, a cycle its diameter.
      const footprint = level.map(component =>
        components[component].length > 1 ? 2 * ringRadius(components[component].length) + ROW_GAP : ROW_GAP);
      const spread = footprint.reduce((sum, size) => sum + size, 0);
      let thickness = 0, acrossCursor = -spread / 2;
      let lowest = Infinity, highest = -Infinity;

      level.forEach((component, seat) => {
        const members = components[component];
        const centreAcross = acrossCursor + footprint[seat] / 2 + stair;
        acrossCursor += footprint[seat];
        if (members.length === 1) {
          placed.set(members[0], toPoint(cursorAlong, centreAcross));
          lowest = Math.min(lowest, centreAcross); highest = Math.max(highest, centreAcross);
          return;
        }
        // A cycle: its members sit on a closed ring, walked in the loop's own direction.
        const radius = ringRadius(members.length);
        const ordered = ringOrder(members);
        ordered.forEach((id, position) => {
          const angle = (position / ordered.length) * 2 * Math.PI - Math.PI / 2;
          const along = cursorAlong + radius + Math.sin(angle) * radius;
          const across = centreAcross + Math.cos(angle) * radius;
          placed.set(id, toPoint(along, across));
          lowest = Math.min(lowest, across); highest = Math.max(highest, across);
        });
        const centre = toPoint(cursorAlong + radius, centreAcross);
        rings.push({ id: component, cx: centre.x, cy: centre.y, radius, size: members.length });
        thickness = Math.max(thickness, 2 * radius);
      });

      const start = toPoint(cursorAlong, lowest), end = toPoint(cursorAlong + thickness, highest);
      bands.push({
        level: levelIndex,
        x0: Math.min(start.x, end.x), x1: Math.max(start.x, end.x),
        y0: Math.min(start.y, end.y), y1: Math.max(start.y, end.y),
        count: level.reduce((sum, component) => sum + components[component].length, 0),
      });
      cursorAlong += thickness + LAYER_GAP;
    });

    // Satellites park just upstream of their consumer, stacked so several settings on one formula
    // stay tidy.
    const satellitesByHost = new Map<string, string[]>();
    for (const [id, host] of satelliteOf) (satellitesByHost.get(host) ?? satellitesByHost.set(host, []).get(host)!).push(id);
    for (const [host, attached] of satellitesByHost) {
      const anchor = placed.get(host);
      if (!anchor) continue;
      attached.forEach((id, index) => {
        const offset = (index - (attached.length - 1) / 2) * (vertical ? 118 : 26);
        placed.set(id, vertical
          ? { x: anchor.x + offset, y: anchor.y - 78 }
          : { x: anchor.x - 128, y: anchor.y + offset });
      });
    }

    const nodes: GNode[] = gnodes.map(node => ({
      ...node,
      satellite: satelliteOf.has(node.id),
      ...(placed.get(node.id) ?? { x: 0, y: 0 }),
    }));
    return {
      nodes, depthOf, bands, rings, isBackEdge, inSameCycle, vertical,
      // The cyclic subsystems themselves, not just their drawn rings: the globe sectors each
      // parameter by which feedback loop it belongs to, and that needs the membership.
      components: components.filter(members => members.length > 1),
      satelliteCount: satelliteOf.size,
      cycleNodeCount: components.reduce((sum, members) => sum + (members.length > 1 ? members.length : 0), 0),
    };
  }, [gnodes, glinks]);

  /* Organic (force) layout — kept for dense clusters, run synchronously to convergence. */
  const organicNodes = useMemo<GNode[]>(() => {
    if (gnodes.length === 0) return [];
    const ns: GNode[] = gnodes.map(n => ({ ...n, x: undefined, y: undefined }));
    const ls = glinks.map(l => ({ source: l.source, target: l.target }));
    forceSimulation<GNode>(ns)
      .force("link", forceLink<GNode, typeof ls[0]>(ls).id(d => d.id).distance(200).strength(0.35))
      .force("charge", forceManyBody<GNode>().strength(-800))
      .force("center", forceCenter(0, 0))
      .force("collision", forceCollide<GNode>(NODE_PAD))
      .stop()
      .tick(400);
    return ns;
  }, [gnodes, glinks]);

  /* ── Time as the third axis ────────────────────────────────────────────────────────────────
   *
   * A simulation is one structure applied over and over: the graph never changes, only the values
   * flowing through it do. That makes time the honest depth axis — the structure lies in the X/Y
   * plane and each parameter becomes a thread running back through the steps, its sideways drift
   * being its own trajectory. Read directly off the shape: a constant is a perfectly straight
   * thread (it is the same value every step, a loop that returns to itself), an accumulator leans,
   * an oscillator winds. Behaviour and structure stop being two separate encodings — the sparkline
   * that lived inside a box becomes the thread the box sits on.
   *
   * Boxes stay square to the screen (billboarded) however far the camera turns, so no label is
   * ever read at an angle — the one real cost of a rotating view, avoided rather than accepted.
   */
  const CAMERA_DISTANCE = 2600;
  // How far apart the steps sit. Fixed spacing was wrong: on a model 3600 units tall, twenty steps
  // at 46 apiece made the run a thin skin over a huge structure — no depth to see, whatever the
  // angle. Time has to claim a share of the scene comparable to the structure's own size for the
  // volume to read at all, so the spacing is derived from the model rather than assumed.
  const timeGap = useMemo(() => {
    if (layoutMode !== "time" || structure.nodes.length === 0) return 46;
    // Measured against the lane axis, which is what the run is laid out beside. Fixed spacing was
    // wrong for the same reason it was wrong before: time has to claim a share of the scene
    // comparable to the other axes, or there is no depth to see whatever the angle.
    const extent = Math.max(structure.nodes.length * LANE_GAP, 400);
    const stepCount = Math.max(2, ...Object.values(h).map(series => series.length));
    return Math.max(48, (extent * 0.7) / (stepCount - 1));
  }, [layoutMode, structure, h]);
  // The point the camera turns about. It must be the middle of the scene: rotating about the world
  // origin would swing a model whose centre sits 1800 units away through a huge arc instead of
  // turning it in place, which is the difference between grabbing an object and watching it fly.
  const sceneCentre = useMemo(() => {
    if (layoutMode !== "time" || structure.nodes.length === 0) return { x: 0, y: 0, z: 0 };
    const stepCount = Math.max(2, ...Object.values(h).map(series => series.length));
    // Value and lanes are both laid out about zero by construction, so only time is off-centre.
    return { x: 0, y: 0, z: -((stepCount - 1) * timeGap) / 2 };
  }, [layoutMode, structure, h, timeGap]);

  const pivot = orbitPivot ?? sceneCentre;

  /* Orientation alone: yaw then pitch, no translation and no perspective. This is what a DIRECTION
   * needs — a direction has no position, so moving it to the pivot or shrinking it with distance
   * would both be meaningless. Positions get those two steps added on top in `project`. */
  const orient = (x: number, y: number, z: number) => {
    const cosYaw = Math.cos(rotation.yaw), sinYaw = Math.sin(rotation.yaw);
    const cosPitch = Math.cos(rotation.pitch), sinPitch = Math.sin(rotation.pitch);
    const rotatedX = x * cosYaw + z * sinYaw;
    let rotatedZ = -x * sinYaw + z * cosYaw;
    const rotatedY = y * cosPitch - rotatedZ * sinPitch;
    rotatedZ = y * sinPitch + rotatedZ * cosPitch;
    return { x: rotatedX, y: rotatedY, depth: rotatedZ };
  };

  // Roll turns the view about the axis you look along, so it applies to what is already flat on
  // the screen rather than to the scene.
  const roll = (x: number, y: number) => {
    const cosRoll = Math.cos(rotation.roll), sinRoll = Math.sin(rotation.roll);
    return { x: x * cosRoll - y * sinRoll, y: x * sinRoll + y * cosRoll };
  };

  const project = (x: number, y: number, z: number) => {
    const oriented = orient(x - pivot.x, y - pivot.y, z - pivot.z);
    const perspective = CAMERA_DISTANCE / Math.max(400, CAMERA_DISTANCE + oriented.depth);
    const rolled = roll(oriented.x * perspective, oriented.y * perspective);
    return { x: rolled.x, y: rolled.y, scale: perspective, depth: oriented.depth };
  };

  // A direction as it appears on screen — used by the compass, which shows where the axes point,
  // not where any point sits.
  const projectDirection = (x: number, y: number, z: number) => {
    const oriented = orient(x, y, z);
    const rolled = roll(oriented.x, oriented.y);
    return { x: rolled.x, y: rolled.y, depth: oriented.depth };
  };

  /* Changing what the camera turns about must not move what the reader is looking at.
   *
   * Every position is drawn relative to the pivot, so the incoming pivot lands on the origin by
   * definition — which would yank the whole scene sideways and throw away the zoom and framing the
   * reader had just set up, at the exact moment they were about to study something closely. The
   * remedy is to shift the view by precisely where that point sat a moment ago, so the pixel under
   * the cursor stays under the cursor and only the centre of rotation changes. */
  const reframeAroundPivot = (next: { x: number; y: number; z: number }) => {
    const svgEl = svgRef.current, zoom = zb.current;
    if (!svgEl || !zoom) return;
    const before = project(next.x, next.y, next.z);
    select<SVGSVGElement, unknown>(svgEl).call(zoom.translateBy, before.x, before.y);
  };
  // Held in a ref because the handlers that call it are registered once per mode, while the
  // compensation depends on the live camera angle — a closure captured at registration time would
  // compute the shift from whatever rotation happened to be current then, and jump the view.
  const reframeRef = useRef(reframeAroundPivot);
  reframeRef.current = reframeAroundPivot;

  /* ── The Time view's own three axes ────────────────────────────────────────────────────────
   *
   * This view used to borrow the structure's flat layout and extrude it, which left one axis
   * carrying nothing: parameters were spread sideways only so their boxes would not overlap. Two
   * axes of information drawn in three dimensions never reads as a volume, however it is lit.
   *
   * So the empty axis is given the quantity that was missing — the value itself — and the two-part
   * layout (which band, which sibling) collapses into ONE causal ordering, giving every parameter
   * a lane of its own with causally adjacent neighbours. All three axes then carry information:
   *
   *   Y  the lane: position in the causal ordering, all parameters present, none privileged
   *   Z  time, receding; the present at the front
   *   X  the value, normalised so quantities in wildly different units share an axis honestly
   *
   * Each parameter becomes a ridge running back through the run, and the terrain is readable:
   * flat is constant, a rising ridge is growth, ripples are oscillation, and a ridge that leans
   * across lanes is a change travelling down the chain — its slope being the propagation delay.
   *
   * The ordering is the same one the closed view wants. Wrapped into a circle it closes the
   * structure; laid out straight and crossed with time it opens here, which is correct: time is a
   * half-line, so along it a figure cannot close, and pretending otherwise would be a lie. */
  /* ── The structure closed onto a globe ─────────────────────────────────────────────────────
   *
   * Causal depth becomes LATITUDE: the values you set sit at one pole, the final results at the
   * other, and everything in between forms a ring at its own height. Position within a ring is
   * longitude, which carries nothing — the same honest admission the flat arrangement makes about
   * its sideways axis, except that here the surface at least uses the space instead of running
   * away in one direction.
   *
   * The point of a sphere is that it CANNOT run away. A flat layout of nineteen levels by five is
   * a ribbon whose proportions no camera angle can rescue; wrapped onto a globe the same model is
   * compact from every side, and the wrap does something true as well — the deepest ring ends up
   * neighbouring the shallowest, which is exactly where the feedback edges want to be. */
  /* How much of the final result each parameter actually accounts for.
   *
   * The outputs are the quantities nothing else consumes — the end of every chain. A parameter's
   * reach is its derivative with respect to those, but a raw ∂output/∂p sums across quantities in
   * unrelated units and means nothing. The dimensionless form is ELASTICITY, (∂o/∂p)·(p/o): the
   * percent the result moves per percent the parameter moves. That can be averaged across outputs
   * honestly, and compared between parameters honestly, which a raw derivative cannot.
   *
   * Reported as a share of the strongest, because only the comparison is meaningful. */
  const outputReach = useMemo(() => {
    const names = (graph?.names ?? []) as string[];
    const jacobian = graph?.jacobian as number[][] | undefined;
    const nodeStats = graph?.nodes as Record<string, { final?: number | null }> | undefined;
    const edges = (graph?.edges ?? []) as Array<{ source: string; target: string }>;
    if (!names.length || !jacobian || !nodeStats || !edges.length) return null;

    const indexOf = new Map(names.map((name, index) => [name, index]));
    const feeds = new Set(edges.map(edge => edge.source));
    const consumes = new Set(edges.map(edge => edge.target));
    const outputs = names.filter(name => consumes.has(name) && !feeds.has(name));
    if (!outputs.length) return null;

    const reach = new Map<string, number>();
    for (const name of names) {
      const column = indexOf.get(name);
      const own = nodeStats[name]?.final;
      if (column == null || own == null || !Number.isFinite(own)) continue;
      let total = 0, counted = 0;
      for (const output of outputs) {
        const row = indexOf.get(output);
        const result = nodeStats[output]?.final;
        if (row == null || result == null || !Number.isFinite(result) || Math.abs(result) < 1e-12) continue;
        const derivative = jacobian[row]?.[column];
        if (derivative == null || !Number.isFinite(derivative)) continue;
        const elasticity = Math.abs(derivative * (own / result));
        if (Number.isFinite(elasticity)) { total += elasticity; counted++; }
      }
      if (counted > 0) reach.set(name, total / counted);
    }
    if (reach.size === 0) return null;

    /* Placed by RANK, not by the raw figure.
     *
     * Measured on this kind of model the elasticities span hundreds of orders of magnitude — a
     * compounding balance overflows while a rate stays under one — and across a spread like that no
     * continuous scale reads: proportionally, everything but two parameters lands in a heap at the
     * centre, and even a log scale leaves two thirds of them there. Rank spreads them evenly by
     * construction and keeps the ordering exact, which is the question actually being asked: which
     * parameters carry the outcome. The cost, and it is stated in the legend rather than hidden:
     * equal spacing means equal position in the ranking, not an equal difference in reach. */
    const ordered = [...reach].sort((first, second) => first[1] - second[1]);
    const share = new Map<string, number>();
    ordered.forEach(([name, value], index) => {
      share.set(name, value <= 1e-12 ? 0 : (index + 1) / ordered.length);
    });
    return { share, outputs, measured: reach };
  }, [graph]);

  /* ── The model as an onion, with the outcome at its core ───────────────────────────────────
   *
   * The previous arrangement asked the reader to learn three graph-theory coordinates before
   * anything meant anything, and one of them barely varied: latitude was depth over the condensed
   * graph, and on a model whose feedback loop holds thirty-four parameters that collapses to two
   * rings for a hundred and fifteen parameters. Position was carrying almost nothing.
   *
   * So the question is turned around. The RESULT sits at the centre, and everything else is placed
   * by how far it is from producing it:
   *
   *   distance from the centre   how many formulas away from a final result. What determines the
   *                              outcome directly is close in; the knobs you set are out at the rind.
   *   the wedge you are in       which subsystem: each feedback loop gets its own sector of the
   *                              sphere, the acyclic remainder gets another. Sectors are nameable,
   *                              so an angle means something absolute rather than just "near my
   *                              neighbours".
   *   size of the mark           how much it moves the result.
   *
   * Position says structure, size says magnitude — one channel per question, rather than radius and
   * size both carrying importance as before. And every one of them can be said out loud without a
   * new vocabulary, which the old three could not. */
  const globe = useMemo(() => {
    if (layoutMode !== "structure" || structure.nodes.length === 0) return null;

    const byId = new Map(structure.nodes.map(node => [node.id, node]));
    const outgoing = new Map<string, string[]>(structure.nodes.map(node => [node.id, [] as string[]]));
    const incoming = new Map<string, string[]>(structure.nodes.map(node => [node.id, [] as string[]]));
    for (const link of glinks) {
      const source = link.source as string, target = link.target as string;
      if (!outgoing.has(source) || !incoming.has(target)) continue;
      outgoing.get(source)!.push(target);
      incoming.get(target)!.push(source);
    }

    // Steps to a result: breadth-first UPSTREAM from the quantities nothing consumes. Measured on
    // the real edges rather than on the condensed graph, so a feedback loop does not swallow the
    // ordering of everything inside it.
    const results = structure.nodes.filter(node => (outgoing.get(node.id) ?? []).length === 0);
    const stepsToResult = new Map<string, number>(results.map(node => [node.id, 0]));
    const queue = results.map(node => node.id);
    for (let cursor = 0; cursor < queue.length; cursor++) {
      const current = queue[cursor];
      for (const feeder of incoming.get(current) ?? []) {
        if (stepsToResult.has(feeder)) continue;
        stepsToResult.set(feeder, (stepsToResult.get(current) ?? 0) + 1);
        queue.push(feeder);
      }
    }
    const furthest = Math.max(1, ...stepsToResult.values());
    // A parameter with no path to any result is not "close to the outcome" — it is outside it.
    const stepsOf = (id: string) => stepsToResult.get(id) ?? furthest + 1;

    // Wedges: one per feedback loop, one for everything acyclic. Sized by how many they hold, so a
    // subsystem's share of the sphere is its share of the model.
    const loops = structure.components ?? [];
    const sectorOf = new Map<string, number>();
    loops.forEach((members, index) => members.forEach(id => sectorOf.set(id, index)));
    /* A sector is named after the parameter inside it that moves the result most.
     *
     * "loop 1" is an index invented here, and "nodes" is graph vocabulary — neither appears
     * anywhere in the model the reader built, so neither can tell them what they are looking at.
     * The strongest member is a name they wrote themselves, and it identifies the subsystem the
     * way people actually refer to it: the fleet loop, the churn loop. The acyclic remainder is
     * not a subsystem at all, so it is not given a name it does not have. */
    const strongest = (members: string[]) => {
      const named = members.map(id => byId.get(id)?.name).filter((name): name is string => !!name);
      if (!named.length) return "";
      return named.reduce((best, name) =>
        (outputReach?.share.get(name) ?? 0) > (outputReach?.share.get(best) ?? 0) ? name : best);
    };
    const sectors: Array<{ label: string; members: string[] }> = loops.map(members => ({
      label: members.length > 1 ? `${strongest(members)} +${members.length - 1}` : strongest(members),
      members: [...members],
    }));
    const acyclic = structure.nodes.filter(node => !sectorOf.has(node.id)).map(node => node.id);
    if (acyclic.length) sectors.push({ label: "", members: acyclic });

    // How far each parameter travels over the run, as a rank. Ranked rather than proportional for
    // the same reason everything else here is: on a model that compounds, the raw movements differ
    // by hundreds of orders of magnitude and a proportional axis would stack all but a few flat.
    const movement = new Map<string, number>();
    for (const node of structure.nodes) {
      const series = (h[node.name] ?? []).filter(value => Number.isFinite(value));
      if (series.length < 2) { movement.set(node.name, 0); continue; }
      const start = series[0], end = series[series.length - 1];
      movement.set(node.name, Math.abs(start) > 1e-12 ? Math.abs((end - start) / start) : Math.abs(end - start));
    }
    const movementOrder = [...movement].sort((first, second) => first[1] - second[1]);
    const movementRank = new Map(movementOrder.map(([name], index) =>
      [name, movementOrder.length > 1 ? index / (movementOrder.length - 1) : 0.5]));

    const radius = Math.max(340, structure.nodes.length * 6);
    const points = new Map<string, { x: number; y: number; z: number }>();
    const wedges: Array<{ label: string; from: number; to: number; size: number }> = [];
    let cursorAngle = -Math.PI / 2;
    for (const sector of sectors) {
      const width = (sector.members.length / structure.nodes.length) * 2 * Math.PI;
      wedges.push({ label: sector.label, from: cursorAngle, to: cursorAngle + width, size: sector.members.length });
      // Within a wedge, members are laid out by their distance to the result, and those sharing a
      // distance are fanned across the wedge and tilted apart so they do not stack on one line.
      const byDistance = new Map<number, string[]>();
      for (const id of sector.members) {
        const distance = stepsOf(id);
        (byDistance.get(distance) ?? byDistance.set(distance, []).get(distance)!).push(id);
      }
      for (const [distance, members] of byDistance) {
        const shell = radius * (0.1 + 0.9 * Math.min(1, distance / (furthest + 1)));
        members.forEach((id, index) => {
          const longitude = cursorAngle + ((index + 0.5) / members.length) * width;
          // Height is how much the parameter itself moves across the run. It used to be a spacing
          // trick, which made the arrangement symmetric about the vertical — and a shape that
          // means the same from every angle gives rotation nothing to reveal, so the view read as
          // frozen. Now turning it answers a question the flat reading cannot: which parameters
          // swing wildly without reaching the result, and which barely move yet sit at the core
          // carrying it. That second kind is the one worth knowing about.
          const rank = movementRank.get(byId.get(id)?.name ?? "") ?? 0.5;
          // Placed ON the sphere of its own distance, not on a tube of it. Height still says how
          // much the parameter moves, but the horizontal radius closes in as it rises — which is
          // what a shell IS: every point on it is equally far from the output, whatever direction
          // it lies in. A cylinder would claim that a parameter high up is further out than one at
          // the waist, and it is not.
          const lift = (rank - 0.5) * 2 * shell * 0.86;
          const ringRadius = Math.sqrt(Math.max(0, shell * shell - lift * lift));
          points.set(id, {
            x: ringRadius * Math.cos(longitude),
            y: -lift,
            z: ringRadius * Math.sin(longitude),
          });
        });
      }
      cursorAngle += width;
    }
    for (const node of structure.nodes) if (!points.has(node.id)) points.set(node.id, { x: 0, y: 0, z: 0 });

    return {
      points, radius, wedges, furthest,
      rings: furthest + 1,
      results: results.map(node => node.name),
      stepsOf: (id: string) => stepsOf(id),
      shaped: outputReach != null,
      unused: byId,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layoutMode, structure, glinks, outputReach, h]);

  // Anything with a camera. The globe and the terrain are the same kind of scene — one closed, one
  // open — so orbiting, the compass and the perspective belong to both rather than to "time".
  const spatial = layoutMode === "time" || globe != null;

  const timeLayout = useMemo(() => {
    if (layoutMode !== "time") return null;
    /* Where each parameter sits across the terrain.
     *
     * Causal order is the structural default: sort by depth, so the ground runs from what the model
     * starts with to what it concludes. But that is one opinion about what matters, and this engine
     * models anything — so the reader can instead lay the lanes out by any lens the backend ranked,
     * strongest nearest, which turns the X axis from a fixed idea of importance into a question the
     * reader gets to ask. Parameters the lens says nothing about keep their causal order behind the
     * ranked ones, rather than being dropped or piled at zero. */
    const laneRanking = laneOrder === "causal" ? null : rankingOf(laneOrder);
    const rankByName = laneRanking && new Map(laneRanking.map((entry, index) => [entry.name, index]));
    const byCausalDepth = (first: GNode, second: GNode) => {
      const depth = (structure.depthOf.get(first.id) ?? 0) - (structure.depthOf.get(second.id) ?? 0);
      return depth !== 0 ? depth : first.name.localeCompare(second.name);
    };
    const ordered = [...structure.nodes].sort((first, second) => {
      if (!rankByName) return byCausalDepth(first, second);
      const firstRank = rankByName.get(first.name) ?? Infinity;
      const secondRank = rankByName.get(second.name) ?? Infinity;
      return firstRank !== secondRank ? firstRank - secondRank : byCausalDepth(first, second);
    });
    // Two passes. Each parameter is transformed on its own terms first; then, for the scales that
    // are meant to be shared, ONE divisor across the whole model puts them on a common axis. "Own
    // range" deliberately skips that second step — being per-parameter is the whole point of it.
    // One sample per parameter: the state as it stands, with no run behind it.
    const oneMoment = ordered.every(node => (h[node.name]?.length ?? 0) <= 1);
    const transformed = ordered.map(node => {
      const series = h[node.name] ?? [];
      const finite = series.filter(value => Number.isFinite(value));
      const low = finite.length ? Math.min(...finite) : 0;
      const high = finite.length ? Math.max(...finite) : 0;
      const span = high - low;
      const constant = !(span > Math.max(1e-12, Math.abs(high) * 1e-9));
      const start = finite[0] ?? 0;
      /* Which scale can actually be applied here.
       *
       * "Own range" and "percent change" both measure a parameter against its own past, and a
       * single moment has none — applied to a snapshot they collapse every parameter onto the same
       * coordinate. The two that remain compare parameters to EACH OTHER, which is exactly what a
       * snapshot is for, so one of those is used instead of quietly producing a flat line. Log by
       * default, because raw values in a model like this differ by orders of magnitude and a linear
       * axis would leave everything but the largest sitting on zero. */
      const effective: ValueScale = !oneMoment ? valueScale
        : valueScale === "absolute" ? "absolute" : "log";
      const values = series.map(value => {
        if (!Number.isFinite(value)) return null;         // an overflowed step has no position
        switch (effective) {
          case "range":    return constant ? 0 : ((value - low) / span - 0.5) * 2;
          // Percent change is undefined against a start of zero; the absolute move is reported
          // instead and the shared divisor still makes it comparable, rather than dropping the
          // parameter or quietly dividing by something near zero.
          case "change":   return Math.abs(start) > 1e-12 ? (value - start) / Math.abs(start) : value - start;
          case "absolute": return value;
          case "log":      return Math.sign(value) * Math.log10(1 + Math.abs(value));
        }
      });
      return { node, series, values, constant };
    });

    // A snapshot always shares its axis: it is a comparison between parameters by definition.
    const shared = oneMoment || valueScale !== "range";
    const widest = shared
      ? Math.max(...transformed.flatMap(entry => entry.values.map(value => Math.abs(value ?? 0))), 1e-12)
      : 1;

    // A constant is a flat ridge: it says the same thing at every step, so it contributes nothing
    // to the terrain except a third more height for the eye to travel. Dropped from the lanes and
    // counted instead, honestly, in the legend.
    //
    // Except when there is only one step to show. A snapshot has nothing to be constant WITH, so
    // dropping the flat ones there would discard the entire model on the grounds that it has not
    // moved yet — which is the one thing a snapshot is not claiming.
    const snapshot = transformed.every(entry => entry.values.length <= 1);
    const everything = snapshot ? transformed : transformed.filter(entry => !entry.constant);

    // Every parameter keeps its lane, on every screen — the layout is identical to the one a
    // desktop gets. A small canvas cannot DRAW them all legibly at once, but that is answered
    // further down by revealing detail as the reader zooms, not by deciding here which of them
    // they are allowed to see.
    const moving = everything;

    const constantCount = transformed.length - moving.length;
    const laneOf = new Map(moving.map(({ node }, index) => [node.id, (index - (moving.length - 1) / 2) * LANE_GAP]));

    /* ── Axes: time across, influence up, value into the scene ──────────────────────────────
     *
     * Three quantities and three axes, so nothing is left encoding identity — a thread is told
     * apart by its colour and its label, not by a lane reserved for it. The cost is real and
     * accepted: two parameters at the same influence and the same value on the same step land on
     * the same point.
     *
     * Influence goes up because it is the question the view exists to answer, and because it now
     * MOVES: the structure service measures it at several points along the run, so a lever that
     * dominates early and fades climbs and then falls, which is a shape rather than a number. Zero
     * sits on the ground and height is magnitude, so what matters rises out of what does not.
     */
    // A snapshot has no run to spread along, so the scene is widened the other way instead.
    const valueSpan = snapshot ? Math.max(VALUE_SPAN, moving.length * LANE_GAP * 0.55) : VALUE_SPAN;
    const lastStep = Math.max(0, ...moving.map(({ values }) => values.length - 1));
    const timeSpan = Math.max(1, lastStep) * timeGap;
    const influencePeak = influenceSeries?.peak ?? 0;

    const threads = moving.map(({ node, values }) => {
      const components = componentHistory.get(node.name) ?? null;
      const depthOfValue = (value: number) => (value / widest) * (valueSpan / 2);
      const points = values.map((value, step) => {
        const z = depthOfValue(value ?? 0);
        // Where each component would sit if the mark were opened. Held next to the mark rather
        // than replacing it, so collapsing and expanding are the same geometry at two extremes.
        const spread = components?.[step]?.map(depthOfValue) ?? null;
        return {
          // Step 0 is NOW — the run begins from the model's current values — and it sits at the
          // left, reading forward the way every other chart in the panel does.
          x: step * timeGap - timeSpan / 2,
          // Screen Y grows downward, so height is negative. No influence data yet (a model whose
          // graph has not returned) leaves every thread on the ground rather than inventing a height.
          y: influencePeak > 0 ? -(influenceAt(node.id, step) / influencePeak) * VALUE_SPAN : 0,
          z,
          spread,
        };
      });
      return { node, points, constant: false, componentCount: components?.[0]?.length ?? 1 };
    });

    // Honest about a snapshot: one step means one step, and the depth of the scene collapses to
    // nothing — which is right, because a single moment has no duration to draw.
    const stepCount = Math.max(1, ...threads.map(thread => thread.points.length));
    return {
      threads, stepCount, constantCount, snapshot, valueSpan,
      lanes: laneOf,
      // Time now runs across, so the scene's horizontal extent is the run itself.
      startX: -timeSpan / 2,
      endX: timeSpan / 2,
      farZ: valueSpan / 2,
    };
    // `graph?.rankings` rather than `graph`: the lane order depends on the rankings alone, and the
    // graph object is replaced whenever the background second-order poll returns.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layoutMode, structure, h, componentHistory, influenceSeries, timeGap, valueScale, laneOrder, graph?.rankings]);

  const threads = timeLayout?.threads ?? [];

  /* ── How far a mark is opened ──────────────────────────────────────────────────────────────
   *
   * A mark over eighty components is those components compressed into their mean. Opening it is
   * not a different picture — it is the same one, less compressed: every component moves from the
   * mean towards where it actually belongs, and at full spread each sits at its own value. Nothing
   * is invented at either end, which is what lets the transition be continuous rather than a
   * switch between two drawings.
   *
   * Two things drive it, and they compose. Zoom opens everything gradually, because pulling closer
   * IS asking for more detail and having to click for it would be a second, redundant gesture. A
   * click pins one parameter open regardless of zoom, for the reader who wants one thing resolved
   * while the rest of the field stays calm.
   */
  const ZOOM_OPENS_AT = 1.6, ZOOM_FULLY_OPEN_AT = 4.5;
  // Held open by the control, or opened by how close the reader has pulled in. The larger of the
  // two wins, so zooming out of a held-open scene does not fold it back under the reader.
  const zoomSpread = componentsOpen ? 1 : Math.max(0, Math.min(1,
    (viewTransform.k - ZOOM_OPENS_AT) / (ZOOM_FULLY_OPEN_AT - ZOOM_OPENS_AT)));

  const spreadOf = (nodeId: string) =>
    pinned.has(nodeId) || focusIds.includes(nodeId) ? 1 : zoomSpread;

  // How many components the widest parameter is holding — what the control offers to open.
  const foldedComponents = useMemo(
    () => Math.max(1, ...(timeLayout?.threads ?? []).map(thread => thread.componentCount ?? 1)),
    [timeLayout]);

  /* Every dot of every slice, projected once and used for two jobs: drawing them, and working out
   * which one the cursor means. Sharing the same array guarantees the target is exactly where the
   * mark was drawn — computing hit positions separately is how a chart ends up selecting something
   * other than what the reader is pointing at. */
  const sliceDots = useMemo(() => {
    if (!timeLayout) return [];
    // Positions only. Behaviour is deliberately left out: it is read from a helper declared
    // further down, and reaching for it here would touch the binding before it exists.
    const dots: Array<{
      x: number; y: number; scale: number; step: number; node: GNode;
      // A mark that still holds components inside it, and how many — what the halo is drawn from.
      folded: number;
    }> = [];

    /* Opening every mark of every parameter at once is 193 × 22 × 80 marks, which no frame can
     * carry. So the budget is spent where the reader is looking: whatever they pinned or chose
     * opens first and always, and only what is left over goes to the rest of the field. Running
     * out is not a failure state — a mark that stays folded still says, by its halo, that there is
     * something inside it. */
    const COMPONENT_BUDGET = 6000;
    const order = [...timeLayout.threads].sort((first, second) =>
      Number(spreadOf(second.node.id) === 1) - Number(spreadOf(first.node.id) === 1));
    let budget = COMPONENT_BUDGET;

    for (const thread of order) {
      const spread = spreadOf(thread.node.id);
      const componentCount = thread.componentCount ?? 1;
      // Opening is worth a mark's cost only once it has visibly begun; below that the components
      // sit on top of each other and cost a thousand marks to draw one.
      const opens = spread > 0.02 && componentCount > 1
        && budget >= componentCount * timeLayout.stepCount;
      if (opens) budget -= componentCount * timeLayout.stepCount;

      for (let step = 0; step < timeLayout.stepCount; step++) {
        const point = thread.points[step];
        if (!point) continue;
        if (opens && point.spread) {
          // Each component travels from the shared mean towards its own value, in proportion. At
          // spread 0 they are the mark; at 1 they are exactly where the model put them.
          for (const componentZ of point.spread) {
            const at = project(point.x, point.y, point.z + (componentZ - point.z) * spread);
            dots.push({ x: at.x, y: at.y, scale: at.scale, step, node: thread.node, folded: 0 });
          }
        } else {
          const at = project(point.x, point.y, point.z);
          dots.push({ x: at.x, y: at.y, scale: at.scale, step, node: thread.node, folded: componentCount });
        }
      }
    }
    return dots;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timeLayout, rotation, pivot, zoomSpread, pinned, focusIds]);
  /* What the cursor can claim, in whichever spatial scene is on screen.
   *
   * Nearest-mark targeting is not a property of the terrain — it is what any dense field of marks
   * needs, and the globe is exactly that. So the rule, the radius and the readout are written once
   * over a list of targets, and each scene contributes only what its targets are: every dot of
   * every slice in the terrain, every parameter on the globe. */
  const sliceDotsRef = useRef(sliceDots);
  sliceDotsRef.current = sliceDots;

  // What the cursor is nearest to. Held in state because it is drawn, and only replaced when the
  // answer actually changes, so moving across a slice does not re-render on every pixel.
  // `step` is null on the globe: a parameter there is one mark for the whole run, not one per step.
  const [hoveredDot, setHoveredDot] = useState<{ nodeId: string; name: string; step: number | null; x: number; y: number } | null>(null);
  // What is actually drawn: everything only when explicitly asked for, otherwise exactly the
  // parameters the reader has chosen. The heads stay on screen regardless, so picking one is
  // always a click away and nothing becomes unreachable by being invisible.
  const visibleThreads = showAllRails ? threads : threads.filter(thread => focusIds.includes(thread.node.id));

  /* The scene's frame of reference. Depth on a flat screen is only readable against something
   * known — a floor gives the eye a horizon, and a tick per step turns "far away" into "eleven
   * steps ago", which is the difference between a picture and an instrument. */
  const timeFrame = useMemo(() => {
    if (!timeLayout) return null;
    return {
      minX: timeLayout.startX - 60, maxX: timeLayout.endX + 60,   // the run reads left to right
      minY: -VALUE_SPAN - 40,                                     // the most influential
      floorY: 40,                                                 // and the ground, where influence is nil
      stepCount: timeLayout.stepCount, farZ: timeLayout.farZ,
    };
  }, [timeLayout]);

  const spatialNodes = useMemo(() => {
    if (!timeLayout) return [];
    // A parameter's head sits at the present end of its own rail — at its current value, in its
    // own lane. That end is index 0: the run begins from the model as it stands, so the first
    // point is now and the last is the far end of the forecast. This read the wrong end, which put
    // every head on the back wall of the scene while claiming to be the present.
    return timeLayout.threads.map(({ node, points }) => {
      const head = points[0] ?? { x: 0, y: timeLayout.lanes.get(node.id) ?? 0, z: 0 };
      const projected = project(head.x, head.y, head.z);
      return { ...node, x: projected.x, y: projected.y };
    });
    // `pivot` belongs here too: changing what the camera turns about re-expresses every position,
    // and leaving it out would freeze the boxes while the rest of the scene moved under them.
  }, [layoutMode, structure, rotation, pivot]); // eslint-disable-line react-hooks/exhaustive-deps

  const globeNodes = useMemo(() => {
    if (!globe) return [];
    return structure.nodes.map(node => {
      const point = globe.points.get(node.id);
      if (!point) return { ...node, x: 0, y: 0 };
      // A satellite floats just off the surface beside its host, so a setting still reads as
      // attached to the formula it feeds rather than as another node on the sphere.
      const lift = node.satellite ? 1.13 : 1;
      const projected = project(point.x * lift, point.y * lift, point.z * lift);
      return { ...node, x: projected.x, y: projected.y };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [globe, structure, rotation, pivot]);


  const layoutNodes = globe ? globeNodes
    : layoutMode === "structure" ? structure.nodes
    : layoutMode === "time" ? spatialNodes
    : organicNodes;
  // The current on-screen positions, readable from event handlers without making them depend on
  // the camera (which changes on every frame of a drag).
  /* How much of the model can be resolved right now — a small screen only.
   *
   * Nothing is removed from the model: every parameter keeps its lane, and a wide screen draws all
   * of them exactly as before. What a phone cannot do is put a hundred marks two pixels apart and
   * still let anyone point at one. So detail is revealed by magnification, the way a map reveals
   * street names: at a distance you see the ones that carry the most, and as you pinch in the rest
   * appear — and they appear because the region you moved TO is what gets the budget, so zooming
   * somewhere shows what is there rather than more of what was already legible.
   *
   * The budget is the honest number: how many marks fit across the visible canvas while staying
   * far enough apart for a fingertip to separate them.
   */
  const detail = useMemo(() => {
    const everyName = new Set(layoutNodes.map(node => node.name));
    if (!compact || !spatial) return { resolved: null as Set<string> | null, shown: everyName.size, hidden: 0 };

    const element = svgRef.current;
    const width = element?.clientWidth ?? 360, height = element?.clientHeight ?? 480;
    const { k, x, y } = viewTransform;
    const inView = (node: GNode) =>
      node.x != null && node.y != null
      && node.x * k + x >= -40 && node.x * k + x <= width + 40
      && node.y * k + y >= -40 && node.y * k + y <= height + 40;

    const visible = layoutNodes.filter(inView);
    const budget = Math.max(8, Math.floor((width * height) / (MIN_MARK_SPACING * MIN_MARK_SPACING)));
    if (visible.length <= budget) {
      return { resolved: new Set(visible.map(node => node.name)), shown: visible.length, hidden: 0 };
    }
    const ranked = [...visible].sort((first, second) =>
      (outputReach?.share.get(second.name) ?? 0) - (outputReach?.share.get(first.name) ?? 0));
    return {
      resolved: new Set(ranked.slice(0, budget).map(node => node.name)),
      shown: budget,
      hidden: visible.length - budget,
    };
  }, [compact, spatial, layoutNodes, viewTransform, outputReach]);
  const resolves = (name: string) => detail.resolved == null || detail.resolved.has(name);

  const hoverTargets = useMemo(() => {
    if (layoutMode === "time") {
      // Only what is drawn can be claimed. A target the reader cannot see is a tap that lands on
      // nothing they were aiming at.
      return sliceDots
        .filter(dot => resolves(dot.node.name))
        .map(dot => ({ x: dot.x, y: dot.y, node: dot.node, step: dot.step as number | null }));
    }
    if (globe) {
      return globeNodes
        .filter(node => node.x != null && node.y != null && resolves(node.name))
        .map(node => ({ x: node.x!, y: node.y!, node, step: null as number | null }));
    }
    return [];
  }, [layoutMode, sliceDots, globe, globeNodes]);
  const hoverTargetsRef = useRef(hoverTargets);
  hoverTargetsRef.current = hoverTargets;

  const projectedRef = useRef<GNode[]>([]);
  projectedRef.current = layoutNodes;
  const lastPressRef = useRef<{ time: number; x: number; y: number } | null>(null);
  const suppressPanRef = useRef(false);
  // The press that toggles the mode must not also begin a gesture. State set here only lands on
  // the next render, so the React handler that runs moments later still sees the mode it was in
  // and would start orbiting — leaving a live drag behind that turns the scene on the next twitch
  // of the mouse, with none of the compensation that keeps the view still.
  const ignorePressRef = useRef(false);
  // When the camera mode last changed, so the clicks belonging to that gesture can be told apart
  // from a click meant for a parameter.
  const modeToggledAt = useRef(0);

  /* Double-click enters and leaves the orbit, pivoting on whatever was pointed at.
   *
   * Registered natively and in the capture phase rather than as a React handler: d3-zoom calls
   * stopImmediatePropagation on the pointer events it claims, which cuts React's delegated
   * listeners at the root, so a synthetic handler here simply never runs. Capturing on the element
   * itself puts this ahead of anything that might swallow it. */
  useEffect(() => {
    // Bound to the canvas rather than the SVG: a capture listener only runs for events whose
    // target sits inside it, and a press can land on the SVG, on a node, or on an overlay. The
    // canvas is the one element that contains all of them.
    const canvasEl = canvasRef.current;
    if (!canvasEl || !spatial) return;

    const enterOrLeave = (event: PointerEvent) => {
      // Detected from the pointer itself rather than from `dblclick`: pointerdown fires before
      // mousedown, which is the event d3-zoom claims and stops, so this is the last point in the
      // sequence that is guaranteed to still be ours. Two presses close in time AND in place.
      const last = lastPressRef.current;
      const now = event.timeStamp;
      lastPressRef.current = { time: now, x: event.clientX, y: event.clientY };
      // A finger is not a cursor: the contact patch is wide, it lands where it likes within a few
      // millimetres, and nothing on screen shows where it will land beforehand. Twelve pixels of
      // tolerance rejects most genuine double-taps, so touch gets room to be imprecise.
      const slop = event.pointerType === "touch" ? 30 : 12;
      const isSecondPress = last
        && now - last.time < 420
        && Math.hypot(event.clientX - last.x, event.clientY - last.y) < slop;
      if (!isSecondPress) return;
      lastPressRef.current = null;   // a third press starts a new pair, not another toggle
      // The press that switches the mode must not also drag the view: d3 reads `mousedown`, which
      // this cannot stop from here, so the intent is flagged and its filter declines the gesture.
      suppressPanRef.current = true;
      ignorePressRef.current = true;
      modeToggledAt.current = performance.now();
      orbitRef.current = null;        // abandon any gesture in flight; this press changes the mode
      if (orbitPivot) { reframeRef.current(sceneCentre); setOrbitPivot(null); return; }
      const group = gRef.current;
      const matrix = group?.getScreenCTM();
      // Whatever the cursor was nearest to; the middle of the scene when it was over open space
      // or when the geometry cannot be read. Entering orbit must never be a no-op.
      let chosen: { x: number; y: number; z: number; label: string } = { ...sceneCentre, label: "the whole model" };
      if (group && matrix) {
        const local = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
        let nearest: { id: string; distance: number } | null = null;
        for (const node of projectedRef.current) {
          if (node.x == null || node.y == null) continue;
          const distance = Math.hypot(node.x - local.x, node.y - local.y);
          if (!nearest || distance < nearest.distance) nearest = { id: node.id, distance };
        }
        const source = nearest && nearest.distance < 260
          ? structure.nodes.find(node => node.id === nearest!.id)
          : undefined;
        if (source) chosen = { x: source.x ?? 0, y: source.y ?? 0, z: 0, label: source.name };
      }
      reframeRef.current(chosen);
      setOrbitPivot(chosen);
    };

    canvasEl.addEventListener("pointerdown", enterOrLeave, true);
    return () => canvasEl.removeEventListener("pointerdown", enterOrLeave, true);
    // Projected positions are read through a ref: they change with every degree of camera movement,
    // and re-registering a listener on each frame would be churn for nothing.
  }, [layoutMode, orbitPivot, structure, sceneCentre]);

  /* The chosen arrangement survives a reload. Read after mount rather than in the initial state:
     the server renders without any knowledge of this, so seeding from storage during the first
     render would make the markup disagree with the server's and trip hydration. */
  useEffect(() => {
    const stored = window.localStorage.getItem(LAYOUT_PREFERENCE_KEY);
    if (stored === "structure" || stored === "time" || stored === "organic") setLayoutMode(stored);
  }, []);
  useEffect(() => {
    window.localStorage.setItem(LAYOUT_PREFERENCE_KEY, layoutMode);
  }, [layoutMode]);

  /* The camera angle likewise. Restored only when it reads as three finite numbers — a corrupted
     or half-written entry must not be able to leave the view pointing nowhere with no obvious way
     back, so anything unrecognisable falls through to the default. */
  useEffect(() => {
    try {
      const stored = JSON.parse(window.localStorage.getItem(CAMERA_PREFERENCE_KEY) ?? "null");
      const angles = [stored?.yaw, stored?.pitch, stored?.roll];
      if (angles.every(angle => typeof angle === "number" && Number.isFinite(angle))) {
        setRotation({ yaw: stored.yaw, pitch: stored.pitch, roll: stored.roll });
      }
    } catch { /* unreadable preference — the default angle is a perfectly good answer */ }
  }, []);
  useEffect(() => {
    window.localStorage.setItem(CAMERA_PREFERENCE_KEY, JSON.stringify(rotation));
  }, [rotation]);

  /* Escape releases the orbit — the way out that every mode owes the reader, and the one people
     reach for before they look for a button. */
  useEffect(() => {
    if (!orbitPivot) return;
    const release = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      orbitRef.current = null;           // a drag may be in flight; it ends with the mode
      reframeRef.current(sceneCentre);   // leaving must hold the view still, exactly as entering does
      setOrbitPivot(null);
    };
    window.addEventListener("keydown", release);
    return () => window.removeEventListener("keydown", release);
  }, [orbitPivot]);

  /* Binding the zoom behaviour, and framing the view, are two different jobs on two different
   * schedules — and merging them was a bug worth naming. The binding has to be refreshed whenever
   * the drag rules change (entering the orbit is one such moment), while the framing must happen
   * only when the ARRANGEMENT changes. Together in one effect, entering the orbit re-ran the
   * fit-to-view and threw away both the reader's zoom and the compensation that was keeping the
   * scene still. Re-binding is safe on its own: d3 preserves the element's existing transform. */
  useEffect(() => {
    const svgEl = svgRef.current;
    const gEl = gRef.current;
    if (!svgEl || !gEl) return;

    const svg = select<SVGSVGElement, unknown>(svgEl);
    const g = select<SVGGElement, unknown>(gEl);

    const zoom = d3zoom<SVGSVGElement, unknown>()
      .scaleExtent([0.08, 5])
      // In time mode the drag belongs to whichever intent is active — d3 pans, our own handler
      // orbits — and shift always means "the other one". The wheel zooms in every mode.
      // Panning is the resting state, so d3 keeps the drag until the reader deliberately enters
      // orbit by double-clicking a point. The wheel (and trackpad pinch, which arrives as one)
      // zooms in every state.
      .filter(event => {
        if (!spatial) return !(event as MouseEvent).button;
        if (event.type === "wheel") return true;
        // Pinch always belongs to the zoom, in every state. Withholding it while the camera is in
        // orbit would leave a phone with no way to zoom at all — there is no wheel to fall back on,
        // and two fingers plainly mean scale rather than rotate.
        if ((event as TouchEvent).touches?.length > 1) return true;
        if (suppressPanRef.current) { suppressPanRef.current = false; return false; }
        // Shift always means "turn", in either state, so rotation is reachable without having to
        // discover the double-click first.
        return orbitPivot == null && !(event as MouseEvent).shiftKey;
      })
      .on("zoom", ev => {
        g.attr("transform", ev.transform.toString());
        // The transform is applied to the DOM immediately, as it always was, and reported to React
        // only once a frame. The rendering needs to know the zoom to decide how much detail can be
        // resolved, but a state update per wheel tick would re-render the whole scene dozens of
        // times a second for a number that only changes what is drawn at the margins.
        viewTransformRef.current = { k: ev.transform.k, x: ev.transform.x, y: ev.transform.y };
        if (transformFrameRef.current == null) {
          transformFrameRef.current = requestAnimationFrame(() => {
            transformFrameRef.current = null;
            setViewTransform(viewTransformRef.current);
          });
        }
      });

    zb.current = zoom;
    svg.call(zoom).on("dblclick.zoom", null);
    return () => { svg.on(".zoom", null); };
  }, [layoutMode, orbitPivot]);

  /* A fingerprint of the ARRANGEMENT: which parameters exist, how they are wired, and how they are
   * being laid out. Values are deliberately absent.
   *
   * This is the fix for a view that reset itself at seemingly random moments. Framing used to be
   * keyed on the layout objects, and those are rebuilt whenever the history changes — which
   * happens on its own: the panel quietly re-fetches while the Hessian is still computing, and
   * again on every slider drag. A re-simulation changes numbers on an unchanged skeleton, so it
   * must not disturb the camera. Only a genuinely different arrangement — another model, an added
   * parameter, an edited formula, a switch of mode or axis — earns a re-frame. */
  const layoutSignature = useMemo(() => [
    layoutMode,
    gnodes.map(node => node.id).sort().join(","),
    glinks.map(link => `${link.source}>${link.target}`).sort().join(","),
  ].join("|"), [layoutMode, gnodes, glinks]);

  /* Frame the whole model in view. Keyed on that fingerprint alone — never on the camera angle and
     never on what it is pivoting about, because both of those are the reader adjusting a view they
     have already framed, and re-fitting underneath them would undo it. */
  useEffect(() => {
    const svgEl = svgRef.current;
    const gEl = gRef.current;
    const zoom = zb.current;
    if (!svgEl || !gEl || !zoom) return;
    const frame = requestAnimationFrame(() => {
      const bbox = gEl.getBBox();
      const w = svgEl.clientWidth || svgEl.getBoundingClientRect().width;
      const hh = svgEl.clientHeight || svgEl.getBoundingClientRect().height;
      if (bbox.width === 0 || bbox.height === 0 || w === 0 || hh === 0) return;
      const pad = 60;
      const s = Math.min((w - pad) / bbox.width, (hh - pad) / bbox.height, 1) * 0.9;
      const tx = (w - bbox.width * s) / 2 - bbox.x * s;
      const ty = (hh - bbox.height * s) / 2 - bbox.y * s;
      select<SVGSVGElement, unknown>(svgEl).call(zoom.transform, zoomIdentity.translate(tx, ty).scale(s));
    });
    return () => cancelAnimationFrame(frame);
  }, [layoutSignature]); // eslint-disable-line react-hooks/exhaustive-deps

  /* A different arrangement makes the old centre of rotation meaningless — the parameter it named
     may not even be there any more — so the orbit is released with it, rather than left pointing
     at a coordinate that no longer refers to anything. */
  useEffect(() => { setOrbitPivot(null); }, [layoutSignature]);

  /* Selections are held by name, and a different MODEL has different names. Now that changing
     model no longer tears the component down, they would otherwise linger as chips and cards
     pointing at parameters that are not there. Keyed on the parameter set alone, so merely
     turning the layout around leaves the reader's selection untouched. */
  const parameterSignature = useMemo(() => gnodes.map(node => node.id).sort().join(","), [gnodes]);
  const firstParameterSet = useRef(parameterSignature);
  useEffect(() => {
    if (firstParameterSet.current === parameterSignature) return;
    firstParameterSet.current = parameterSignature;
    setFocusIds([]);
    setPinned(new Map());
    setHoveredDot(null);
  }, [parameterSignature]);

  if (stateful_parameters.length === 0 || parameters.length === 0) {
    return (
      <div className="flex items-center justify-center py-10 text-[12px]" style={{ color: "rgba(var(--fg-rgb),0.4)" }}>
        Add parameters to see your model's structure.
      </div>
    );
  }

  /* Which mark a point on screen claims.
   *
   * Written once and used by both input styles, because they need it at different moments: a
   * cursor claims as it travels, so the reader sees what a click will take before committing, but
   * a finger has no hover at all — its first contact IS the commitment. Sharing the rule means a
   * tap lands on exactly what a click would have landed on, rather than touch getting a second,
   * looser implementation that quietly disagrees with the first.
   *
   * The radius is set in screen pixels and converted through the current zoom, and it is wider for
   * a finger than for a pointer: the contact patch is broader and there is no cursor to aim it. */
  const claimNearest = (clientX: number, clientY: number, touch = false) => {
    const group = gRef.current;
    const matrix = group?.getScreenCTM();
    if (!group || !matrix) return null;
    const local = new DOMPoint(clientX, clientY).matrixTransform(matrix.inverse());
    const zoomScale = Math.hypot(matrix.a, matrix.b) || 1;
    let best: { nodeId: string; name: string; step: number | null; x: number; y: number } | null = null;
    /* The radius is a compromise, and which way it should err depends on how crowded the scene is.
     * Fitted to the panel, a hundred-odd marks sit about seven pixels apart, so a generous radius
     * spans a dozen candidates and the choice stops feeling like the reader's. Kept tight enough to
     * be predictable, and paired with an indicator that shows the claim before the click — being
     * shown what you are about to get is what makes a nearest-match rule feel deliberate rather
     * than lucky. A finger still gets more room than a pointer, having no cursor to aim. */
    let bestDistance = (touch ? 44 : 28) / zoomScale;
    for (const target of hoverTargetsRef.current) {
      const distance = Math.hypot(target.x - local.x, target.y - local.y);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = { nodeId: target.node.id, name: target.node.name, step: target.step, x: target.x, y: target.y };
      }
    }
    return best;
  };

  // Focusing a parameter and opening its card is one gesture, and it is reachable from several
  // places now — the box, the ridge, the ridge's name — so it lives in one place rather than being
  // written out again at each of them with a chance to drift apart.
  const openNode = (nodeId: string, event: { clientX: number; clientY: number; stopPropagation: () => void }) => {
    event.stopPropagation();
    // A double-click on a parameter changes the camera mode; it must not also open and shut that
    // parameter's card on the way past. The two clicks of that press reach here as well, and
    // whether the card ends up open depended on which handler happened to run last — which is why
    // it behaved differently from one attempt to the next.
    if (performance.now() - modeToggledAt.current < 400) return;
    setFocusIds(previous => previous.includes(nodeId) ? previous.filter(id => id !== nodeId) : [...previous, nodeId]);
    const rect = canvasRef.current?.getBoundingClientRect();
    setPinned(previous => {
      const next = new Map(previous);
      if (previous.has(nodeId)) next.delete(nodeId);
      else if (rect) next.set(nodeId, { x: event.clientX - rect.left + 14, y: event.clientY - rect.top + 14 });
      return next;
    });
  };

  const nodeById = new Map(layoutNodes.map(n => [n.id, n]));
  const maxInfluence = Math.max(...glinks.map(l => Math.abs(l.influence)), 1e-9);

  /* Second-order structure as drawable pairs. The Hessian tensor's contracted view is preferred;
   * until it lands (it is computed in the background) the Jacobian's Gram matrix stands in — the
   * first-order alignment between levers, which is free and answers a nearby question: do these
   * two push the system the same way? Whichever is used is stated in the legend, never implied. */
  const nodeByName = new Map(layoutNodes.map(n => [n.name, n]));
  const interactionPairs = useMemo(() => {
    const hessian = graph?.hessian as {
      status?: string;
      mixed_partials?: { a: string; b: string; value: number; signed_value?: number; through?: string }[];
    } | undefined;
    const gram = graph?.jacobian_gram as { status?: string; top_aligned?: { a: string; b: string; cosine: number }[] } | undefined;
    if (hessian?.status === "computed" && hessian.mixed_partials?.length) {
      return {
        basis: "second-order ∂²" as const,
        pairs: hessian.mixed_partials.map(partial => ({
          a: partial.a, b: partial.b,
          strength: Math.abs(partial.value),
          positive: (partial.signed_value ?? partial.value) > 0,
          detail: partial.through ? `strongest through ${partial.through}` : undefined,
        })),
      };
    }
    if (gram?.status === "computed" && gram.top_aligned?.length) {
      return {
        basis: "alignment JᵀJ" as const,
        pairs: gram.top_aligned.map(pair => ({
          a: pair.a, b: pair.b,
          strength: Math.abs(pair.cosine),
          positive: pair.cosine > 0,
          detail: `cosine ${pair.cosine.toFixed(2)}`,
        })),
      };
    }
    return null;
  }, [graph]);
  const maxInteraction = Math.max(...(interactionPairs?.pairs ?? []).map(p => p.strength), 1e-9);

  /* Edge geometry — a causal channel, not a straight stab across the canvas.
   * In structure mode a forward edge leaves the right face of its source and enters the left face
   * of its target along a horizontal tangent, so every arrow reads as flow down the columns. An
   * edge that runs backwards is a feedback loop: it dives below the row and returns, the only
   * right-to-left travel on the canvas, which makes loops findable at a glance instead of hidden
   * in a tangle. */
  const edgeGeometry = (source: GNode, target: GNode) => {
    const sourceHalf = nodeWidth(source.name) / 2, targetHalf = nodeWidth(target.name) / 2;
    const sourceX = source.x!, sourceY = source.y!, targetX = target.x!, targetY = target.y!;
    // On the globe an edge arcs just outside the surface, the way a route is drawn on a map of the
    // world: a straight chord would tunnel through the sphere and be hidden by it, and a line that
    // disappears inside the thing it is describing explains nothing.
    if (globe) {
      const from = globe.points.get(source.id), to = globe.points.get(target.id);
      if (from && to) {
        const midpoint = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2, z: (from.z + to.z) / 2 };
        const separation = Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z) / (2 * globe.radius);
        // Bulged outward from its own chord, not flung to the surface: now that a parameter's
        // distance from the centre carries meaning, an arc that always reached the shell would
        // cross the very region whose emptiness is the reading.
        const lift = 1 + separation * 0.55;
        const control = project(midpoint.x * lift, midpoint.y * lift, midpoint.z * lift);
        const start = project(from.x, from.y, from.z), end = project(to.x, to.y, to.z);
        return {
          d: `M${start.x.toFixed(1)},${start.y.toFixed(1)} Q${control.x.toFixed(1)},${control.y.toFixed(1)} ${end.x.toFixed(1)},${end.y.toFixed(1)}`,
          feedback: (structure.depthOf.get(target.id) ?? 0) <= (structure.depthOf.get(source.id) ?? 0),
          ring: structure.inSameCycle(source.id, target.id),
        };
      }
    }
    if (layoutMode === "structure") {
      // A satellite sits right beside the formula it feeds: a short straight stub, because a curve
      // over that distance would only be decoration.
      if (source.satellite) {
        return { d: `M${sourceX},${sourceY} L${targetX},${targetY}`, feedback: false, stub: true };
      }
      // Inside a cycle the two nodes are neighbours on a ring, so the edge is a short chord that
      // bows with the ring — travel around the loop, not across the canvas.
      if (structure.inSameCycle(source.id, target.id)) {
        const dx = targetX - sourceX, dy = targetY - sourceY;
        const distance = Math.hypot(dx, dy) || 1;
        const bow = Math.min(distance * 0.16, 26);
        return {
          d: `M${sourceX},${sourceY} Q${(sourceX + targetX) / 2 - (dy / distance) * bow},${(sourceY + targetY) / 2 + (dx / distance) * bow} ${targetX},${targetY}`,
          feedback: false,
          ring: true,
        };
      }
      const forward = (structure.depthOf.get(target.id) ?? 0) > (structure.depthOf.get(source.id) ?? 0);
      if (structure.vertical) {
        if (forward) {
          const startY = sourceY + NODE_H / 2, endY = targetY - NODE_H / 2 - 9;
          const reach = Math.max(38, (endY - startY) * 0.45);
          return {
            d: `M${sourceX},${startY} C${sourceX},${startY + reach} ${targetX},${endY - reach} ${targetX},${endY}`,
            feedback: false,
          };
        }
        // Feedback runs against the flow, so it swings out to the side and comes back — the only
        // upstream travel on the canvas.
        const startX = sourceX + sourceHalf, endX = targetX + targetHalf + 9;
        const swing = 70 + Math.min(130, Math.abs(sourceY - targetY) * 0.14);
        return {
          d: `M${startX},${sourceY} C${startX + swing},${sourceY} ${endX + swing},${targetY} ${endX},${targetY}`,
          feedback: true,
        };
      }
      if (forward) {
        const startX = sourceX + sourceHalf, endX = targetX - targetHalf - 9;
        const reach = Math.max(46, (endX - startX) * 0.45);
        return {
          d: `M${startX},${sourceY} C${startX + reach},${sourceY} ${endX - reach},${targetY} ${endX},${targetY}`,
          feedback: false,
        };
      }
      const startY = sourceY + NODE_H / 2, endY = targetY + NODE_H / 2 + 9;
      const dip = 64 + Math.min(130, Math.abs(sourceX - targetX) * 0.14);
      return {
        d: `M${sourceX},${startY} C${sourceX},${startY + dip} ${targetX},${endY + dip} ${targetX},${endY}`,
        feedback: true,
      };
    }
    const dx = targetX - sourceX, dy = targetY - sourceY;
    const distance = Math.hypot(dx, dy) || 1;
    const ux = dx / distance, uy = dy / distance;
    const startX = sourceX + ux * (sourceHalf + 4), startY = sourceY + uy * (NODE_H / 2 + 4);
    const endX = targetX - ux * (targetHalf + 10), endY = targetY - uy * (NODE_H / 2 + 10);
    const bow = Math.min(distance * 0.12, 34);
    return {
      d: `M${startX},${startY} Q${(startX + endX) / 2 - uy * bow},${(startY + endY) / 2 + ux * bow} ${endX},${endY}`,
      feedback: false,
    };
  };

  // Baseline (pre-what-if) series, flattened like the live history.
  const hb = useMemo(() => (rawBaseline ? flattenHistory(rawBaseline) : null), [rawBaseline]);

  // Union of every focused node's direct causal neighbourhood (each + everything one edge away).
  const focusNeighbourhood = useMemo(() => {
    if (focusIds.length === 0) return null;
    const inZone = new Set<string>(focusIds);
    for (const link of glinks) {
      if (focusIds.includes(link.source as string)) inZone.add(link.target as string);
      if (focusIds.includes(link.target as string)) inZone.add(link.source as string);
    }
    return inZone;
  }, [focusIds, glinks]);
  const edgeTouchesFocus = (link: RawLink) =>
    focusIds.length > 0 && (focusIds.includes(link.source as string) || focusIds.includes(link.target as string));
  // Distinct ring colour per focused node, so compared zones stay tellable-apart.
  const FOCUS_RING_COLORS = [
    "rgba(var(--accent-rgb),0.95)",
    "rgba(var(--c-blue-rgb),0.95)",
    "rgba(168,85,247,0.95)",
    "rgba(var(--c-teal-rgb),0.95)",
    "rgba(236,72,153,0.95)",
  ];
  const focusRingColor = (nodeId: string) => {
    const index = focusIds.indexOf(nodeId);
    return index >= 0 ? FOCUS_RING_COLORS[index % FOCUS_RING_COLORS.length] : null;
  };

  // Value shown ON the node: last sample of the active series, else the parameter's stored value
  // (covers the "current values" source, where there is no series).
  const paramByName = useMemo(() => {
    const byName = new Map<string, ParameterRead>();
    for (const p of [...stateful_parameters, ...parameters]) byName.set(p.name, p);
    return byName;
  }, [stateful_parameters, parameters]);
  const scalarValue = (value: unknown): number | null => {
    if (typeof value === "number") return isFinite(value) ? value : null;
    if (Array.isArray(value)) {
      const leaves = value.map(scalarValue).filter((n): n is number => n !== null);
      return leaves.length ? leaves.reduce((sum, n) => sum + n, 0) / leaves.length : null;
    }
    return null;
  };
  /* The parameter's value NOW.
   *
   * The engine records the starting state before it takes a single step, so index 0 of a
   * trajectory is the present and the last index is the far end of the projection. Reading the
   * last one labelled the twentieth step ahead as "the current value" — which on a model that
   * compounds is a number in the quadrillions, and is exactly why the figure looked like nothing
   * at all. A projection is not a reading of the model as it stands.
   */
  const valueOf = (name: string): number | null => {
    const series = h[name];
    if (series?.length && isFinite(series[0])) return series[0];
    return scalarValue(paramByName.get(name)?.value);
  };

  // Canonical per-node behaviour from the backend graph, when provided.
  const backendNode = (name: string): Record<string, unknown> | null =>
    (graph?.nodes?.[name] as Record<string, unknown> | undefined) ?? null;

  /** A node's behaviour over the run: rising, declining, or flat. Backend-canonical when available. */
  const trendOf = (name: string): Trend => {
    const canonical = backendNode(name)?.trend;
    if (canonical === "up" || canonical === "down" || canonical === "flat") return canonical;
    const series = h[name];
    if (!series || series.length < 2) return "flat";
    const first = series[0], last = series[series.length - 1];
    if (!isFinite(first) || !isFinite(last)) return "flat";
    const change = (last - first) / (Math.abs(first) > 1e-12 ? Math.abs(first) : 1);
    return change > 0.02 ? "up" : change < -0.02 ? "down" : "flat";
  };

  // Driver weight: total |influence| a node EXERTS on others. Drivers get a visibly thicker
  // border — the analyst spots what moves the system without reading a single formula.
  const outInfluence = useMemo(() => {
    const totals = new Map<string, number>();
    for (const link of glinks) {
      const src = link.source as string;
      totals.set(src, (totals.get(src) ?? 0) + Math.abs(link.influence));
    }
    return totals;
  }, [glinks]);
  const maxOutInfluence = Math.max(...outInfluence.values(), 1e-9);

  // ── Guided analysis: the panel TELLS the analyst where to look ────────────
  // "Top" according to WHAT is a lens the analyst picks — influence exerted, influence received,
  // connectivity, volatility, or what-if Δ. Changing the lens re-ranks the chips dynamically.
  const inInfluence = useMemo(() => {
    const totals = new Map<string, number>();
    for (const link of glinks) {
      const tgt = link.target as string;
      totals.set(tgt, (totals.get(tgt) ?? 0) + Math.abs(link.influence));
    }
    return totals;
  }, [glinks]);
  const degreeOf = useMemo(() => {
    const counts = new Map<string, number>();
    for (const link of glinks) {
      counts.set(link.source as string, (counts.get(link.source as string) ?? 0) + 1);
      counts.set(link.target as string, (counts.get(link.target as string) ?? 0) + 1);
    }
    return counts;
  }, [glinks]);

  /** Final-value change vs baseline, as a fraction (0.12 = +12%). Backend-canonical when the
   * graph carries the server-computed what-if delta; local math is the fallback. */
  const deltaVsBaseline = (name: string): number | null => {
    const canonical = backendNode(name)?.delta;
    if (typeof canonical === "number" && isFinite(canonical)) return canonical;
    if (!hb) return null;
    const now = h[name], before = hb[name];
    if (!now?.length || !before?.length) return null;
    const a = before[before.length - 1], b = now[now.length - 1];
    if (!isFinite(a) || !isFinite(b) || Math.abs(a) < 1e-12) return null;
    return (b - a) / Math.abs(a);
  };

  /* The ranking lens — what "top" MEANS is the analyst's choice, and the chips re-rank live.
   *
   * A lens is identified by THE KEY THE BACKEND PUBLISHES IT UNDER. There is deliberately no
   * parallel frontend vocabulary: this component used to carry its own names ("influence-out")
   * mapped onto the backend's ("sensitivity_out"), which is two catalogues of the same thing and
   * exactly the kind of pair that drifts. `services/graph.py` names these; we speak its names. */
  const [rankLens, setRankLens] = useState<string>("sensitivity_out");
  const nameToNodeId = useMemo(() => {
    const byName = new Map<string, string>();
    for (const parameter of stateful_parameters) byName.set(parameter.name, `s-${parameter.id}`);
    for (const parameter of parameters) byName.set(parameter.name, `p-${parameter.id}`);
    return byName;
  }, [stateful_parameters, parameters]);
  // The chips show a podium, not a table. `rankingOf` is declared above the layouts, because the
  // terrain's lane order reads the same rankings this does.
  const backendRanking = (lens: string) => rankingOf(lens)?.slice(0, 3) ?? null;

  /* Which lenses the reader may choose between.
   *
   * Whatever the backend sent, in the order it sent it. When there is no graph at all (a caller
   * that did not ask for one) the component can still rank a few of these itself from the history
   * it holds — that shorter list is a statement about THIS component's own abilities, not a second
   * copy of the backend's catalogue. */
  const LOCALLY_RANKABLE = ["sensitivity_out", "sensitivity_in", "degree", "volatility", "what_if_delta"];
  const availableLenses = useMemo(() => {
    const published = Object.keys(graph?.rankings ?? {}).filter(key => {
      const entries = graph?.rankings?.[key];
      return Array.isArray(entries) && entries.length > 0;
    });
    return published.length > 0 ? published : LOCALLY_RANKABLE;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [graph]);

  /** Trajectory range relative to its mean — how unstable a parameter was over the run.
   * Backend-canonical when available. */
  const volatilityOf = (name: string): number | null => {
    const canonical = backendNode(name)?.volatility;
    if (typeof canonical === "number" && isFinite(canonical)) return canonical;
    const series = h[name];
    if (!series || series.length < 2) return null;
    const lo = Math.min(...series), hi = Math.max(...series);
    if (!isFinite(lo) || !isFinite(hi)) return null;
    const mean = series.reduce((sum, v) => sum + v, 0) / series.length;
    return (hi - lo) / (Math.abs(mean) > 1e-12 ? Math.abs(mean) : 1);
  };

  const fmtPct = (v: number) => `${Math.abs(v * 100) >= 1000 ? compactNumber(Math.abs(v * 100)) : Math.abs(v * 100).toFixed(1)}%`;
  const rankedChips: { id: string; metric: string; tone?: "up" | "down"; share?: number; hint?: string }[] = (() => {
    // Backend-canonical rankings first — the structure service already ranked every lens.
    const canonical = backendRanking(rankLens);
    if (canonical) {
      const chips: { id: string; metric: string; tone?: "up" | "down"; share?: number; hint?: string }[] = [];
      // Sensitivity and curvature sum derivatives taken against DIFFERENT targets, each in its own
      // units — the absolute total is dimensionally meaningless and, on a compounding model, runs
      // to 1e27. What is meaningful is the comparison between parameters, so these lenses report
      // each one's share of the strongest. Lenses that are already dimensionless (percentages,
      // link counts) keep their own units.
      const strongest = Math.max(...canonical.map(entry => Math.abs(entry.value)), 1e-12);
      const leader = canonical[0]?.name;
      for (const { name, value } of canonical) {
        const id = nameToNodeId.get(name);
        if (!id) continue;
        const share = Math.abs(value) / strongest;
        // A bare "100%" beside a parameter reads as its VALUE. It is not: it is how this one
        // compares to the strongest of them. So the leader says so in words, and the rest are
        // stated as a fraction OF it — the comparison is the whole point of a ranking.
        const relative = name === leader ? "strongest" : `${fmtPct(share)} of top`;
        const metric =
          rankLens === "degree" ? `${value} link${value === 1 ? "" : "s"}`
          : rankLens === "volatility" ? `±${fmtPct(value / 2)}`
          : rankLens === "what_if_delta" ? `${value > 0 ? "▲" : "▼"}${fmtPct(value)}`
          : relative;
        const hint =
          rankLens === "degree" ? `${name} is wired to ${value} other parameter${value === 1 ? "" : "s"}`
          : rankLens === "volatility" ? `${name} swings ±${fmtPct(value / 2)} around its own average over the run`
          : rankLens === "what_if_delta" ? `${name} moved ${fmtPct(value)} ${value > 0 ? "up" : "down"} versus the baseline run`
          : rankLens === "curvature" ? `${name}'s effect bends ${name === leader ? "more than any other lever's" : `${fmtPct(share)} as much as ${leader}'s`} — second-order (∂²)`
          : rankLens === "alignment" ? `${name} moves the system ${name === leader ? "along more directions than any other lever" : `${fmtPct(share)} as much as ${leader}`} — first-order (JᵀJ)`
          : rankLens === "sensitivity_in" ? `${name} ${name === leader ? "receives the most influence in the model" : `receives ${fmtPct(share)} of the influence ${leader} does`}`
          : `${name} ${name === leader ? "exerts the most influence in the model" : `exerts ${fmtPct(share)} of the influence ${leader} does`}`;
        chips.push({
          id, metric, share, hint,
          ...(rankLens === "what_if_delta" ? { tone: (value > 0 ? "up" : "down") as "up" | "down" } : {}),
        });
      }
      return chips;
    }
    // Second-order and Gram-matrix lenses have no local fallback: they only exist server-side.
    if (rankLens === "curvature" || rankLens === "alignment") return [];
    if (rankLens === "what_if_delta") {
      if (!hb) return [];
      return layoutNodes
        .map(n => ({ id: n.id, delta: deltaVsBaseline(n.name) }))
        .filter((m): m is { id: string; delta: number } => m.delta != null && Math.abs(m.delta) >= 0.0005)
        .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta))
        .slice(0, 3)
        .map(m => ({ id: m.id, metric: `${m.delta > 0 ? "▲" : "▼"}${fmtPct(m.delta)}`, tone: (m.delta > 0 ? "up" : "down") as "up" | "down" }));
    }
    if (rankLens === "volatility") {
      return layoutNodes
        .map(n => ({ id: n.id, v: volatilityOf(n.name) }))
        .filter((m): m is { id: string; v: number } => m.v != null && m.v > 0.001)
        .sort((a, b) => b.v - a.v)
        .slice(0, 3)
        .map(m => ({ id: m.id, metric: `±${fmtPct(m.v / 2)}` }));
    }
    const totals = rankLens === "sensitivity_out" ? outInfluence : rankLens === "sensitivity_in" ? inInfluence : degreeOf;
    return [...totals.entries()]
      .filter(([, total]) => total > 0)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([id, total]) => ({ id, metric: rankLens === "degree" ? `${total} link${total === 1 ? "" : "s"}` : `β ${compactNumber(total)}` }));
  })();
  const lensIcon =
    rankLens === "sensitivity_out" ? "ti-bolt"
    : rankLens === "sensitivity_in" ? "ti-target"
    : rankLens === "degree" ? "ti-affiliate"
    : rankLens === "volatility" ? "ti-wave-sine"
    : rankLens === "curvature" ? "ti-math-function"
    : rankLens === "alignment" ? "ti-vector-triangle"
    : "ti-adjustments";

  const searchMatches = searchQuery.trim().length > 0
    ? layoutNodes.filter(n => n.name.toLowerCase().includes(searchQuery.trim().toLowerCase())).slice(0, 6)
    : [];

  const toggleFocus = (id: string) =>
    setFocusIds(prev => (prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]));

  /* The three views, defined once.
   *
   * On a desktop they sit in the control row; on a phone that row is collapsed behind a button and
   * these move out in front of it, because choosing WHAT to look at has to come before adjusting
   * how. Sharing one definition keeps the two placements from becoming two lists. */
  const viewTabs = (
    <div className="flex items-center rounded-full p-[2px] flex-shrink-0"
         style={{ background: "rgba(var(--fg-rgb),0.05)", border: "1px solid rgba(var(--fg-rgb),0.12)" }}>
      {/* Time leads. It answers the question a reader arrives with — what is this model doing —
          from a single glance at the relief, where structure asks them to trace wiring before
          anything means anything. */}
      {([["time", "ti-clock", "Time — every parameter's projection as relief, ordered causally. Drag to orbit."],
         ["structure", "ti-binary-tree", "Structure — the output at the core, everything else placed by how directly it reaches it"],
         ["organic", "ti-affiliate", "Organic — force layout, good for dense clusters"]] as const).map(([mode, icon, hint]) => (
        <button
          key={mode}
          type="button"
          onClick={() => setLayoutMode(mode)}
          title={hint}
          // Taller on a phone: a twenty-pixel target is below what a finger can reliably hit.
          className={`${compact ? "h-[28px] px-3 text-[10px]" : "h-[20px] px-2 text-[9px]"} rounded-full font-semibold transition-all capitalize`}
          style={layoutMode === mode
            ? { background: "rgba(var(--accent-rgb),0.16)", color: "rgba(var(--accent-rgb),0.95)" }
            : { background: "transparent", color: "rgba(var(--fg-rgb),0.5)" }}
        >
          <i className={`ti ${icon} text-[10px] mr-1 align-middle`} aria-hidden="true"></i>
          {mode}
        </button>
      ))}
    </div>
  );

  return (
    <div className="w-full flex flex-col gap-2">
      {/* ── Insight strip — guided entry into the model ───────────────────
       *
       * Note: `viewTabs` is defined just above the return, because both the desktop row and the
       * phone's collapsed bar render it. */}
      {/* ── Insight strip continued ───────────────────
       *
       * On a phone this row is collapsed behind one button. Laid out inline its controls need
       * about twelve hundred pixels, which on a 343-pixel screen becomes four stacked rows of
       * chrome above a model nobody has seen yet. The three views stay out, because choosing what
       * to look at comes before adjusting how. */}
      {compact && (
        <div className="flex items-center gap-1.5">
          {viewTabs}
          <button
            type="button"
            onClick={() => setControlsOpen(open => !open)}
            className="h-[26px] px-2.5 rounded-full text-[10px] font-semibold flex items-center gap-1"
            style={controlsOpen
              ? { background: "rgba(var(--accent-rgb),0.14)", border: "1px solid rgba(var(--accent-rgb),0.4)", color: "rgba(var(--accent-rgb),0.95)" }
              : { background: "rgba(var(--fg-rgb),0.05)", border: "1px solid rgba(var(--fg-rgb),0.12)", color: "rgba(var(--fg-rgb),0.6)" }}
          >
            <i className="ti ti-adjustments-horizontal text-[11px]" aria-hidden="true"></i>
            Controls
          </button>
        </div>
      )}
      <div className={`flex items-center gap-1.5 flex-wrap min-h-[26px] ${compact && !controlsOpen ? "hidden" : ""}`}>
        {/* The lens: what "top" is ranked BY. Changing it re-ranks the chips live.
            The options are whatever the backend actually published for this run — not a list
            written here that could disagree with it. */}
        <select
          value={rankLens}
          onChange={e => setRankLens(e.target.value)}
          className="h-[24px] rounded-full pl-2 pr-1 text-[9.5px] font-semibold outline-none cursor-pointer"
          style={{ background: "rgba(var(--fg-rgb),0.05)", border: "1px solid rgba(var(--fg-rgb),0.12)", color: "rgba(var(--fg-rgb),0.65)" }}
          title="Rank the top parameters by…"
        >
          {availableLenses.map(lens => {
            // What-if is the one lens that needs the reader to have DONE something first: with no
            // override in play there is no baseline to differ from, so it is offered and explained
            // rather than silently ranking nothing.
            const needsOverride = lens === "what_if_delta" && !hb;
            return (
              <option key={lens} value={lens} disabled={needsOverride}>
                Top · {lensLabel(lens)}{needsOverride ? " (move a slider)" : ""}
              </option>
            );
          })}
        </select>
        {rankedChips.map(chip => {
          const node = nodeById.get(chip.id);
          if (!node) return null;
          const active = focusIds.includes(chip.id);
          const toneStyle = chip.tone === "up"
            ? { background: "rgba(var(--c-pos-rgb),0.10)", border: "1px solid rgba(var(--c-pos-rgb),0.35)", color: "rgb(var(--c-pos-rgb))" }
            : chip.tone === "down"
              ? { background: "rgba(var(--c-neg-rgb),0.10)", border: "1px solid rgba(var(--c-neg-rgb),0.35)", color: "rgb(var(--c-neg-rgb))" }
              : {
                  background: active ? "rgba(var(--accent-rgb),0.14)" : "rgba(var(--fg-rgb),0.05)",
                  border: `1px solid ${active ? "rgba(var(--accent-rgb),0.5)" : "rgba(var(--fg-rgb),0.12)"}`,
                  color: active ? "rgba(var(--accent-rgb),0.95)" : "rgba(var(--fg-rgb),0.7)",
                };
          return (
            <button
              key={chip.id}
              type="button"
              onClick={() => toggleFocus(chip.id)}
              className="relative flex items-center gap-1 h-[22px] px-2 rounded-full text-[9.5px] font-semibold transition-all hover:brightness-115 overflow-hidden"
              style={toneStyle}
              title={`${chip.hint ?? node.name} · click to focus its zone`}
            >
              {/* The rank as a quantity, not just an order: the fill is how this one measures
                  against the strongest, readable before the number is even parsed. */}
              {chip.share != null && (
                <span
                  className="absolute inset-y-0 left-0 pointer-events-none"
                  style={{ width: `${Math.max(3, chip.share * 100)}%`, background: "currentColor", opacity: 0.14 }}
                  aria-hidden="true"
                />
              )}
              <i className={`ti ${lensIcon} text-[9px] relative`} aria-hidden="true"></i>
              <span className="max-w-[104px] truncate relative">{node.name}</span>
              <span className="font-mono text-[8.5px] relative" style={{ opacity: 0.75 }}>{chip.metric}</span>
            </button>
          );
        })}
        {/* Arrangement — structure (causal columns) or organic (force). Depth adds receding planes. */}
        <div className="ml-auto flex items-center gap-1 flex-shrink-0">
          {/* Rendered from the shared definition, so the phone and the desktop offer the same
              three views rather than two lists that drift apart. Only one of them is on screen at
              a time. */}
          {!compact && viewTabs}
          {layoutMode === "time" && (
            <button
              type="button"
              onClick={() => setShowAllRails(value => !value)}
              title={showAllRails
                ? "Showing every parameter's rail — switch off to see only the ones you pick"
                : "Rails appear for the parameters you click. Switch on to see the whole terrain at once"}
              className="h-[24px] px-2 rounded-full text-[9px] font-semibold transition-all"
              style={showAllRails
                ? { background: "rgba(var(--accent-rgb),0.12)", border: "1px solid rgba(var(--accent-rgb),0.35)", color: "rgba(var(--accent-rgb),0.9)" }
                : { background: "rgba(var(--fg-rgb),0.05)", border: "1px solid rgba(var(--fg-rgb),0.12)", color: "rgba(var(--fg-rgb),0.5)" }}
            >
              <i className="ti ti-chart-area-line text-[10px] mr-1 align-middle" aria-hidden="true"></i>
              All traj.
            </button>
          )}
          {/* On a snapshot only the two scales that compare parameters to each other are offered.
              The other two measure a parameter against its own past, which a single moment does not
              have — listing them would be offering choices that cannot take effect. */}
          {layoutMode === "time" && (
            <select
              value={timeLayout?.snapshot && valueScale !== "absolute" ? "log" : valueScale}
              onChange={event => setValueScale(event.target.value as ValueScale)}
              title={VALUE_SCALES.find(scale => scale.id === valueScale)?.hint}
              className="h-[24px] rounded-full pl-2 pr-1 text-[9px] font-semibold outline-none cursor-pointer"
              style={{ background: "rgba(var(--fg-rgb),0.05)", border: "1px solid rgba(var(--fg-rgb),0.12)", color: "rgba(var(--fg-rgb),0.6)" }}
            >
              {VALUE_SCALES
                .filter(scale => !timeLayout?.snapshot || scale.id === "absolute" || scale.id === "log")
                .map(scale => (
                  <option key={scale.id} value={scale.id} title={scale.hint}>Value · {scale.label}</option>
                ))}
            </select>
          )}
          {/* Opening the marks, said out loud.
           *
           * Zoom already opens them, and clicking one opens that parameter — but a mechanism with
           * no name is a mechanism nobody finds. So the same continuum gets a control: it says how
           * many components are folded away, which is the fact that makes the gesture worth making,
           * and it can be held open when the reader does not want to hold a zoom level to keep it.
           *
           * Only shown when there is something to open. On a scalar model every mark is already
           * the whole truth, and offering to unfold it would be offering nothing. */}
          {layoutMode === "time" && foldedComponents > 1 && (
            <button
              type="button"
              onClick={() => setComponentsOpen(open => !open)}
              title={componentsOpen
                ? "Fold each parameter back into the mean of its components"
                : `Open every parameter into its ${foldedComponents} components — or just zoom in`}
              className="h-[24px] rounded-full px-2.5 text-[9px] font-semibold outline-none cursor-pointer transition-colors"
              style={componentsOpen
                ? { background: "rgba(var(--accent-rgb),0.12)", border: "1px solid rgba(var(--accent-rgb),0.35)", color: "rgba(var(--accent-rgb),0.9)" }
                : { background: "rgba(var(--fg-rgb),0.05)", border: "1px solid rgba(var(--fg-rgb),0.12)", color: "rgba(var(--fg-rgb),0.6)" }}
            >
              {componentsOpen ? "▾ Components" : `▸ ${foldedComponents} components`}
            </button>
          )}
          {/* Releasing a pinned step. Pinning happens on the axis itself, where the steps are, but
              a mode you can forget you are in needs a way out that does not require finding the
              exact tick again. */}
          {layoutMode === "time" && focusStep != null && (
            <button
              type="button"
              onClick={() => setFocusStep(null)}
              title="Release the held step and read the whole run again"
              className="h-[24px] px-2 rounded-full text-[9px] font-semibold transition-all"
              style={{ background: "rgba(var(--accent-rgb),0.12)", border: "1px solid rgba(var(--accent-rgb),0.35)", color: "rgba(var(--accent-rgb),0.9)" }}
            >
              <i className="ti ti-pinned-off text-[10px] mr-1 align-middle" aria-hidden="true"></i>
              {focusStep === 0 ? "Holding now" : `Holding +${focusStep}`}
            </button>
          )}
          {/* The second-order overlay is off the toolbar for now. The maths behind it is sound and
              still computed — the Hessian tensor's mixed partials, with the Jacobian's Gram matrix
              standing in until it lands — but drawn over these arrangements it reads as decoration
              rather than as an answer, and a control nobody can act on is clutter. The layer, its
              legend and its data are left intact so bringing it back is a matter of showing this
              button again, not of rebuilding anything. */}
          {SHOW_INTERACTIONS_CONTROL && interactionPairs && (
            <button
              type="button"
              onClick={() => setShowInteractions(v => !v)}
              title={`How levers bend together — ${interactionPairs.basis}. Symmetric, so drawn without arrowheads.`}
              className="h-[24px] px-2 rounded-full text-[9px] font-semibold transition-all"
              style={showInteractions
                ? { background: "rgba(var(--accent-rgb),0.12)", border: "1px solid rgba(var(--accent-rgb),0.35)", color: "rgba(var(--accent-rgb),0.9)" }
                : { background: "rgba(var(--fg-rgb),0.05)", border: "1px solid rgba(var(--fg-rgb),0.12)", color: "rgba(var(--fg-rgb),0.5)" }}
            >
              <i className="ti ti-topology-star-3 text-[10px] mr-1 align-middle" aria-hidden="true"></i>
              Interactions
            </button>
          )}
        </div>
        {/* Search — find any parameter in a complex model, focus it in one keystroke. */}
        <div className="relative flex-shrink-0">
          <i className="ti ti-search text-[10px] absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" style={{ color: "rgba(var(--fg-rgb),0.35)" }} aria-hidden="true"></i>
          <input
            type="text"
            value={searchQuery}
            onChange={e => setSearchQuery(e.target.value)}
            onKeyDown={e => {
              if (e.key === "Enter" && searchMatches[0]) { toggleFocus(searchMatches[0].id); setSearchQuery(""); }
              if (e.key === "Escape") setSearchQuery("");
            }}
            placeholder="Find parameter…"
            className="h-[24px] w-[150px] rounded-full pl-6 pr-2 text-[10px] outline-none transition-all focus:w-[190px]"
            style={{ background: "rgba(var(--fg-rgb),0.05)", border: "1px solid rgba(var(--fg-rgb),0.12)", color: "var(--fg)" }}
          />
          {searchMatches.length > 0 && (
            <div className="absolute right-0 top-full mt-1 z-40 w-[210px] rounded-lg p-1 shadow-xl" style={{ background: "var(--bg-overlay)", border: "1px solid rgba(var(--fg-rgb),0.12)" }}>
              {searchMatches.map(n => (
                <button
                  key={n.id}
                  type="button"
                  onClick={() => { toggleFocus(n.id); setSearchQuery(""); }}
                  className="w-full flex items-center gap-1.5 text-left text-[10px] rounded px-1.5 py-1 hover:bg-white/[0.06] truncate"
                  style={{ color: "rgba(var(--fg-rgb),0.8)" }}
                >
                  <span className="w-1.5 h-1.5 rounded-full flex-shrink-0" style={{ background: trendStyle(trendOf(n.name)).border }} />
                  <span className="truncate">{n.name}</span>
                  {valueOf(n.name) != null && <span className="ml-auto font-mono text-[9px]" style={{ color: "rgba(var(--fg-rgb),0.45)" }}>{compactNumber(valueOf(n.name)!)}</span>}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
      <div
        ref={canvasRef}
        className="relative rounded-lg overflow-hidden"
        style={{
          height: canvasHeight,
          border: "1px solid rgba(var(--fg-rgb),0.07)",
          // Subtle depth instead of a flat wash — the canvas reads as a stage, not a void.
          background: "radial-gradient(120% 90% at 50% 0%, rgba(var(--accent-rgb),0.05), transparent 55%), rgba(var(--fg-rgb),0.015)",
        }}
      >
        {/* Focus set chips — the compared zones, visible and one-tap removable. */}
        {focusIds.length > 0 && (
          <div className="absolute left-2 top-2 z-20 flex items-center gap-1.5 flex-wrap pr-16">
            {focusIds.map((id) => {
              const node = nodeById.get(id);
              if (!node) return null;
              const color = focusRingColor(id)!;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setFocusIds(prev => prev.filter(x => x !== id))}
                  className="flex items-center gap-1.5 h-[22px] px-2 rounded-full text-[9.5px] font-semibold transition-all hover:brightness-125"
                  style={{ background: "var(--bg-raised)", border: `1.5px solid ${color}`, color: "var(--fg)", boxShadow: "0 2px 10px rgba(0,0,0,0.25)" }}
                  title={`Unfocus ${node.name}`}
                >
                  <span className="w-1.5 h-1.5 rounded-full" style={{ background: color }} />
                  <span className="max-w-[110px] truncate">{node.name}</span>
                  <span style={{ opacity: 0.5 }}>✕</span>
                </button>
              );
            })}
            <button
              type="button"
              onClick={() => setFocusIds([])}
              className="h-[22px] px-2 rounded-full text-[9px] font-medium transition-colors hover:brightness-125"
              style={{ background: "rgba(var(--fg-rgb),0.06)", border: "1px solid rgba(var(--fg-rgb),0.14)", color: "rgba(var(--fg-rgb),0.6)" }}
            >
              Clear all
            </button>
          </div>
        )}
        {/* Orientation compass. Fixed to the corner, never zoomed or panned, turning exactly with
            the camera — so at any angle the reader can answer "which way is time?" without having
            to work it out from the scene. Named in the model's own language, not X/Y/Z. */}
        {/* The whole stage is lit while the orbit is held — a mode that only whispers in a corner
            is a mode people get stuck in. It sits above the canvas and ignores the pointer, so it
            changes nothing except what the reader can see. */}
        {spatial && orbitPivot && (
          <div
            className="absolute inset-0 z-10 rounded-lg pointer-events-none"
            style={{
              boxShadow: "inset 0 0 0 1.5px rgba(var(--accent-rgb),0.45), inset 0 0 44px rgba(var(--accent-rgb),0.10)",
              animation: "mmgHold 2.4s ease-in-out infinite",
            }}
          />
        )}
        {/* An empty scene has to say why it is empty.
         *
         * The frame and the axes draw from the model's shape, which exists even when no trajectory
         * does — so with no run loaded the view came up as a labelled box containing nothing, and
         * nothing on screen distinguished "there is no data" from "something is broken". The two
         * causes are told apart because the fix differs: pick a run, or accept that a model whose
         * every parameter is constant has no relief to show. */}
        {layoutMode === "time" && threads.length === 0 && (
          <div className="absolute inset-0 z-20 flex items-center justify-center pointer-events-none">
            <div className="rounded-xl px-3.5 py-2.5 max-w-[260px] text-center"
                 style={{ background: "var(--bg-overlay)", border: "1px solid rgba(var(--fg-rgb),0.1)", boxShadow: "0 8px 24px rgba(0,0,0,0.3)" }}>
              <p className="text-[10.5px] font-semibold" style={{ color: "rgba(var(--fg-rgb),0.85)" }}>
                {Object.keys(h).length === 0 ? "This model has no values yet" : "Nothing moves in this run"}
              </p>
              <p className="text-[9.5px] leading-snug mt-1" style={{ color: "rgba(var(--fg-rgb),0.5)" }}>
                {Object.keys(h).length === 0
                  ? "Give its parameters values, or pick a run in the selector above."
                  : `All ${timeLayout?.constantCount ?? 0} parameters hold the same value at every step, so there is no relief to show. The Structure view reads a model like this better.`}
              </p>
            </div>
          </div>
        )}
        {/* What the model produces, on demand. Same card as any parameter gets, because it is the
            same kind of question — and each line opens that parameter's own card, so the core is a
            way INTO the model rather than a caption sitting on top of it. */}
        {globe && resultsOpen && (
          <div
            className="absolute left-2 top-2 z-30 rounded-xl overflow-hidden"
            // A fixed 250 is most of a phone's width, so on one it spans instead — a sheet the
            // reader expects to fill the width, rather than a floating panel that happens to
            // cover almost everything behind it.
            style={{
              background: "var(--bg-overlay)", border: "1px solid rgba(var(--accent-rgb),0.3)",
              boxShadow: "0 12px 32px rgba(0,0,0,0.45)",
              width: compact ? "calc(100% - 16px)" : 250, maxHeight: "70%",
            }}
            onClick={event => event.stopPropagation()}
          >
            <div className="flex items-start gap-2 px-2.5 pt-2 pb-1.5" style={{ borderBottom: "1px solid rgba(var(--fg-rgb),0.07)" }}>
              <div className="min-w-0">
                <p className="text-[9px] font-bold uppercase tracking-widest" style={{ color: "var(--accent)" }}>Output</p>
                <p className="text-[10px] leading-snug mt-0.5" style={{ color: "rgba(var(--fg-rgb),0.55)" }}>
                  The quantities nothing else in the model uses — where every calculation ends. Everything else is arranged by how close it gets to them.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setResultsOpen(false)}
                className="ml-auto flex-shrink-0 w-[18px] h-[18px] flex items-center justify-center rounded text-[12px] font-bold transition-colors hover:bg-white/10"
                style={{ color: "rgba(var(--fg-rgb),0.4)" }}
              >×</button>
            </div>
            <div className="overflow-auto" style={{ maxHeight: 260 }}>
              {globe.results.map(name => {
                const id = nameToNodeId.get(name);
                const value = valueOf(name);
                const tone = trendStyle(trendOf(name));
                return (
                  <button
                    key={name}
                    type="button"
                    onClick={event => { if (id) openNode(id, event); }}
                    className="w-full flex items-center gap-2 px-2.5 py-1.5 text-left transition-colors hover:bg-white/[0.06]"
                    style={{ borderTop: "1px solid rgba(var(--fg-rgb),0.04)" }}
                  >
                    <span className="w-1.5 h-1.5 rounded-full flex-shrink-0" style={{ background: tone.border }} />
                    <span className="text-[10.5px] font-semibold truncate" style={{ color: "rgba(var(--fg-rgb),0.85)" }}>{name}</span>
                    {value != null && (
                      <span className="ml-auto text-[10px] font-mono flex-shrink-0" style={{ color: tone.text }}>{compactNumber(value)}</span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        )}
        {/* Which state navigation is in, and the way out of it. A mode with no visible sign is a
            mode the reader has to discover by being confused first. */}
        {spatial && (
          <div className="absolute left-2 bottom-2 right-[118px] z-20 flex items-center gap-1.5 h-[24px] px-2.5 rounded-full text-[9px] font-semibold pointer-events-none whitespace-nowrap overflow-hidden w-fit max-w-[calc(100%-126px)]"
               style={orbitPivot
                 ? { background: "rgba(var(--accent-rgb),0.14)", border: "1px solid rgba(var(--accent-rgb),0.4)", color: "rgba(var(--accent-rgb),0.95)" }
                 : { background: "var(--bg-raised)", border: "1px solid rgba(var(--fg-rgb),0.1)", color: "rgba(var(--fg-rgb),0.5)" }}>
            <i className={`ti ${orbitPivot ? "ti-rotate-360" : "ti-hand-move"} text-[10px]`} aria-hidden="true"></i>
            {orbitPivot ? (
              <>
                <span className="inline-block w-1.5 h-1.5 rounded-full" style={{ background: "currentColor", animation: "mmgBeacon 1.6s ease-in-out infinite" }} />
                <span>Orbiting <span className="font-mono">{orbitPivot.label}</span></span>
                {/* No keyboard named as the only way out: a phone has none, and the double-tap is
                    the exit that exists on every device. Esc stays as the shortcut it is. */}
                <span style={{ opacity: 0.7 }}>· double-tap to release{typeof window !== "undefined" && window.matchMedia?.("(hover: hover)").matches ? <> · alt-drag rolls · <span className="font-mono">Esc</span></> : null}</span>
              </>
            ) : (
              <>
                {/* Named for the gesture, not the device: "drag" and "double-tap" are what a finger
                    and a mouse both do, and the reader on a phone should not have to translate. */}
                <span>Drag moves · pinch or scroll zooms</span>
                <span style={{ opacity: 0.65 }}>· double-tap a parameter to orbit it</span>
              </>
            )}
          </div>
        )}
        {spatial && (
          <button
            type="button"
            onClick={() => { setRotation(DEFAULT_CAMERA); setOrbitPivot(null); }}
            title="Orientation — click to return to the default angle"
            // Clear of the zoom column, which lives in this same corner: both were pinned to
            // right-2 and the compass was simply sitting on top of the buttons.
            className="absolute right-[42px] bottom-2 z-20 rounded-xl transition-all hover:brightness-125"
            style={{ background: "rgba(var(--fg-rgb),0.03)", border: "1px solid rgba(var(--fg-rgb),0.07)" }}
          >
            <svg width="146" height="104" viewBox="-73 -56 146 104" aria-hidden="true">
              {/* Directions, not points: each arm is where an axis POINTS from here, so it uses
                  the orientation alone. Sorted back-to-front, and an arm angled away from the
                  viewer is dimmed, which is what tells the three apart at a glance. */}
              {/* The axes of THIS scene. The globe and the terrain are both orbited with the same
                  camera, but they are not the same space: the globe has no time in it at all, and
                  a compass insisting on a time axis over a static structure is simply wrong. Each
                  scene names its own. */}
              {/* The output marked at the hub, so the compass still says what the arrangement is
                  built around, with the axes drawn over it exactly as the terrain draws its own. */}
              {globe && (
                <>
                  <circle cx={0} cy={0} r={3.4} fill="rgba(var(--accent-rgb),0.9)" />
                  <text x={0} y={44} textAnchor="middle"
                        fontSize="7" fontFamily="ui-sans-serif, system-ui, sans-serif"
                        style={{ fill: "rgba(var(--fg-rgb),0.45)" }}>
                    output · click to reset
                  </text>
                </>
              )}
              {(globe
                ? [
                    // X and Z are both horizontal, and on a radially symmetric arrangement they
                    // measure the same thing — distance from the output. They are drawn anyway
                    // because that is what a compass is FOR: not to name three different meanings,
                    // but to show which way the scene has been turned.
                    { vector: [0, -1, 0] as const, label: "Y", colour: "var(--c-teal-rgb)", weight: 1.8 },
                    { vector: [1, 0, 0] as const, label: "X", colour: "var(--c-blue-rgb)", weight: 1.5 },
                    { vector: [0, 0, 1] as const, label: "Z", colour: "var(--scaffold-rgb)", weight: 1.5 },
                  ]
                : [
                    // X, Y and Z: names that claim nothing and that everyone already reads as "the
                    // three axes". What each MEANS needs a sentence, so it lives in the info panel.
                    { vector: [0, 0, -1] as const, label: "Z (time)", colour: "var(--accent-rgb)", weight: 2 },
                    { vector: [0, -1, 0] as const, label: "Y (value)", colour: "var(--c-blue-rgb)", weight: 1.5 },
                    { vector: [1, 0, 0] as const, label: "X (order)", colour: "var(--c-teal-rgb)", weight: 1.5 },
                  ])
                .map(axis => ({ ...axis, tip: projectDirection(axis.vector[0] * 27, axis.vector[1] * 27, axis.vector[2] * 27) }))
                .sort((first, second) => second.tip.depth - first.tip.depth)
                .map(({ label, colour, weight, tip }) => {
                  const away = tip.depth > 0;                 // pointing behind the screen plane
                  const length = Math.hypot(tip.x, tip.y);
                  // An axis aimed almost straight at the viewer collapses to a dot; a label on it
                  // would sit on top of the hub and read as a different direction entirely.
                  const edgeOn = length < 6;
                  const alpha = away ? 0.34 : 0.95;
                  return (
                    <g key={label}>
                      <line x1={0} y1={0} x2={tip.x} y2={tip.y}
                            stroke={`rgba(${colour},${alpha})`} strokeWidth={weight} strokeLinecap="round">
                        <title>
                          {label === "depth"
                            ? "depth — how many formulas it takes to reach a parameter. The values you set are at one pole, the final results at the other."
                            : `${label} — see “How to read this graph” for what this axis measures`}
                        </title>
                      </line>
                      <circle cx={tip.x} cy={tip.y} r={weight + 0.8} fill={`rgba(${colour},${alpha})`} />
                      {/* An unnamed arm is the globe's second equatorial direction: it is the same
                          "no meaning" as the first, and saying so twice would only imply the two
                          differ. */}
                      {!edgeOn && label && (
                        <text x={tip.x * 1.42} y={tip.y * 1.42 + 3} textAnchor="middle"
                              fontSize="7.5" fontWeight="700" fontFamily="ui-sans-serif, system-ui, sans-serif"
                              style={{ fill: `rgba(${colour},${alpha})`, letterSpacing: "0.06em" }}>
                          {label}
                        </text>
                      )}
                    </g>
                  );
                })}
              <circle cx={0} cy={0} r={2.2} fill="rgba(var(--fg-rgb),0.55)" />
            </svg>
          </button>
        )}
        {/* Values on their way in. A small, still marker rather than a takeover of the canvas:
            what is changing is the data, and the view the reader arranged stays exactly as it is
            while it changes underneath. */}
        {refreshing && (
          <div className="absolute left-1/2 -translate-x-1/2 top-2 z-30 flex items-center gap-1.5 h-[22px] px-2.5 rounded-full text-[9px] font-semibold pointer-events-none"
               style={{ background: "var(--bg-raised)", border: "1px solid rgba(var(--accent-rgb),0.3)", color: "rgba(var(--accent-rgb),0.9)", boxShadow: "0 2px 10px rgba(0,0,0,0.2)" }}>
            <i className="ti ti-loader-2 animate-spin text-[10px]" aria-hidden="true"></i>
            Updating values · view kept
          </div>
        )}
        {/* Hover lift on nodes — comfort feedback without any state. */}
        <style>{`
          [data-node-id]:hover { filter: brightness(1.12); }
          @keyframes mmgPulse { 0%,100%{opacity:.25} 50%{opacity:1} }
          @keyframes mmgFlow { to { stroke-dashoffset: -28; } }
          /* Entering the orbit: one ring expands from the point you picked, so the change of
             state is announced where the eye already is rather than only in a corner. */
          @keyframes mmgSeize { 0%{ r:4; opacity:.9; stroke-width:3 } 100%{ r:150; opacity:0; stroke-width:.5 } }
          /* And while it lasts, a slow breath — present enough to remember, quiet enough to
             ignore while reading. */
          @keyframes mmgBeacon { 0%,100%{ opacity:.35 } 50%{ opacity:1 } }
          @keyframes mmgHold { 0%,100%{ opacity:.45 } 50%{ opacity:.9 } }
          /* A chosen dot, once a second. In a cloud this dense a static ring is one more circle
             among hundreds of marks; a ring that ARRIVES is movement, and movement is the one
             signal the eye finds without being told where to look. It expands out of the dot and
             is gone before it can crowd a neighbour, so the recognition costs no space. */
          @keyframes mmgPing { 0%{ r:6; opacity:.6 } 75%{ opacity:0 } 100%{ r:17; opacity:0 } }
          @media (prefers-reduced-motion: reduce) {
            [style*="mmgSeize"], [style*="mmgBeacon"], [style*="mmgHold"], [style*="mmgPing"] { animation: none !important; }
          }
        `}</style>
        <svg
          ref={svgRef}
          width="100%" height="100%"
          style={{
            display: "block",
            cursor: spatial && hoveredDot ? "pointer"
              : spatial && orbitPivot ? "move" : "grab",
            // The browser's own gestures are handed over to the view. Without this a drag meant to
            // orbit scrolls the page instead, and a double-tap zooms the document rather than
            // reaching this canvas at all — the two gestures the whole interaction rests on.
            // Pinch still works, because the zoom claims it explicitly.
            touchAction: "none",
            userSelect: "none",
            WebkitUserSelect: "none",
            // iOS puts a copy/share callout under a long press, which here lands on top of the
            // model whenever someone rests a finger while deciding where to aim.
            WebkitTouchCallout: "none",
          }}
          onClick={event => {
            // A click on open canvas still clears, but if a mark has been claimed it wins: the
            // reader aimed at something, and the nearest-mark rule already decided which.
            //
            // On touch nothing has been claimed yet — a finger never hovers, so the first contact
            // is both the aim and the commitment. The claim is therefore made here as well, from
            // where the tap actually landed, which makes a tap behave exactly like a click instead
            // of doing nothing at all.
            const claimed = hoveredDot ?? (spatial ? claimNearest(event.clientX, event.clientY, true) : null);
            if (spatial && claimed) { setHoveredDot(claimed); openNode(claimed.nodeId, event); return; }
            setFocusIds([]);
          }}
          onPointerLeave={() => setHoveredDot(null)}
          onPointerDown={event => {
            if (!spatial) return;
            // A second finger is a pinch, which belongs to the zoom. Without this the orbit would
            // grab it and the scene would spin while the reader was trying to scale it.
            if (!event.isPrimary) return;
            if (ignorePressRef.current) { ignorePressRef.current = false; return; }
            if (!orbitPivot && !event.shiftKey) return;   // panning belongs to d3-zoom
            if ((event.target as Element).closest("[data-node-id]")) return;
            orbitRef.current = { x: event.clientX, y: event.clientY, ...rotation };
            (event.currentTarget as SVGSVGElement).setPointerCapture(event.pointerId);
          }}
          onPointerMove={event => {
            const orbit = orbitRef.current;
            if (!orbit && spatial) {
              // Nearest-mark targeting. With well over a thousand dots, asking anyone to land on
              // one is asking them not to bother; instead the cursor claims whichever is closest,
              // so every pixel of the canvas is a valid place to aim.
              const best = claimNearest(event.clientX, event.clientY, event.pointerType === "touch");
              setHoveredDot(previous =>
                previous?.nodeId === best?.nodeId && previous?.step === best?.step ? previous : best);
              return;
            }
            // A drag only continues while the mode that started it is still the one in effect.
            if (!orbit || (!orbitPivot && !event.shiftKey)) return;
            const dx = event.clientX - orbit.x, dy = event.clientY - orbit.y;
            // Alt turns the drag into roll — the third axis, kept off the primary gesture because
            // rolling a scene by accident is the fastest way to lose your bearings.
            if (event.altKey) {
              setRotation({ ...orbit, roll: orbit.roll + dx * 0.005 });
              return;
            }
            setRotation({
              yaw: orbit.yaw + dx * 0.006,
              // Clamped short of straight overhead: past that the structure plane collapses to a
              // line and the view stops meaning anything.
              pitch: Math.max(-1.25, Math.min(1.25, orbit.pitch + dy * 0.006)),
              roll: orbit.roll,
            });
          }}
          onPointerUp={event => {
            orbitRef.current = null;
            // Both gesture flags die with the gesture that set them. Each was cleared only by the
            // handler meant to consume it, so if that handler never ran — the reader scrolled
            // instead of dragging, or the press landed somewhere else — the flag survived and
            // swallowed the NEXT drag instead. That is the intermittent failure: not the
            // double-click itself, but a leftover from the one before it.
            suppressPanRef.current = false;
            ignorePressRef.current = false;
            (event.currentTarget as SVGSVGElement).releasePointerCapture(event.pointerId);
          }}
        >
          <defs>
            {(["pos", "neg", "neutral"] as const).map(dir => (
              <marker
                key={dir}
                id={arrowId(dir)}
                viewBox="0 0 10 10"
                refX="9"
                refY="5"
                markerWidth="5"
                markerHeight="5"
                orient="auto-start-reverse"
              >
                <path d="M0,0 L10,5 L0,10 z" style={{ fill:
                  dir === "pos" ? "rgba(var(--c-pos-rgb),0.8)"
                  : dir === "neg" ? "rgba(var(--c-neg-rgb),0.8)"
                  : "rgba(160,160,180,0.6)"
                }} />
              </marker>
            ))}
            {/* Elevation — boxes sit ON the level planes rather than being drawn into them. */}
            <filter id="mmg-lift" x="-30%" y="-30%" width="160%" height="180%">
              <feDropShadow dx="0" dy="3" stdDeviation="4" floodColor="rgb(0,0,0)" floodOpacity="0.35" />
            </filter>
            {/* There is deliberately NO distance fade over the terrain.
             *
             * A gradient mask used to take every ridge down to ten percent opacity at the far end,
             * sold as atmospheric perspective. What it actually did was drain the trend colours —
             * the one thing a ridge is drawn to carry — out of the far half of every run, so a
             * parameter's later behaviour was the part you could least read. Depth is already
             * carried honestly by the frame, the per-step ticks, the two walls and occlusion
             * between ridges. Dimming is now spent only where it means something: the step under
             * focus, and the parameter under focus. */}
          </defs>
          <g ref={gRef}>
            {/* edges — but not in the terrain. There the lanes are already ordered causally, so
                every arrow would be restating what the ordering says, and a hundred and eighty of
                them over a landscape is the tangle this view exists to escape. */}
            {layoutMode !== "time" && glinks.map((link, i) => {
              const src = nodeById.get(link.source as string);
              const tgt = nodeById.get(link.target as string);
              if (!src || !tgt || src.x == null || tgt.x == null) return null;
              const { d, feedback, stub, ring } = edgeGeometry(src, tgt) as { d: string; feedback: boolean; stub?: boolean; ring?: boolean };
              const touches = edgeTouchesFocus(link);
              const dimmed = focusIds.length > 0 && !touches;
              const width = stub ? 1 : (1 + (Math.abs(link.influence) / maxInfluence) * 3) * (touches ? 1.4 : 1);
              return (
                <path
                  key={i}
                  d={d}
                  fill="none"
                  stroke={edgeColor(link.direction)}
                  strokeWidth={width}
                  strokeLinecap="round"
                  markerEnd={stub ? undefined : `url(#${arrowId(link.direction)})`}
                  opacity={dimmed ? 0.05 : touches ? 1 : stub ? 0.35 : feedback ? 0.5 : 0.75}
                  // Focused edges flow: dashes travel source → target, so causal direction is felt,
                  // not deduced. Everything else stays perfectly still.
                  strokeDasharray={touches ? "7 7" : feedback && !ring ? "5 4" : undefined}
                  style={{ transition: "opacity 0.2s", animation: touches ? "mmgFlow 1.1s linear infinite" : undefined }}
                />
              );
            })}
            {/* The stage: a floor ruled once per step, the plane the model stands on now, and the
                time axis as an actual graduated axis. Depth stops being an impression and becomes
                something the eye can count. */}
            {layoutMode === "time" && timeFrame && (() => {
              const { minX, maxX, minY, floorY, stepCount, farZ } = timeFrame;
              const at = (x: number, y: number, z: number) => project(x, y, z);
              const seg = (a: [number, number, number], b: [number, number, number]) => {
                const from = at(...a), to = at(...b);
                return `M${from.x.toFixed(1)},${from.y.toFixed(1)} L${to.x.toFixed(1)},${to.y.toFixed(1)}`;
              };
              const labelEvery = stepCount > 26 ? 5 : stepCount > 12 ? 4 : 2;

              // A wireframe box around the whole run, rather than a floor beneath it. On a model
              // this tall a floor sits far below everything and simply never comes into view — the
              // reference has to enclose the content to be a reference at all. Its edges ARE the
              // three axes, so the frame and the compass say the same thing in the same letters.
              const corners: Array<[number, number, number]> = [
                [minX, minY, 0], [maxX, minY, 0], [maxX, floorY, 0], [minX, floorY, 0],
                [minX, minY, farZ], [maxX, minY, farZ], [maxX, floorY, farZ], [minX, floorY, farZ],
              ];
              const frontFace: Array<[number, number]> = [[0, 1], [1, 2], [2, 3], [3, 0]];
              const backFace: Array<[number, number]> = [[4, 5], [5, 6], [6, 7], [7, 4]];
              const alongTime: Array<[number, number]> = [[0, 4], [1, 5], [2, 6], [3, 7]];

              return (
                <g style={{ pointerEvents: "none" }}>
                  {/* The far wall: where the projection ends.
                   *
                   * A run has two moments a reader actually wants to compare — where it starts and
                   * where it finishes — and with only the near plane drawn, the far end of every
                   * rail hung in empty space with nothing to read it against. Both walls give each rail a
                   * beginning and an end that can be seen at once. The far one is fainter, being
                   * further away and the less certain of the two. */}
                  <path
                    d={`${backFace.map(([from], index) => {
                      const point = at(...corners[from]);
                      return `${index === 0 ? "M" : "L"}${point.x.toFixed(1)},${point.y.toFixed(1)}`;
                    }).join(" ")} Z`}
                    fill="rgba(var(--accent-rgb),0.10)"
                    stroke="rgba(var(--accent-rgb),0.62)"
                    strokeWidth={1.6}
                  />
                  {/* The box is context now, not the axes — kept faint so the three real axes
                      drawn below are unmistakably the thing being read. */}
                  {alongTime.map(([from, to], index) => (
                    <path key={`depth-${index}`} d={seg(corners[from], corners[to])}
                          stroke="rgba(var(--fg-rgb),1)" strokeWidth={0.7} opacity={0.09} fill="none" />
                  ))}
                  {/* The three axes themselves, drawn as axes rather than left implied by the
                      edges of a faint box. They share one origin corner, each carries its own
                      colour and an arrow saying which way it grows, and each is named for what it
                      measures — a letter alone tells you an axis exists, not what it is. */}
                  {([
                    { label: "X (time)", to: [maxX, floorY, 0] as [number, number, number], colour: "var(--accent-rgb)" },
                    { label: "Y (influence)", to: [minX, minY, 0] as [number, number, number], colour: "var(--c-teal-rgb)" },
                    { label: "Z (value)", to: [minX, floorY, farZ] as [number, number, number], colour: "var(--c-blue-rgb)" },
                  ]).map(({ label, to, colour }) => {
                    const start = at(minX, floorY, 0);
                    const end = at(...to);
                    const dx = end.x - start.x, dy = end.y - start.y;
                    const length = Math.hypot(dx, dy) || 1;
                    const ux = dx / length, uy = dy / length;
                    const head = 11;
                    return (
                      <g key={label}>
                        <path d={`M${start.x.toFixed(1)},${start.y.toFixed(1)} L${end.x.toFixed(1)},${end.y.toFixed(1)}`}
                              stroke={`rgba(${colour},0.7)`} strokeWidth={2.2} strokeLinecap="round" fill="none" />
                        <path
                          d={`M${end.x.toFixed(1)},${end.y.toFixed(1)} `
                            + `L${(end.x - ux * head - uy * head * 0.42).toFixed(1)},${(end.y - uy * head + ux * head * 0.42).toFixed(1)} `
                            + `L${(end.x - ux * head + uy * head * 0.42).toFixed(1)},${(end.y - uy * head - ux * head * 0.42).toFixed(1)} Z`}
                          fill={`rgba(${colour},0.8)`}
                        />
                        <text
                          x={end.x + ux * 20} y={end.y + uy * 20 + 4} textAnchor="middle"
                          fontSize={Math.max(8, 11 * end.scale)} fontWeight="700"
                          fontFamily="ui-sans-serif, system-ui, sans-serif"
                          stroke="var(--bg-base)" strokeWidth={2.8} paintOrder="stroke"
                          style={{ fill: `rgba(${colour},0.95)`, letterSpacing: "0.04em" }}
                        >
                          {label}
                        </text>
                      </g>
                    );
                  })}
                  {/* The present — the plane the structure itself stands on, drawn solid. */}
                  <path
                    d={`${frontFace.map(([from], index) => {
                      const point = at(...corners[from]);
                      return `${index === 0 ? "M" : "L"}${point.x.toFixed(1)},${point.y.toFixed(1)}`;
                    }).join(" ")} Z`}
                    fill="rgba(var(--accent-rgb),0.12)"
                    stroke="rgba(var(--accent-rgb),0.7)"
                    strokeWidth={1.8}
                  />
                  {/* The pinned step gets a wall of its own.
                   *
                   * Two walls tell a reader where a run begins and ends; they cannot answer "what
                   * did the model look like at step seven", which is the question a cloud of marks
                   * is worst at. So any step can be pinned and it gets the same treatment the ends
                   * get — a plane the eye can read the marks against — drawn harder than either,
                   * because it is the one the reader asked for. */}
                  {focusStep != null && (() => {
                    const z = -focusStep * timeGap;
                    const face: Array<[number, number, number]> = [
                      [minX, minY, z], [maxX, minY, z], [maxX, floorY, z], [minX, floorY, z],
                    ];
                    const outline = face.map((corner, index) => {
                      const point = at(...corner);
                      return `${index === 0 ? "M" : "L"}${point.x.toFixed(1)},${point.y.toFixed(1)}`;
                    }).join(" ");
                    const caption = at((minX + maxX) / 2, minY - 26, z);
                    return (
                      <g>
                        <path d={`${outline} Z`} fill="rgba(var(--accent-rgb),0.11)"
                              stroke="rgba(var(--accent-rgb),0.95)" strokeWidth={2.2} />
                        <text x={caption.x} y={caption.y} textAnchor="middle"
                              fontSize={Math.max(9, 12 * caption.scale)} fontWeight="800"
                              fontFamily="ui-sans-serif, system-ui, sans-serif"
                              stroke="var(--bg-base)" strokeWidth={3} paintOrder="stroke"
                              style={{ fill: "rgba(var(--accent-rgb),1)", letterSpacing: "0.08em" }}>
                          {focusStep === 0 ? "now" : `+${focusStep}`}
                        </text>
                      </g>
                    );
                  })()}
                  {/* Which wall is which. Two identical planes at either end of a run is a question
                      until they are named. */}
                  {/* A snapshot has one wall, not two: with no duration the far plane sits exactly
                      on the near one, and labelling it "+0" would be captioning the same surface
                      twice. */}
                  {([["now", 0, 0.75] as const, ...(stepCount > 1 ? [[`+${stepCount - 1}`, farZ, 0.45] as const] : [])])
                    .map(([caption, z, strength]) => {
                      const anchor = at((minX + maxX) / 2, minY - 26, z);
                      return (
                        <text key={caption} x={anchor.x} y={anchor.y} textAnchor="middle"
                              fontSize={Math.max(8, 11 * anchor.scale)} fontWeight="700"
                              fontFamily="ui-sans-serif, system-ui, sans-serif"
                              stroke="var(--bg-base)" strokeWidth={2.8} paintOrder="stroke"
                              style={{ fill: `rgba(var(--accent-rgb),${strength})`, letterSpacing: "0.08em" }}>
                          {caption}
                        </text>
                      );
                    })}
                  {/* Time graduated along the near-bottom edge: a tick per step, majors numbered.
                   *
                   * Each tick is also the control that pins its step — the axis already says where
                   * every step is, so making it the place you click means the reader does not have
                   * to find a separate widget and mentally map it back onto the scene. Clicking the
                   * pinned one again releases it. The drawn tick stays hairline; the target over it
                   * is generous, because a one-pixel rule is a cruel thing to ask anyone to hit. */}
                  {Array.from({ length: stepCount }, (_, step) => {
                    const z = -step * timeGap;
                    const major = step % labelEvery === 0 || step === stepCount - 1;
                    const pinned = focusStep === step;
                    const tick = at(minX, floorY, z);
                    const tickEnd = at(minX - (major ? 30 : 15), floorY, z);
                    const target = at(minX - 22, floorY, z);
                    return (
                      <g key={`tick-${step}`}>
                        <path d={`M${tick.x.toFixed(1)},${tick.y.toFixed(1)} L${tickEnd.x.toFixed(1)},${tickEnd.y.toFixed(1)}`}
                              stroke={`rgba(var(--accent-rgb),${pinned ? 1 : 0.5})`}
                              strokeWidth={pinned ? 2.4 : major ? 1.2 : 0.7} />
                        {major && (
                          <text x={tickEnd.x - 5} y={tickEnd.y + 3} textAnchor="end"
                                fontSize={(pinned ? 11.5 : 10) * tick.scale} fontFamily="ui-monospace, monospace"
                                fontWeight={pinned ? 800 : 400}
                                stroke="var(--bg-base)" strokeWidth={2.4} paintOrder="stroke"
                                style={{ fill: `rgba(var(--accent-rgb),${pinned ? 1 : 0.6})` }}>
                            {step === 0 ? "now" : `+${step}`}
                          </text>
                        )}
                        <circle
                          cx={target.x} cy={target.y} r={13}
                          fill="transparent"
                          style={{ cursor: "pointer", pointerEvents: "auto" }}
                          onClick={event => {
                            event.stopPropagation();
                            setFocusStep(current => (current === step ? null : step));
                          }}
                        >
                          <title>{`${step === 0 ? "now" : `+${step} steps`} — click to hold this step still`}</title>
                        </circle>
                      </g>
                    );
                  })}
                  {/* One letter per edge, the same three the compass uses — so the frame answers
                      "which way is which" without the reader having to look away from the model. */}
                  {/* The numbers on the time edge are steps into the past, so they are said to be
                      that once, beside the row — a column of bare negatives with an axis letter
                      sitting among them reads as coordinates on some signed axis, which is exactly
                      the wrong idea. */}
                  {(() => {
                    const caption = at(minX - 34, floorY + 34, farZ * 0.5);
                    return (
                      <text x={caption.x} y={caption.y} textAnchor="middle"
                            fontSize={8.5 * caption.scale} fontFamily="ui-sans-serif, system-ui, sans-serif"
                            style={{ fill: "rgba(var(--accent-rgb),0.4)", letterSpacing: "0.08em" }}>
                        steps ahead
                      </text>
                    );
                  })()}
                </g>
              );
            })()}
            {/* The point the camera is holding on to. A mode you can forget you are in is a trap,
                so the pivot keeps a live marker: a ring that expands once on entry to say where it
                took hold, then a quiet breathing target for as long as the mode lasts. */}
            {spatial && orbitPivot && (() => {
              const centre = project(orbitPivot.x, orbitPivot.y, orbitPivot.z);
              const reach = 26 * centre.scale;
              return (
                <g key={`pivot-${orbitPivot.label}`} style={{ pointerEvents: "none" }}>
                  <circle cx={centre.x} cy={centre.y} r={4} fill="none"
                          stroke="rgba(var(--accent-rgb),0.9)"
                          style={{ animation: "mmgSeize 900ms cubic-bezier(0.16,1,0.3,1) forwards" }} />
                  <circle cx={centre.x} cy={centre.y} r={reach} fill="none"
                          stroke="rgba(var(--accent-rgb),0.85)" strokeWidth={1.4} strokeDasharray="4 5"
                          style={{ animation: "mmgHold 2.4s ease-in-out infinite" }} />
                  {[[1, 0], [-1, 0], [0, 1], [0, -1]].map(([dx, dy], index) => (
                    <line key={index}
                          x1={centre.x + dx * (reach + 5)} y1={centre.y + dy * (reach + 5)}
                          x2={centre.x + dx * (reach + 13)} y2={centre.y + dy * (reach + 13)}
                          stroke="rgba(var(--accent-rgb),0.75)" strokeWidth={1.4} strokeLinecap="round" />
                  ))}
                  <circle cx={centre.x} cy={centre.y} r={2.4} fill="rgba(var(--accent-rgb),0.95)" />
                </g>
              );
            })()}
            {/* The model's profile at four earlier moments. Each is a cross-section straight
                through the run — every parameter's value at that one instant, read across the
                lanes — so the four together show one system changing shape rather than a hundred
                separate trajectories. Drawn as a line, because a cross-section IS a line: the
                outlined empty boxes this replaced read as loading placeholders. */}
            {layoutMode === "time" && timeLayout && Array.from({ length: timeLayout.stepCount }, (_, step) => {
              // Grouped by trend and drawn as one path per group rather than one element per dot:
              // every parameter at every step is some 1,600 marks, and 1,600 nodes in the document
              // is a cost paid on every frame of a drag. Three paths a slice keeps the colour and
              // costs almost nothing.
              const byTrend = new Map<string, string[]>();
              // Marks belonging to a parameter the reader has picked, kept apart so they can be
              // drawn over the rest instead of among them. Without this a chosen trajectory is one
              // more identically-coloured dot per step in a field of hundreds — which is exactly
              // why picking one did not feel like it did anything.
              const chosen: string[] = [];
              // Marks that still hold components inside them, so the halo can be drawn once for
              // all of them rather than as one element apiece.
              const folded: string[] = [];
              let scaleSum = 0, marked = 0;
              // Read from the same projected array the cursor is matched against, so a mark and
              // its target can never drift apart.
              for (const at of sliceDots) {
                if (at.step !== step || !resolves(at.node.name)) continue;
                scaleSum += at.scale; marked++;
                if (focusIds.includes(at.node.id)) chosen.push(`M${at.x.toFixed(1)},${at.y.toFixed(1)}h0.01`);
                // A dedicated dot colour rather than the node border: "flat" is deliberately muted
                // as a border, and at this size muted means gone.
                const trend = trendOf(at.node.name);
                const colour = trend === "up" ? "rgb(var(--c-pos-rgb))"
                  : trend === "down" ? "rgb(var(--c-neg-rgb))"
                  : "rgba(var(--fg-rgb),0.85)";
                // Each dot is a zero-length stroke with a round cap. Drawn as a filled circle it
                // would shrink with the reader's zoom until it vanished; as a stroke it can be
                // marked non-scaling, which fixes its size in SCREEN pixels however far out the
                // view goes. Depth still varies it, because that is the slice's own distance.
                (byTrend.get(colour) ?? byTrend.set(colour, []).get(colour)!)
                  .push(`M${at.x.toFixed(1)},${at.y.toFixed(1)}h0.01`);
                // A mark still holding its components says so with a ring around it — quiet enough
                // to ignore, present enough that the reader knows there is something to open. It
                // fades out exactly as the mark opens, so the two never appear at once.
                if (at.folded > 1) folded.push(`M${at.x.toFixed(1)},${at.y.toFixed(1)}h0.01`);
              }
              if (byTrend.size === 0) return null;
              const size = Math.max(2.6, Math.min(5.4, 4.2 * (scaleSum / Math.max(1, marked))));
              /* What this slice is worth looking at right now.
               *
               * With a step pinned, the pinned one is the subject and the others are context, so
               * they recede hard — that is what makes a single moment readable out of the cloud.
               * With nothing pinned every step is equal, and stays at full strength: distance is
               * carried by the frame and by occlusion, never by draining the colour out of a mark.
               * With a parameter chosen but no step pinned, the field steps back so the chosen
               * trajectory can be seen through it. */
              const pinned = focusStep != null;
              const opacity = pinned ? (step === focusStep ? 1 : 0.22)
                : focusIds.length > 0 ? 0.5
                : 0.9;
              return (
                <g key={`slice-${step}`} style={{ pointerEvents: "none" }}>
                  {/* Under the marks, never over: the halo says "there is more here", and a hint
                      that obscures the thing it is hinting about has defeated itself. Its weight
                      falls away as the marks open, so at full spread it is gone entirely. */}
                  {folded.length > 0 && zoomSpread < 1 && (
                    <path d={folded.join("")} fill="none" stroke="rgba(var(--fg-rgb),1)"
                          strokeWidth={size * 2.6} strokeLinecap="round" vectorEffect="non-scaling-stroke"
                          opacity={opacity * 0.16 * (1 - zoomSpread)} />
                  )}
                  <g opacity={opacity}>
                    {[...byTrend].map(([colour, dots]) => (
                      <path key={colour} d={dots.join("")} fill="none" stroke={colour}
                            strokeWidth={step === focusStep ? size * 1.35 : size}
                            strokeLinecap="round" vectorEffect="non-scaling-stroke" />
                    ))}
                  </g>
                  {/* The chosen parameter's own marks, on top and unmistakable: a dark seat so they
                      separate from whatever they cross, then the accent over it. */}
                  {chosen.length > 0 && (!pinned || step === focusStep) && (
                    <g>
                      <path d={chosen.join("")} fill="none" stroke="var(--bg-base)"
                            strokeWidth={size * 2.5} strokeLinecap="round" vectorEffect="non-scaling-stroke" />
                      <path d={chosen.join("")} fill="none" stroke="rgba(var(--accent-rgb),1)"
                            strokeWidth={size * 1.7} strokeLinecap="round" vectorEffect="non-scaling-stroke" />
                    </g>
                  )}
                </g>
              );
            })}
            {/* What the cursor has claimed. Shown before the click, not after: a rule that decides
                for you has to say what it decided, or it is guesswork with extra steps. */}
            {spatial && hoveredDot && (() => {
              const series = h[hoveredDot.name] ?? [];
              // A terrain mark is one step of one parameter, so it reads out that step's value and
              // how far ahead it is. A globe mark is the whole parameter, so it reads out where it
              // ended and how far its influence reaches. Same claim, same ring, different question.
              // A terrain mark names one step, so it reads out that step. A globe mark is the whole
              // parameter, so it reads out where the model stands now — index 0 — rather than the
              // far end of a forecast dressed up as a present value.
              const value = hoveredDot.step != null ? series[hoveredDot.step] : series[0];
              const reachShare = outputReach?.share.get(hoveredDot.name);
              return (
                <g style={{ pointerEvents: "none" }}>
                  {/* Filled as well as ringed. In a field where the marks are a few pixels apart, a
                      thin outline is not enough to say WHICH one has been claimed — the reader has
                      to be able to see the answer without hunting for it. */}
                  <circle cx={hoveredDot.x} cy={hoveredDot.y} r={5} fill="rgba(var(--accent-rgb),0.95)"
                          stroke="var(--bg-base)" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
                  <circle cx={hoveredDot.x} cy={hoveredDot.y} r={12} fill="none"
                          stroke="rgba(var(--accent-rgb),0.95)" strokeWidth={2}
                          vectorEffect="non-scaling-stroke" />
                  <text x={hoveredDot.x + 14} y={hoveredDot.y - 8}
                        fontSize={11} fontWeight="700" fontFamily="ui-sans-serif, system-ui, sans-serif"
                        stroke="var(--bg-base)" strokeWidth={3} paintOrder="stroke"
                        style={{ fill: "rgba(var(--fg-rgb),0.95)" }}>
                    {hoveredDot.name}
                  </text>
                  <text x={hoveredDot.x + 14} y={hoveredDot.y + 5}
                        fontSize={9.5} fontFamily="ui-monospace, monospace"
                        stroke="var(--bg-base)" strokeWidth={3} paintOrder="stroke"
                        style={{ fill: "rgba(var(--fg-rgb),0.6)" }}>
                    {Number.isFinite(value) ? compactNumber(value) : "—"}
                    {hoveredDot.step != null
                      ? (hoveredDot.step === 0 ? "  ·  now" : `  ·  +${hoveredDot.step} steps`)
                      : reachShare != null ? `  ·  reach ${Math.round(reachShare * 100)}%` : ""}
                  </text>
                </g>
              );
            })()}
            {/* Threads through time — each parameter's own history, drawn where the parameter
                lives. Straight means constant; a lean is growth; a wind is an oscillation. */}
            {/* The terrain, built as an actual surface rather than a bundle of lines.
             *
             * This is the difference between a picture that reads as three-dimensional and one
             * that does not. A hundred thin translucent curves never occlude one another, and
             * occlusion is the strongest depth cue the eye has — without it there is only a
             * tangle, at every angle. Filling the strip between neighbouring lanes and drawing
             * them far-to-near lets the landscape hide its own far side, which is precisely what
             * makes a landscape legible. */}
            {layoutMode === "time" && (
              <g style={{ pointerEvents: "none" }}>
                {visibleThreads
                  .map((thread, index) => {
                    // The filled strip is the ground BETWEEN two neighbouring parameters, so it is
                    // only meaningful when the neighbours are actually there. Showing a handful of
                    // chosen ridges draws them as what they are — separate trajectories — instead
                    // of inventing a surface across a gap where nothing was asked for.
                    const next = showAllRails ? visibleThreads[index + 1] : undefined;
                    const projected = thread.points.map(point => project(point.x, point.y, point.z));
                    const depth = projected.reduce((sum, point) => sum + point.depth, 0) / (projected.length || 1);
                    return { thread, next, projected, depth };
                  })
                  .sort((first, second) => second.depth - first.depth)   // painter's algorithm: far first
                  .map(({ thread, next, projected }) => {
                    if (projected.length < 2) return null;
                    const inZone = focusNeighbourhood == null || focusNeighbourhood.has(thread.node.id);
                    const chosenHere = focusIds.includes(thread.node.id);
                    const tone = trendStyle(trendOf(thread.node.name)).border;
                    const ridge = projected.map((point, index) =>
                      `${index === 0 ? "M" : "L"}${point.x.toFixed(1)},${point.y.toFixed(1)}`).join(" ");
                    // The strip reaching to the next lane: the surface between two neighbouring
                    // parameters, which is what turns separate curves into one piece of ground.
                    const strip = next && next.points.length === thread.points.length
                      ? `${ridge} ${next.points
                          .map(point => project(point.x, point.y, point.z))
                          .reverse()
                          .map(point => `L${point.x.toFixed(1)},${point.y.toFixed(1)}`).join(" ")} Z`
                      : null;
                    return (
                      /* Three tiers, not two.
                       *
                       * Picking a parameter used to leave it a single point-size thicker than its
                       * neighbours — and since the neighbourhood is kept lit too, the one thing the
                       * reader actually asked for was the hardest to find among the things merely
                       * related to it. So the chosen crest now gets a treatment nothing else has: a
                       * wide accent glow beneath it, full weight on top. Its neighbourhood stays
                       * legible as context but clearly steps back, and everything else recedes. */
                      <g key={`ridge-${thread.node.id}`}
                         opacity={chosenHere ? 1 : inZone ? 0.42 : 0.05}>
                        {strip && <path d={strip} fill={tone} opacity={chosenHere ? 0.2 : 0.13} stroke="none" />}
                        {/* The crest carries the reading, so it is drawn to be seen: a dark seat
                            underneath separates it from the terrain it crosses, and the crest sits
                            on top of that at full strength. */}
                        {chosenHere && (
                          <path d={ridge} fill="none" stroke="rgba(var(--accent-rgb),0.55)"
                                strokeWidth={11} strokeLinecap="round" strokeLinejoin="round" />
                        )}
                        <path d={ridge} fill="none" stroke="var(--bg-base)" strokeWidth={chosenHere ? 6.5 : 4.4}
                              strokeLinecap="round" strokeLinejoin="round" opacity={chosenHere ? 0.85 : 0.5} />
                        <path d={ridge} fill="none" stroke={tone}
                              strokeWidth={chosenHere ? 4.2 : 2.6}
                              strokeLinecap="round" strokeLinejoin="round" opacity={0.95} />
                      </g>
                    );
                  })}
              </g>
            )}
            {/* Names and touch targets, outside the fade mask so neither dims with distance and
                both stay reliably clickable — a masked shape is a poor thing to try to hit. */}
            {layoutMode === "time" && (
              <g>
                {/* A generous invisible stroke over each crest. The drawn line is a couple of
                    pixels wide, which is a cruel thing to ask anyone to hit; the target is not. */}
                {visibleThreads.map(thread => {
                  const projected = thread.points.map(point => project(point.x, point.y, point.z));
                  if (projected.length < 2) return null;
                  return (
                    <path
                      key={`hit-${thread.node.id}`}
                      data-node-id={thread.node.id}
                      d={projected.map((point, index) => `${index === 0 ? "M" : "L"}${point.x.toFixed(1)},${point.y.toFixed(1)}`).join(" ")}
                      fill="none" stroke="transparent" strokeWidth={14}
                      style={{ cursor: "pointer" }}
                      onClick={event => openNode(thread.node.id, event)}
                    >
                      <title>{`${thread.node.name} — click for its card`}</title>
                    </path>
                  );
                })}
                {/* Every parameter named, and none of them colliding.
                 *
                 * Stacking a hundred labels at the near edge is what made the view unreadable, but
                 * hiding them behind a click is not the answer either. Cartography solved this long
                 * ago: on a dense map a name is written ALONG the thing it names. Each ridge runs
                 * the whole length of the run, which is a great deal of empty room, and the
                 * position along it is staggered by lane — so two neighbours can never write at the
                 * same depth, and collision stops being something to detect and becomes something
                 * the geometry rules out. */}
                {visibleThreads.map((thread, index) => {
                  const stagger = ((index % 7) + 0.5) / 7;
                  const step = Math.min(thread.points.length - 2, Math.max(0, Math.round(stagger * (thread.points.length - 1))));
                  const here = thread.points[step], next = thread.points[step + 1];
                  if (!here || !next) return null;
                  const from = project(here.x, here.y, here.z), to = project(next.x, next.y, next.z);
                  const angle = Math.atan2(to.y - from.y, to.x - from.x) * 180 / Math.PI;
                  // Written along the ridge, but never upside down: past a quarter turn the text is
                  // flipped so it always reads left to right.
                  const readable = angle > 90 || angle < -90 ? angle + 180 : angle;
                  const size = Math.max(5.5, Math.min(12, 8.5 * from.scale));
                  const inZone = focusNeighbourhood == null || focusNeighbourhood.has(thread.node.id);
                  return (
                    <text
                      key={`label-${thread.node.id}`}
                      data-node-id={thread.node.id}
                      transform={`translate(${from.x.toFixed(1)},${from.y.toFixed(1)}) rotate(${readable.toFixed(1)})`}
                      y={-7}
                      fontSize={size}
                      fontWeight={focusIds.includes(thread.node.id) ? 800 : 600}
                      fontFamily="ui-sans-serif, system-ui, sans-serif"
                      opacity={inZone ? 0.9 : 0.05}
                      // A halo, so a name stays legible wherever the terrain happens to be bright.
                      stroke="var(--bg-base)"
                      strokeWidth={2.6}
                      paintOrder="stroke"
                      style={{ fill: "rgba(var(--fg-rgb),0.92)", cursor: "pointer" }}
                      onClick={event => openNode(thread.node.id, event)}
                    >
                      {nodeLabel(thread.node.name)}
                    </text>
                  );
                })}
              </g>
            )}
            {/* The onion's own frame. A point cloud with nothing behind it is a scatter, so the
                shells it is arranged on are drawn, the core is marked with what actually sits
                there, and each wedge is labelled — an angle that names a subsystem is only worth
                having if the name is on screen. */}
            {globe && (() => {
              /* A shell is a SPHERE. Every point on it is the same distance from the output
               * whatever direction it lies in, so its rings have to bend: a circle drawn at some
               * height is narrower than the waist, and it is that narrowing that makes the eye read
               * a curved surface instead of a flat plate with dots hovering above it.
               *
               * `latitude` is the angle from the pole, so the ring's own radius is the sine of it
               * and its height the cosine — the sphere's definition, drawn rather than assumed. */
              const shellRing = (shellRadius: number, latitude: number, segments = 64) => {
                const ringRadius = shellRadius * Math.sin(latitude);
                const height = -shellRadius * Math.cos(latitude);
                return Array.from({ length: segments + 1 }, (_, index) => {
                  const angle = (index / segments) * 2 * Math.PI;
                  const point = project(ringRadius * Math.cos(angle), height, ringRadius * Math.sin(angle));
                  return `${index === 0 ? "M" : "L"}${point.x.toFixed(1)},${point.y.toFixed(1)}`;
                }).join(" ");
              };
              const shellMeridian = (shellRadius: number, longitude: number, segments = 48) =>
                Array.from({ length: segments + 1 }, (_, index) => {
                  const latitude = (index / segments) * Math.PI;
                  const point = project(
                    shellRadius * Math.sin(latitude) * Math.cos(longitude),
                    -shellRadius * Math.cos(latitude),
                    shellRadius * Math.sin(latitude) * Math.sin(longitude),
                  );
                  return `${index === 0 ? "M" : "L"}${point.x.toFixed(1)},${point.y.toFixed(1)}`;
                }).join(" ");
              const core = project(0, 0, 0);
              return (
                <g style={{ pointerEvents: "none" }}>
                  {/* One shell per step away from the result — the rings are countable, so
                      "further out" becomes "three formulas from the outcome". */}
                  {/* Drawn to be seen. At a hairline they were background texture and the reader
                      could not tell a ring from a smudge — but the rings ARE the reading: each one
                      is a step further from the result. */}
                  {Array.from({ length: globe.rings }, (_, step) => {
                    const shell = globe.radius * (0.1 + 0.9 * Math.min(1, step / (globe.furthest + 1)));
                    const strength = 0.62 - 0.3 * (step / Math.max(1, globe.rings));
                    // Waist, crown and floor of the tube, plus a few uprights to close it. Held at
                    // a constant width on screen: drawn as ordinary strokes they thin out with
                    // every step of zoom until they are a suggestion, and these are not decoration
                    // — each shell is a step further from the output, so if they cannot be counted
                    // the arrangement cannot be read.
                    /* Only the outermost shell is drawn as a closed surface.
                     *
                     * Wireframing every one of them put five parallels and four meridians on each,
                     * and a dozen shells of that is wire wool — no single circle reads as belonging
                     * to a surface, so the whole thing looks like stacked discs however correct the
                     * geometry underneath is. The outer shell is the boundary of the space, so it
                     * gets parallels close enough together to close over the poles; the inner ones
                     * only need their equator to say "another step in". */
                    const outermost = step === globe.rings - 1;
                    const parallels = outermost
                      ? [0.08, 0.2, 0.32, 0.42, 0.5, 0.58, 0.68, 0.8, 0.92]
                      : [0.5];
                    return (
                      <g key={`shell-${step}`}>
                        {parallels.map(fraction => (
                          <path key={fraction} d={shellRing(shell, fraction * Math.PI)} fill="none"
                                stroke="rgba(var(--scaffold-rgb),1)"
                                strokeWidth={fraction === 0.5 ? 1.8 : 1}
                                vectorEffect="non-scaling-stroke"
                                opacity={outermost
                                  ? (fraction === 0.5 ? 0.5 : 0.3 - Math.abs(fraction - 0.5) * 0.3)
                                  : strength * 0.75} />
                        ))}
                        {/* Eight halves, so four whole circles pole to pole — the vertical answer
                            to the parallels. Drawn at the same weight as they are: a cage is only
                            read as a cage when both directions carry equally, and at a fifth of
                            their strength these were closer to a smudge than to structure. */}
                        {outermost && [0, 0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75].map(eighth => (
                          <path key={`meridian-${eighth}`} d={shellMeridian(shell, eighth * Math.PI)} fill="none"
                                stroke="rgba(var(--scaffold-rgb),1)" strokeWidth={1.4}
                                vectorEffect="non-scaling-stroke" opacity={0.42} />
                        ))}
                      </g>
                    );
                  })}
                  {/* The one direction that means something, stated the way the terrain states its
                      axes: an arrow with an arrowhead and its name, not an implication. */}
                  {(() => {
                    const tip = project(globe.radius * 1.02, 0, 0);
                    const head = project(globe.radius * 0.9, 0, 0);
                    // Reaching to the pole of the outermost shell, which is exactly as high as the
                    // arrangement goes — so the arrow measures the space rather than pointing past
                    // it into nothing.
                    const up = project(0, -globe.radius * 0.86, 0);
                    return (
                      <g>
                        <path d={`M${core.x.toFixed(1)},${core.y.toFixed(1)} L${tip.x.toFixed(1)},${tip.y.toFixed(1)}`}
                              stroke="rgba(var(--c-blue-rgb),0.75)" strokeWidth={2} strokeLinecap="round" fill="none" />
                        <circle cx={tip.x} cy={tip.y} r={3.2} fill="rgba(var(--c-blue-rgb),0.85)" />
                        {/* A letter, not a sentence. What each axis measures needs a proper
                            explanation and gets one in the info panel; a caption stretched across
                            the scene is neither short enough to glance at nor long enough to
                            actually teach. */}
                        <text x={head.x} y={head.y - 12} textAnchor="middle"
                              fontSize={Math.max(9, 12 * head.scale)} fontWeight="800"
                              fontFamily="ui-sans-serif, system-ui, sans-serif"
                              stroke="var(--bg-base)" strokeWidth={2.8} paintOrder="stroke"
                              style={{ fill: "rgba(var(--c-blue-rgb),0.95)", letterSpacing: "0.06em" }}>
                          X
                        </text>
                        {/* Z, the other horizontal. It measures what X measures — the arrangement
                            is radially symmetric — but the compass promises three axes, and a
                            frame that names one it does not draw is worse than no frame. */}
                        {(() => {
                          const depth = project(0, 0, globe.radius * 1.02);
                          const near = project(0, 0, globe.radius * 0.9);
                          return (
                            <>
                              <path d={`M${core.x.toFixed(1)},${core.y.toFixed(1)} L${depth.x.toFixed(1)},${depth.y.toFixed(1)}`}
                                    stroke="rgba(var(--scaffold-rgb),0.75)" strokeWidth={2} strokeLinecap="round" fill="none" />
                              <circle cx={depth.x} cy={depth.y} r={3.2} fill="rgba(var(--scaffold-rgb),0.85)" />
                              <text x={near.x} y={near.y - 12} textAnchor="middle"
                                    fontSize={Math.max(9, 12 * near.scale)} fontWeight="800"
                                    fontFamily="ui-sans-serif, system-ui, sans-serif"
                                    stroke="var(--bg-base)" strokeWidth={2.8} paintOrder="stroke"
                                    style={{ fill: "rgba(var(--scaffold-rgb),0.95)", letterSpacing: "0.06em" }}>
                                Z
                              </text>
                            </>
                          );
                        })()}
                        <path d={`M${core.x.toFixed(1)},${core.y.toFixed(1)} L${up.x.toFixed(1)},${up.y.toFixed(1)}`}
                              stroke="rgba(var(--c-teal-rgb),0.6)" strokeWidth={1.6} strokeLinecap="round"
                              strokeDasharray="5 4" fill="none" />
                        <text x={up.x} y={up.y - 8} textAnchor="middle"
                              fontSize={Math.max(9, 12 * up.scale)} fontWeight="800"
                              fontFamily="ui-sans-serif, system-ui, sans-serif"
                              stroke="var(--bg-base)" strokeWidth={2.8} paintOrder="stroke"
                              style={{ fill: "rgba(var(--c-teal-rgb),0.9)", letterSpacing: "0.06em" }}>
                          Y
                        </text>
                      </g>
                    );
                  })()}
                  {/* Sector dividers, and nothing written on them. Floating text that cannot be
                      clicked, naming a grouping the reader never asked for, is space spent on
                      nothing — the lines already show that the sectors exist, and hovering any
                      mark names the parameter itself, which is what is actually being asked. */}
                  {globe.wedges.map((wedge, index) => {
                    const edge = project(globe.radius * Math.cos(wedge.from), 0, globe.radius * Math.sin(wedge.from));
                    return (
                      <path key={`wedge-${index}`}
                            d={`M${core.x.toFixed(1)},${core.y.toFixed(1)} L${edge.x.toFixed(1)},${edge.y.toFixed(1)}`}
                            stroke="rgba(var(--fg-rgb),1)" strokeWidth={0.6} opacity={0.09} fill="none" />
                    );
                  })}
                  {/* The core says WHICH parameters it stands for, by name.
                      "The result" is an abstraction until the reader can see that it means their
                      own cash_balance and revenue_cumulative — and those names are the answer to
                      the only question this arrangement really has to survive: what counts as the
                      result? Whatever nothing else in the model consumes. */}
                  <circle cx={core.x} cy={core.y} r={13 * core.scale} fill="rgba(var(--accent-rgb),0.10)"
                          stroke="rgba(var(--accent-rgb),0.5)" strokeWidth={1.2} strokeDasharray="3 3" />
                  <circle
                    cx={core.x} cy={core.y} r={Math.max(9, 5.5 * core.scale)}
                    fill="rgba(var(--accent-rgb),0.9)"
                    style={{ cursor: "pointer", pointerEvents: "auto" }}
                    onClick={event => { event.stopPropagation(); setResultsOpen(open => !open); }}
                  >
                    <title>The model's output — click to see all {globe.results.length}</title>
                  </circle>
                  <text x={core.x} y={core.y - 22 * core.scale} textAnchor="middle"
                        fontSize={Math.max(9, 11.5 * core.scale)} fontWeight="800"
                        fontFamily="ui-sans-serif, system-ui, sans-serif"
                        stroke="var(--bg-base)" strokeWidth={3.2} paintOrder="stroke"
                        style={{ fill: "rgba(var(--accent-rgb),0.98)", letterSpacing: "0.08em", textTransform: "uppercase" }}>
                    output
                  </text>
                  {/* Nothing written under the core. The mark is plainly a target, its cursor says
                      it can be pressed and its tooltip says what happens — a caption repeating the
                      same invitation is one more thing to read for no more understanding. */}
                </g>
              );
            })()}
            {/* Interaction layer — how two levers bend TOGETHER. Symmetric, so no arrowheads:
                these arcs are deliberately unlike the causal curves, because they are not wiring. */}
            {showInteractions && interactionPairs?.pairs.map((pair, index) => {
              const first = nodeByName.get(pair.a);
              const second = nodeByName.get(pair.b);
              if (!first || !second || first.x == null || second.x == null) return null;
              const midX = (first.x! + second.x!) / 2, midY = (first.y! + second.y!) / 2;
              const dx = second.x! - first.x!, dy = second.y! - first.y!;
              const distance = Math.hypot(dx, dy) || 1;
              const bow = Math.min(distance * 0.28, 150);
              const controlX = midX - (dy / distance) * bow, controlY = midY + (dx / distance) * bow;
              const weight = pair.strength / maxInteraction;
              const colour = pair.positive ? "rgba(var(--c-pos-rgb),1)" : "rgba(var(--c-neg-rgb),1)";
              const touched = focusIds.length === 0 || focusIds.includes(first.id) || focusIds.includes(second.id);
              return (
                <path
                  key={`interaction-${index}`}
                  d={`M${first.x},${first.y} Q${controlX},${controlY} ${second.x},${second.y}`}
                  fill="none"
                  stroke={colour}
                  strokeWidth={1 + weight * 3.5}
                  strokeDasharray="1 7"
                  strokeLinecap="round"
                  opacity={touched ? 0.2 + weight * 0.55 : 0.05}
                  style={{ pointerEvents: "none", transition: "opacity 0.2s" }}
                >
                  <title>{`${pair.a} × ${pair.b}${pair.detail ? ` — ${pair.detail}` : ""}`}</title>
                </path>
              );
            })}
            {/* nodes */}
            {layoutNodes.map(node => {
              if (node.x == null || node.y == null) return null;
              // In the terrain the name is already written along the ridge, so the head only has to
              // be a place to click. Drawing a full card here as well would stack a hundred boxes
              // along the near edge and bury the very relief they describe — nothing is hidden by
              // this, it is the same parameter labelled once instead of twice. A click still opens
              // its card, exactly as everywhere else.
              // On the globe the reading IS the shape of the cloud, and a hundred and fifteen boxes
              // of ninety-six by fifty-eight bury it completely — the same mistake the terrain made
              // before its cards became heads. A dot sized by reach shows the form; the name is a
              // hover away and the card a click away, so nothing is lost but the obstruction.
              // A head the current magnification cannot resolve is left out, and comes back as soon
              // as the reader pinches into its neighbourhood. Pinned ones always stay: they were
              // asked for by name.
              if (!pinned.has(node.id) && !resolves(node.name)) return null;
              /* On the globe a parameter stays a dot even once its card is open.
               *
               * Opening a card used to also plant a tile in the scene at the parameter's position.
               * On a cloud this dense that tile lands on top of the neighbours the reader opened
               * the card in order to compare against, and it stays there until the card is closed —
               * so the act of asking about a point obscures the answer. The card already carries
               * the name and the value; the scene only has to say WHICH dot it belongs to, and the
               * focus ring and larger radius already do. */
              if (globe || (layoutMode === "time" && !pinned.has(node.id))) {
                // The heads never dim. They are how a parameter gets chosen in the first place, and
                // fading the way in would make the empty view a dead end.
                const inZone = true;
                /* Whether this dot has to stay findable — and it is NOT "is it focused".
                 *
                 * Focus and the detail card are separate states that are usually set together but
                 * cleared apart: clicking the background empties the focus set while deliberately
                 * LEAVING the cards open. Tying the marker to focus therefore made it vanish while
                 * the card it belongs to was still on screen, which leaves the reader holding a
                 * card with no way back to the point it describes. The ring belongs to the card,
                 * so it lasts exactly as long as the card does. */
                const carded = pinned.has(node.id);
                const chosen = focusIds.includes(node.id);
                const marked = carded || chosen;
                /* Focused nodes each get their own ring colour, so several neighbourhoods stay
                 * apart from one another. A card opened without focus has no such slot, so it
                 * takes the accent — still unmistakably "this one", just not claiming to be part
                 * of the focus palette. */
                const ring = marked ? (focusRingColor(node.id) ?? "rgba(var(--accent-rgb),0.95)") : null;
                return (
                  <g key={node.id}>
                    {/* A marked dot has to be findable again in a cloud this dense, but the tile
                        that used to do that job is gone precisely because it covered its
                        neighbours — so its replacement stays a mark rather than becoming one. One
                        soft ring, held well clear of the dot, is enough to pick it out of a crowd
                        without hiding anything behind it. */}
                    {marked && (
                      // One element, two behaviours: it pings outward once a second where motion is
                      // welcome, and where it is not the animation is dropped and the same circle
                      // stays put at r=11 — still a ring, still finds the dot, just silent.
                      <circle cx={node.x} cy={node.y} r={11} fill="none"
                              stroke={ring ?? "none"} strokeWidth={1.4} opacity={0.45}
                              style={{ pointerEvents: "none", animation: "mmgPing 1s ease-out infinite" }} />
                    )}
                    <circle
                      data-node-id={node.id}
                      cx={node.x} cy={node.y}
                      // On the globe the dot also carries the weight: a parameter that moves the
                      // outcome is a larger mark, so the strong ones read before anything is hovered.
                      r={marked ? 6
                        : globe ? 2.4 + 4.6 * (outputReach?.share.get(node.name) ?? 0)
                        : 3.2}
                      fill={trendStyle(trendOf(node.name)).border}
                      stroke={ring ?? "none"}
                      strokeWidth={1.8}
                      opacity={inZone ? 0.9 : 0.07}
                      style={{ cursor: "pointer" }}
                      onClick={event => openNode(node.id, event)}
                    >
                      <title>
                        {globe && outputReach
                          ? `${node.name} — reach: stronger than ${Math.round((outputReach.share.get(node.name) ?? 0) * 100)}% of parameters · click for its card`
                          : `${node.name} — click for its card`}
                      </title>
                    </circle>
                  </g>
                );
              }
              const s = trendStyle(trendOf(node.name));
              const isActive = pinned.has(node.id);
              const ringColor = focusRingColor(node.id);
              const isFocus = ringColor != null;
              const inZone = focusNeighbourhood == null || focusNeighbourhood.has(node.id);
              const label = nodeLabel(node.name);
              const nw = nodeWidth(node.name);
              const delta = deltaVsBaseline(node.name);
              const deltaColor = delta != null && delta > 0 ? "rgba(var(--c-pos-rgb),0.95)" : "rgba(var(--c-neg-rgb),0.95)";
              // Drivers (high total outgoing influence) get a thicker border — structure importance
              // visible without reading formulas.
              const driverWeight = (outInfluence.get(node.id) ?? 0) / maxOutInfluence;
              const baseStroke = 1.6 + driverWeight * 2.2;
              return (
                <g
                  key={node.id}
                  data-node-id={node.id}
                  transform={`translate(${node.x - nw / 2},${node.y - NODE_H / 2})`}
                  style={{ cursor: "pointer", opacity: inZone ? 1 : 0.14, transition: "opacity 0.2s" }}
                  onClick={e => {
                    e.stopPropagation();
                    // A click ADDS this node's zone to the focus set (re-click removes it) — so two
                    // or more neighbourhoods can be compared. It also toggles the detail card.
                    setFocusIds(prev => (prev.includes(node.id) ? prev.filter(id => id !== node.id) : [...prev, node.id]));
                    const rect = canvasRef.current!.getBoundingClientRect();
                    const x = e.clientX - rect.left + 14;
                    const y = e.clientY - rect.top + 14;
                    setPinned(prev => {
                      const next = new Map(prev);
                      if (prev.has(node.id)) next.delete(node.id);
                      else next.set(node.id, { x, y });
                      return next;
                    });
                  }}
                >
                  {/* Focus halo — each focused zone keeps its own colour, so compared zones stay apart. */}
                  {isFocus && (
                    <rect
                      x={-3} y={-3} width={nw + 6} height={NODE_H + 6} rx={9}
                      style={{ fill: "none", stroke: ringColor!, strokeWidth: 2, opacity: 0.9 }}
                    />
                  )}
                  <rect
                    width={nw} height={NODE_H} rx={6}
                    style={{
                      fill: s.bg,
                      stroke: s.border,
                      strokeWidth: isActive || isFocus ? Math.max(2.5, baseStroke) : baseStroke,
                      filter: layoutMode === "structure" ? "url(#mmg-lift)" : undefined,
                    }}
                  />
                  {/* Row 1: name (left) · Δ vs baseline (right, when a what-if is active) */}
                  <text
                    x={7} y={13}
                    fontSize="9"
                    fontWeight="700"
                    fontFamily="ui-sans-serif, system-ui, sans-serif"
                    style={{ fill: "rgba(var(--fg-rgb),0.78)" }}
                  >
                    {label}
                  </text>
                  {delta != null && Math.abs(delta) >= 0.0005 && (
                    <text x={nw - 5} y={13} textAnchor="end" fontSize="7.5" fontWeight="700" fontFamily="ui-monospace, monospace" style={{ fill: deltaColor }}>
                      {delta > 0 ? "▲" : "▼"}{Math.abs(delta * 100) >= 1000 ? compactNumber(Math.abs(delta * 100)) : Math.abs(delta * 100).toFixed(1)}%
                    </text>
                  )}
                  {/* Row 2: the live value — the number an analyst reads at a glance. */}
                  {(() => {
                    const v = valueOf(node.name);
                    return v != null ? (
                      <text x={7} y={29} fontSize="12" fontWeight="800" fontFamily="ui-monospace, monospace" style={{ fill: s.text }}>
                        {compactNumber(v)}
                      </text>
                    ) : null;
                  })()}
                  {/* Row 3: behaviour embedded in structure — the trajectory sparkline. When a what-if
                      is active, the pre-change run stays as a dashed ghost behind the live line. */}
                  {(() => {
                    const raw = h[node.name];
                    if (!raw || raw.length < 2) return null;
                    // Downsample long runs so node sparklines stay cheap even on 3000-step series.
                    const MAX_POINTS = 40;
                    const downsample = (arr: number[]) => {
                      const stride = Math.max(1, Math.ceil(arr.length / MAX_POINTS));
                      return arr.filter((_, i) => i % stride === 0 || i === arr.length - 1);
                    };
                    const series = downsample(raw);
                    const ghost = hb?.[node.name] && hb[node.name].length > 1 ? downsample(hb[node.name]) : null;
                    // One shared scale so the ghost and the live line are directly comparable.
                    const all = ghost ? [...series, ...ghost] : series;
                    const lo = Math.min(...all), hi = Math.max(...all);
                    const span = hi - lo || 1;
                    const x0 = 7, w = nw - 14, y0 = NODE_H - 6, ht = 16;
                    const toPoints = (arr: number[]) => arr
                      .map((v, i) => `${(x0 + (i / (arr.length - 1)) * w).toFixed(1)},${(y0 - ((v - lo) / span) * ht).toFixed(1)}`)
                      .join(" ");
                    return (
                      <>
                        {ghost && <polyline points={toPoints(ghost)} fill="none" stroke="rgba(var(--fg-rgb),0.4)" strokeWidth={1.1} strokeDasharray="2 2" />}
                        <polyline points={toPoints(series)} fill="none" stroke={ghost ? "rgb(var(--c-amber-rgb))" : s.border} strokeWidth={1.6} />
                      </>
                    );
                  })()}
                </g>
              );
            })}
          </g>
        </svg>

        {/* info modal */}
        {showInfo && (
          <div
            className="absolute inset-0 z-40 flex items-center justify-center"
            style={{ background: "rgba(0,0,0,0.45)", backdropFilter: "blur(2px)" }}
            onClick={() => setShowInfo(false)}
          >
            <div
              className="rounded-2xl shadow-2xl"
              style={{
                background: "var(--bg-overlay)",
                border: "1px solid rgba(var(--fg-rgb),0.1)",
                width: 400,
                maxHeight: "85%",
                overflow: "auto",
                padding: "20px 24px 24px",
              }}
              onClick={e => e.stopPropagation()}
            >
              <div className="flex items-center justify-between mb-4">
                <span className="text-[11px] font-bold uppercase tracking-widest" style={{ color: "rgba(var(--fg-rgb),0.5)" }}>How to read this graph</span>
                <button
                  onClick={() => setShowInfo(false)}
                  className="w-6 h-6 flex items-center justify-center rounded-full text-[13px] font-bold transition-colors hover:bg-white/10"
                  style={{ color: "rgba(var(--fg-rgb),0.4)" }}
                >×</button>
              </div>

              {/* How influence is measured */}
              <div className="rounded-xl p-3 mb-4" style={{ background: "rgba(var(--accent-rgb),0.04)", border: "1px solid rgba(var(--accent-rgb),0.12)" }}>
                <p className="text-[9px] font-bold uppercase tracking-widest mb-2" style={{ color: "var(--accent)" }}>How influence is measured</p>
                <p className="text-[11px] leading-relaxed mb-2" style={{ color: "rgba(var(--fg-rgb),0.55)" }}>
                  The simulation engine is fully <strong style={{ color: "var(--fg)" }}>differentiable</strong>. Every formula is evaluated as a node in a computational graph that tracks partial derivatives automatically, the same principle used in deep learning frameworks.
                </p>
                <p className="text-[11px] leading-relaxed" style={{ color: "rgba(var(--fg-rgb),0.55)" }}>
                  The engine performs a <strong style={{ color: "var(--fg)" }}>backward pass</strong> (reverse-mode autodiff) from each target variable back through the full formula graph. The result is the exact <strong style={{ color: "var(--fg)" }}>gradient</strong> — ∂(target)/∂(variable) — the rate at which a small change in any upstream variable propagates to the output. This is an analytic derivative, not a statistical estimate.
                </p>
              </div>

              {/* What the three axes are, for the 3D arrangement. The compass only labels them
                  X, Y and Z — a name that claims nothing — and their meaning is spelled out here,
                  where there is room to say it properly instead of guessing from two words. */}
              <div className="rounded-xl p-3 mb-4" style={{ background: "rgba(var(--fg-rgb),0.03)", border: "1px solid rgba(var(--fg-rgb),0.08)" }}>
                <p className="text-[9px] font-bold uppercase tracking-widest mb-2" style={{ color: "rgba(var(--fg-rgb),0.5)" }}>The three axes (Time view)</p>
                <p className="text-[11px] leading-relaxed mb-2.5" style={{ color: "rgba(var(--fg-rgb),0.55)" }}>
                  A simulation is one structure applied over and over: the graph never changes, only the values running through it. So the model is laid out flat and the run is extruded through the third axis.
                </p>
                {([
                  ["Z", "time", "var(--accent-rgb)", "One step of the simulation per tick. The run begins from the model's current values, so step 0 is now, at the front, and the projection recedes away from you. These are forecasts rather than records — which is why they count forward, and why they fade with distance."],
                  ["Y", "causal order", "var(--c-blue-rgb)", "Every parameter in one sequence, ordered by how many formulas it takes to reach it — inputs at one end, outputs at the other. Neighbouring lanes are causally adjacent, so a ridge leaning across lanes is a change travelling down the chain, and its slope is the delay."],
                  ["X", "value", "var(--fg-rgb)", "How much. Because a model mixes rates, counts and balances, how a value is placed on a shared axis is a choice, not a fact — the selector above the canvas offers own range, percent change, absolute and log, and each answers a different question."],
                ] as const).map(([axis, name, colour, explanation]) => (
                  <div key={axis} className="flex gap-2 mb-2 last:mb-0">
                    <span className="flex-shrink-0 w-[18px] h-[18px] rounded-md flex items-center justify-center text-[9px] font-bold"
                          style={{ background: `rgba(${colour},0.16)`, color: `rgba(${colour},0.95)` }}>{axis}</span>
                    <p className="text-[10.5px] leading-relaxed" style={{ color: "rgba(var(--fg-rgb),0.55)" }}>
                      <strong style={{ color: "var(--fg)" }}>{name}</strong> — {explanation}
                    </p>
                  </div>
                ))}
              </div>

              {/* The globe's coordinates, spelled out. Three invented words on a compass explain
                  nothing on their own — the same lesson the terrain's axes taught. */}
              <div className="rounded-xl p-3 mb-4" style={{ background: "rgba(var(--fg-rgb),0.03)", border: "1px solid rgba(var(--fg-rgb),0.08)" }}>
                <p className="text-[9px] font-bold uppercase tracking-widest mb-2" style={{ color: "rgba(var(--fg-rgb),0.5)" }}>How the Structure view is arranged</p>
                <p className="text-[11px] leading-relaxed mb-2.5" style={{ color: "rgba(var(--fg-rgb),0.55)" }}>
                  What the model produces sits at the core, and everything else is placed by how far it is from producing it. Position says where a parameter stands in the model; size says how much it matters.
                </p>
                {([
                  ["the centre", "the output", "var(--accent-rgb)", "The quantities the model exists to produce — the ones nothing else uses, where every calculation ends. Everything else is arranged around them."],
                  ["X", "distance to the centre", "var(--c-blue-rgb)", "How directly a parameter affects the output. Something sitting just outside the centre goes straight into it; something out at the edge only reaches it through a chain of other parameters, so changing it takes longer to show and is easier to absorb along the way."],
                  ["Y", "height", "var(--c-teal-rgb)", "How much the parameter itself moves across the run. Together with X this is the reading worth turning the view for: something high up and far out swings a great deal without reaching the output, while something low and close barely moves yet carries it."],
                  ["Z", "the other horizontal", "var(--scaffold-rgb)", "Measures the same thing X does. The arrangement is symmetric about its vertical axis, so any horizontal direction is distance to the output — Z is drawn so the frame shows which way the view has been turned, not because it means something different."],
                  ["how big", "size of the mark", "var(--fg-rgb)", "How much moving that parameter moves the results — the percent they shift for each percent it shifts. Marks are sized by their place in that ordering rather than in proportion, because on a model that compounds the raw figures differ by hundreds of orders of magnitude and a proportional size would leave all but two of them invisible."],
                ] as const).map(([name, where, colour, explanation]) => (
                  <div key={name} className="mb-2 last:mb-0">
                    <p className="text-[10.5px] leading-relaxed" style={{ color: "rgba(var(--fg-rgb),0.55)" }}>
                      <span className="font-bold" style={{ color: `rgba(${colour},0.95)` }}>{name}</span>
                      <span style={{ color: "rgba(var(--fg-rgb),0.4)" }}> · {where} — </span>
                      {explanation}
                    </p>
                  </div>
                ))}
              </div>

              {/* Visual legend */}
              <div className="flex flex-col gap-3.5">
                {([
                  ["Node colour", "Amber = names itself in its formula, so it builds on its own past (e.g. AUM, headcount). Blue = worked out from other parameters (e.g. interest rate, churn rate)."],
                  ["Arrow direction", "A → B means A appears directly in B's formula. Follow the arrows to trace how a variable propagates through the model."],
                  ["Arrow colour", "Green = positive gradient: increasing A increases B. Red = negative: increasing A decreases B. The sign comes from ∂B/∂A — the analytic derivative from the backward pass. Use this to distinguish drivers from drags."],
                  ["Arrow thickness", "Proportional to |Pearson r| — how tightly the two variables co-vary over the full simulation horizon. Thick = strong linear co-movement. Thin = weak or indirect. High r with low gradient means co-movement through a shared upstream cause, not a direct link."],
                  ["% in detail labels", "Share of the target's total incoming influence from this specific source — normalised across all inputs. 100% means sole driver. Use this to rank which parameters matter most for a given target."],
                  ["0% influence", "Structurally connected (A is in B's formula) but the gradient was zero during this run — common when a threshold, conditional, or gate was never triggered at this operating point."],
                  ["Interact", "Click any node to pin a detail card showing all connections with their gradient share and Pearson r. Drag to reposition, resize from any edge. Ctrl+scroll or pinch to zoom. ⊙ resets the view."],
                ] as [string, string][]).map(([label, desc]) => (
                  <div key={label} className="flex flex-col gap-0.5">
                    <span className="text-[10px] font-bold" style={{ color: "rgba(var(--fg-rgb),0.7)" }}>{label}</span>
                    <span className="text-[11px] leading-relaxed" style={{ color: "rgba(var(--fg-rgb),0.42)" }}>{desc}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* zoom buttons */}
        <div className="absolute bottom-2 right-2 flex flex-col gap-1">
          {(["+", "−", "⊙"] as const).map(label => (
            <button
              key={label}
              data-zoom={label}
              onClick={() => {
                const svgEl = svgRef.current;
                const gEl = gRef.current;
                if (!svgEl || !zb.current) return;
                const svg = select<SVGSVGElement, unknown>(svgEl);
                if (label === "+") svg.call(zb.current.scaleBy, 1.35);
                else if (label === "−") svg.call(zb.current.scaleBy, 1 / 1.35);
                else if (label === "⊙" && gEl) {
                  const bbox = gEl.getBBox();
                  const w = svgEl.clientWidth || svgEl.getBoundingClientRect().width;
                  const hh = svgEl.clientHeight || svgEl.getBoundingClientRect().height;
                  // Every one of these has to be non-zero: the height was not being checked, and a
                  // zero there makes the fitted scale negative, which flips the whole scene rather
                  // than centring it.
                  if (bbox.width === 0 || bbox.height === 0 || w === 0 || hh === 0) return;
                  const pad = 60;
                  const s = Math.min((w - pad) / bbox.width, (hh - pad) / bbox.height, 1) * 0.9;
                  const tx = (w - bbox.width * s) / 2 - bbox.x * s;
                  const ty = (hh - bbox.height * s) / 2 - bbox.y * s;
                  svg.call(zb.current.transform, zoomIdentity.translate(tx, ty).scale(s));
                }
              }}
              type="button"
              title={label === "+" ? "Zoom in" : label === "−" ? "Zoom out" : "Fit the whole model in view"}
              className="w-6 h-6 rounded flex items-center justify-center text-[11px] font-bold transition-all select-none hover:brightness-125"
              style={{ background: "rgba(var(--fg-rgb),0.08)", color: "rgba(var(--fg-rgb),0.55)", border: "1px solid rgba(var(--fg-rgb),0.12)" }}
            >
              {label}
            </button>
          ))}
        </div>

        {/* pinned labels */}
        {[...pinned.entries()].map(([nodeId, pos]) => {
          const node = nodeById.get(nodeId);
          if (!node) return null;
          const s = trendStyle(trendOf(node.name));
          const relations = [
            ...glinks.filter(l => (l.source as string) === nodeId).map(l => {
              const other = nodeById.get(l.target as string);
              return { other, dir: l.direction, correlation: l.correlation, influence: l.influence, isOutgoing: true };
            }),
            ...glinks.filter(l => (l.target as string) === nodeId).map(l => {
              const other = nodeById.get(l.source as string);
              return { other, dir: l.direction, correlation: l.correlation, influence: l.influence, isOutgoing: false };
            }),
          ].filter(r => r.other != null);
          const value = valueOf(node.name);
          const delta = deltaVsBaseline(node.name);
          return (
            <div
              key={nodeId}
              data-label-for={nodeId}
              className="absolute z-30 rounded-xl shadow-xl flex flex-col"
              style={{
                left: pos.x,
                top: pos.y,
                width: pos.w ?? 218,
                height: pos.h,
                maxHeight: pos.h ?? 260,
                minWidth: 180,
                minHeight: 72,
                overflow: "hidden",
                background: "var(--bg-overlay)",
                border: `1.5px solid ${s.border}`,
                boxShadow: "0 10px 36px rgba(0,0,0,0.35)",
              }}
              // Edges = resize handles ONLY. The body never captures the pointer, so its scroll works.
              onMouseMove={e => {
                const r = e.currentTarget.getBoundingClientRect();
                const E = 7;
                const l = e.clientX < r.left + E, r2 = e.clientX > r.right - E;
                const t = e.clientY < r.top + E,  b  = e.clientY > r.bottom - E;
                if ((l && t) || (r2 && b)) e.currentTarget.style.cursor = l && t ? "nw-resize" : "se-resize";
                else if ((r2 && t) || (l && b)) e.currentTarget.style.cursor = r2 && t ? "ne-resize" : "sw-resize";
                else if (l || r2) e.currentTarget.style.cursor = "ew-resize";
                else if (t || b) e.currentTarget.style.cursor = "ns-resize";
                else e.currentTarget.style.cursor = "";
              }}
              onMouseLeave={e => { e.currentTarget.style.cursor = ""; }}
              onPointerDown={e => {
                if ((e.target as HTMLElement).closest("button")) return;
                const el = e.currentTarget;
                const r = el.getBoundingClientRect();
                const E = 7;
                const nearL = e.clientX < r.left + E, nearR = e.clientX > r.right - E;
                const nearT = e.clientY < r.top + E,  nearB = e.clientY > r.bottom - E;
                if (!(nearL || nearR || nearT || nearB)) return; // body/header handle their own gestures
                e.preventDefault();
                e.stopPropagation();
                el.setPointerCapture(e.pointerId);
                const startX = e.clientX, startY = e.clientY;
                const startW = r.width, startH = r.height;
                const startPX = pos.x, startPY = pos.y;
                const onMove = (me: PointerEvent) => {
                  const dx = me.clientX - startX, dy = me.clientY - startY;
                  setPinned(prev => {
                    const n = new Map(prev); const c = prev.get(nodeId)!;
                    let x = c.x, y = c.y, w = startW, h = startH;
                    if (nearR) w = Math.max(180, startW + dx);
                    if (nearL) { w = Math.max(180, startW - dx); x = startPX + startW - w; }
                    if (nearB) h = Math.max(72, startH + dy);
                    if (nearT) { h = Math.max(72, startH - dy); y = startPY + startH - h; }
                    n.set(nodeId, { x, y, w, h });
                    return n;
                  });
                };
                const onUp = () => {
                  el.removeEventListener("pointermove", onMove as EventListener);
                  el.removeEventListener("pointerup", onUp);
                };
                el.addEventListener("pointermove", onMove as EventListener);
                el.addEventListener("pointerup", onUp);
              }}
            >
              {/* Header = the drag handle. Name · live value · Δ vs scenario baseline · close. */}
              <div
                className="flex items-center gap-1.5 px-2.5 py-1.5 flex-shrink-0 select-none"
                // A card's drag handle needs the same protections as the canvas: without them a
                // finger dragging it selects the title text and raises the copy callout instead of
                // moving the card.
                style={{
                  borderBottom: "1px solid rgba(var(--fg-rgb),0.07)", cursor: "grab",
                  touchAction: "none", userSelect: "none", WebkitUserSelect: "none",
                  WebkitTouchCallout: "none",
                }}
                onPointerDown={e => {
                  if ((e.target as HTMLElement).closest("button")) return;
                  // A second finger is a pinch meant for the canvas, not a second drag of the same
                  // card. Without this, two pointers fight over one position.
                  if (!e.isPrimary) return;
                  e.preventDefault();
                  e.stopPropagation();
                  const el = e.currentTarget;
                  el.setPointerCapture(e.pointerId);
                  el.style.cursor = "grabbing";
                  const startX = e.clientX, startY = e.clientY;
                  const startPX = pos.x, startPY = pos.y;
                  const bounds = canvasRef.current?.getBoundingClientRect();
                  const onMove = (me: PointerEvent) => {
                    setPinned(prev => {
                      const next = new Map(prev);
                      const current = prev.get(nodeId);
                      if (!current) return prev;
                      let x = startPX + me.clientX - startX;
                      let y = startPY + me.clientY - startY;
                      // Kept reachable. Dragged past the edge a card cannot be brought back —
                      // there is nothing left on screen to take hold of — so a strip of it always
                      // stays inside, which on a phone is the difference between moving a card out
                      // of the way and losing it.
                      if (bounds) {
                        x = Math.min(Math.max(x, -bounds.width * 0.6), bounds.width - 48);
                        y = Math.min(Math.max(y, 0), bounds.height - 26);
                      }
                      next.set(nodeId, { ...current, x, y });
                      return next;
                    });
                  };
                  const onEnd = () => {
                    el.style.cursor = "grab";
                    // `pointercancel` matters as much as `pointerup` here: a system gesture or an
                    // incoming call ends the pointer without ever releasing it, and a drag that is
                    // never torn down leaves the card following every later touch.
                    el.removeEventListener("pointermove", onMove as EventListener);
                    el.removeEventListener("pointerup", onEnd);
                    el.removeEventListener("pointercancel", onEnd);
                    if (el.hasPointerCapture?.(e.pointerId)) el.releasePointerCapture(e.pointerId);
                  };
                  el.addEventListener("pointermove", onMove as EventListener);
                  el.addEventListener("pointerup", onEnd);
                  el.addEventListener("pointercancel", onEnd);
                }}
              >
                <span className="text-[10.5px] font-bold leading-tight truncate" style={{ color: "rgba(var(--fg-rgb),0.92)" }}>{node.name}</span>
                {value != null && (
                  <span className="text-[10px] font-mono font-bold flex-shrink-0" style={{ color: s.text }}>{compactNumber(value)}</span>
                )}
                {delta != null && Math.abs(delta) >= 0.0005 && (
                  <span
                    className="text-[8px] font-mono font-bold px-1 py-px rounded flex-shrink-0"
                    style={delta > 0
                      ? { background: "rgba(var(--c-pos-rgb),0.14)", color: "rgb(var(--c-pos-rgb))" }
                      : { background: "rgba(var(--c-neg-rgb),0.14)", color: "rgb(var(--c-neg-rgb))" }}
                    title="Change vs the pre-what-if baseline"
                  >
                    {delta > 0 ? "▲" : "▼"}{Math.abs(delta * 100) >= 1000 ? compactNumber(Math.abs(delta * 100)) : Math.abs(delta * 100).toFixed(1)}%
                  </span>
                )}
                <button
                  className="ml-auto flex-shrink-0 w-[18px] h-[18px] flex items-center justify-center rounded text-[12px] font-bold transition-colors hover:bg-white/10"
                  style={{ color: "rgba(var(--fg-rgb),0.4)" }}
                  onClick={e => {
                    e.stopPropagation();
                    setPinned(prev => { const next = new Map(prev); next.delete(nodeId); return next; });
                  }}
                >×</button>
              </div>
              {/* Body — scrolls freely; compact rows built for side-by-side comparison. */}
              <div className="flex-1 min-h-0 overflow-y-auto custom-scrollbar">
                {relations.length > 0 ? (
                  <div className="flex flex-col px-1.5 py-1.5 gap-0.5">
                    {relations.map((r, i) => (
                      <RelationRow
                        key={i}
                        ownName={node.name}
                        otherName={r.other!.name}
                        isOutgoing={r.isOutgoing}
                        influence={r.influence}
                        correlation={r.correlation}
                        ownSeries={h[node.name]}
                        otherSeries={h[r.other!.name]}
                      />
                    ))}
                  </div>
                ) : (
                  <div className="px-2.5 pb-2 pt-1 text-[9px]" style={{ color: "rgba(var(--fg-rgb),0.35)" }}>No connections</div>
                )}
                {/* Interactions — second order, from the backend Hessian: how THIS lever's effect
                    changes when another moves (∂²output/∂θ∂φ), plus its own curvature. */}
                {(() => {
                  type SecondOrderView = { curvature?: Record<string, number>; mixed_partials?: { a: string; b: string; value: number }[] };
                  const hessian = graph?.hessian as (SecondOrderView & {
                    status?: string;
                    by_output?: Record<string, SecondOrderView>;
                  }) | undefined;
                  if (hessian?.status !== "computed") return null;
                  // Interaction is a property OF a quantity, so the honest slice to read is the one
                  // taken with respect to THIS node — the click already declared which output the
                  // reader cares about. Only when this node is not itself an output (it is a raw
                  // lever) does the view fall back to the whole-system contraction.
                  const ownSlice = hessian.by_output?.[node.name];
                  const view: SecondOrderView = ownSlice ?? hessian;
                  const withRespectTo = ownSlice ? node.name : "the whole system";
                  const ownCurvature = view.curvature?.[node.name];
                  const interactions = (view.mixed_partials ?? [])
                    .filter(partial => (ownSlice ? true : partial.a === node.name || partial.b === node.name))
                    .slice(0, 4);
                  if (ownCurvature == null && interactions.length === 0) return null;
                  return (
                    <div className="px-2 pb-2 pt-1" style={{ borderTop: "1px solid rgba(var(--fg-rgb),0.06)" }}>
                      {/* Two lines instead of one truncated one. The heading and the parameter it
                          is taken against are different things, and uppercase with wide tracking —
                          right for a heading — is the most expensive way possible to set a long
                          identifier, which is why three words never fitted. */}
                      <div className="mb-1.5">
                        <div className="text-[8px] font-bold uppercase tracking-[0.1em]" style={{ color: "rgba(var(--fg-rgb),0.35)" }}>
                          Interactions · ∂²
                        </div>
                        <div className="text-[9px] leading-snug" style={{ color: "rgba(var(--fg-rgb),0.45)", overflowWrap: "anywhere" }}>
                          with respect to <span className="font-semibold" style={{ color: "rgba(var(--fg-rgb),0.7)" }}>{withRespectTo}</span>
                        </div>
                      </div>
                      {ownCurvature != null && (
                        <div className="flex items-center gap-1.5 px-1 py-0.5">
                          <span className="text-[9.5px]" style={{ color: "rgba(var(--fg-rgb),0.6)" }}>curvature</span>
                          <span className="ml-auto text-[9.5px] font-mono font-bold" style={{ color: "rgba(var(--fg-rgb),0.75)" }}>{compactNumber(ownCurvature)}</span>
                          <span className="text-[8px]" style={{ color: "rgba(var(--fg-rgb),0.4)" }}>{ownCurvature > 0 ? "accelerating" : "saturating"}</span>
                        </div>
                      )}
                      {interactions.map((partial, index) => {
                        // A pair read against this node names both levers; the whole-system view
                        // names only the partner, since this node is one half of the pair.
                        const pair = partial as { a: string; b: string; value: number; signed_value?: number; through?: string };
                        const label = ownSlice ? `${pair.a} × ${pair.b}` : (pair.a === node.name ? pair.b : pair.a);
                        // The contracted view reports a Frobenius NORM — always positive, so its
                        // sign says nothing. The signed term at the output it acts through is what
                        // tells synergy from antagonism.
                        const signed = pair.signed_value ?? pair.value;
                        const synergy = signed > 0;
                        // The name gets the full width and wraps at whatever point it must:
                        // parameter names are long by nature, and cutting one mid-word hides the
                        // very thing being identified. The reading sits underneath it, which also
                        // lets the number and its meaning stay side by side.
                        return (
                          <div key={index} className="px-1 py-1" style={{ borderTop: index === 0 ? "none" : "1px solid rgba(var(--fg-rgb),0.04)" }}
                               title={pair.through ? `strongest through ${pair.through}` : undefined}>
                            <div className="text-[9.5px] font-semibold leading-snug" style={{ color: "rgba(var(--fg-rgb),0.78)", overflowWrap: "anywhere" }}>
                              {label}
                            </div>
                            <div className="flex items-baseline gap-1.5">
                              <span className="text-[9.5px] font-mono font-bold" style={{ color: synergy ? "rgb(var(--c-pos-rgb))" : "rgb(var(--c-neg-rgb))" }}>
                                {compactNumber(signed)}
                              </span>
                              <span className="text-[8px]" style={{ color: synergy ? "rgba(var(--c-pos-rgb),0.7)" : "rgba(var(--c-neg-rgb),0.7)" }}>
                                {synergy ? "synergy" : "antagonism"}
                              </span>
                              {pair.through && (
                                <span className="text-[8px] ml-auto truncate" style={{ color: "rgba(var(--fg-rgb),0.3)", maxWidth: "45%" }}>
                                  via {pair.through}
                                </span>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  );
                })()}
              </div>
            </div>
          );
        })}
      </div>

      {/* legend */}
      <div className="flex items-center flex-wrap gap-3 px-1">
        <Dot color="rgba(var(--c-pos-rgb),0.8)" label="rising" square />
        <Dot color="rgba(var(--c-neg-rgb),0.8)" label="declining" square />
        <ArrowDot color="rgba(52,211,153,0.75)" label="positive influence" />
        <ArrowDot color="rgba(248,113,113,0.75)" label="negative influence" />
        <span className="text-[8px] font-medium" style={{ color: "rgba(var(--fg-rgb),0.35)" }}>thicker border = stronger driver</span>
        {layoutMode === "time" && (
          <span className="flex items-center gap-1 text-[8px] font-medium" style={{ color: "rgba(var(--fg-rgb),0.35)" }}>
            <svg width="20" height="9" aria-hidden="true">
              <path d="M1,7 L19,3" fill="none" stroke="rgba(var(--c-pos-rgb),0.85)" strokeWidth="1.3" />
              <path d="M1,4 L19,4" fill="none" stroke="rgba(160,160,180,0.6)" strokeWidth="0.8" strokeDasharray="2 3" />
            </svg>
            {timeLayout?.snapshot
              ? `the model as it stands — every parameter at its current value, ordered causally${valueScale === "absolute" ? "" : " on a log axis, because these quantities differ by orders of magnitude"} · pick a run above to see it move`
              : visibleThreads.length === 0
                ? "click any head along the front edge to raise that parameter's rail — rising = growth, rippling = oscillation"
                : `${visibleThreads.length} of ${threads.length} rails raised · named along their own length, ordered causally`}
            {timeLayout && timeLayout.stepCount > 1
              ? ` · ${timeLayout.stepCount} dotted slices, one per step — each is a single moment read across every parameter, not a trajectory`
              : ""}
            {timeLayout?.constantCount ? ` · ${timeLayout.constantCount} constants omitted (a flat rail shows nothing)` : ""}
            {/* Said, never assumed. On a small screen not every mark can be drawn at once, so the
                reader is told how many are currently resolved and how to reach the rest. */}
            {compact && detail.hidden > 0
              ? ` · ${detail.shown} of ${detail.shown + detail.hidden} resolved at this zoom — pinch in for the rest`
              : ""}
          </span>
        )}
        {globe && (
          <span className="flex items-center gap-1 text-[8px] font-medium" style={{ color: "rgba(var(--fg-rgb),0.35)" }}>
            <svg width="12" height="12" aria-hidden="true">
              <circle cx="6" cy="6" r="4.5" fill="none" stroke="rgba(var(--accent-rgb),0.7)" strokeWidth="1" />
              <ellipse cx="6" cy="6" rx="4.5" ry="1.8" fill="none" stroke="rgba(var(--accent-rgb),0.45)" strokeWidth="0.8" />
            </svg>
            {/* Said the way anyone would say it. "One formula away" is how the distance is
                computed, not what it means to the reader — what it means is how directly a
                parameter reaches the result, and that needs no vocabulary at all. */}
            the output is at the centre — the {globe.results.length} quantities nothing else in the model uses · X: the closer in, the more directly a parameter affects it · Y: the higher up, the more that parameter moves over the run
            {globe.shaped ? " · the bigger it is, the more it moves the output" : ""}
            {" · drag to orbit"}
          </span>
        )}
        {showInteractions && interactionPairs && (
          <span className="flex items-center gap-1 text-[8px] font-medium" style={{ color: "rgba(var(--fg-rgb),0.35)" }}>
            <svg width="18" height="8" aria-hidden="true">
              <path d="M1,6 Q9,0 17,6" fill="none" stroke="rgba(var(--c-pos-rgb),0.9)" strokeWidth="1.6" strokeDasharray="1 3" />
            </svg>
            dotted arc = levers bending together ({interactionPairs.basis}); green synergy, red antagonism
          </span>
        )}
        <span className="text-[8px]" style={{ color: "rgba(var(--fg-rgb),0.25)" }}>
          drag to pan · +/− to zoom
        </span>
        <button
          onClick={() => setShowInfo(v => !v)}
          className="flex items-center justify-center w-5 h-5 rounded-full transition-all"
          style={{
            background: showInfo ? "rgba(var(--c-blue-rgb),0.15)" : "rgba(var(--fg-rgb),0.06)",
            border: `1px solid ${showInfo ? "rgba(var(--c-blue-rgb),0.4)" : "rgba(var(--fg-rgb),0.12)"}`,
            color: showInfo ? "rgba(var(--c-blue-rgb),0.9)" : "rgba(var(--fg-rgb),0.4)",
          }}
        >
          <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/>
          </svg>
        </button>
        <div className="ml-auto flex items-center gap-1.5">
          <button
            onClick={downloadHTML}
            className="flex items-center gap-1 px-2 py-0.5 rounded text-[8px] font-semibold transition-all"
            style={{
              background: "rgba(var(--fg-rgb),0.06)",
              border: "1px solid rgba(var(--fg-rgb),0.12)",
              color: "rgba(var(--fg-rgb),0.55)",
              cursor: "pointer",
            }}
          >
            ↓ HTML
          </button>
          <button
            onClick={downloadPDF}
            disabled={downloading}
            className="flex items-center gap-1 px-2 py-0.5 rounded text-[8px] font-semibold transition-all"
            style={{
              background: "rgba(var(--fg-rgb),0.06)",
              border: "1px solid rgba(var(--fg-rgb),0.12)",
              color: downloading ? "rgba(var(--fg-rgb),0.3)" : "rgba(var(--fg-rgb),0.55)",
              cursor: downloading ? "default" : "pointer",
            }}
          >
            {downloading ? "Exporting…" : "↓ PDF"}
          </button>
        </div>
      </div>

    </div>
  );
}

function Dot({ color, label }: { color: string; label: string; square?: boolean }) {
  return (
    <div className="flex items-center gap-1">
      <span className="w-2 h-2 rounded-full flex-shrink-0" style={{ background: color }} />
      <span className="text-[8px] font-medium capitalize" style={{ color: "rgba(var(--fg-rgb),0.35)" }}>{label}</span>
    </div>
  );
}

function ArrowDot({ color, label }: { color: string; label: string }) {
  return (
    <div className="flex items-center gap-1">
      <svg width="14" height="8" viewBox="0 0 14 8" fill="none">
        <line x1="1" y1="4" x2="10" y2="4" stroke={color} strokeWidth="1.5" />
        <path d="M8,1 L13,4 L8,7 Z" fill={color} />
      </svg>
      <span className="text-[8px] font-medium capitalize" style={{ color: "rgba(var(--fg-rgb),0.35)" }}>{label}</span>
    </div>
  );
}

/* ── Relation row (node card) ─────────────────────────────────────────────────
 * One relationship, expandable: the header states the link (name · direction · β · r), the
 * dropdown shows BOTH trajectories overlaid on one mini chart — the co-movement ("when this rises,
 * that falls") is visible directly, no formula reading required. */
function RelationRow({ ownName, otherName, isOutgoing, influence, correlation, ownSeries, otherSeries }: {
  ownName: string;
  otherName: string;
  isOutgoing: boolean;
  influence: number;
  correlation: number;
  ownSeries?: number[];
  otherSeries?: number[];
}) {
  const [open, setOpen] = useState(false);
  const displayVal = finite(influence) ? influence : null;
  const col = displayVal != null && displayVal !== 0
    ? (displayVal > 0 ? "rgba(var(--c-pos-rgb),1)" : "rgba(var(--c-neg-rgb),1)")
    : "rgba(160,160,180,0.7)";
  const hasChart = (ownSeries?.length ?? 0) > 1 && (otherSeries?.length ?? 0) > 1;

  // Each series normalised to its own range — shapes become directly comparable.
  const chart = (() => {
    if (!open || !hasChart) return null;
    const W = 196, H = 46, PAD = 3;
    const MAX_POINTS = 60;
    const prep = (arr: number[]) => {
      const stride = Math.max(1, Math.ceil(arr.length / MAX_POINTS));
      const s = arr.filter((_, i) => i % stride === 0 || i === arr.length - 1);
      const lo = Math.min(...s), hi = Math.max(...s), span = hi - lo || 1;
      return s.map((v, i) => `${(PAD + (i / (s.length - 1)) * (W - PAD * 2)).toFixed(1)},${(H - PAD - ((v - lo) / span) * (H - PAD * 2)).toFixed(1)}`).join(" ");
    };
    return (
      <div className="mt-1 rounded-md px-1.5 pt-1 pb-0.5" style={{ background: "rgba(var(--fg-rgb),0.04)", border: "1px solid rgba(var(--fg-rgb),0.06)" }}>
        <svg viewBox={`0 0 ${W} ${H}`} className="w-full" style={{ height: 46, display: "block" }}>
          <polyline points={prep(ownSeries!)} fill="none" stroke="rgba(var(--fg-rgb),0.85)" strokeWidth={1.3} />
          <polyline points={prep(otherSeries!)} fill="none" stroke={col} strokeWidth={1.3} />
        </svg>
        <div className="flex items-center gap-2 pb-0.5">
          <span className="flex items-center gap-1 text-[7.5px]" style={{ color: "rgba(var(--fg-rgb),0.6)" }}>
            <span className="inline-block w-2.5 h-[2px] rounded" style={{ background: "rgba(var(--fg-rgb),0.85)" }} />{ownName}
          </span>
          <span className="flex items-center gap-1 text-[7.5px]" style={{ color: "rgba(var(--fg-rgb),0.6)" }}>
            <span className="inline-block w-2.5 h-[2px] rounded" style={{ background: col }} />{otherName}
          </span>
        </div>
      </div>
    );
  })();

  return (
    <div className="min-w-0">
      <button
        type="button"
        onClick={e => { e.stopPropagation(); if (hasChart) setOpen(v => !v); }}
        className="w-full flex items-center gap-2 min-w-0 text-left rounded-md px-1 py-0.5 transition-colors"
        style={{ cursor: hasChart ? "pointer" : "default" }}
        onMouseEnter={e => { if (hasChart) e.currentTarget.style.background = "rgba(var(--fg-rgb),0.04)"; }}
        onMouseLeave={e => { e.currentTarget.style.background = "transparent"; }}
      >
        {hasChart && (
          <i className={`ti ti-chevron-${open ? "down" : "right"} text-[8px] flex-shrink-0`} style={{ color: "rgba(var(--fg-rgb),0.35)" }} aria-hidden="true"></i>
        )}
        <span className="w-2 h-2 rounded-full flex-shrink-0" style={{ background: col }} />
        <div className="flex flex-col min-w-0 gap-0.5">
          <span className="text-[10px] font-semibold truncate" style={{ color: "rgba(var(--fg-rgb),0.85)" }}>{otherName}</span>
          <span
            className="text-[8px] font-bold uppercase tracking-wider px-1.5 py-px rounded w-fit"
            style={isOutgoing
              ? { background: "rgba(var(--c-pos-rgb),0.12)", color: "rgba(var(--c-pos-rgb),0.9)" }
              : { background: "rgba(var(--fg-rgb),0.07)", color: "rgba(var(--fg-rgb),0.45)" }}
          >
            {isOutgoing ? "influences" : "influenced by"}
          </span>
        </div>
        <div className="ml-auto flex flex-col items-end gap-0.5 flex-shrink-0">
          <span className="text-[10px] font-mono font-bold leading-none" style={{ color: col }}>
            {displayVal == null ? "—" : displayVal !== 0 ? `${displayVal > 0 ? "+" : "−"}${Math.abs(displayVal).toFixed(1)}%` : "0%"}
          </span>
          <span className="text-[8px] font-mono leading-none" style={{ color: "rgba(var(--fg-rgb),0.30)" }}>
            r={`${(correlation * 100).toFixed(0)}%`}
          </span>
        </div>
      </button>
      {chart}
    </div>
  );
}

/* ── Master panel wrapper ─────────────────────────────────────────────────────
 *
 * The master-panel evolution of the influence graph (the base component stays untouched in
 * simulation-influence-graph.tsx — this file is its "mastered" clone):
 *   - per-model: pick any model, see everything related to everything, no formulas needed
 *   - behaviour embedded in structure: every node carries its trajectory sparkline
 *   - SyntheSim loop: drag a constant's slider → debounced EPHEMERAL re-simulation
 *     (save:false, parameter_overrides) → the whole graph repaints live
 *   - expandable: inline card on the master panel ⇄ full-screen analysis view
 */

type RawHistory = Record<string, number[] | number[][]>;

export function MasterModelGraph({ states }: { states: StateRead[] }) {
  const [stateId, setStateId] = useState<number | "">("");
  const [expanded, setExpanded] = useState(false);
  // The wrapper needs the same reading of the screen the core has: it decides how much height the
  // canvas is given, and on a phone a fixed 380 leaves the model sharing the viewport with chrome.
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const query = window.matchMedia("(max-width: 640px)");
    const sync = () => setNarrow(query.matches);
    sync();
    query.addEventListener("change", sync);
    return () => query.removeEventListener("change", sync);
  }, []);
  const [parameters, setParameters] = useState<ParameterRead[]>([]);
  const [history, setHistory] = useState<RawHistory>({});
  const [steps, setSteps] = useState(20);
  const [overrides, setOverrides] = useState<Record<number, number>>({});
  // The canonical model graph from the backend (Jacobian, Hessian, rankings, deltas) — the single
  // source of analytical truth; the component renders it and computes nothing itself.
  const [graph, setGraph] = useState<ModelGraph | null>(null);
  // The pre-what-if run, so every node can show its ghost trajectory behind the live one. The
  // Δ% figures are NOT derived from this — those are computed server-side against the same
  // baseline and arrive on the graph itself. Cleared on reset / model change.
  const [baseline, setBaseline] = useState<RawHistory | null>(null);
  const baselineRef = useRef<RawHistory>({});
  // Where the series comes from — the same source model as the spotlight tiles:
  // latest run · specific run · ad-hoc projection · current values (data sync).
  const [source, setSource] = useState<{ kind: "latest" | "run" | "projection" | "current"; runId?: number; horizon?: number }>({ kind: "latest" });
  const [runs, setRuns] = useState<SimulationSummary[]>([]);
  const [simming, setSimming] = useState(false);
  const [loading, setLoading] = useState(false);
  const [showSliders, setShowSliders] = useState(true);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hessianRetryCountRef = useRef(0);

  // Default to the first model once states arrive.
  useEffect(() => {
    if (stateId === "" && states.length > 0) setStateId(states[0].id);
  }, [states, stateId]);

  // The Hessian is computed server-side in the background — while it reports "pending", quietly
  // re-fetch a couple of times so Interactions/curvature hydrate the moment it lands.
  useEffect(() => {
    const status = (graph?.hessian as { status?: string } | undefined)?.status;
    if (status !== "pending") { hessianRetryCountRef.current = 0; return; }
    if (hessianRetryCountRef.current >= 3) return;
    hessianRetryCountRef.current += 1;
    const timer = setTimeout(() => resimulate(overrides, steps), 2600);
    return () => clearTimeout(timer);
  }, [graph]); // eslint-disable-line react-hooks/exhaustive-deps

  // Model change → load parameters + the latest completed run's behaviour (fallback: a fresh
  // ephemeral run so the graph is never empty).
  useEffect(() => {
    if (stateId === "") return;
    let live = true;
    setLoading(true);
    setOverrides({});
    setBaseline(null);
    (async () => {
      try {
        const params = ((await getParameters({ query: { state_id: stateId } })).data ?? []) as ParameterRead[];
        if (!live) return;
        setParameters(params);
        // Runs list — feeds both the "latest" resolution and the specific-run selector.
        let completed: SimulationSummary[] = [];
        try {
          const allRuns = ((await getSimulations({ query: { state_id: stateId } })).data ?? []) as SimulationSummary[];
          completed = allRuns
            .filter((r) => r.status === "completed")
            .sort((a, b) => (b.created_at ?? "").localeCompare(a.created_at ?? ""));
        } catch { /* selector just stays empty */ }
        if (live) setRuns(completed);

        // The chosen source resolves to a HORIZON (steps · dt); the canonical graph itself is
        // always computed server-side by the structure service in ONE call (attach_graph).
        if (source.kind === "current") {
          /* The model as it stands is a run of one step, not the absence of one.
           *
           * This used to hand the views an empty history, which left the time view drawing a
           * labelled box around nothing — but the stored values ARE data: they are the state at
           * t = 0, the point every simulation departs from. Given as a single step they read as
           * exactly that, a snapshot: every parameter placed by where it sits and what it holds,
           * with no rails because nothing has moved yet. */
          if (live) {
            const snapshot: RawHistory = {};
            for (const parameter of params) {
              const value = parameter.value;
              if (typeof value === "number" || Array.isArray(value)) snapshot[parameter.name] = [value as number];
            }
            setHistory(snapshot);
            setGraph(null);
          }
          return;
        }
        const referenceRun = source.kind === "run" && source.runId != null
          ? completed.find((r) => r.id === source.runId)
          : completed[0];
        const resolvedSteps = source.kind === "projection" ? (source.horizon ?? 21) : (referenceRun?.steps || 20);
        const resolvedDt = source.kind === "projection" ? 1 : (referenceRun?.dt ?? 1);
        const response = await simulateState({
          body: { state_id: stateId, steps: resolvedSteps, dt: resolvedDt, save: false, attach_graph: true },
        });
        if (live) {
          const loaded = (response.data?.history ?? {}) as RawHistory;
          setHistory(loaded);
          // This run has no overrides, so it IS the baseline every later what-if is measured
          // against. Held locally: the server would only be sending back trajectories this
          // client already has.
          baselineRef.current = loaded;
          setGraph(response.data?.graph ?? null);
          setSteps(resolvedSteps);
        }
      } finally {
        if (live) setLoading(false);
      }
    })();
    return () => { live = false; };
  }, [stateId, source]); // eslint-disable-line react-hooks/exhaustive-deps

  // SyntheSim: a slider moved → debounced canonical re-computation. The backend runs base AND
  // what-if server-side, so every delta in the response is measured against the real baseline;
  // the ghost trajectories are drawn from the override-free run this client already holds.
  const resimulate = (nextOverrides: Record<number, number>, nextSteps: number) => {
    if (stateId === "") return;
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(async () => {
      setSimming(true);
      try {
        const hasOverrides = Object.keys(nextOverrides).length > 0;
        const parameter_overrides: Record<string, number> = {};
        for (const [parameterId, value] of Object.entries(nextOverrides)) parameter_overrides[parameterId] = value;
        const response = await simulateState({
          body: {
            state_id: stateId, steps: nextSteps, save: false, attach_graph: true,
            ...(hasOverrides ? { parameter_overrides } : {}),
          },
        });
        if (response.data?.history) setHistory(response.data.history as RawHistory);
        setGraph(previous => {
          const next = response.data?.graph ?? null;
          if (!next || !previous) return next;
          // Model-level structure — the midpoint Jacobian and the tensor's heavy views — is
          // unchanged by a what-if and is therefore not re-sent. Carry it across so the panel
          // keeps showing it mid-drag instead of blanking out.
          const merged = { ...next };
          if (!merged.jacobian_midpoint) merged.jacobian_midpoint = previous.jacobian_midpoint;
          const carried = previous.hessian as Record<string, unknown> | undefined;
          const arriving = merged.hessian as Record<string, unknown> | undefined;
          if (carried?.status === "computed" && arriving?.status === "computed" && !arriving.by_output) {
            merged.hessian = { ...arriving, frobenius: carried.frobenius, by_output: carried.by_output };
          }
          return merged;
        });
        setBaseline(Object.keys(nextOverrides).length > 0 ? baselineRef.current : null);
      } catch { /* keep last good state */ }
      finally { setSimming(false); }
    }, 160);
  };

  // Exact partial derivatives, keyed for lookup. They ride on the edges themselves: the canonical
  // Jacobian is a dense matrix over the model's full basis, and rebuilding thousands of entries to
  // read the couple of hundred that are actual structural edges would be waste.
  const partialDerivatives = useMemo(() => {
    const table: Record<string, Record<string, number>> = {};
    for (const edge of (graph?.edges ?? []) as Array<{ source: string; target: string; partial_derivative: number }>) {
      (table[edge.target] ??= {})[edge.source] = edge.partial_derivative;
    }
    return table;
  }, [graph]);

  const setOverride = (parameterId: number, value: number) => {
    const next = { ...overrides, [parameterId]: value };
    setOverrides(next);
    resimulate(next, steps);
  };

  const clearOverrides = () => {
    setOverrides({});
    setBaseline(null);
    resimulate({}, steps);
  };

  // Constants — no formula — are the SyntheSim handles; everything else derives.
  const constants = parameters.filter((p) => p.operation == null && typeof p.value === "number");
  const statefulParams = parameters.filter((p) => p.stateful);
  const statelessParams = parameters.filter((p) => !p.stateful);
  const modelName = states.find((s) => s.id === stateId)?.name ?? "";
  const overrideCount = Object.keys(overrides).length;

  const sliderBounds = (p: ParameterRead) => {
    const v = overrides[p.id] ?? (typeof p.value === "number" ? p.value : 0);
    const base = typeof p.value === "number" ? p.value : 0;
    const span = Math.abs(base) > 1e-9 ? Math.abs(base) * 2 : 10;
    const lo = base - span, hi = base + span;
    return { v, lo, hi, step: (hi - lo) / 200 };
  };

  const panelBody = (canvasHeight: number) => (
    <>
      {/* The placeholder stands in only when there is genuinely nothing yet.
       *
       * It used to appear on every fetch, and swapping it in unmounts the graph — which throws away
       * the camera, the focus, and the zoom and pan that d3 keeps on the element itself. Changing
       * the source is a change of VALUES on a model the reader is already looking at: they have
       * usually spent a while framing that view, and it should survive an act that was only ever
       * meant to refresh the numbers underneath it. */}
      {loading && parameters.length === 0 ? (
        <div className="relative rounded-lg overflow-hidden" style={{ height: canvasHeight, border: "1px solid rgba(var(--fg-rgb),0.07)", background: "rgba(var(--fg-rgb),0.015)" }}>
          {/* Node-shaped shimmer placeholders — the graph "assembling", not a dead spinner. */}
          {[
            { left: "16%", top: "22%" }, { left: "44%", top: "12%" }, { left: "68%", top: "30%" },
            { left: "28%", top: "58%" }, { left: "56%", top: "66%" }, { left: "78%", top: "58%" },
          ].map((position, index) => (
            <div
              key={index}
              className="absolute rounded-md"
              style={{
                ...position, width: 96, height: 40,
                background: "linear-gradient(90deg, rgba(var(--fg-rgb),0.04) 25%, rgba(var(--fg-rgb),0.09) 50%, rgba(var(--fg-rgb),0.04) 75%)",
                backgroundSize: "200% 100%",
                animation: `mmgShimmer 1.5s ease-in-out ${index * 0.12}s infinite`,
              }}
            />
          ))}
        </div>
      ) : (
        <MasterGraphCore
          history={history}
          baseline={baseline}
          stateful_parameters={statefulParams}
          parameters={statelessParams}
          gradientMatrix={partialDerivatives}
          refreshing={loading || simming}
          graph={graph}
          title={modelName}
          canvasHeight={canvasHeight}
        />
      )}

      {/* SyntheSim handles — drag a constant, watch the whole system respond. */}
      {constants.length > 0 && (
        <div
          className="mt-2 rounded-lg px-2.5 py-2 transition-all"
          style={overrideCount > 0
            ? { background: "rgba(var(--c-amber-rgb),0.05)", border: "1px solid rgba(var(--c-amber-rgb),0.25)" }
            : { background: "rgba(var(--fg-rgb),0.02)", border: "1px solid rgba(var(--fg-rgb),0.06)" }}
        >
          <button
            type="button"
            onClick={() => setShowSliders((v) => !v)}
            className="flex items-center gap-1.5 text-[9px] font-semibold uppercase tracking-widest"
            style={{ color: "rgba(var(--fg-rgb),0.45)" }}
          >
            <i className={`ti ti-chevron-${showSliders ? "down" : "right"} text-[9px]`} aria-hidden="true"></i>
            What-if · {constants.length} constant{constants.length === 1 ? "" : "s"}
            {overrideCount > 0 && (
              <span className="normal-case tracking-normal font-medium" style={{ color: "rgba(var(--c-amber-rgb),0.9)" }}>
                · {overrideCount} moved
              </span>
            )}
            {simming && <i className="ti ti-loader-2 animate-spin text-[9px]" aria-hidden="true"></i>}
          </button>
          {showSliders && (
            <div className="mt-1.5 grid gap-x-4 gap-y-1.5" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(210px, 1fr))" }}>
              {constants.map((p) => {
                const { v, lo, hi, step } = sliderBounds(p);
                const moved = overrides[p.id] !== undefined;
                return (
                  <div key={p.id} className="flex items-center gap-2 min-w-0">
                    <span className="text-[10px] truncate flex-1 min-w-0" style={{ color: "var(--fg)", opacity: moved ? 0.9 : 0.55 }} title={p.name}>
                      {p.name}
                    </span>
                    <input
                      type="range"
                      min={lo} max={hi} step={step} value={v}
                      onChange={(e) => setOverride(p.id, parseFloat(e.target.value))}
                      className="flex-1 min-w-[70px]"
                      style={{ accentColor: moved ? "rgb(var(--c-amber-rgb))" : "rgba(var(--fg-rgb),0.4)", height: 3 }}
                    />
                    <span className="text-[10px] font-mono tabular-nums w-[52px] text-right" style={{ color: moved ? "rgb(var(--c-amber-rgb))" : "rgba(var(--fg-rgb),0.6)" }}>
                      {compactNumber(v)}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
          {overrideCount > 0 && (
            <button
              type="button"
              onClick={clearOverrides}
              className="mt-1.5 text-[9px] font-medium hover:opacity-100"
              style={{ color: "rgba(var(--fg-rgb),0.45)" }}
            >
              ↺ Reset to model values
            </button>
          )}
        </div>
      )}
    </>
  );

  const header = (
    <div className="flex items-center gap-2 flex-wrap">
      <span className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.1em]" style={{ color: "var(--fg)", opacity: 0.45 }}>
        Model graph
        {simming && (
          <span className="w-1.5 h-1.5 rounded-full" style={{ background: "rgb(var(--c-amber-rgb))", animation: "mmgPulse 1s ease-in-out infinite" }} title="Re-simulating…" />
        )}
      </span>
      <select
        value={stateId}
        onChange={(e) => { setStateId(Number(e.target.value)); setSource((s) => (s.kind === "run" ? { kind: "latest" } : s)); }}
        className="text-[11px] rounded-md px-2 py-1 outline-none"
        style={{ border: "1px solid rgba(var(--fg-rgb),0.12)", background: "rgba(var(--fg-rgb),0.03)", color: "var(--fg)", maxWidth: 220 }}
      >
        {states.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
      </select>
      {/* Series source — mirrors the spotlight tiles: latest · specific run · projection · current */}
      <select
        value={source.kind}
        onChange={(e) => {
          const kind = e.target.value as "latest" | "run" | "projection" | "current";
          setSource(kind === "run" ? { kind, runId: runs[0]?.id } : kind === "projection" ? { kind, horizon: 21 } : { kind });
        }}
        className="text-[10px] rounded-md px-1.5 py-1 outline-none"
        style={{ border: "1px solid rgba(var(--fg-rgb),0.12)", background: "rgba(var(--fg-rgb),0.03)", color: "rgba(var(--fg-rgb),0.75)" }}
        title="Where the values come from"
      >
        <option value="latest">Latest run</option>
        {runs.length > 0 && <option value="run">Specific run</option>}
        <option value="projection">Projection</option>
        <option value="current">Current values</option>
      </select>
      {source.kind === "run" && (
        <select
          value={source.runId ?? ""}
          onChange={(e) => setSource({ kind: "run", runId: Number(e.target.value) })}
          className="text-[10px] rounded-md px-1.5 py-1 outline-none"
          style={{ border: "1px solid rgba(var(--fg-rgb),0.12)", background: "rgba(var(--fg-rgb),0.03)", color: "rgba(var(--fg-rgb),0.75)", maxWidth: 170 }}
        >
          {runs.map((r) => (
            <option key={r.id} value={r.id}>
              {(r.name?.trim() || `${r.steps} steps`) + (r.created_at ? ` · ${new Date(r.created_at).toLocaleDateString()}` : "")}
            </option>
          ))}
        </select>
      )}
      {source.kind === "projection" && (
        <input
          type="number"
          min={2} max={500}
          value={source.horizon ?? 21}
          onChange={(e) => setSource({ kind: "projection", horizon: Math.max(2, Math.min(500, Number(e.target.value) || 21)) })}
          className="text-[10px] rounded-md px-1.5 py-1 outline-none w-[54px]"
          style={{ border: "1px solid rgba(var(--fg-rgb),0.12)", background: "rgba(var(--fg-rgb),0.03)", color: "rgba(var(--fg-rgb),0.75)" }}
          title="Projection horizon (steps)"
        />
      )}
      {source.kind !== "current" && (
        <span className="text-[9px] font-mono" style={{ color: "rgba(var(--fg-rgb),0.35)" }}>{steps} steps</span>
      )}
      <div className="flex-1" />
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        title={expanded ? "Collapse" : "Expand — full analysis view"}
        className="grid place-items-center rounded-md hover:brightness-125"
        style={{ width: 22, height: 22, color: "var(--fg)", opacity: 0.7, background: "var(--bg-raised)", border: "1px solid rgba(var(--fg-rgb),0.14)" }}
      >
        <i className={`ti ${expanded ? "ti-arrows-minimize" : "ti-arrows-maximize"} text-[11px]`} aria-hidden="true"></i>
      </button>
    </div>
  );

  if (states.length === 0) return null;

  return (
    <section
      className="rounded-xl p-4"
      style={{ border: "1px solid rgba(var(--fg-rgb),0.08)", background: "var(--bg-raised)", boxShadow: "0 8px 30px rgba(0,0,0,0.12)", animation: "mmgFadeUp 0.4s ease both" }}
    >
      <style>{`@keyframes mmgShimmer { 0%{background-position:200% 0} 100%{background-position:-200% 0} } @keyframes mmgFadeUp { from{opacity:0;transform:translateY(8px)} to{opacity:1;transform:none} }`}</style>
      {header}
      {/* Taller on a phone. The canvas is the point of the panel, and at 380 it shared a 667-pixel
          viewport with the header and the controls — over half the screen spent on everything
          except the model. */}
      <div className="mt-2.5">{panelBody(narrow ? Math.max(420, Math.round((typeof window !== "undefined" ? window.innerHeight : 700) * 0.62)) : 380)}</div>

      {/* Full analysis view — everything related to everything, full screen. */}
      {expanded && typeof document !== "undefined" && createPortal(
        <div className="fixed inset-0 z-[130] flex items-center justify-center p-4" style={{ background: "rgba(0,0,0,0.55)", backdropFilter: "blur(3px)" }} onClick={() => setExpanded(false)}>
          <div
            className="rounded-2xl p-5 w-[min(96vw,1500px)] max-h-[94vh] overflow-y-auto custom-scrollbar"
            style={{ background: "var(--bg-raised)", border: "1px solid rgba(var(--fg-rgb),0.12)", boxShadow: "0 24px 80px rgba(0,0,0,0.5)" }}
            onClick={(e) => e.stopPropagation()}
          >
            {header}
            <div className="mt-3">{panelBody(Math.max(420, (typeof window !== "undefined" ? window.innerHeight : 900) - 320))}</div>
          </div>
        </div>,
        document.body
      )}
    </section>
  );
}
