"use client";

import {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
  useRef,
  type ReactNode,
} from "react";
import { usePathname, useRouter } from "next/navigation";

// ─── Step definitions ─────────────────────────────────────────────────────────

interface Step {
  id: string;
  title: string;
  body: string;
  /** data-onboarding attribute on the target element, or null for centred modal */
  target: string | null;
  /** Which side of the target to place the panel */
  side: "top" | "bottom" | "left" | "right" | "center";
  /** Regex: if the current route already matches this, auto-advance once */
  autoAdvanceRoute?: RegExp;
  /** Custom window event name that triggers auto-advance */
  autoAdvanceEvent?: string;
  /** When false, skip the 4-rect blocking overlay (for steps inside modals) */
  blocking?: boolean;
  /** Hide Next/Skip buttons — only the autoAdvanceEvent can advance this step */
  noManualAdvance?: boolean;
  /** Skip this step when going backwards (e.g. modal steps whose modal is already closed) */
  skipOnBack?: boolean;
  /** Custom label for the primary button */
  cta?: string;
}

const STEPS: Step[] = [
  {
    id: "welcome",
    title: "Welcome to Scillion",
    body: "This 5-minute tour covers what you can do within Scillion: build a model, run simulations, train a predictive model and compare forecasts against the ground truth. You can skip or close at any time.",
    target: null,
    side: "center",
    cta: "Let's go →",
  },
  {
    id: "open-blueprints",
    title: "Load a Blueprint",
    body: 'Click the "Blueprints" button in the nav bar to open the blueprint picker. We\'ll load a fully built B2B growth model so you can skip setup and jump straight to exploring.',
    target: "ob-blueprints-btn",
    side: "bottom",
    autoAdvanceEvent: "ob:blueprints-opened",
  },
  {
    id: "select-gtm",
    title: "Select GTM Sales Pipeline blueprint",
    body: 'Click "Use" next to the Full GTM Sales Pipeline — a pre-wired end-to-end go-to-market model with three coupled pipeline stages.',
    target: "ob-gtm-blueprint",
    side: "right",
    blocking: false,
    autoAdvanceEvent: "ob:blueprint-applied",
    skipOnBack: true,
  },
  {
    id: "parameters",
    title: "Parameters: everything the model is made of",
    body: "A parameter holds a value, and a formula gives that value at each step. Without a formula it stays where you set it; with one it is worked out from the parameters it names. Click any to edit its value or formula and watch the change ripple through the model.",
    target: "ob-parameters-card",
    side: "right",
  },
  {
    id: "carries-state",
    title: "Making something remember",
    body: "Pipeline stages, customers, ARR — quantities that build on what they already hold. You get one by naming the parameter in its own formula: cash = cash + revenue - burn. Those are marked with ↻. Leave the self-reference out and cash = revenue - burn is just this step's net flow, not the balance.",
    target: "ob-parameters-card",
    side: "right",
  },
  {
    id: "go-playground",
    title: "Open the playground",
    body: 'The Playground is where simulation, prediction, and forecasting happen. Click the "Playground" button in the top-right corner to open it.',
    target: "ob-playground-btn",
    side: "bottom",
    autoAdvanceRoute: /^\/dashboard\/\d+\/playground$/,
  },
  {
    id: "simulate-50",
    title: "Run your first simulation",
    body: "Set Steps to 50 and click Simulate button. The engine runs using each parameter's current value or formula. Here you can also set lower/upper bounds per parameter — they default to 0, but you can tighten or widen them to prevent impossible results (e.g. negative customers) and constrain the optimizer's search space.",
    target: "ob-sim-engine",
    side: "right",
    autoAdvanceEvent: "ob:simulation-done",
  },
  {
    id: "simulate-100",
    title: "Run a second simulation",
    body: "Now change Steps to 100 and run again. We need at least two simulation runs with different step counts to train the neural network predictor on varied trajectory data.",
    target: "ob-sim-engine",
    side: "right",
    autoAdvanceEvent: "ob:simulation-done",
  },
  {
    id: "train",
    title: "Train a predictive model",
    body: 'Click "Train a predictive model" to open the training panel. You\'ll need at least two completed simulation runs — if you skipped them, go back and run them first.',
    target: "ob-train-btn",
    side: "left",
    blocking: false,
    autoAdvanceEvent: "ob:train-modal-opened",
  },
  {
    id: "train-select",
    title: "Select simulations and train",
    body: "Your last simulation runs have been pre-selected. Give the model a name and click Train model. This fits a transition model to your trajectory data so it can forecast future states without re-running the simulation.",
    target: "ob-train-submit",
    side: "top",
    blocking: false,
    autoAdvanceEvent: "ob:train-done",
    noManualAdvance: true,
  },
  {
    id: "compare",
    title: "Compare predictive model forecast vs simulation",
    body: 'Click "Compare vs simulation" on the trained model. This overlays the neural network forecast against the ground-truth simulation — so you can see how well the predictor generalises beyond its training data.',
    target: "ob-compare-btn",
    side: "left",
    autoAdvanceEvent: "ob:compare-opened",
  },
  {
    id: "done",
    title: "You're ready to build",
    body: "That's it. From here, explore the other blueprints, build your own model from scratch or import a dataset and build a model from pure data",
    target: null,
    side: "center",
    cta: "Start building →",
  },
];

