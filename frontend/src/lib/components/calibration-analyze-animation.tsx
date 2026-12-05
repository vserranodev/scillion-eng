"use client";

import { useEffect, useState } from "react";

const _styleId = "dv-calib-anim-v2";
if (typeof document !== "undefined" && !document.getElementById(_styleId)) {
  const s = document.createElement("style");
  s.id = _styleId;
  s.textContent = `
    @keyframes dvCalibIn {
      from { opacity: 0; transform: translateY(6px); }
      to   { opacity: 1; transform: translateY(0); }
    }
    @keyframes dvCalibFadeIn {
      from { opacity: 0; }
      to   { opacity: 1; }
    }
    @keyframes dvNodePulse {
      0%, 100% { opacity: 0.22; }
      50%       { opacity: 1; }
    }
    @keyframes dvEdgePulse {
      0%, 100% { opacity: 0.08; }
      50%       { opacity: 0.55; }
    }
    @keyframes dvCenterGlow {
      0%, 100% { r: 7; opacity: 0.4; }
      50%       { r: 11; opacity: 0.85; }
    }
  `;
  document.head.appendChild(s);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const AnimateMotion = "animateMotion" as any;

// ── Layout constants ──────────────────────────────────────────────────────────
const W = 340;
const H = 120;

const PARAMS = [
  { x: 28, y: 30, label: "α" },
  { x: 28, y: 60, label: "β" },
  { x: 28, y: 90, label: "γ" },
];

const STEPS = [
  { x: 110, y: 60 },
  { x: 155, y: 60 },
  { x: 200, y: 60 },
];

const OBS = [
  { x: 312, y: 38, label: "y₁" },
  { x: 312, y: 82, label: "y₂" },
];

type Edge = { path: string; dur: number; delay: number };

const fwd: Edge[] = [
  { path: `M ${PARAMS[0].x},${PARAMS[0].y} C 68,${PARAMS[0].y} 88,${STEPS[0].y} ${STEPS[0].x},${STEPS[0].y}`, dur: 1.9, delay: 0 },
  { path: `M ${PARAMS[1].x},${PARAMS[1].y} L ${STEPS[0].x},${STEPS[0].y}`, dur: 1.9, delay: 0.3 },
  { path: `M ${PARAMS[2].x},${PARAMS[2].y} C 68,${PARAMS[2].y} 88,${STEPS[0].y} ${STEPS[0].x},${STEPS[0].y}`, dur: 1.9, delay: 0.6 },
  { path: `M ${STEPS[0].x},${STEPS[0].y} L ${STEPS[1].x},${STEPS[1].y}`, dur: 1.9, delay: 0.55 },
  { path: `M ${STEPS[1].x},${STEPS[1].y} L ${STEPS[2].x},${STEPS[2].y}`, dur: 1.9, delay: 0.85 },
  { path: `M ${STEPS[2].x},${STEPS[2].y} C 240,${STEPS[2].y} 278,${OBS[0].y} ${OBS[0].x},${OBS[0].y}`, dur: 1.9, delay: 1.1 },
  { path: `M ${STEPS[2].x},${STEPS[2].y} C 240,${STEPS[2].y} 278,${OBS[1].y} ${OBS[1].x},${OBS[1].y}`, dur: 1.9, delay: 1.3 },
];

const bwd: Edge[] = [
  { path: `M ${OBS[0].x},${OBS[0].y} C 278,${OBS[0].y} 240,${STEPS[2].y} ${STEPS[2].x},${STEPS[2].y}`, dur: 2.1, delay: 0 },
  { path: `M ${OBS[1].x},${OBS[1].y} C 278,${OBS[1].y} 240,${STEPS[2].y} ${STEPS[2].x},${STEPS[2].y}`, dur: 2.1, delay: 0.2 },
  { path: `M ${STEPS[2].x},${STEPS[2].y} L ${STEPS[1].x},${STEPS[1].y}`, dur: 2.1, delay: 0.5 },
  { path: `M ${STEPS[1].x},${STEPS[1].y} L ${STEPS[0].x},${STEPS[0].y}`, dur: 2.1, delay: 0.8 },
  { path: `M ${STEPS[0].x},${STEPS[0].y} C 88,${STEPS[0].y} 68,${PARAMS[0].y} ${PARAMS[0].x},${PARAMS[0].y}`, dur: 2.1, delay: 1.1 },
  { path: `M ${STEPS[0].x},${STEPS[0].y} L ${PARAMS[1].x},${PARAMS[1].y}`, dur: 2.1, delay: 1.3 },
  { path: `M ${STEPS[0].x},${STEPS[0].y} C 88,${STEPS[0].y} 68,${PARAMS[2].y} ${PARAMS[2].x},${PARAMS[2].y}`, dur: 2.1, delay: 1.5 },
];

const PHASES = [
  { label: "Simulating",      sub: "Propagating state through each time step" },
  { label: "Backpropagating", sub: "Tracing gradients through the causal chain" },
  { label: "Solving",         sub: "Computing joint adjustments across parameters" },
];

const allPaths = [...fwd.map(e => e.path), ...bwd.map(e => e.path)];

export function CalibrationAnalyzeAnimation() {
  const [phase, setPhase] = useState(0);

  useEffect(() => {
    const id = setInterval(() => setPhase(p => (p + 1) % 3), 2800);
    return () => clearInterval(id);
  }, []);

  const isFwd     = phase === 0;
  const isBwd     = phase === 1;
  const isSolving = phase === 2;

  const amber  = "rgba(var(--c-amber-rgb),1)";
  const violet = "rgba(160,120,255,1)";

  return (
    /* Full-viewport backdrop — subtle blur so the page content bleeds through */
    <div style={{
      position: "fixed",
      inset: 0,
      zIndex: 9999,
      display: "flex",
      flexDirection: "column",
      alignItems: "center",
      justifyContent: "center",
      backdropFilter: "blur(6px)",
      WebkitBackdropFilter: "blur(6px)",
      background: "rgba(0,0,0,0.55)",
      animation: "dvCalibFadeIn 0.3s ease both",
    }}>

      {/* Centered content — no card, no border, just the graph and labels */}
      <div style={{ animation: "dvCalibIn 0.4s ease both", textAlign: "center" }}>

        {/* Section labels */}
        <div style={{
          display: "flex",
          justifyContent: "space-between",
          width: "100%",
          maxWidth: 340,
          marginBottom: 8,
          padding: "0 4px",
        }}>
          {["PARAMS", "TIME STEPS", "OBSERVED"].map(lbl => (
            <span key={lbl} style={{
              fontSize: 9, letterSpacing: "0.09em", fontFamily: "monospace",
              color: "rgba(255,255,255,0.45)", userSelect: "none",
            }}>
              {lbl}
            </span>
          ))}
        </div>

        {/* Graph */}
        <svg width="340" height={H} viewBox={`0 0 ${W} ${H}`} style={{ display: "block" }}>
          <defs>
            <filter id="dv-glow-a" x="-100%" y="-100%" width="300%" height="300%">
              <feGaussianBlur stdDeviation="3" result="b"/>
              <feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge>
            </filter>
            <filter id="dv-glow-v" x="-100%" y="-100%" width="300%" height="300%">
              <feGaussianBlur stdDeviation="2.5" result="b"/>
              <feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge>
            </filter>
          </defs>

          {/* Ghost edges */}
          {allPaths.map((d, i) => (
            <path key={i} d={d} fill="none"
              stroke="rgba(255,255,255,0.12)" strokeWidth="1.2" />
          ))}

          {/* Solve: pulsing edges */}
          {isSolving && allPaths.map((d, i) => (
            <path key={`sp-${i}`} d={d} fill="none"
              stroke="rgba(var(--c-amber-rgb),0.45)" strokeWidth="1.4"
              style={{ animation: `dvEdgePulse ${1.2 + (i % 3) * 0.2}s ${i * 0.07}s ease-in-out infinite` }}
            />
          ))}

          {/* Forward particles */}
          {isFwd && fwd.map((e, i) => (
            <g key={`fwd-${i}`} style={{ filter: "url(#dv-glow-a)" }}>
              <circle r="3.5" fill={amber} opacity="0.92">
                <AnimateMotion path={e.path} dur={`${e.dur}s`}
                  begin={`${e.delay}s`} repeatCount="indefinite" calcMode="easeInOut" />
              </circle>
            </g>
          ))}

          {/* Backward particles */}
          {isBwd && bwd.map((e, i) => (
            <g key={`bwd-${i}`} style={{ filter: "url(#dv-glow-v)" }}>
              <circle r="3" fill={violet} opacity="0.88">
                <AnimateMotion path={e.path} dur={`${e.dur}s`}
                  begin={`${e.delay}s`} repeatCount="indefinite" calcMode="easeInOut" />
              </circle>
            </g>
          ))}

          {/* Param nodes */}
          {PARAMS.map((n, i) => (
            <g key={`p-${i}`}>
              <circle cx={n.x} cy={n.y} r="9"
                fill={isSolving ? "rgba(var(--c-amber-rgb),0.14)" : "rgba(255,255,255,0.07)"}
                stroke={isSolving ? "rgba(var(--c-amber-rgb),0.65)" : isBwd ? "rgba(160,120,255,0.55)" : "rgba(255,255,255,0.25)"}
                strokeWidth="1.3"
                style={isSolving ? { animation: `dvNodePulse 1.1s ${i * 0.15}s ease-in-out infinite` } : undefined}
              />
              <text x={n.x} y={n.y + 0.5} textAnchor="middle" dominantBaseline="middle"
                fill="rgba(255,255,255,0.7)"
                style={{ fontSize: 8, fontFamily: "monospace" }}
              >{n.label}</text>
            </g>
          ))}

          {/* Step nodes */}
          {STEPS.map((n, i) => (
            <circle key={`s-${i}`} cx={n.x} cy={n.y} r="7"
              fill={isSolving ? "rgba(var(--c-amber-rgb),0.18)" : isBwd ? "rgba(160,120,255,0.10)" : "rgba(255,255,255,0.07)"}
              stroke={isSolving ? "rgba(var(--c-amber-rgb),0.7)" : isBwd ? "rgba(160,120,255,0.5)" : "rgba(255,255,255,0.22)"}
              strokeWidth="1.3"
              style={isSolving ? { animation: `dvNodePulse 1.1s ${i * 0.18}s ease-in-out infinite` } : undefined}
            />
          ))}

          {/* Obs nodes */}
          {OBS.map((n, i) => (
            <g key={`o-${i}`}>
              <circle cx={n.x} cy={n.y} r="9"
                fill={isSolving ? "rgba(var(--c-amber-rgb),0.14)" : "rgba(255,255,255,0.07)"}
                stroke={isSolving ? "rgba(var(--c-amber-rgb),0.65)" : isFwd ? "rgba(var(--c-amber-rgb),0.5)" : "rgba(255,255,255,0.25)"}
                strokeWidth="1.3"
                style={isSolving ? { animation: `dvNodePulse 1.1s ${i * 0.2}s ease-in-out infinite` } : undefined}
              />
              <text x={n.x} y={n.y + 0.5} textAnchor="middle" dominantBaseline="middle"
                fill="rgba(255,255,255,0.7)"
                style={{ fontSize: 8, fontFamily: "monospace" }}
              >{n.label}</text>
            </g>
          ))}

          {/* Solve: center orb */}
          {isSolving && (
            <g style={{ filter: "url(#dv-glow-a)" }}>
              <circle cx={STEPS[1].x} cy={STEPS[1].y} r="7"
                fill="rgba(var(--c-amber-rgb),0.6)"
                style={{ animation: "dvCenterGlow 1.3s ease-in-out infinite" }}
              />
            </g>
          )}
        </svg>

        {/* Phase progress pills */}
        <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 6, marginTop: 20 }}>
          {PHASES.map((_, i) => (
            <div key={i} style={{
              height: 3,
              width: i === phase ? 20 : 5,
              borderRadius: 99,
              background: i === phase
                ? "rgba(var(--c-amber-rgb),0.85)"
                : "rgba(255,255,255,0.2)",
              transition: "width 0.35s cubic-bezier(.4,0,.2,1), background 0.35s ease",
            }} />
          ))}
        </div>

        {/* Phase label */}
        <div key={phase} style={{ marginTop: 14, animation: "dvCalibIn 0.35s ease both" }}>
          <p style={{
            margin: 0,
            fontSize: 13,
            fontWeight: 600,
            color: "rgba(var(--c-amber-rgb),0.9)",
            letterSpacing: "0.01em",
          }}>
            {PHASES[phase].label}
          </p>
          <p style={{
            margin: "4px 0 0",
            fontSize: 11,
            color: "rgba(255,255,255,0.6)",
          }}>
            {PHASES[phase].sub}
          </p>
        </div>

      </div>
    </div>
  );
}
