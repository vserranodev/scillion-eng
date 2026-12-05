"use client";

/**
 * Landing motion primitives — Apple-style scroll choreography, built on native
 * CSS transforms + IntersectionObserver. No animation library; GPU-composited
 * (transform/opacity/filter only) for 60fps. Every effect degrades to static
 * under `prefers-reduced-motion`.
 */

import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";

/* ── shared reduced-motion hook ─────────────────────────────────────────── */
function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReduced(query.matches);
    const onChange = () => setReduced(query.matches);
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);
  return reduced;
}

/* ── Reveal ──────────────────────────────────────────────────────────────
 * Fades + lifts + de-blurs a block as it enters the viewport, once.
 */
export function Reveal({
  children,
  delay = 0,
  y = 24,
  blur = 8,
  className = "",
  as: Tag = "div",
}: {
  children: ReactNode;
  delay?: number;
  y?: number;
  blur?: number;
  className?: string;
  as?: "div" | "section" | "header" | "li" | "span";
}) {
  const ref = useRef<HTMLElement | null>(null);
  const [shown, setShown] = useState(false);
  const reduced = usePrefersReducedMotion();

  useEffect(() => {
    if (reduced) {
      setShown(true);
      return;
    }
    const node = ref.current;
    if (!node) return;
    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            setShown(true);
            observer.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.12, rootMargin: "0px 0px -8% 0px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [reduced]);

  const style: CSSProperties = reduced
    ? {}
    : {
        opacity: shown ? 1 : 0,
        transform: shown ? "translate3d(0,0,0)" : `translate3d(0,${y}px,0)`,
        filter: shown ? "blur(0px)" : `blur(${blur}px)`,
        transition:
          "opacity 0.9s cubic-bezier(0.16,1,0.3,1), transform 0.9s cubic-bezier(0.16,1,0.3,1), filter 0.9s cubic-bezier(0.16,1,0.3,1)",
        transitionDelay: `${delay}ms`,
        willChange: "opacity, transform, filter",
      };

  const Component: React.ElementType = Tag;
  return (
    <Component ref={ref as never} className={className} style={style}>
      {children}
    </Component>
  );
}

/* ── Stagger ─────────────────────────────────────────────────────────────
 * Reveals direct children in a cascade once the group enters the viewport.
 */
export function Stagger({
  children,
  step = 90,
  y = 22,
  className = "",
  style,
}: {
  children: ReactNode[];
  step?: number;
  y?: number;
  className?: string;
  style?: CSSProperties;
}) {
  return (
    <div className={className} style={style}>
      {children.map((child, index) => (
        <Reveal key={index} delay={index * step} y={y}>
          {child}
        </Reveal>
      ))}
    </div>
  );
}

/* ── Parallax ────────────────────────────────────────────────────────────
 * Translates a layer against scroll. `speed` > 0 moves slower than content
 * (recedes); < 0 moves faster (approaches). rAF-throttled.
 */
export function Parallax({
  children,
  speed = 0.2,
  className = "",
  style,
}: {
  children: ReactNode;
  speed?: number;
  className?: string;
  style?: CSSProperties;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const reduced = usePrefersReducedMotion();

  useEffect(() => {
    if (reduced) return;
    const node = ref.current;
    if (!node) return;
    let frame = 0;

    const update = () => {
      frame = 0;
      const rect = node.getBoundingClientRect();
      const viewportCenter = window.innerHeight / 2;
      const distanceFromCenter = rect.top + rect.height / 2 - viewportCenter;
      const offset = -distanceFromCenter * speed;
      node.style.transform = `translate3d(0, ${offset.toFixed(2)}px, 0)`;
    };

    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };

    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [speed, reduced]);

  return (
    <div
      ref={ref}
      className={className}
      style={{ willChange: "transform", ...style }}
    >
      {children}
    </div>
  );
}

/* ── HeroScroll ──────────────────────────────────────────────────────────
 * The Apple "depth" move: as the user scrolls past the hero, it scales down
 * slightly, fades, and lifts — handing off to the content below.
 */
export function HeroScroll({
  children,
  className = "",
}: {
  children: ReactNode;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const reduced = usePrefersReducedMotion();

  useEffect(() => {
    if (reduced) return;
    const node = ref.current;
    if (!node) return;
    let frame = 0;

    const update = () => {
      frame = 0;
      const scrolled = window.scrollY;
      const viewport = window.innerHeight;
      // progress 0 → 1 across the first viewport of scroll
      const progress = Math.min(Math.max(scrolled / (viewport * 0.85), 0), 1);
      const scale = 1 - progress * 0.06;
      const translate = progress * -40;
      const opacity = 1 - progress * 0.9;
      node.style.transform = `translate3d(0, ${translate.toFixed(2)}px, 0) scale(${scale.toFixed(4)})`;
      node.style.opacity = opacity.toFixed(3);
    };

    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };

    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [reduced]);

  return (
    <div
      ref={ref}
      className={className}
      style={{ willChange: "transform, opacity", transformOrigin: "center top" }}
    >
      {children}
    </div>
  );
}

/* ── Counter ─────────────────────────────────────────────────────────────
 * Counts up to `to` once it scrolls into view. Eased, GPU-cheap (text only).
 */
export function Counter({
  to,
  duration = 1600,
  decimals = 0,
  prefix = "",
  suffix = "",
  className = "",
}: {
  to: number;
  duration?: number;
  decimals?: number;
  prefix?: string;
  suffix?: string;
  className?: string;
}) {
  const ref = useRef<HTMLSpanElement | null>(null);
  const [value, setValue] = useState(0);
  const reduced = usePrefersReducedMotion();

  useEffect(() => {
    if (reduced) { setValue(to); return; }
    const node = ref.current;
    if (!node) return;
    let frame = 0;
    let start = 0;
    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (!entry.isIntersecting) return;
          observer.unobserve(entry.target);
          const tick = (now: number) => {
            if (!start) start = now;
            const progress = Math.min((now - start) / duration, 1);
            const eased = 1 - Math.pow(1 - progress, 3); // easeOutCubic
            setValue(to * eased);
            if (progress < 1) frame = requestAnimationFrame(tick);
          };
          frame = requestAnimationFrame(tick);
        });
      },
      { threshold: 0.4 },
    );
    observer.observe(node);
    return () => { observer.disconnect(); if (frame) cancelAnimationFrame(frame); };
  }, [to, duration, reduced]);

  const formatted = value.toLocaleString("en-US", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
  return <span ref={ref} className={className}>{prefix}{formatted}{suffix}</span>;
}

/* ── Tilt ────────────────────────────────────────────────────────────────
 * Subtle mouse-driven 3D tilt for a showcase element (e.g. the product frame).
 * Recenters on leave; disabled under reduced motion / touch.
 */
export function Tilt({
  children,
  max = 6,
  className = "",
  style,
}: {
  children: ReactNode;
  max?: number;
  className?: string;
  style?: CSSProperties;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const reduced = usePrefersReducedMotion();

  const onMove = (e: React.PointerEvent) => {
    if (reduced || e.pointerType !== "mouse") return;
    const node = ref.current;
    if (!node) return;
    const rect = node.getBoundingClientRect();
    const px = (e.clientX - rect.left) / rect.width - 0.5;
    const py = (e.clientY - rect.top) / rect.height - 0.5;
    node.style.transform = `perspective(1400px) rotateX(${(-py * max).toFixed(2)}deg) rotateY(${(px * max).toFixed(2)}deg)`;
  };
  const reset = () => {
    const node = ref.current;
    if (node) node.style.transform = "perspective(1400px) rotateX(0deg) rotateY(0deg)";
  };

  return (
    <div
      ref={ref}
      className={className}
      style={{ transition: "transform 0.4s cubic-bezier(0.16,1,0.3,1)", transformStyle: "preserve-3d", willChange: "transform", ...style }}
      onPointerMove={onMove}
      onPointerLeave={reset}
    >
      {children}
    </div>
  );
}

/* ── ScrollProgress ──────────────────────────────────────────────────────
 * Thin gold progress bar pinned to the top of the page.
 */
export function ScrollProgress() {
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    let frame = 0;

    const update = () => {
      frame = 0;
      const doc = document.documentElement;
      const max = doc.scrollHeight - doc.clientHeight;
      const progress = max > 0 ? window.scrollY / max : 0;
      node.style.transform = `scaleX(${progress.toFixed(4)})`;
    };

    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };

    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);

  return (
    <div
      className="fixed top-0 left-0 right-0 z-50 h-[2px] origin-left"
      style={{
        transform: "scaleX(0)",
        background:
          "linear-gradient(90deg, transparent, var(--accent) 50%, transparent)",
        boxShadow: "0 0 12px rgba(var(--accent-rgb),0.5)",
        willChange: "transform",
      }}
      ref={ref}
    />
  );
}