// ─── Context ──────────────────────────────────────────────────────────────────

interface OnboardingCtx {
  active: boolean;
  stepIndex: number;
  step: Step;
  totalSteps: number;
  next: () => void;
  back: () => void;
  skip: () => void;
  close: () => void;
  start: () => void;
}

const Ctx = createContext<OnboardingCtx | null>(null);

export function useOnboarding() {
  return useContext(Ctx);
}

// ─── Persistence ──────────────────────────────────────────────────────────────

const LS_KEY = "dv_onboarding_v1";

function load(): { step: number; active: boolean } {
  if (typeof window === "undefined") return { step: 0, active: false };
  try {
    const raw = localStorage.getItem(LS_KEY);
    return raw ? JSON.parse(raw) : { step: 0, active: false };
  } catch {
    return { step: 0, active: false };
  }
}

function persist(s: { step: number; active: boolean }) {
  if (typeof window !== "undefined") localStorage.setItem(LS_KEY, JSON.stringify(s));
}

// ─── Provider ─────────────────────────────────────────────────────────────────

export function OnboardingProvider({ children }: { children: ReactNode }) {
  const [stepIndex, setStepIndex] = useState(0);
  const [active, setActive] = useState(false);
  const pathname = usePathname();
  const prevPath = useRef(pathname);
  const router = useRouter();

  useEffect(() => {
    const s = load();
    setStepIndex(s.step);
    setActive(s.active);
  }, []);

  useEffect(() => {
    persist({ step: stepIndex, active });
  }, [stepIndex, active]);

  // Auto-advance when the user navigates to the expected route
  useEffect(() => {
    if (!active) return;
    if (prevPath.current === pathname) return;
    prevPath.current = pathname;
    const current = STEPS[stepIndex];
    if (current?.autoAdvanceRoute?.test(pathname)) {
      setTimeout(() => setStepIndex((i) => Math.min(i + 1, STEPS.length - 1)), 400);
    }
  }, [pathname, active, stepIndex]);

  // Auto-advance on custom window events — generic handler for any step with autoAdvanceEvent
  useEffect(() => {
    if (!active) return;
    const current = STEPS[stepIndex];
    if (!current?.autoAdvanceEvent) return;

    function handleEvent(e: Event) {
      // ob:blueprint-applied carries a stateId for programmatic navigation
      if (current.autoAdvanceEvent === "ob:blueprint-applied") {
        const stateId = (e as CustomEvent<{ stateId: number }>).detail?.stateId;
        if (stateId) router.push(`/dashboard/${stateId}`);
        setTimeout(() => setStepIndex((i) => Math.min(i + 1, STEPS.length - 1)), 500);
      } else {
        setTimeout(() => setStepIndex((i) => Math.min(i + 1, STEPS.length - 1)), 300);
      }
    }

    window.addEventListener(current.autoAdvanceEvent, handleEvent);
    return () => window.removeEventListener(current.autoAdvanceEvent!, handleEvent);
  }, [active, stepIndex, router]);

  const next = useCallback(() => {
    setStepIndex((i) => {
      const n = i + 1;
      if (n >= STEPS.length) {
        setActive(false);
        persist({ step: STEPS.length, active: false });
        return i;
      }
      return n;
    });
  }, []);

  const back = useCallback(() =>
    setStepIndex((i) => {
      let prev = Math.max(0, i - 1);
      // Skip steps that can't be re-entered backwards (modal closed, blocking: false would go invisible)
      while (prev > 0 && (STEPS[prev]?.noManualAdvance || STEPS[prev]?.skipOnBack)) {
        prev = Math.max(0, prev - 1);
      }
      return prev;
    }), []);
  const skip = useCallback(() => next(), [next]);

  const close = useCallback(() => {
    setActive(false);
    persist({ step: stepIndex, active: false });
  }, [stepIndex]);

  const start = useCallback(() => {
    setStepIndex(0);
    setActive(true);
    persist({ step: 0, active: true });
  }, []);

  return (
    <Ctx.Provider
      value={{
        active,
        stepIndex,
        step: STEPS[stepIndex] ?? STEPS[0],
        totalSteps: STEPS.length,
        next,
        back,
        skip,
        close,
        start,
      }}
    >
      {children}
      {active && <OnboardingOverlay />}
    </Ctx.Provider>
  );
}

