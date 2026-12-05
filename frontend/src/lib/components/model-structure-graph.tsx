"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  forceSimulation, forceLink, forceManyBody, forceCenter, forceCollide,
  type SimulationNodeDatum, type SimulationLinkDatum,
} from "d3-force";
import { zoom as d3zoom, zoomIdentity, type ZoomBehavior } from "d3-zoom";
import { select } from "d3-selection";
import type { ParameterRead } from "@/lib/api";

function extractVarNames(operation: string, known: Set<string>): string[] {
  const tokens = operation.match(/[a-zA-Z_][a-zA-Z0-9_]*/g) ?? [];
  return [...new Set(tokens.filter(t => known.has(t)))];
}

type NodeKind = "stateful" | "stateless" | "derived";

interface GNode extends SimulationNodeDatum {
  id: string;
  name: string;
  kind: NodeKind;
  entityId: number;
  value: number;
  operation?: string;
}

interface GLink extends SimulationLinkDatum<GNode> {
  id: string;
}

const KIND_COLOR: Record<NodeKind, string> = {
  stateful: "rgba(234,179,8,0.85)",
  stateless: "rgba(96,165,250,0.9)",
  derived:  "rgba(167,139,250,0.9)",
};
const KIND_BG: Record<NodeKind, string> = {
  stateful: "rgba(234,179,8,0.08)",
  stateless: "rgba(96,165,250,0.08)",
  derived:  "rgba(167,139,250,0.08)",
};

const NODE_W = 120;
const NODE_H = 36;
const NODE_PAD = 80;

interface Props {
  parameters: ParameterRead[];
  overrides: Record<number, number>;
  onOverride: (id: number, value: number | null) => void;
  readOnly?: boolean;
}

interface EditState { nodeId: string; value: string; originalValue: number; x: number; y: number }
interface InfoState { nodeId: string; x: number; y: number }

