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
import type { ParameterRead } from "@/lib/api";
import { flattenHistory } from "@/lib/utils";

/* ── types ────────────────────────────────────────────────────────────────── */

type NodeKind = "stateful" | "stateless" | "derived";

interface GNode extends SimulationNodeDatum {
  id: string;
  name: string;
  kind: NodeKind;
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
const NODE_H = 32;
const NODE_PAD = 80; // collision radius — keeps nodes well apart

const kindStyle = (kind: NodeKind) =>
  kind === "stateful"
    ? { bg: "rgba(var(--c-amber-rgb),0.14)", border: "rgba(var(--c-amber-rgb),0.85)", text: "rgba(var(--c-amber-rgb),1)" }
    : { bg: "rgba(var(--c-blue-rgb),0.14)", border: "rgba(var(--c-blue-rgb),0.85)", text: "rgba(var(--c-blue-rgb),1)" };

const edgeColor = (dir: RawLink["direction"]) =>
  dir === "pos" ? "rgba(var(--c-pos-rgb),0.6)" : dir === "neg" ? "rgba(var(--c-neg-rgb),0.6)" : "rgba(160,160,180,0.4)";

const arrowId = (dir: RawLink["direction"]) =>
  dir === "pos" ? "ig-a-pos" : dir === "neg" ? "ig-a-neg" : "ig-a-neu";

/* ── component ────────────────────────────────────────────────────────────── */

export function ModelInfluenceGraph({
  history: rawHistory,
  stateful_parameters,
  parameters,
  gradientMatrix,
  title,
}: {
  history: Record<string, number[] | number[][]>;
  stateful_parameters: ParameterRead[];
  parameters: ParameterRead[];
  gradientMatrix?: Record<string, Record<string, number>>;
  title?: string;
}) {
  const svgRef = useRef<SVGSVGElement>(null);
  const gRef = useRef<SVGGElement>(null);
  const zb = useRef<ZoomBehavior<SVGSVGElement, unknown> | null>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const [pinned, setPinned] = useState<Map<string, { x: number; y: number; w?: number; h?: number }>>(new Map);
  const [downloading, setDownloading] = useState(false);
  const [showInfo, setShowInfo] = useState(false);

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
        const c = node.kind === "stateful" ? colAmber : colBlue;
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
    var isStateful=node.kind==='stateful';
    var nodeRgb=isStateful?v('--c-amber-rgb'):v('--c-blue-rgb');
    var bg='rgba('+nodeRgb+',0.14)',border='rgba('+nodeRgb+',0.85)';
    var fgRgb=v('--fg-rgb'),posRgb=v('--c-pos-rgb'),negRgb=v('--c-neg-rgb');
    var rels=LINKS.filter(function(l){return l.source===nodeId||l.target===nodeId;})
      .map(function(l){
        var isOutgoing=l.source===nodeId;
        var oid=isOutgoing?l.target:l.source,other=nodeById.get(oid);if(!other)return '';
        var oRgb=other.kind==='stateful'?v('--c-amber-rgb'):v('--c-blue-rgb');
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
      +'<span style="margin-left:4px;font-size:8px;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;padding:2px 6px;border-radius:4px;flex-shrink:0;background:'+bg+';color:'+border+'">'+( isStateful?'Names itself':'Computed')+'</span>'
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
        <span class="info-label">Node colour</span><span class="info-desc">Amber = names itself, so it carries its own past (e.g. AUM, headcount). Blue = worked out each step from others (e.g. interest rate, churn rate).</span>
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

    function addEdge(inp: string, tgt: string) {
      if (inp === tgt) return;
      const srcId = nameToId.get(inp);
      const tgtId = nameToId.get(tgt);
      if (!srcId || !tgtId) return;
      const key = `${srcId}→${tgtId}`;
      if (linkMap.has(key)) return;
      const corr = (h[inp] && h[tgt]) ? pearsonCorr(h[inp], h[tgt]) : 0;
      const rawGrad = gradientMatrix?.[tgt]?.[inp] ?? null;
      const influence = (rawGrad !== null && finite(rawGrad)) ? rawGrad : (h[inp] && h[tgt] ? olsSlope(h[inp], h[tgt]) : 0);
      const direction: RawLink["direction"] = influence > 0 ? "pos" : influence < 0 ? "neg" : "neutral";
      linkMap.set(key, { source: srcId, target: tgtId, direction, correlation: Math.abs(corr), influence });
    }

    // Edges from all parameter formulas
    for (const param of [...parameters, ...stateful_parameters]) {
      if (!param.operation) continue;
      const inputs = extractVarNames(param.operation, known);
      for (const inp of inputs) addEdge(inp, param.name);
    }

    const links = [...linkMap.values()];
    // Normalize influence per target → percentage of total absolute influence
    const targetTotals = new Map<string, number>();
    for (const l of links) targetTotals.set(l.target as string, (targetTotals.get(l.target as string) ?? 0) + Math.abs(l.influence));
    return links.map(l => {
      const total = targetTotals.get(l.target as string) ?? 0;
      return { ...l, influence: total > 0 ? (l.influence / total) * 100 : 0 };
    });
  }, [stateful_parameters, parameters, h, gradientMatrix]);

  /* force layout — run synchronously to convergence */
  const layoutNodes = useMemo<GNode[]>(() => {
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

  /* d3-zoom — re-attach when layout changes */
  useEffect(() => {
    const svgEl = svgRef.current;
    const gEl = gRef.current;
    if (!svgEl || !gEl) return;

    const svg = select<SVGSVGElement, unknown>(svgEl);
    const g = select<SVGGElement, unknown>(gEl);

    const zoom = d3zoom<SVGSVGElement, unknown>()
      .scaleExtent([0.08, 5])
      .on("zoom", ev => g.attr("transform", ev.transform.toString()));

    zb.current = zoom;
    svg.call(zoom).on("dblclick.zoom", null);

    requestAnimationFrame(() => {
      const bbox = gEl.getBBox();
      const w = svgEl.clientWidth || svgEl.getBoundingClientRect().width;
      const hh = svgEl.clientHeight || svgEl.getBoundingClientRect().height;
      if (bbox.width === 0 || bbox.height === 0 || w === 0 || hh === 0) return;
      const pad = 60;
      const s = Math.min((w - pad) / bbox.width, (hh - pad) / bbox.height, 1) * 0.9;
      const tx = (w - bbox.width * s) / 2 - bbox.x * s;
      const ty = (hh - bbox.height * s) / 2 - bbox.y * s;
      svg.call(zoom.transform, zoomIdentity.translate(tx, ty).scale(s));
    });

    return () => { svg.on(".zoom", null); };
  }, [layoutNodes]);

  if (stateful_parameters.length === 0 || parameters.length === 0) {
    return (
      <div className="flex items-center justify-center py-10 text-[12px]" style={{ color: "rgba(var(--fg-rgb),0.4)" }}>
        Add parameters with formulas to see the influence graph.
      </div>
    );
  }

  const nodeById = new Map(layoutNodes.map(n => [n.id, n]));
  const maxInfluence = Math.max(...glinks.map(l => Math.abs(l.influence)), 1e-9);

  return (
    <div className="w-full flex flex-col gap-2">
      <div
        ref={canvasRef}
        className="relative rounded-lg overflow-hidden"
        style={{ height: 420, border: "1px solid rgba(var(--fg-rgb),0.07)", background: "rgba(var(--fg-rgb),0.01)" }}
      >
        <svg ref={svgRef} width="100%" height="100%" style={{ display: "block", cursor: "grab" }}>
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
          </defs>
          <g ref={gRef}>
            {/* edges */}
            {glinks.map((link, i) => {
              const src = nodeById.get(link.source as string);
              const tgt = nodeById.get(link.target as string);
              if (!src || !tgt || src.x == null || tgt.x == null) return null;
              const dx = tgt.x! - src.x!;
              const dy = tgt.y! - src.y!;
              const dist = Math.sqrt(dx * dx + dy * dy) || 1;
              const ux = dx / dist;
              const uy = dy / dist;
              const x1 = src.x! + ux * (NODE_W / 2 + 4);
              const y1 = src.y! + uy * (NODE_H / 2 + 4);
              const x2 = tgt.x! - ux * (NODE_W / 2 + 10);
              const y2 = tgt.y! - uy * (NODE_H / 2 + 10);
              return (
                <line
                  key={i}
                  x1={x1} y1={y1} x2={x2} y2={y2}
                  stroke={edgeColor(link.direction)}
                  strokeWidth={1 + (Math.abs(link.influence) / maxInfluence) * 3}
                  markerEnd={`url(#${arrowId(link.direction)})`}
                />
              );
            })}
            {/* nodes */}
            {layoutNodes.map(node => {
              if (node.x == null || node.y == null) return null;
              const s = kindStyle(node.kind);
              const isActive = pinned.has(node.id);
              const label = node.name.length > 14 ? node.name.slice(0, 12) + "…" : node.name;
              const nw = Math.max(NODE_W, label.length * 7 + 24);
              return (
                <g
                  key={node.id}
                  data-node-id={node.id}
                  transform={`translate(${node.x - nw / 2},${node.y - NODE_H / 2})`}
                  style={{ cursor: "pointer" }}
                  onClick={e => {
                    e.stopPropagation();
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
                  <rect
                    width={nw} height={NODE_H} rx={6}
                    style={{ fill: s.bg, stroke: s.border, strokeWidth: isActive ? 2.5 : 2, filter: isActive ? "brightness(1.15)" : undefined }}
                  />
                  <text
                    x={nw / 2} y={NODE_H / 2 + 4}
                    textAnchor="middle"
                    fontSize="10"
                    fontWeight="700"
                    fontFamily="ui-sans-serif, system-ui, sans-serif"
                    style={{ fill: "rgba(var(--fg-rgb),0.9)" }}
                  >
                    {label}
                  </text>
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
                  const w = svgEl.clientWidth;
                  const hh = svgEl.clientHeight;
                  if (bbox.width === 0 || w === 0) return;
                  const pad = 60;
                  const s = Math.min((w - pad) / bbox.width, (hh - pad) / bbox.height, 1) * 0.9;
                  const tx = (w - bbox.width * s) / 2 - bbox.x * s;
                  const ty = (hh - bbox.height * s) / 2 - bbox.y * s;
                  svg.call(zb.current.transform, zoomIdentity.translate(tx, ty).scale(s));
                }
              }}
              className="w-6 h-6 rounded flex items-center justify-center text-[11px] font-bold transition-all select-none"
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
          const s = kindStyle(node.kind);
          const kindLabel = node.kind === "stateful" ? "Names itself" : "Computed";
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
          return (
            <div
              key={nodeId}
              data-label-for={nodeId}
              className="absolute z-30 rounded-xl shadow-xl select-none"
              style={{
                left: pos.x,
                top: pos.y,
                width: pos.w,
                height: pos.h,
                minWidth: 160,
                minHeight: 60,
                overflow: "auto",
                background: "var(--bg-overlay)",
                border: `1.5px solid ${s.border}`,
              }}
              onMouseMove={e => {
                const r = e.currentTarget.getBoundingClientRect();
                const E = 8;
                const l = e.clientX < r.left + E, r2 = e.clientX > r.right - E;
                const t = e.clientY < r.top + E,  b  = e.clientY > r.bottom - E;
                if (l && t) e.currentTarget.style.cursor = "nw-resize";
                else if (r2 && t) e.currentTarget.style.cursor = "ne-resize";
                else if (l && b) e.currentTarget.style.cursor = "sw-resize";
                else if (r2 && b) e.currentTarget.style.cursor = "se-resize";
                else if (l || r2) e.currentTarget.style.cursor = "ew-resize";
                else if (t || b) e.currentTarget.style.cursor = "ns-resize";
                else e.currentTarget.style.cursor = "grab";
              }}
              onMouseLeave={e => { e.currentTarget.style.cursor = "grab"; }}
              onPointerDown={e => {
                if ((e.target as HTMLElement).closest("button")) return;
                const el = e.currentTarget;
                const r = el.getBoundingClientRect();
                const E = 8;
                const nearL = e.clientX < r.left + E, nearR = e.clientX > r.right - E;
                const nearT = e.clientY < r.top + E,  nearB = e.clientY > r.bottom - E;
                const isResize = nearL || nearR || nearT || nearB;
                e.preventDefault();
                el.setPointerCapture(e.pointerId);
                const startX = e.clientX, startY = e.clientY;
                const startW = r.width, startH = r.height;
                const startPX = pos.x, startPY = pos.y;
                const onMove = (me: PointerEvent) => {
                  const dx = me.clientX - startX, dy = me.clientY - startY;
                  if (!isResize) {
                    setPinned(prev => { const n = new Map(prev); const c = prev.get(nodeId)!; n.set(nodeId, { ...c, x: startPX + dx, y: startPY + dy }); return n; });
                  } else {
                    setPinned(prev => {
                      const n = new Map(prev); const c = prev.get(nodeId)!;
                      let x = c.x, y = c.y, w = startW, h = startH;
                      if (nearR) w = Math.max(160, startW + dx);
                      if (nearL) { w = Math.max(160, startW - dx); x = startPX + startW - w; }
                      if (nearB) h = Math.max(60, startH + dy);
                      if (nearT) { h = Math.max(60, startH - dy); y = startPY + startH - h; }
                      n.set(nodeId, { x, y, w, h });
                      return n;
                    });
                  }
                };
                const onUp = () => {
                  el.removeEventListener("pointermove", onMove as EventListener);
                  el.removeEventListener("pointerup", onUp);
                };
                el.addEventListener("pointermove", onMove as EventListener);
                el.addEventListener("pointerup", onUp);
              }}
            >
              <div
                className="flex items-center gap-2 px-3 pt-2.5 pb-2"
                style={{ borderBottom: "1px solid rgba(var(--fg-rgb),0.07)" }}
              >
                <span className="text-[11px] font-bold leading-tight" style={{ color: "rgba(var(--fg-rgb),0.92)" }}>{node.name}</span>
                <span className="ml-1 text-[8px] font-bold uppercase tracking-widest px-1.5 py-0.5 rounded flex-shrink-0" style={{ background: s.bg, color: s.border }}>{kindLabel}</span>
                <button
                  className="ml-auto flex-shrink-0 w-5 h-5 flex items-center justify-center rounded text-[13px] font-bold transition-colors hover:bg-white/10"
                  style={{ color: "rgba(var(--fg-rgb),0.4)" }}
                  onClick={e => {
                    e.stopPropagation();
                    setPinned(prev => { const next = new Map(prev); next.delete(nodeId); return next; });
                  }}
                >×</button>
              </div>
              {relations.length > 0 ? (
                <div className="flex flex-col px-3 py-2 gap-1.5">
                  {relations.map((r, i) => {
                    const rs = kindStyle(r.other!.kind);
                    const displayVal = finite(r.influence) ? r.influence : null;
                    const col = displayVal != null && displayVal !== 0
                      ? (displayVal > 0 ? "rgba(var(--c-pos-rgb),1)" : "rgba(var(--c-neg-rgb),1)")
                      : "rgba(160,160,180,0.7)";
                    return (
                      <div key={i} className="flex items-center gap-2 min-w-0">
                        <span className="w-2 h-2 rounded-full flex-shrink-0" style={{ background: col }} />
                        <div className="flex flex-col min-w-0 gap-0.5">
                          <span className="text-[10px] font-semibold truncate" style={{ color: rs.border }}>{r.other!.name}</span>
                          <span
                            className="text-[8px] font-bold uppercase tracking-wider px-1.5 py-px rounded w-fit"
                            style={r.isOutgoing
                              ? { background: "rgba(var(--c-pos-rgb),0.12)", color: "rgba(var(--c-pos-rgb),0.9)" }
                              : { background: "rgba(var(--fg-rgb),0.07)", color: "rgba(var(--fg-rgb),0.45)" }}
                          >
                            {r.isOutgoing ? "influences" : "influenced by"}
                          </span>
                        </div>
                        <div className="ml-auto flex flex-col items-end gap-0.5 flex-shrink-0">
                          <span className="text-[10px] font-mono font-bold leading-none" style={{ color: col }}>
                            {displayVal == null
                              ? "—"
                              : displayVal !== 0
                                ? `${displayVal > 0 ? "+" : "−"}${Math.abs(displayVal).toFixed(1)}%`
                                : "0%"}
                          </span>
                          <span className="text-[8px] font-mono leading-none" style={{ color: "rgba(var(--fg-rgb),0.30)" }}>
                            r={`${(r.correlation * 100).toFixed(0)}%`}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="px-3 pb-2.5 pt-1 text-[9px]" style={{ color: "rgba(var(--fg-rgb),0.35)" }}>No connections</div>
              )}
            </div>
          );
        })}
      </div>

      {/* legend */}
      <div className="flex items-center flex-wrap gap-3 px-1">
        <Dot color="rgba(var(--c-amber-rgb),0.8)" label="names itself" square />
        <Dot color="rgba(var(--c-blue-rgb),0.8)" label="computed" square />
        <ArrowDot color="rgba(52,211,153,0.75)" label="positive" />
        <ArrowDot color="rgba(248,113,113,0.75)" label="negative" />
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