// ─── Overlay ──────────────────────────────────────────────────────────────────

const PAD = 10;

function OnboardingOverlay() {
  const ctx = useOnboarding()!;
  const { step, stepIndex } = ctx;
  const [rect, setRect] = useState<DOMRect | null>(null);

  useEffect(() => {
    if (!step.target) { setRect(null); return; }

    let hasScrolled = false;
    function measure() {
      const el = document.querySelector(`[data-onboarding="${step.target}"]`);
      if (el) {
        if (!hasScrolled) {
          hasScrolled = true;
          el.scrollIntoView({ behavior: "smooth", block: "center" });
        }
        setRect(el.getBoundingClientRect());
      } else {
        setRect(null);
      }
    }

    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(document.documentElement);
    window.addEventListener("scroll", measure, true);

    // Poll briefly to catch elements that appear after navigation or modal open
    const poll = setInterval(measure, 150);
    const stopPoll = setTimeout(() => clearInterval(poll), 2500);

    return () => {
      ro.disconnect();
      window.removeEventListener("scroll", measure, true);
      clearInterval(poll);
      clearTimeout(stopPoll);
    };
  }, [step.target, stepIndex]);

  // No target → centred welcome/done panel
  if (!step.target) {
    return (
      <div
        className="fixed inset-0 z-[990] flex items-center justify-center pt-[72px] px-4 pb-4"
        style={{ background: "rgba(0,0,0,0.78)", backdropFilter: "blur(6px)" }}
      >
        <CentredPanel ctx={ctx} />
      </div>
    );
  }

  // Target not found yet (e.g. after navigation, waiting for element to mount)
  if (!rect) {
    // Non-blocking step: render nothing while waiting — polling will catch it
    if (step.blocking === false) return null;
    // Blocking step: show centred panel as fallback
    return (
      <div
        className="fixed inset-0 z-[990] flex items-center justify-center pt-[72px] px-4 pb-4"
        style={{ background: "rgba(0,0,0,0.78)", backdropFilter: "blur(6px)" }}
      >
        <CentredPanel ctx={ctx} />
      </div>
    );
  }

  const t = Math.max(0, rect.top - PAD);
  const l = Math.max(0, rect.left - PAD);
  const b = rect.bottom + PAD;
  const r = rect.right + PAD;
  const DIM = "rgba(4,5,14,0.80)";

  // Non-blocking step (inside a modal): gold ring + panel only, no dim rects
  if (step.blocking === false) {
    return (
      <>
        <div
          className="fixed z-[991] pointer-events-none"
          style={{
            top: t, left: l, width: r - l, height: b - t,
            borderRadius: 10,
            boxShadow: "0 0 0 2px rgba(212,168,67,0.75), 0 0 28px rgba(212,168,67,0.22)",
          }}
        />
        <SidePanel ctx={ctx} spotlight={{ t, l, b, r }} />
      </>
    );
  }

  return (
    <>
      {/* Four blocking rects — nothing outside the spotlight is clickable */}
      <div className="fixed inset-x-0 top-0 z-[990]" style={{ height: t, background: DIM }} />
      <div className="fixed inset-x-0 bottom-0 z-[990]" style={{ top: b, background: DIM }} />
      <div className="fixed left-0 z-[990]" style={{ top: t, height: b - t, width: l, background: DIM }} />
      <div className="fixed right-0 z-[990]" style={{ top: t, height: b - t, left: r, background: DIM }} />

      {/* Gold ring around the spotlight */}
      <div
        className="fixed z-[991] pointer-events-none"
        style={{
          top: t, left: l, width: r - l, height: b - t,
          borderRadius: 10,
          boxShadow: "0 0 0 2px rgba(212,168,67,0.75), 0 0 28px rgba(212,168,67,0.22)",
        }}
      />

      {/* Panel */}
      <SidePanel ctx={ctx} spotlight={{ t, l, b, r }} />
    </>
  );
}