export function ModelStructureGraph({ parameters, overrides, onOverride, readOnly }: Props) {
  const svgRef    = useRef<SVGSVGElement>(null);
  const gRef      = useRef<SVGGElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const zb        = useRef<ZoomBehavior<SVGSVGElement, unknown> | null>(null);
  const [edit, setEdit] = useState<EditState | null>(null);
  const editInputRef = useRef<HTMLInputElement>(null);
  const [infoNodes, setInfoNodes] = useState<Map<string, InfoState>>(new Map());
  const [focusedNodeId, setFocusedNodeId] = useState<string | null>(null);
  const [showInfo, setShowInfo] = useState(false);
  const [selectedLink, setSelectedLink] = useState<string | null>(null);

  // ── nodes ─────────────────────────────────────────────────────────────────
  // A node's kind is read off its formula: none at all, one that names the parameter itself, or one
  // that does not.
  const gnodes = useMemo<GNode[]>(() => parameters.map(p => ({
    id: `p-${p.id}`, name: p.name,
    kind: (!p.operation ? "stateless" : p.stateful ? "stateful" : "derived") as NodeKind,
    entityId: p.id, value: Array.isArray(p.value) ? Number(p.value[0] ?? 0) : Number(p.value ?? 0), operation: p.operation ?? undefined,
  })), [parameters]);

  // ── links ─────────────────────────────────────────────────────────────────
  const glinks = useMemo<GLink[]>(() => {
    const known = new Set(gnodes.map(n => n.name));
    const nameToId = new Map(gnodes.map(n => [n.name, n.id]));
    const seen = new Set<string>();
    const links: GLink[] = [];
    function addEdge(src: string, tgt: string) {
      if (src === tgt) return;
      const s = nameToId.get(src), t = nameToId.get(tgt);
      if (!s || !t) return;
      const k = `${s}→${t}`;
      if (seen.has(k)) return;
      seen.add(k);
      links.push({ id: k, source: s, target: t });
    }
    for (const param of parameters) {
      if (!param.operation) continue;
      const inputs = extractVarNames(param.operation, known);
      for (const inp of inputs) addEdge(inp, param.name);
    }
    return links;
  }, [gnodes, parameters]);

  // ── force layout (centred at 0,0 — zoom handles viewport) ─────────────────
  const layoutNodes = useMemo<GNode[]>(() => {
    if (!gnodes.length) return [];
    const ns: GNode[] = gnodes.map(n => ({ ...n, x: undefined, y: undefined }));
    const ls = glinks.map(l => ({ source: l.source, target: l.target }));
    forceSimulation<GNode>(ns)
      .force("link", forceLink<GNode, typeof ls[0]>(ls).id(d => d.id).distance(160).strength(0.5))
      .force("charge", forceManyBody<GNode>().strength(-600))
      .force("center", forceCenter(0, 0))
      .force("collision", forceCollide<GNode>(NODE_PAD))
      .stop()
      .tick(400);
    return ns;
  }, [gnodes, glinks]);

  // ── d3-zoom — same pattern as influence graph ──────────────────────────────
  useEffect(() => {
    const svgEl = svgRef.current;
    const gEl   = gRef.current;
    if (!svgEl || !gEl) return;

    const svg = select<SVGSVGElement, unknown>(svgEl);
    const g   = select<SVGGElement,   unknown>(gEl);

    const zoom = d3zoom<SVGSVGElement, unknown>()
      .scaleExtent([0.05, 5])
      .on("zoom", ev => g.attr("transform", ev.transform.toString()));

    zb.current = zoom;
    svg.call(zoom).on("dblclick.zoom", null);

    // auto-fit after layout
    requestAnimationFrame(() => {
      const bbox = gEl.getBBox();
      const w  = svgEl.clientWidth  || svgEl.getBoundingClientRect().width;
      const hh = svgEl.clientHeight || svgEl.getBoundingClientRect().height;
      if (!bbox.width || !w) return;
      const pad = 60;
      const s  = Math.min((w - pad) / bbox.width, (hh - pad) / bbox.height, 1) * 0.88;
      const tx = (w  - bbox.width  * s) / 2 - bbox.x * s;
      const ty = (hh - bbox.height * s) / 2 - bbox.y * s;
      svg.call(zoom.transform, zoomIdentity.translate(tx, ty).scale(s));
    });

    return () => { svg.on(".zoom", null); };
  }, [layoutNodes]);

  // focus edit input on open
  useEffect(() => { if (edit) editInputRef.current?.focus(); }, [edit?.nodeId]);

  function commitEdit() {
    if (!edit) return;
    const node = gnodes.find(n => n.id === edit.nodeId);
    if (!node) { setEdit(null); return; }
    const parsed = parseFloat(edit.value);
    if (!isNaN(parsed) && parsed !== edit.originalValue) {
      onOverride(node.entityId, parsed);
    }
    setEdit(null);
  }

  if (!gnodes.length) return null;

  const nodeById = new Map(layoutNodes.map(n => [n.id, n]));

  const resolvedLinks = glinks.map(l => ({
    ...l,
    source: typeof l.source === "string" ? l.source : (l.source as GNode).id,
    target: typeof l.target === "string" ? l.target : (l.target as GNode).id,
  }));

  return (
    <div className="w-full flex flex-col gap-2">
    <div
      ref={canvasRef}
      className="relative rounded-lg overflow-hidden w-full"
      style={{ height: 420, border: "1px solid rgba(var(--fg-rgb),0.07)", background: "rgba(var(--fg-rgb),0.01)" }}
    >
      <svg ref={svgRef} width="100%" height="100%" style={{ display: "block", cursor: "grab" }}
        onClick={() => { setEdit(null); setFocusedNodeId(null); setSelectedLink(null); }}
      >
        <defs>
          <marker id="sg-arrow" markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto">
            <path d="M0,0 L0,6 L6,3 z" fill="rgba(var(--fg-rgb),0.25)" />
          </marker>
          <marker id="sg-arrow-active" markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto">
            <path d="M0,0 L0,6 L6,3 z" fill="rgba(var(--fg-rgb),0.8)" />
          </marker>
        </defs>
        <g ref={gRef}>
          {/* edges */}
          {(() => {
            const anyFocus = selectedLink !== null || focusedNodeId !== null;
            return resolvedLinks.map(l => {
              const src = nodeById.get(l.source as string);
              const tgt = nodeById.get(l.target as string);
              if (!src || !tgt || src.x == null || tgt.x == null) return null;
              const dx = tgt.x! - src.x!, dy = tgt.y! - src.y!;
              const len = Math.sqrt(dx * dx + dy * dy) || 1;
              const ux = dx / len, uy = dy / len;
              const x1 = src.x! + ux * (NODE_W / 2 + 2);
              const y1 = src.y! + uy * (NODE_H / 2 + 2);
              const x2 = tgt.x! - ux * (NODE_W / 2 + 8);
              const y2 = tgt.y! - uy * (NODE_H / 2 + 8);
              const isActive = l.id === selectedLink ||
                (focusedNodeId !== null && (l.source === focusedNodeId || l.target === focusedNodeId));
              const isDimmed = anyFocus && !isActive;
              return (
                <g key={l.id} style={{ cursor: "pointer" }} onClick={e => { e.stopPropagation(); setSelectedLink(prev => prev === l.id ? null : l.id); setFocusedNodeId(null); setEdit(null); }}>
                  {/* visible line */}
                  <line x1={x1} y1={y1} x2={x2} y2={y2}
                    stroke={isActive ? "rgba(var(--fg-rgb),0.75)" : "rgba(var(--fg-rgb),0.14)"}
                    strokeWidth={isActive ? 2.5 : 1.5}
                    markerEnd={isActive ? "url(#sg-arrow-active)" : "url(#sg-arrow)"}
                    style={{ opacity: isDimmed ? 0.08 : 1, transition: "opacity 0.15s, stroke-width 0.15s" }}
                  />
                  {/* invisible wider hit area */}
                  <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="transparent" strokeWidth="12" />
                </g>
              );
            });
          })()}

          {/* nodes */}
          {(() => {
            const focusedNodeIds = selectedLink
              ? new Set(selectedLink.split("→"))
              : focusedNodeId
              ? new Set([focusedNodeId])
              : null;
            return layoutNodes.map(node => {
            if (node.x == null || node.y == null) return null;
            const nx = node.x - NODE_W / 2;
            const ny = node.y - NODE_H / 2;
            const color = KIND_COLOR[node.kind];
            const bg    = KIND_BG[node.kind];
            const isEditable  = node.kind === "stateful" || node.kind === "stateless";
            const isDerived   = node.kind === "derived";
            const isOverridden = overrides[node.entityId] !== undefined;
            const displayVal  = isOverridden ? overrides[node.entityId] : node.value;
            const isFocused   = focusedNodeIds ? focusedNodeIds.has(node.id) : false;
            const isNodeDimmed = (selectedLink !== null || focusedNodeId !== null) && !isFocused;

            return (
              <g
                key={node.id}
                style={{ cursor: isEditable || isDerived ? "pointer" : "default", opacity: isNodeDimmed ? 0.15 : 1, transition: "opacity 0.15s" }}
                onClick={e => {
                  e.stopPropagation();
                  setSelectedLink(null);
                  setFocusedNodeId(prev => prev === node.id ? null : node.id);
                  const rect = canvasRef.current!.getBoundingClientRect();
                  if (isEditable && !readOnly) {
                    setEdit({
                      nodeId: node.id,
                      value: String(displayVal),
                      originalValue: displayVal,
                      x: e.clientX - rect.left,
                      y: e.clientY - rect.top,
                    });
                  } else if (isEditable || isDerived) {
                    setEdit(null);
                    setInfoNodes(prev => {
                      const next = new Map(prev);
                      if (!next.has(node.id)) {
                        next.set(node.id, { nodeId: node.id, x: e.clientX - rect.left, y: e.clientY - rect.top });
                      }
                      return next;
                    });
                  }
                }}
              >
                <rect x={nx} y={ny} width={NODE_W} height={NODE_H} rx={7}
                  fill={bg}
                  stroke={isOverridden ? "rgba(234,179,8,0.7)" : color}
                  strokeWidth={isOverridden ? 1.8 : 1.2}
                />
                {/* kind dot */}
                <circle cx={nx + 11} cy={node.y} r={3.5} fill={color} opacity={0.85} />
                {/* name */}
                <text x={nx + 22} y={node.y - 5}
                  fontSize={9} fontWeight="600" fill="rgba(var(--fg-rgb),0.88)"
                  style={{ fontFamily: "ui-sans-serif, system-ui, sans-serif" }}
                >
                  {node.name.length > 15 ? node.name.slice(0, 14) + "…" : node.name}
                </text>
                {/* value / formula */}
                {node.kind === "derived" ? (
                  <text x={nx + 22} y={node.y + 8}
                    fontSize={7.5} fill="rgba(var(--fg-rgb),0.38)"
                    style={{ fontFamily: "monospace" }}
                  >
                    {(node.operation ?? "").length > 14 ? (node.operation ?? "").slice(0, 13) + "…" : node.operation}
                  </text>
                ) : (
                  <text x={nx + 22} y={node.y + 8}
                    fontSize={8.5} style={{ fontFamily: "monospace" }}
                    fill={isOverridden ? "rgba(234,179,8,0.9)" : "rgba(var(--fg-rgb),0.42)"}
                  >
                    = {displayVal}
                  </text>
                )}
                {/* override reset badge */}
                {isOverridden && (
                  <g onClick={e => { e.stopPropagation(); onOverride(node.entityId, null); }}>
                    <circle cx={nx + NODE_W - 7} cy={ny + 7} r={6.5}
                      fill="rgba(234,179,8,0.15)" stroke="rgba(234,179,8,0.45)" strokeWidth="1" />
                    <text x={nx + NODE_W - 7} y={ny + 11} textAnchor="middle" fontSize={8} fill="rgba(234,179,8,0.9)">×</text>
                  </g>
                )}
              </g>
            );
          });
          })()}
        </g>
      </svg>

      {/* inline edit popup — positioned at click coordinates */}
      {edit && (() => {
        const node = gnodes.find(n => n.id === edit.nodeId);
        if (!node) return null;
        const containerW = canvasRef.current?.clientWidth ?? 600;
        const popW = 160;
        const left = Math.min(edit.x + 8, containerW - popW - 8);
        const top  = edit.y + 8;
        return (
          <div
            className="absolute z-30 flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg shadow-xl"
            style={{
              left, top, minWidth: popW,
              background: "var(--bg-raised)",
              border: "1px solid rgba(234,179,8,0.45)",
              boxShadow: "0 6px 24px rgba(0,0,0,0.35)",
            }}
          >
            <span className="text-[9px] font-bold uppercase tracking-wide flex-shrink-0" style={{ color: "rgba(var(--fg-rgb),0.4)" }}>
              val
            </span>
            <input
              ref={editInputRef}
              type="number"
              step="any"
              value={edit.value}
              onChange={e => setEdit(prev => prev ? { ...prev, value: e.target.value } : null)}
              onKeyDown={e => { if (e.key === "Enter") commitEdit(); if (e.key === "Escape") setEdit(null); }}
              onBlur={commitEdit}
              className="flex-1 bg-transparent outline-none text-[11px] font-mono min-w-0"
              style={{ color: "rgba(var(--fg-rgb),0.9)", width: 72 }}
            />
            <button type="button" onMouseDown={e => { e.preventDefault(); commitEdit(); }}
              className="flex-shrink-0 text-[9px] font-bold px-1.5 py-0.5 rounded"
              style={{ background: "rgba(234,179,8,0.15)", color: "rgba(234,179,8,0.9)" }}
            >set</button>
          </div>
        );
      })()}

      {/* node info popups — one per open panel, only × closes them */}
      {Array.from(infoNodes.values()).map(info => {
        const node = gnodes.find(n => n.id === info.nodeId);
        if (!node) return null;
        const isOverridden = overrides[node.entityId] !== undefined;
        const displayVal   = isOverridden ? overrides[node.entityId] : node.value;
        const containerW = canvasRef.current?.clientWidth ?? 600;
        const popW = 220;
        const left = Math.min(info.x + 8, containerW - popW - 8);
        const top  = info.y + 8;
        const kindMeta = node.kind === "stateful"
          ? { label: "names itself",    bg: "rgba(234,179,8,0.12)",    color: "rgba(234,179,8,0.9)" }
          : node.kind === "stateless"
          ? { label: "no formula",      bg: "rgba(96,165,250,0.12)",   color: "rgba(96,165,250,0.9)" }
          : { label: "computed",        bg: "rgba(167,139,250,0.12)",  color: "rgba(167,139,250,0.9)" };
        return (
          <div
            key={node.id}
            className="absolute z-30 rounded-xl shadow-xl"
            style={{
              left, top, width: popW,
              background: "var(--bg-raised)",
              border: `1px solid ${kindMeta.color.replace("0.9", "0.35")}`,
              boxShadow: "0 6px 24px rgba(0,0,0,0.35)",
              cursor: "grab",
            }}
            onPointerDown={e => {
              if ((e.target as HTMLElement).closest("button")) return;
              const el = e.currentTarget;
              e.preventDefault();
              el.setPointerCapture(e.pointerId);
              el.style.cursor = "grabbing";
              const startX = e.clientX, startY = e.clientY;
              const startLeft = info.x, startTop = info.y;
              const onMove = (me: PointerEvent) => {
                setInfoNodes(prev => {
                  const next = new Map(prev);
                  next.set(node.id, { nodeId: node.id, x: startLeft + me.clientX - startX, y: startTop + me.clientY - startY });
                  return next;
                });
              };
              const onUp = () => {
                el.style.cursor = "grab";
                el.removeEventListener("pointermove", onMove as EventListener);
                el.removeEventListener("pointerup", onUp);
              };
              el.addEventListener("pointermove", onMove as EventListener);
              el.addEventListener("pointerup", onUp);
            }}
          >
            <div className="flex items-start gap-2 px-3 pt-2.5 pb-2" style={{ borderBottom: "1px solid rgba(var(--fg-rgb),0.07)" }}>
              <span className="text-[9px] font-bold uppercase tracking-widest px-1.5 py-0.5 rounded flex-shrink-0 mt-px"
                style={{ background: kindMeta.bg, color: kindMeta.color }}>
                {kindMeta.label}
              </span>
              <span className="text-[10px] font-semibold leading-snug flex-1 break-words" style={{ color: "rgba(var(--fg-rgb),0.85)" }}>
                {node.name.replace(/_/g, " ")}
              </span>
              <button type="button" onClick={() => {
                setInfoNodes(prev => { const next = new Map(prev); next.delete(node.id); return next; });
                setFocusedNodeId(prev => prev === node.id ? null : prev);
              }}
                className="flex-shrink-0 w-4 h-4 flex items-center justify-center rounded text-[11px] font-bold transition-colors hover:bg-white/10"
                style={{ color: "rgba(var(--fg-rgb),0.35)" }}
              >×</button>
            </div>
            <div className="px-3 py-2.5 flex flex-col gap-1.5">
              {node.kind === "derived" ? (
                <code className="text-[10px] font-mono leading-relaxed break-all" style={{ color: kindMeta.color }}>
                  {node.operation ?? "—"}
                </code>
              ) : (
                <div className="flex flex-col gap-1">
                  <div className="flex items-baseline gap-2">
                    <span className="text-[9px] uppercase tracking-widest font-bold" style={{ color: "rgba(var(--fg-rgb),0.35)" }}>
                      {isOverridden ? "override" : "value"}
                    </span>
                    <span className="text-[13px] font-bold tabular-nums font-mono" style={{ color: isOverridden ? "rgba(234,179,8,0.9)" : kindMeta.color }}>
                      {displayVal}
                    </span>
                  </div>
                  {isOverridden && (
                    <div className="flex items-baseline gap-2">
                      <span className="text-[9px] uppercase tracking-widest font-bold" style={{ color: "rgba(var(--fg-rgb),0.25)" }}>original</span>
                      <span className="text-[11px] tabular-nums font-mono line-through" style={{ color: "rgba(var(--fg-rgb),0.35)" }}>
                        {node.value}
                      </span>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        );
      })}

      {/* info panel overlay */}
      {showInfo && (
        <div
          className="absolute inset-0 z-40 flex items-start justify-end p-3"
          style={{ backdropFilter: "blur(2px)", background: "rgba(0,0,0,0.28)" }}
          onClick={() => setShowInfo(false)}
        >
          <div
            className="rounded-xl overflow-y-auto"
            style={{
              maxHeight: "calc(100% - 8px)", width: 272,
              background: "var(--bg-raised)",
              border: "1px solid rgba(var(--fg-rgb),0.1)",
              boxShadow: "0 8px 32px rgba(0,0,0,0.4)",
            }}
            onClick={e => e.stopPropagation()}
          >
            {/* header */}
            <div className="flex items-center justify-between px-4 py-3" style={{ borderBottom: "1px solid rgba(var(--fg-rgb),0.07)" }}>
              <span className="text-[11px] font-bold tracking-tight" style={{ color: "var(--fg)" }}>Model graph</span>
              <button onClick={() => setShowInfo(false)}
                className="w-5 h-5 flex items-center justify-center rounded text-[12px] transition-colors hover:bg-white/10"
                style={{ color: "rgba(var(--fg-rgb),0.4)" }}>×</button>
            </div>

            <div className="px-4 py-3 flex flex-col gap-4">
              {/* what is it */}
              <p className="text-[11px] leading-relaxed" style={{ color: "rgba(var(--fg-rgb),0.65)" }}>
                A live diagram of your model&apos;s current definition. Every parameter and formula dependency is rendered as a node — the graph updates as you add or remove elements.
              </p>

              {/* node types */}
              <div className="flex flex-col gap-1.5">
                <p className="text-[9px] font-bold uppercase tracking-widest mb-0.5" style={{ color: "rgba(var(--fg-rgb),0.35)" }}>Node types</p>
                {([
                  { color: "rgba(234,179,8,0.85)",  label: "Names itself", desc: "Its formula reads its own previous value, so each step builds on the one before." },
                  { color: "rgba(167,139,250,0.9)",  label: "Computed",     desc: "A value worked out each step from the parameters its formula names." },
                  { color: "rgba(96,165,250,0.9)",   label: "No formula",   desc: "A fixed value that feeds into other formulas. Doesn't change between steps." },
                ] as const).map(({ color, label, desc }) => (
                  <div key={label} className="flex items-start gap-2 py-1.5 px-2 rounded-lg" style={{ background: "rgba(var(--fg-rgb),0.03)" }}>
                    <span className="w-2 h-2 rounded-full mt-0.5 flex-shrink-0" style={{ background: color }} />
                    <div>
                      <p className="text-[10px] font-semibold" style={{ color: "rgba(var(--fg-rgb),0.8)" }}>{label}</p>
                      <p className="text-[9.5px] leading-snug mt-0.5" style={{ color: "rgba(var(--fg-rgb),0.45)" }}>{desc}</p>
                    </div>
                  </div>
                ))}
                <div className="flex items-start gap-2 py-1.5 px-2 rounded-lg" style={{ background: "rgba(var(--fg-rgb),0.03)" }}>
                  <span className="text-[12px] flex-shrink-0 leading-none mt-0.5" style={{ color: "rgba(var(--fg-rgb),0.4)" }}>→</span>
                  <div>
                    <p className="text-[10px] font-semibold" style={{ color: "rgba(var(--fg-rgb),0.8)" }}>Arrow (dependency)</p>
                    <p className="text-[9.5px] leading-snug mt-0.5" style={{ color: "rgba(var(--fg-rgb),0.45)" }}>A → B means A appears in B&apos;s formula. Arrows show structural causation, not simulation influence.</p>
                  </div>
                </div>
              </div>

              {/* navigation */}
              <div className="flex flex-col gap-1.5">
                <p className="text-[9px] font-bold uppercase tracking-widest mb-0.5" style={{ color: "rgba(var(--fg-rgb),0.35)" }}>Navigation</p>
                {([
                  { key: "Scroll / pinch", desc: "Zoom in and out" },
                  { key: "Drag canvas",   desc: "Pan across the graph" },
                  { key: "Drag node",     desc: "Reposition any node freely" },
                  { key: "⊙ button",      desc: "Reset zoom and re-fit all nodes" },
                  { key: "Click node",    desc: "View full name, value, or formula" },
                ] as const).map(({ key, desc }) => (
                  <div key={key} className="flex items-start gap-2">
                    <code className="text-[9px] font-mono px-1 py-0.5 rounded flex-shrink-0 leading-snug"
                      style={{ background: "rgba(var(--fg-rgb),0.07)", color: "rgba(var(--fg-rgb),0.6)" }}>{key}</code>
                    <span className="text-[9.5px] leading-snug" style={{ color: "rgba(var(--fg-rgb),0.45)" }}>{desc}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* zoom buttons */}
      <div className="absolute bottom-2 right-2 flex flex-col gap-1">
        {(["+", "−", "⊙"] as const).map(label => (
          <button
            key={label}
            onClick={() => {
              const svgEl = svgRef.current;
              const gEl   = gRef.current;
              if (!svgEl || !zb.current) return;
              const svg = select<SVGSVGElement, unknown>(svgEl);
              if (label === "+") {
                svg.call(zb.current.scaleBy, 1.35);
              } else if (label === "−") {
                svg.call(zb.current.scaleBy, 1 / 1.35);
              } else if (gEl) {
                const bbox = gEl.getBBox();
                const w = svgEl.clientWidth, hh = svgEl.clientHeight;
                if (!bbox.width || !w) return;
                const pad = 60;
                const s  = Math.min((w - pad) / bbox.width, (hh - pad) / bbox.height, 1) * 0.88;
                const tx = (w  - bbox.width  * s) / 2 - bbox.x * s;
                const ty = (hh - bbox.height * s) / 2 - bbox.y * s;
                svg.call(zb.current.transform, zoomIdentity.translate(tx, ty).scale(s));
              }
            }}
            className="w-6 h-6 rounded flex items-center justify-center text-[11px] font-bold transition-all select-none"
            style={{ background: "rgba(var(--fg-rgb),0.08)", color: "rgba(var(--fg-rgb),0.55)", border: "1px solid rgba(var(--fg-rgb),0.12)" }}
          >{label}</button>
        ))}
      </div>

    </div>

      {/* legend */}
      <div className="flex items-center flex-wrap gap-3 px-1">
        {(["stateful", "stateless", "derived"] as NodeKind[]).map(k => (
          <div key={k} className="flex items-center gap-1">
            <span className="w-2 h-2 rounded-full flex-shrink-0" style={{ background: KIND_COLOR[k] }} />
            <span className="text-[8px] font-medium" style={{ color: "rgba(var(--fg-rgb),0.35)" }}>
              {k === "stateless" ? "no formula" : k === "derived" ? "computed" : "names itself"}
            </span>
          </div>
        ))}
        <div className="flex items-center gap-1">
          <span className="w-2 h-2 rounded-full flex-shrink-0" style={{ background: "rgba(234,179,8,0.7)" }} />
          <span className="text-[8px] font-medium" style={{ color: "rgba(var(--fg-rgb),0.35)" }}>overridden</span>
        </div>
        <span className="text-[8px]" style={{ color: "rgba(var(--fg-rgb),0.25)" }}>drag · +/− zoom</span>
        <button
          onClick={e => { e.stopPropagation(); setShowInfo(v => !v); }}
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
      </div>
    </div>
  );
}
