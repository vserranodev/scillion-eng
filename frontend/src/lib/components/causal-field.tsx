"use client";

/**
 * CausalField — an ambient, living canvas of nodes (parameters) linked by
 * causal edges, with signal pulses propagating along them. It is the Scillion
 * influence-graph idea rendered as motion: the page breathes from first paint.
 *
 * Pure canvas + requestAnimationFrame (GPU-friendly), DPR-aware, theme-aware
 * (reads CSS custom properties), pauses when off-screen or tab-hidden, and
 * renders a single static frame under `prefers-reduced-motion`.
 */

import { useEffect, useRef } from "react";

type Node = {
  // position in a centred unit cube [-1, 1]^3 — projected to screen each frame
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  r: number;
  hue: string;
  phase: number;
  hub: boolean;
};

type Pulse = { a: number; b: number; t: number; speed: number };

export function CausalField({ className = "" }: { className?: string }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const reduced = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;

    const readVars = () => {
      const styles = getComputedStyle(document.documentElement);
      return {
        accent: styles.getPropertyValue("--accent-rgb").trim() || "212,168,67",
        indigo: "129,140,248",
        fg: styles.getPropertyValue("--fg-rgb").trim() || "228,229,234",
      };
    };
    let palette = readVars();

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    let width = 0;
    let height = 0;
    let nodes: Node[] = [];
    let pulses: Pulse[] = [];

    const nodeCount = () =>
      Math.max(44, Math.min(120, Math.floor((width * height) / 14000)));
    const linkDist = () => 0.6; // in unit-cube space (rotation-invariant)

    const seed = () => {
      const count = nodeCount();
      nodes = Array.from({ length: count }, () => {
        const hub = Math.random() < 0.14; // a few prominent hub nodes
        return {
          x: Math.random() * 2 - 1,
          y: Math.random() * 2 - 1,
          z: Math.random() * 2 - 1,
          vx: (Math.random() - 0.5) * 0.0026,
          vy: (Math.random() - 0.5) * 0.0026,
          vz: (Math.random() - 0.5) * 0.0026,
          r: hub ? 3.2 + Math.random() * 2.4 : 1.5 + Math.random() * 2.2,
          hue: Math.random() < 0.78 ? palette.accent : palette.indigo,
          phase: Math.random() * Math.PI * 2,
          hub,
        };
      });
      pulses = [];
    };

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      width = rect.width;
      height = rect.height;
      canvas.width = Math.max(1, Math.floor(width * dpr));
      canvas.height = Math.max(1, Math.floor(height * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      seed();
    };

    let time = 0;

    const step = (delta: number) => {
      time += delta;
      ctx.clearRect(0, 0, width, height);

      const count = nodes.length;
      const cx = width / 2;
      const cy = height / 2;
      const scale = Math.min(width, height) * 0.52;
      const focal = 1.9; // camera distance in unit-cube units (lower = stronger perspective)

      // autonomous camera orbit — yaw around Y, an oscillating tilt around X.
      // This is what makes the cloud read as a volume rather than a plane.
      const yaw = time * 0.00013;
      const pitch = 0.36 + Math.sin(time * 0.00014) * 0.18;
      const cosY = Math.cos(yaw), sinY = Math.sin(yaw);
      const cosX = Math.cos(pitch), sinX = Math.sin(pitch);

      // Project every node from the unit cube to the screen (with perspective).
      // px/py = screen position · ps = perspective scale (near > far) · pd = depth 0..1 (near = 1).
      const px = new Array<number>(count);
      const py = new Array<number>(count);
      const ps = new Array<number>(count);
      const pd = new Array<number>(count);
      for (let i = 0; i < count; i++) {
        const node = nodes[i];
        node.x += node.vx; if (node.x < -1 || node.x > 1) node.vx *= -1;
        node.y += node.vy; if (node.y < -1 || node.y > 1) node.vy *= -1;
        node.z += node.vz; if (node.z < -1 || node.z > 1) node.vz *= -1;
        // rotate about Y, then about X
        const rx = node.x * cosY - node.z * sinY;
        const rzY = node.x * sinY + node.z * cosY;
        const ry = node.y * cosX - rzY * sinX;
        const rz = node.y * sinX + rzY * cosX;
        const persp = focal / (focal + rz);
        px[i] = cx + rx * persp * scale;
        py[i] = cy + ry * persp * scale;
        ps[i] = persp;
        pd[i] = Math.max(0, Math.min(1, (1 - rz) / 2));
      }

      // causal edges — 3D proximity (rotation-invariant), depth-faded, perspective-weighted
      const maxDist = linkDist();
      for (let i = 0; i < count; i++) {
        for (let j = i + 1; j < count; j++) {
          const a = nodes[i];
          const b = nodes[j];
          const dx = a.x - b.x;
          const dy = a.y - b.y;
          const dz = a.z - b.z;
          const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
          if (dist < maxDist) {
            const proximity = 1 - dist / maxDist;
            const depth = (pd[i] + pd[j]) / 2;
            const alpha = proximity * 0.58 * (0.36 + 0.64 * depth);
            const hueLine = a.hub || b.hub ? palette.accent : palette.fg;
            ctx.strokeStyle = `rgba(${hueLine}, ${alpha.toFixed(3)})`;
            ctx.lineWidth = (a.hub || b.hub ? 1.1 : 0.85) * ((ps[i] + ps[j]) / 2);
            ctx.beginPath();
            ctx.moveTo(px[i], py[i]);
            ctx.lineTo(px[j], py[j]);
            ctx.stroke();
          }
        }
      }

      // occasionally launch a signal pulse along an edge (3D proximity)
      if (!reduced && pulses.length < 28 && Math.random() < 0.2) {
        const from = Math.floor(Math.random() * count);
        let to = -1;
        let bestPick = Infinity;
        for (let j = 0; j < count; j++) {
          if (j === from) continue;
          const dx = nodes[from].x - nodes[j].x;
          const dy = nodes[from].y - nodes[j].y;
          const dz = nodes[from].z - nodes[j].z;
          const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
          if (dist < maxDist && Math.random() < 0.4 && dist < bestPick) {
            bestPick = dist;
            to = j;
          }
        }
        if (to >= 0) {
          pulses.push({ a: from, b: to, t: 0, speed: 0.012 + Math.random() * 0.018 });
        }
      }

      // advance + draw pulses — projected, additive light, with a trailing tail
      pulses = pulses.filter((p) => p.t < 1);
      ctx.globalCompositeOperation = "lighter";
      for (const pulse of pulses) {
        pulse.t += pulse.speed;
        const ai = pulse.a, bi = pulse.b;
        if (ai >= count || bi >= count) continue;
        const persp = (ps[ai] + ps[bi]) / 2;
        const x = px[ai] + (px[bi] - px[ai]) * pulse.t;
        const y = py[ai] + (py[bi] - py[ai]) * pulse.t;
        const tailT = Math.max(0, pulse.t - 0.12);
        const tx = px[ai] + (px[bi] - px[ai]) * tailT;
        const ty = py[ai] + (py[bi] - py[ai]) * tailT;
        const tail = ctx.createLinearGradient(tx, ty, x, y);
        tail.addColorStop(0, `rgba(${palette.accent}, 0)`);
        tail.addColorStop(1, `rgba(${palette.accent}, 0.5)`);
        ctx.strokeStyle = tail;
        ctx.lineWidth = 2 * persp;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(tx, ty);
        ctx.lineTo(x, y);
        ctx.stroke();
        const gr = 10 * persp;
        const glow = ctx.createRadialGradient(x, y, 0, x, y, gr);
        glow.addColorStop(0, `rgba(${palette.accent}, 0.9)`);
        glow.addColorStop(1, `rgba(${palette.accent}, 0)`);
        ctx.fillStyle = glow;
        ctx.beginPath();
        ctx.arc(x, y, gr, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = `rgba(255, 250, 235, 0.95)`;
        ctx.beginPath();
        ctx.arc(x, y, 1.8 * persp, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalCompositeOperation = "source-over";

      // draw nodes back-to-front (painter's algorithm), perspective-sized, depth-fogged
      const order = Array.from({ length: count }, (_, i) => i).sort((i, j) => pd[i] - pd[j]);
      for (const i of order) {
        const node = nodes[i];
        const persp = ps[i];
        const fog = 0.36 + 0.64 * pd[i];
        const rr = node.r * persp;
        const twinkle = 0.5 + 0.5 * Math.sin(time * 0.001 + node.phase);
        const glowRadius = rr * (node.hub ? 4.2 : 3.6);
        const glow = ctx.createRadialGradient(px[i], py[i], 0, px[i], py[i], glowRadius);
        glow.addColorStop(0, `rgba(${node.hue}, ${((0.55 + 0.45 * twinkle) * fog).toFixed(3)})`);
        glow.addColorStop(1, `rgba(${node.hue}, 0)`);
        ctx.fillStyle = glow;
        ctx.beginPath();
        ctx.arc(px[i], py[i], glowRadius, 0, Math.PI * 2);
        ctx.fill();
        // hub ring
        if (node.hub) {
          ctx.strokeStyle = `rgba(${node.hue}, ${((0.3 + 0.25 * twinkle) * fog).toFixed(3)})`;
          ctx.lineWidth = 1 * persp;
          ctx.beginPath();
          ctx.arc(px[i], py[i], rr + 3.5 * persp, 0, Math.PI * 2);
          ctx.stroke();
        }
        // solid core
        ctx.fillStyle = `rgba(${node.hue}, ${((node.hub ? 1 : 0.9) * fog).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(px[i], py[i], rr, 0, Math.PI * 2);
        ctx.fill();
      }
    };

    let raf = 0;
    let last = performance.now();
    let running = false;

    const loop = (ts: number) => {
      const delta = Math.min(34, ts - last);
      last = ts;
      step(delta);
      raf = requestAnimationFrame(loop);
    };

    const start = () => {
      if (running || reduced) return;
      running = true;
      last = performance.now();
      raf = requestAnimationFrame(loop);
    };
    const stop = () => {
      running = false;
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
    };

    resize();
    if (reduced) {
      // single static frame
      step(0);
    } else {
      start();
    }

    // pause when scrolled out of view
    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) start();
          else stop();
        });
      },
      { threshold: 0 },
    );
    observer.observe(canvas);

    // pause when tab hidden
    const onVisibility = () => {
      if (document.hidden) stop();
      else start();
    };
    document.addEventListener("visibilitychange", onVisibility);

    const onResize = () => {
      palette = readVars();
      resize();
    };
    window.addEventListener("resize", onResize);

    return () => {
      stop();
      observer.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("resize", onResize);
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      className={className}
      aria-hidden
      style={{ width: "100%", height: "100%", display: "block" }}
    />
  );
}