// ─── Centred modal (welcome / done) ───────────────────────────────────────────

function CentredPanel({ ctx }: { ctx: OnboardingCtx }) {
  const { step, stepIndex, totalSteps, next, back, close } = ctx;
  const isFirst = stepIndex === 0;
  const isLast = stepIndex === totalSteps - 1;

  return (
    <div
      className="relative w-full max-w-md rounded-2xl p-6 sm:p-8 dv-scale-in"
      style={{
        background: "var(--bg-raised)",
        border: "1px solid var(--border-default)",
        boxShadow: "0 32px 80px rgba(0,0,0,0.7)",
      }}
    >
      {/* Close */}
      <button
        onClick={close}
        className="absolute top-4 right-4 w-7 h-7 flex items-center justify-center rounded-full transition-all text-lg leading-none"
        style={{ color: "rgba(var(--fg-rgb),0.58)", background: "transparent" }}
        onMouseEnter={e => { e.currentTarget.style.color = "var(--fg)"; e.currentTarget.style.background = "rgba(var(--fg-rgb),0.07)"; }}
        onMouseLeave={e => { e.currentTarget.style.color = "rgba(var(--fg-rgb),0.58)"; e.currentTarget.style.background = "transparent"; }}
      >
        ×
      </button>

      {/* Progress dots + counter */}
      <div className="flex flex-col gap-1.5 mb-6">
        <div className="flex items-center justify-between">
          <span className="text-[9px] font-bold uppercase tracking-widest" style={{ color: "rgba(var(--fg-rgb),0.35)" }}>
            Step {stepIndex + 1} of {totalSteps}
          </span>
        </div>
        <div className="flex gap-1">
          {STEPS.map((_, i) => (
            <div
              key={i}
              className="h-0.5 flex-1 rounded-full transition-all duration-300"
              style={{ background: i <= stepIndex ? "rgba(212,168,67,0.8)" : "rgba(var(--fg-rgb),0.10)" }}
            />
          ))}
        </div>
      </div>

      {/* Icon */}
      <div
        className="w-10 h-10 rounded-xl flex items-center justify-center mb-5 text-base"
        style={{ background: "rgba(212,168,67,0.1)", border: "1px solid rgba(212,168,67,0.2)" }}
      >
        {isLast ? "✓" : "◈"}
      </div>

      <h2 className="text-xl font-bold mb-3" style={{ color: "var(--fg)", letterSpacing: "-0.02em" }}>
        {step.title}
      </h2>
      <p className="text-[13px] leading-relaxed mb-8" style={{ color: "rgba(var(--fg-rgb),0.60)" }}>{step.body}</p>

      <div className="flex items-center justify-between">
        <button
          onClick={close}
          className="text-[11px] transition-colors"
          style={{ color: "rgba(var(--fg-rgb),0.55)" }}
          onMouseEnter={e => e.currentTarget.style.color = "rgba(var(--fg-rgb),0.55)"}
          onMouseLeave={e => e.currentTarget.style.color = "rgba(var(--fg-rgb),0.55)"}
        >
          {isFirst ? "Skip tour" : "Close"}
        </button>
        <div className="flex gap-2">
          {!isFirst && !isLast && (
            <button
              onClick={back}
              className="h-9 px-4 rounded-lg text-[12px] font-medium transition-all"
              style={{ color: "rgba(var(--fg-rgb),0.65)", border: "1px solid var(--border-default)" }}
              onMouseEnter={e => { e.currentTarget.style.color = "var(--fg)"; e.currentTarget.style.borderColor = "rgba(var(--fg-rgb),0.55)"; }}
              onMouseLeave={e => { e.currentTarget.style.color = "rgba(var(--fg-rgb),0.65)"; e.currentTarget.style.borderColor = "var(--border-default)"; }}
            >
              Back
            </button>
          )}
          <button
            onClick={next}
            className="h-9 px-5 rounded-lg text-[12px] font-semibold transition-all"
            style={{ background: "var(--accent)", color: "var(--bg-base)" }}
          >
            {step.cta ?? "Next →"}
          </button>
        </div>
      </div>
    </div>
  );
}

// ─── Side panel (spotlight steps) ────────────────────────────────────────────

const PANEL_W = 288;
const PANEL_H_APPROX = 220;
const GAP = 14;

function SidePanel({
  ctx,
  spotlight,
}: {
  ctx: OnboardingCtx;
  spotlight: { t: number; l: number; b: number; r: number };
}) {
  const { step, stepIndex, totalSteps, next, back, skip, close } = ctx;
  const isLast = stepIndex === totalSteps - 1;
  const progress = Math.round(((stepIndex + 1) / totalSteps) * 100);

  const vw = typeof window !== "undefined" ? window.innerWidth : 1440;
  const vh = typeof window !== "undefined" ? window.innerHeight : 900;
  const isMobile = vw < 640;
  // On mobile fill available width; on desktop use fixed width
  const panelW = isMobile ? Math.round(vw * 2 / 3) : PANEL_W;

  let top = 0, left = 0;
  const { t, l, b, r } = spotlight;

  if (isMobile) {
    // Mobile: centre the panel on screen so it never overflows
    top  = Math.round((vh - PANEL_H_APPROX) / 2);
    left = Math.round((vw - panelW) / 2);
  } else {
    // Desktop: prefer the step's declared side, fall back gracefully
    if (step.side === "right" && r + GAP + PANEL_W < vw - 8) {
      top = t; left = r + GAP;
    } else if (step.side === "left" && l - GAP - PANEL_W > 8) {
      top = t; left = l - GAP - PANEL_W;
    } else if (step.side === "bottom" && b + GAP + PANEL_H_APPROX < vh - 8) {
      top = b + GAP; left = l;
    } else if (step.side === "top" && t - GAP - PANEL_H_APPROX > 8) {
      top = t - GAP - PANEL_H_APPROX; left = l;
    } else {
      // Fallback: try right, then left, then below
      if (r + GAP + PANEL_W < vw - 8)      { top = t; left = r + GAP; }
      else if (l - GAP - PANEL_W > 8)       { top = t; left = l - GAP - PANEL_W; }
      else                                   { top = b + GAP; left = Math.max(8, l); }
    }
    // Clamp
    top  = Math.max(8, Math.min(top,  vh - PANEL_H_APPROX - 8));
    left = Math.max(8, Math.min(left, vw - PANEL_W - 8));
  }

  return (
    <div
      className="fixed z-[992] rounded-xl p-2 dv-scale-in overflow-y-auto"
      style={{
        top,
        left,
        width: panelW,
        maxWidth: `calc(100vw - 16 px)`,
        maxHeight: `calc(100vh - 24px)`,
        background: "var(--bg-raised)",
        border: "1px solid var(--border-default)",
        boxShadow: "0 20px 60px rgba(0,0,0,0.65)",
      }}
    >
      {/* Header row */}
      <div className="flex items-center justify-between mb-1.5">
        <span className="text-[9px] font-bold uppercase tracking-widest" style={{ color: "rgba(var(--fg-rgb),0.58)" }}>
          Step {stepIndex + 1} of {totalSteps}
        </span>
        <button
          onClick={close}
          className="w-5 h-5 flex items-center justify-center rounded transition-all text-sm leading-none"
          style={{ color: "rgba(var(--fg-rgb),0.55)", background: "transparent" }}
          onMouseEnter={e => { e.currentTarget.style.color = "var(--fg)"; e.currentTarget.style.background = "rgba(var(--fg-rgb),0.07)"; }}
          onMouseLeave={e => { e.currentTarget.style.color = "rgba(var(--fg-rgb),0.55)"; e.currentTarget.style.background = "transparent"; }}
        >
          ×
        </button>
      </div>

      {/* Progress bar */}
      <div className="h-0.5 w-full rounded-full mb-2" style={{ background: "rgba(var(--fg-rgb),0.07)" }}>
        <div
          className="h-full rounded-full transition-all duration-300"
          style={{ width: `${progress}%`, background: "rgba(212,168,67,0.75)" }}
        />
      </div>

      <h3 className="text-[13px] font-semibold mb-1.5" style={{ color: "var(--fg)", letterSpacing: "-0.01em" }}>
        {step.title}
      </h3>
      <p className="text-[11px] leading-relaxed mb-4" style={{ color: "rgba(var(--fg-rgb),0.55)" }}>{step.body}</p>

      <div className="flex items-center justify-between">
        {step.noManualAdvance ? (
          <span className="text-[10px] italic" style={{ color: "rgba(var(--fg-rgb),0.55)" }}>Complete the action to continue</span>
        ) : (
          <span />
        )}
        <div className="flex gap-1.5">
          {stepIndex > 1 && (
            <button
              onClick={back}
              className="h-7 px-3 rounded-lg text-[11px] font-medium transition-all"
              style={{ color: "rgba(var(--fg-rgb),0.65)", border: "1px solid var(--border-default)" }}
              onMouseEnter={e => { e.currentTarget.style.color = "var(--fg)"; e.currentTarget.style.borderColor = "rgba(var(--fg-rgb),0.55)"; }}
              onMouseLeave={e => { e.currentTarget.style.color = "rgba(var(--fg-rgb),0.65)"; e.currentTarget.style.borderColor = "var(--border-default)"; }}
            >
              Back
            </button>
          )}
          {!step.noManualAdvance && !step.autoAdvanceEvent && !step.autoAdvanceRoute && (
            <button
              onClick={next}
              className="h-7 px-3 rounded-lg text-[11px] font-semibold transition-all"
              style={{ background: "var(--accent)", color: "var(--bg-base)" }}
            >
              {isLast ? "Finish" : step.cta ?? "Next →"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
