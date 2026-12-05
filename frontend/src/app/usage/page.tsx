"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Navbar, NoticeToast, BlueprintSection } from "@/lib/components";
import { CausalField } from "@/lib/components/causal-field";
import { applyBlueprint } from "@/lib/api";
import { getAccessToken } from "@/lib/utils";

/* ── Reusable workflow stepper — numbered badges, responsive connector ── */
function Stepper({ steps }: { steps: { label: string; desc: string }[] }) {
  return (
    <div className="flex flex-col sm:flex-row sm:items-start">
      {steps.map((step, index) => (
        <div key={step.label} className="relative flex sm:block items-start sm:flex-1 pb-5 last:pb-0 sm:pb-0">
          {index < steps.length - 1 && (
            <>
              {/* mobile: vertical connector */}
              <span className="sm:hidden absolute w-px" style={{ left: 13, top: 28, bottom: 0, background: "rgba(var(--fg-rgb),0.15)" }} />
              {/* desktop: horizontal connector (center-to-center, behind badges) */}
              <span className="hidden sm:block absolute h-px left-1/2 w-full" style={{ top: 13, background: "rgba(var(--fg-rgb),0.15)" }} />
            </>
          )}
          <div className="relative z-[1] shrink-0 grid place-items-center rounded-full sm:mx-auto" style={{ width: 28, height: 28, background: "var(--accent-subtle)", border: "1px solid rgba(var(--accent-rgb),0.4)", color: "var(--accent)", fontSize: 12, fontWeight: 700, fontVariantNumeric: "tabular-nums" }}>
            {index + 1}
          </div>
          <div className="ml-3 sm:ml-0 sm:mt-3 sm:px-3 sm:text-center">
            <div className="text-[13px] font-semibold" style={{ color: "var(--fg)" }}>{step.label}</div>
            <div className="text-[11.5px] leading-snug mt-1" style={{ color: "rgba(var(--fg-rgb),0.55)" }}>{step.desc}</div>
          </div>
        </div>
      ))}
    </div>
  );
}

export default function UsagePage() {
  const router = useRouter();
  const [expandedSections, setExpandedSections] = useState<Record<string, boolean>>({
    introduction: true,
    fundamentals: false,
    elements: false,
    workflow: false,
    operations: false,
    calibration: false,
    predictive: false,
    influence_graph: false,
    structure_graph: false,
    vectorization: false,
    examples: false,
    practices: false,
    troubleshooting: false,
    advanced: false,
    data_sources: false,
    assistant: false,
    actions: false,
  });
  const [toast, setToast] = useState<string | null>(null);
  const [toastAction, setToastAction] = useState<{ label: string; onClick: () => void } | undefined>(undefined);

  const toggleSection = (section: string) => {
    setExpandedSections(prev => ({ ...prev, [section]: !prev[section] }));
  };

  async function handleLoadTemplate(blueprintId: string) {
    try {
      const res = await applyBlueprint({ path: { blueprint_id: blueprintId } });
      if (res.data) {
        const data = res.data as { state_name?: string; state_id?: number };
        setToast(`"${data.state_name}" created`);
        setToastAction({ label: "Go to template model", onClick: () => router.push(`/dashboard/${data.state_id}`) });
        router.refresh();
      }
    } catch {
      setToast("Failed to load template");
    }
  }

  return (
    <div className="relative min-h-screen" style={{ background: "var(--bg-base)" }}>
      {/* ── The art: two aurora layers · living causal field · film grain · vignette — fixed behind all ── */}
      <div aria-hidden className="fixed inset-0 z-0 pointer-events-none">
        <div className="lp-mesh absolute inset-0 opacity-[0.42]" />
        <div className="lp-mesh absolute inset-0 opacity-[0.28]" style={{ animationDelay: "-13s", transform: "scaleX(-1)" }} />
        <div className="absolute inset-0 opacity-70"><CausalField className="h-full w-full" /></div>
        <div className="lp-grain absolute inset-0" />
        <div className="lp-vignette absolute inset-0" />
        <div className="absolute inset-x-0 top-0 h-40"
          style={{ background: "linear-gradient(to bottom, var(--bg-base), transparent)" }} />
        <div className="absolute inset-x-0 bottom-0 h-44"
          style={{ background: "linear-gradient(to top, var(--bg-base), transparent)" }} />
      </div>

      <div className="relative z-10">
      <Navbar />
      <NoticeToast
        message={toast}
        action={toastAction}
        onClose={() => setToast(null)}
        tone="success"
      />
      {/* Header */}
      <div className="border-b italic" style={{ borderColor: "var(--border-default)" }}>
        <div className="max-w-4xl mx-auto px-6 py-12">
          <h1 className="text-5xl font-bold italic lp-aurora-text mb-4" style={{ color: "var(--fg)" }}>
            User's guide
          </h1>
          <p className="text-sm mb-5 italic" style={{ color: "rgba(var(--fg-rgb),0.6)" }}>
            An in-depth guide to understanding and modeling complex dynamic systems using Scillion
          </p>
        </div>
      </div>

      {/* Main Content */}
      <div className="max-w-4xl mx-auto px-6 py-12 space-y-20 italic">

        {/* Introduction */}
        <section>
          <button
            onClick={() => toggleSection('introduction')}
            className="w-full text-left flex items-center justify-between py-3 px-4 rounded-lg hover:bg-white/5 transition-colors"
            style={{ background: expandedSections.introduction ? "rgba(var(--fg-rgb),0.05)" : "transparent" }}
          >
            <h2 className="text-2xl font-bold italic" style={{ color: "var(--fg)" }}>
              Introduction
            </h2>
            <svg
              width="24"
              height="24"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              style={{
                color: "rgba(var(--fg-rgb),0.68)",
                transform: expandedSections.introduction ? "rotate(180deg)" : "rotate(0deg)",
                transition: "transform 0.3s ease"
              }}
            >
              <polyline points="6 9 12 15 18 9"></polyline>
            </svg>
          </button>
          {expandedSections.introduction && (
            <div className="space-y-4 text-sm mt-4 px-4" style={{ color: "rgba(var(--fg-rgb),0.75)", lineHeight: "1.7" }}>
            <p>
              Scillion is a causal dynamics engine that models how systems evolve over time. Define <strong>parameters</strong>, declare behaviours and run simulations to understand both real and potential outcomes.
            </p>
            <p>
              The core idea is simple: most things you care about in a business or system don't change in isolation. Revenue depends on customers, customers depend on acquisition and churn, churn depends on product quality. Scillion lets you make those dependencies explicit and simulate them forward.
            </p>
            <p>
              Models are built from equations. Every relationship is visible and editable — there's no black box. The engine is differentiable, so after a simulation it can tell you which inputs had the most influence on a given outcome, computed in a single backward pass.
            </p>
            <p>
              This works best when you have domain knowledge but limited data. If you understand your system well enough to write down the rules, you can simulate it. You can also fit parameters to historical time-series, or use real data to validate model behaviour.
            </p>
            <p>
              Scillion provides a structured way to think through how your system works, make your assumptions explicit, and stress-test them.
            </p>
            </div>
          )}
        </section>

        {/* Fundamental Concepts */}
        <section>
          <button
            onClick={() => toggleSection('fundamentals')}
            className="w-full text-left flex items-center justify-between py-3 px-4 rounded-lg hover:bg-white/5 transition-colors"
            style={{ background: expandedSections.fundamentals ? "rgba(var(--fg-rgb),0.05)" : "transparent" }}
          >
            <h2 className="text-2xl font-bold italic" style={{ color: "var(--fg)" }}>
              Fundamental concepts
            </h2>
            <svg
              width="24"
              height="24"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              style={{
                color: "rgba(var(--fg-rgb),0.68)",
                transform: expandedSections.fundamentals ? "rotate(180deg)" : "rotate(0deg)",
                transition: "transform 0.3s ease"
              }}
            >
              <polyline points="6 9 12 15 18 9"></polyline>
            </svg>
          </button>
          {expandedSections.fundamentals && (
            <div className="space-y-6 text-sm mt-4 px-4" style={{ color: "rgba(var(--fg-rgb),0.75)", lineHeight: "1.7" }}>

            {/* ── Mental-model schema: how one simulation step flows ── */}
            <div style={{ background: "rgba(var(--fg-rgb),0.025)", border: "1px solid rgba(var(--fg-rgb),0.1)", borderRadius: "14px", padding: "24px 20px" }}>
              <div className="text-[10px] font-bold uppercase tracking-[0.16em] mb-6 text-center" style={{ color: "rgba(var(--fg-rgb),0.42)" }}>
                How the engine works 
              </div>

              <div className="flex flex-col sm:flex-row items-stretch justify-center gap-2.5">
                {/* Parameters */}
                <div className="flex-1 sm:max-w-[200px] rounded-xl px-4 py-3.5 text-center" style={{ background: "rgba(var(--fg-rgb),0.04)", border: "1px solid rgba(var(--fg-rgb),0.12)" }}>
                  <div className="text-[9px] font-bold uppercase tracking-[0.14em] mb-1.5" style={{ color: "rgba(var(--fg-rgb),0.4)" }}>CURRENT STATE (t)</div>
                  <div className="text-[13.5px] font-semibold mb-1" style={{ color: "var(--fg)" }}>Parameters</div>
                  <div className="text-[10.5px] leading-snug" style={{ color: "rgba(var(--fg-rgb),0.5)" }}>all current values</div>
                </div>

                <div className="flex items-center justify-center shrink-0 rotate-90 sm:rotate-0" style={{ color: "rgba(var(--accent-rgb),0.7)" }}>
                  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="5" y1="12" x2="19" y2="12" /><polyline points="13 6 19 12 13 18" /></svg>
                </div>

                {/* Operation (accent) */}
                <div className="flex-1 sm:max-w-[200px] rounded-xl px-4 py-3.5 text-center" style={{ background: "var(--accent-subtle)", border: "1px solid rgba(var(--accent-rgb),0.4)", boxShadow: "0 0 28px -8px rgba(var(--accent-rgb),0.45)" }}>
                  <div className="text-[9px] font-bold uppercase tracking-[0.14em] mb-1.5" style={{ color: "var(--accent)" }}>compute</div>
                  <div className="text-[13.5px] font-semibold mb-1" style={{ color: "var(--fg)" }}>Equations/Values</div>
                  <div className="text-[10.5px] leading-snug" style={{ color: "rgba(var(--fg-rgb),0.55)" }}>each parameter evaluates</div>
                </div>

                <div className="flex items-center justify-center shrink-0 rotate-90 sm:rotate-0" style={{ color: "rgba(var(--accent-rgb),0.7)" }}>
                  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="5" y1="12" x2="19" y2="12" /><polyline points="13 6 19 12 13 18" /></svg>
                </div>

                {/* New state — every parameter takes the value its formula returns */}
                <div className="flex-1 sm:max-w-[210px] rounded-xl px-4 py-3.5 text-center" style={{ background: "rgba(var(--fg-rgb),0.04)", border: "1px solid rgba(var(--fg-rgb),0.12)" }}>
                  <div className="text-[9px] font-bold uppercase tracking-[0.14em] mb-2" style={{ color: "rgba(var(--fg-rgb),0.4)" }}>new state (t + 1)</div>
                  <div className="flex flex-col gap-1.5">
                    <div className="text-[10.5px] leading-snug" style={{ color: "rgba(var(--fg-rgb),0.6)" }}>each parameter takes the value its formula returns</div>
                    <div className="text-[10.5px] leading-snug" style={{ color: "rgba(var(--fg-rgb),0.6)" }}>a formula naming itself reads <span className="font-semibold" style={{ color: "var(--fg)" }}>t</span> to produce <span className="font-semibold" style={{ color: "var(--fg)" }}>t+1</span></div>
                  </div>
                </div>
              </div>

              {/* feedback loop */}
              <div className="mt-5 flex items-center justify-center gap-2 text-[10.5px] font-medium" style={{ color: "rgba(var(--fg-rgb),0.5)" }}>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="23 4 23 10 17 10" /><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10" /></svg>
                <span>the updated state feeds the next step · <span style={{ color: "var(--accent)" }}>t → t+1</span></span>
              </div>
            </div>

            <div>
              <h3 className="font-semibold italic mb-3" style={{ color: "var(--accent)" }}>Parameters</h3>
              <p>
                A parameter has a <strong>value</strong> and, optionally, an <strong>operation</strong> — the formula for its value at each step. Without one, the value is a fixed number you set: <code>churn_rate: 0.03</code>, <code>salary: 8000</code>. With one, the value is computed each step from the parameters the formula names: <code>monthly_revenue: customers * revenue_per_customer</code>. Use formulas to break complex logic into named, readable pieces that other parameters can reference.
              </p>
            </div>

            <div>
              <h3 className="font-semibold italic mb-3" style={{ color: "var(--accent)" }}>Carrying state</h3>
              <p>
                Most models need quantities that remember: cash in a bank account, customer count, inventory, workforce size. You get one by <strong>naming the parameter in its own formula</strong>. It then reads its own previous value, and the past reaches the present through it. Its <code>value</code> is what it holds at step 0.
              </p>
              <p className="mt-3">
                The self-reference can take any shape the dynamics call for — accumulating is only the most common one:
              </p>
              <div className="mt-3 rounded-xl px-4 py-3 font-mono text-[11px] leading-relaxed overflow-x-auto" style={{ background: "rgba(var(--fg-rgb),0.03)", border: "1px solid rgba(var(--fg-rgb),0.08)", color: "rgba(var(--fg-rgb),0.75)" }}>
                <div><span style={{ color: "rgba(var(--c-amber-rgb),0.9)" }}>cash</span> = cash + revenue - burn <span style={{ opacity: 0.45 }}>· net flow into a balance</span></div>
                <div><span style={{ color: "rgba(var(--c-amber-rgb),0.9)" }}>price</span> = price * (1 + growth_rate) <span style={{ opacity: 0.45 }}>· compounding</span></div>
                <div><span style={{ color: "rgba(var(--c-amber-rgb),0.9)" }}>moving_average</span> = moving_average + adaptation * (price - moving_average) <span style={{ opacity: 0.45 }}>· smoothing</span></div>
                <div><span style={{ color: "rgba(var(--c-amber-rgb),0.9)" }}>volume</span> = volume - decay * (volume - baseline) <span style={{ opacity: 0.45 }}>· decay toward equilibrium</span></div>
              </div>
              <p className="mt-3">
                Leave the self-reference out and the quantity has no memory. <code>cash = revenue - burn</code> is this step&apos;s net flow; <code>cash = cash + revenue - burn</code> is the balance. Which one you want is a modelling decision, and the formula is where you make it.
              </p>
            </div>

            <div>
              <h3 className="font-semibold italic mb-3" style={{ color: "var(--accent)" }}>Operations and operands</h3>
              <p>
                Any parameter that isn't a fixed constant needs an <strong>operation</strong> — an expression that describes how to compute its value or rate of change. Operations reference other parameters by their exact name. For example, the operation <code>customers * revenue_per_customer</code> references two parameters by name. When the operation is evaluated each step, it substitutes the current values of those parameters and returns the result. Operations are written in plain mathematical notation: multiplication (*), division (/), addition (+), subtraction (-), parentheses, and standard math functions. The platform handles all the mathematics; you focus on expressing the real-world relationships.
              </p>
            </div>

            <div>
              <h3 className="font-semibold italic mb-3" style={{ color: "var(--accent)" }}>Simulation and time steps</h3>
              <p>
                A simulation runs your model forward through time in discrete steps. Each step represents a period of time — typically one second, day, month, quarter, or year. During each step every parameter takes the value its formula returns, resolved in dependency order; a formula that names its own parameter reads the value from the step before. The number of steps you run determines how far into the future you forecast. If your parameters are defined for monthly behavior and you run 12 steps, you forecast one year ahead. Simulations let you see the full trajectory of every parameter and understand how the system evolves under your current assumptions.
              </p>
            </div>

            <div>
              <h3 className="font-semibold italic mb-3" style={{ color: "var(--accent)" }}>Constraints and boundaries</h3>
              <p>
                Constraints are optional minimum and maximum boundaries you can place on any parameter to keep simulation values within realistic ranges. For example, you might constrain cash reserves to never go below zero, or an oscillator component to stay within [−1.5, 1.5]. Constraints are enforced at every simulation step: if a value would exceed its bounds it gets clipped to the limit, preventing compounding errors like exponential growth that defies physical reality.
              </p>
              <p style={{ marginTop: "0.75rem" }}>
                You can set just a minimum, just a maximum, or both. In the playground's simulation panel, expand the <strong>Constraints</strong> section to adjust bounds before running. Once you're happy with a set of constraints, click <strong>Save to model</strong> — the bounds are stored on the model and will be pre-loaded every time you open the playground, so you never have to re-enter them. Blueprints can also ship with constraints baked in, which are applied automatically when the template is loaded.
              </p>
            </div>
          </div>
          )}
        </section>

        {/* Elements - Mathematical core */}
        <section>
          <button
            onClick={() => toggleSection('elements')}
            className="w-full text-left flex items-center justify-between py-3 px-4 rounded-lg hover:bg-white/5 transition-colors"
            style={{ background: expandedSections.elements ? "rgba(var(--fg-rgb),0.05)" : "transparent" }}
          >
            <h2 className="text-2xl font-bold italic" style={{ color: "var(--fg)" }}>
              Elements: The mathematical core
            </h2>
            <svg
              width="24"
              height="24"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              style={{
                color: "rgba(var(--fg-rgb),0.68)",
                transform: expandedSections.elements ? "rotate(180deg)" : "rotate(0deg)",
                transition: "transform 0.3s ease"
              }}
            >
              <polyline points="6 9 12 15 18 9"></polyline>
            </svg>
          </button>
          {expandedSections.elements && (
          <div className="space-y-4 text-sm mt-4 px-4" style={{ color: "rgba(var(--fg-rgb),0.75)", lineHeight: "1.7" }}>
            <p>
              In Scillion, every parameter is fundamentally an <strong>Element</strong> in a computational graph. This unified perspective is core to how the system operates mathematically. Each element is a differentiable node that can be referenced, composed, and operated on within other parameters&apos; operations. Understanding this will help you think about your model more powerfully.
            </p>
            <p>
              When you write an operation, you&apos;re composing elements together. A formula that references three parameters combines three elements into a computation, and a formula that names its own parameter closes the chain back on itself across a step. This composability is what gives Scillion its flexibility — you can build arbitrarily complex causal models by combining simple, named parameters.
            </p>
            <p>
              Behind the scenes, every element is a differentiable variable. This means Scillion can automatically compute how changes in one parameter propagate through your entire model via backpropagation. When you run an optimization or sensitivity analysis, the engine traces these dependencies to understand exactly how each parameter influences your outcomes — something spreadsheets and static models cannot do.
            </p>
            <p>
              The practical takeaway: build your model as a system of named, interconnected parameters. Keep each parameter focused on one concept. Use descriptive names. The clearer each parameter's purpose, the easier it is to calibrate, optimize, and reason about your model over time.
            </p>
          </div>
          )}
        </section>

        {/* Step-by-Step Workflow */}
        <section>
          <button
            onClick={() => toggleSection('workflow')}
            className="w-full text-left flex items-center justify-between py-3 px-4 rounded-lg hover:bg-white/5 transition-colors"
            style={{ background: expandedSections.workflow ? "rgba(var(--fg-rgb),0.05)" : "transparent" }}
          >
            <h2 className="text-2xl font-bold italic" style={{ color: "var(--fg)" }}>
              Building a model
            </h2>
            <svg
              width="24"
              height="24"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              style={{
                color: "rgba(var(--fg-rgb),0.68)",
                transform: expandedSections.workflow ? "rotate(180deg)" : "rotate(0deg)",
                transition: "transform 0.3s ease"
              }}
            >
              <polyline points="6 9 12 15 18 9"></polyline>
            </svg>
          </button>
          {expandedSections.workflow && (
          <div className="space-y-8 text-sm mt-4 px-4" style={{ color: "rgba(var(--fg-rgb),0.75)", lineHeight: "1.7" }}>

            <div className="border-l-2" style={{ borderColor: "var(--accent)", paddingLeft: "20px" }}>
              <h3 className="font-semibold italic mb-2" style={{ color: "var(--accent)" }}>Step 1: Create a state (your model)</h3>
              <p className="mb-3">
                Begin by creating a new state from the dashboard. You can start from a blank canvas or choose from pre-built templates. Templates are valuable learning resources—they show you how real systems are structured and provide a foundation you can modify. When creating a state, give it a descriptive name that clearly indicates what system it models, such as "Business operations" or "Market dynamics." This helps you and others understand what the model represents at a glance.
              </p>
            </div>

            <div className="border-l-2" style={{ borderColor: "var(--accent)", paddingLeft: "20px" }}>
              <h3 className="font-semibold italic mb-2" style={{ color: "var(--accent)" }}>Step 2: Name what you want to track</h3>
              <p className="mb-3">
                Start with the quantities you care about over time — the ones that build up or drain. For a business model: cash reserves, customer count, inventory, team size. For a market model: market share, brand awareness, pipeline. Give each a starting value, taken from current data or a historical baseline. Start simple with 2–4 of them and expand as you understand the model better. Their formulas come in Step 4.
              </p>
            </div>

            <div className="border-l-2" style={{ borderColor: "var(--accent)", paddingLeft: "20px" }}>
              <h3 className="font-semibold italic mb-2" style={{ color: "var(--accent)" }}>Step 3: Add the rates and intermediate values</h3>
              <p className="mb-3">
                These are the numbers and expressions that drive the quantities from Step 2. A fixed number (<code>churn_rate: 0.03</code>) or a formula computed from others (<code>monthly_burn: team_size * salary_per_person + fixed_costs</code>). Name everything descriptively so anyone reading the model immediately understands what each parameter represents.
              </p>
            </div>

            <div className="border-l-2" style={{ borderColor: "var(--accent)", paddingLeft: "20px" }}>
              <h3 className="font-semibold italic mb-2" style={{ color: "var(--accent)" }}>Step 4: Wire the dynamics</h3>
              <p className="mb-3">
                Now give the quantities from Step 2 their formulas, naming each one in its own so it builds on what it already holds. A <code>cash</code> parameter becomes <code>cash + monthly_revenue - monthly_burn</code>; a <code>customers</code> parameter becomes <code>customers + new_customer_sales + viral_acquisition - customer_churn</code>. Reference any parameter by name. This is where your model comes alive — and it is the step where models most often go wrong: <code>cash = monthly_revenue - monthly_burn</code> is this month&apos;s net flow, not the balance.
              </p>
            </div>

            <div className="border-l-2" style={{ borderColor: "var(--accent)", paddingLeft: "20px" }}>
              <h3 className="font-semibold italic mb-2" style={{ color: "var(--accent)" }}>Step 5: Run a simulation</h3>
              <p className="mb-3">
                Once your model is set up, run a simulation to see how your system evolves. In the simulation panel, specify the number of steps (how many periods to simulate), the time step duration (Δt), and any constraints you want to apply. Start with a moderate number of steps — perhaps 12 to 24 — to see meaningful behavior without overwhelming yourself with data. You can add constraints to keep things realistic (e.g., cash ≥ 0, team size ≥ 1). Click <strong>Simulate</strong> and the results modal opens automatically with charts and a full variable table. The first run usually reveals whether your equations make sense and whether your assumptions are reasonable.
              </p>
            </div>

            <div className="border-l-2" style={{ borderColor: "var(--accent)", paddingLeft: "20px" }}>
              <h3 className="font-semibold italic mb-2" style={{ color: "var(--accent)" }}>Step 6: Analyze and iterate</h3>
              <p>
                The simulation results show starting values, ending values, total change, percentage change, and visual charts for every parameter. Examine these critically: Does the behavior match reality? Does growth occur at realistic rates? Do any values become unrealistic? If results don't match your expectations, investigate your operations. Common issues include missing costs, unrealistic rates, or feedback loops you didn't account for. Adjust constants, refine formulas, or add constraints. Run the simulation again. This iterative process of modeling, testing, and refining is how you build confidence in your model's accuracy and usefulness.
              </p>
            </div>

            <div className="border-l-2" style={{ borderColor: "var(--accent)", paddingLeft: "20px" }}>
              <h3 className="font-semibold italic mb-2" style={{ color: "var(--accent)" }}>Step 7: Optimize your model</h3>
              <p className="mb-3">
                Once you have a model you trust, you can use the optimization engine to find the best values for your parameters. Optimization answers questions like: "What parameter combination maximizes profit?" or "How should we adjust our strategy to hit a target?" The optimization engine uses your model structure and constraints to automatically search for optimal solutions. You specify an objective (what you want to maximize or minimize) and the engine computes which parameter changes lead to the best outcomes.
              </p>
              <p style={{ padding: "12px", background: "rgba(251,146,60,0.1)", border: "1px solid rgba(251,146,60,0.3)", borderRadius: "6px", marginTop: "12px" }}>
                The optimization engine currently requires personal coordination to set up and manage. If you're interested in using optimization for your models, please reach out.
              </p>
            </div>
          </div>
          )}
        </section>

        {/* Operations */}
        <section>
          <button
            onClick={() => toggleSection('operations')}
            className="w-full text-left flex items-center justify-between py-3 px-4 rounded-lg hover:bg-white/5 transition-colors"
            style={{ background: expandedSections.operations ? "rgba(var(--fg-rgb),0.05)" : "transparent" }}
          >
            <h2 className="text-2xl font-bold italic" style={{ color: "var(--fg)" }}>Operations</h2>
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
              style={{ color: "rgba(var(--fg-rgb),0.68)", transform: expandedSections.operations ? "rotate(180deg)" : "rotate(0deg)", transition: "transform 0.3s ease" }}>
              <polyline points="6 9 12 15 18 9"></polyline>
            </svg>
          </button>
          {expandedSections.operations && (
          <div className="space-y-6 text-sm mt-4 px-4" style={{ color: "rgba(var(--fg-rgb),0.75)", lineHeight: "1.7" }}>

            <div>
              <h3 className="font-semibold italic mb-3" style={{ color: "var(--accent)" }}>Circuit view</h3>
              <p>
                The default view presents all your models as a live canvas of interactive cards. Each card shows the model name, the most recent operation, its current status — pending, running, completed, or failed — and a compact trajectory chart of the last completed run. You can schedule a new simulation run for any model directly from its card without navigating away. The canvas reflects the state of all your models at a glance, making it easy to see which are active, which have recent results, and which are waiting to run.
              </p>
            </div>

            <div>
              <h3 className="font-semibold italic mb-3" style={{ color: "var(--accent)" }}>Scheduling a run</h3>
              <p>
                Select any model and open the new operation form. You define the number of steps to simulate, the timestep unit (hourly, daily, weekly, monthly, quarterly, or yearly), the Δt — how many time units each step represents — and optionally a start time and a name. Operations are queued and executed asynchronously: you can schedule multiple runs across different models and they will each execute in turn without any manual intervention. As a run progresses, its card updates in real time. Completed runs become immediately available for calibration, comparison, or further analysis.
              </p>
            </div>

            <div>
              <h3 className="font-semibold italic mb-3" style={{ color: "var(--accent)" }}>Actions</h3>
              <p>
                Each operation can have one or more <strong>Actions</strong> attached — outbound HTTP calls that execute automatically when conditions are met, or on demand when the agent judges the moment is right. An action can create a purchase order, update a CRM deal, post to a webhook, or call any REST endpoint. Actions appear as a count badge on each operation card in the circuit view, and are managed from the operation's detail page. See the <strong>Actions</strong> section below for the full workflow.
              </p>
            </div>

            <div>
              <h3 className="font-semibold italic mb-3" style={{ color: "var(--accent)" }}>Compare view</h3>
              <p className="mb-3">
                The compare view lets you place up to five models side by side and overlay their trajectories on a single shared chart. Each model occupies a slot assigned a consistent colour — the same colour appears on the chart trace, the legend, and the summary stat card beneath it, so there is never any ambiguity about which line belongs to which model.
              </p>
              <p className="mb-3">
                The chart automatically identifies variables present across all selected models and presents them in a selector ranked by variance, so the most informative variables surface first. Switching variables instantly updates the chart and all stat cards. Each stat card shows the initial value, final value, absolute change, and percentage change for that model&apos;s most recent completed run.
              </p>
              <p>
                The comparison handles partial data gracefully. If one of your selected models has not yet completed a run, its slot shows a pending indicator while the other models render normally. You can add a model before its first run has finished and the chart will fill in as soon as results become available, without any manual refresh.
              </p>
            </div>

          </div>
          )}
        </section>

        {/* Model Calibration */}
        <section>
          <button
            onClick={() => toggleSection('calibration')}
            className="w-full text-left flex items-center justify-between py-3 px-4 rounded-lg hover:bg-white/5 transition-colors"
            style={{ background: expandedSections.calibration ? "rgba(var(--fg-rgb),0.05)" : "transparent" }}
          >
            <h2 className="text-2xl font-bold italic" style={{ color: "var(--fg)" }}>Model calibration</h2>
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
              style={{ color: "rgba(var(--fg-rgb),0.68)", transform: expandedSections.calibration ? "rotate(180deg)" : "rotate(0deg)", transition: "transform 0.3s ease" }}>
              <polyline points="6 9 12 15 18 9"></polyline>
            </svg>
          </button>
          {expandedSections.calibration && (
          <div className="space-y-8 text-sm mt-4 px-4" style={{ color: "rgba(var(--fg-rgb),0.75)", lineHeight: "1.7" }}>

            <p>
              Calibration closes the gap between what your model predicted and what actually happened. You provide real measurements — one or more variables at specific points in time — and the tool works out which upstream parameter values to adjust so the simulation would have matched reality more closely. The causal structure of your model stays completely untouched; only the values fed into it change.
            </p>

            <div style={{ background: "rgba(var(--fg-rgb),0.04)", border: "1px solid rgba(var(--fg-rgb),0.1)", borderRadius: "10px", padding: "20px" }}>
              <h3 className="font-semibold italic mb-4" style={{ color: "var(--fg)", fontSize: "14px", letterSpacing: "0.05em", textTransform: "uppercase" }}>How it works</h3>
              <Stepper steps={[
                { label: "Pick a simulation", desc: "Choose a completed simulation run as the baseline — the predictions you want to compare against reality." },
                { label: "Add observations", desc: "Enter the real values you measured for any variable, and optionally which step they were measured at." },
                { label: "Analyze", desc: "The engine retraces each parameter's influence through the full causal chain and finds the joint adjustment that minimises the total gap." },
                { label: "Apply", desc: "Select the suggestions you agree with and apply. Changes take effect on the next simulation run." },
              ]} />
            </div>

            <div className="border-l-2" style={{ borderColor: "var(--accent)", paddingLeft: "20px" }}>
              <h3 className="font-semibold italic mb-2" style={{ color: "var(--accent)" }}>Pick a baseline simulation</h3>
              <p>Open <strong style={{ color: "var(--fg)" }}>Model calibration</strong> from any model page. The left panel lists all completed simulation runs for that model — click the one whose predictions you want to compare against observed reality. Each row shows the run name, number of steps, and Δt. The selected run is highlighted in amber.</p>
            </div>

            <div className="border-l-2" style={{ borderColor: "var(--accent)", paddingLeft: "20px" }}>
              <h3 className="font-semibold italic mb-2" style={{ color: "var(--accent)" }}>Add observations</h3>
              <p className="mb-3">In the right panel, click <strong style={{ color: "var(--fg)" }}>Add variable</strong> for each measurement you have. Select the variable from the dropdown, enter the value you actually observed in reality, and — optionally — the simulation step at which you measured it. Steps are 1-indexed: step 1 is the first simulation step, step 12 is the twelfth. Leaving the step field empty compares against the simulation's final step.</p>
              <p className="mb-3">As soon as you select a variable, a sparkline of its simulated trajectory appears below the row showing the predicted min, max, and last values. If you specify a step, a marker highlights that position on the sparkline and a <strong style={{ color: "var(--fg)" }}>→ step k: X</strong> label shows the exact value the simulation predicted at that step — so you can see the gap between what the simulation expected and what you actually measured before even running the analysis.</p>
              <p>Adding more observations gives the calibration more constraints to work with. With a single observation the engine has one equation and many unknowns — it can find a solution but it may not be unique. Each additional observation you add tightens the system and produces more reliable suggestions.</p>
            </div>

            <div className="border-l-2" style={{ borderColor: "var(--accent)", paddingLeft: "20px" }}>
              <h3 className="font-semibold italic mb-2" style={{ color: "var(--accent)" }}>Run the analysis and read the results</h3>
              <p className="mb-3">Click <strong style={{ color: "var(--fg)" }}>Analyze</strong>. Two result panels appear:</p>
              <p className="mb-2"><strong style={{ color: "var(--fg)" }}>Overall drift gauge</strong> — a ring chart showing the aggregate drift across all observed variables as a single percentage. It uses the root mean square formula: large individual gaps penalise the score more than small ones. The colour codes the severity: green under 5%, amber 5–15%, red above 15%. With only one observed variable, the ring and the per-variable number are identical.</p>
              <p><strong style={{ color: "var(--fg)" }}>Divergence rows</strong> — one row per variable you observed. Each row shows the variable name and type, a drift chart (explained below), the drift percentage, and the direction: <em>over-predicted</em> means the simulation ran higher than reality; <em>under-predicted</em> means reality was higher. The exact simulation value and your observed value are shown on the right.</p>
            </div>

            <div className="border-l-2" style={{ borderColor: "var(--accent)", paddingLeft: "20px" }}>
              <h3 className="font-semibold italic mb-2" style={{ color: "var(--accent)" }}>Reading the drift chart</h3>
              <p className="mb-3">Each divergence row contains a small chart that tells the complete drift story visually:</p>

              {/* ── Annotated drift-chart schema ── */}
              <div className="my-4 flex justify-center rounded-xl py-4" style={{ background: "rgba(var(--fg-rgb),0.025)", border: "1px solid rgba(var(--fg-rgb),0.1)" }}>
                <svg viewBox="0 0 440 185" width="100%" style={{ maxWidth: 440 }} role="img" aria-label="Drift chart: predicted trajectory versus observed value, with the gap shaded as drift">
                  <defs>
                    <linearGradient id="usageDriftArea" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" style={{ stopColor: "rgba(var(--accent-rgb),0.26)" }} />
                      <stop offset="100%" style={{ stopColor: "rgba(var(--accent-rgb),0)" }} />
                    </linearGradient>
                  </defs>

                  {/* axes */}
                  <line x1="40" y1="18" x2="40" y2="150" strokeWidth="1" style={{ stroke: "rgba(var(--fg-rgb),0.18)" }} />
                  <line x1="40" y1="150" x2="388" y2="150" strokeWidth="1" style={{ stroke: "rgba(var(--fg-rgb),0.18)" }} />

                  {/* trajectory area + line */}
                  <polygon points="40,138 95,128 150,112 205,90 260,72 315,58 360,48 360,150 40,150" fill="url(#usageDriftArea)" />
                  <polyline points="40,138 95,128 150,112 205,90 260,72 315,58 360,48" fill="none" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ stroke: "rgba(var(--fg-rgb),0.85)" }} />

                  {/* gap zone (= drift) */}
                  <rect x="351" y="48" width="18" height="44" rx="2" strokeWidth="1" strokeDasharray="3 3" style={{ fill: "rgba(var(--c-neg-rgb),0.16)", stroke: "rgba(var(--c-neg-rgb),0.5)" }} />
                  <line x1="377" y1="48" x2="377" y2="92" strokeWidth="1.5" style={{ stroke: "rgba(var(--c-neg-rgb),0.85)" }} />
                  <polyline points="374,51 377,48 380,51" fill="none" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" style={{ stroke: "rgba(var(--c-neg-rgb),0.85)" }} />
                  <polyline points="374,89 377,92 380,89" fill="none" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" style={{ stroke: "rgba(var(--c-neg-rgb),0.85)" }} />
                  <text x="385" y="73" fontSize="10" fontWeight="700" style={{ fill: "rgba(var(--c-neg-rgb),0.95)" }}>drift</text>

                  {/* predicted (filled dot) */}
                  <circle cx="360" cy="48" r="4.5" style={{ fill: "rgba(var(--fg-rgb),0.95)" }} />
                  <text x="350" y="40" fontSize="10" textAnchor="end" style={{ fill: "rgba(var(--fg-rgb),0.75)" }}>predicted</text>

                  {/* observed (ring marker) */}
                  <circle cx="360" cy="92" r="6" fill="none" strokeWidth="2" style={{ stroke: "var(--accent)" }} />
                  <circle cx="360" cy="92" r="1.8" style={{ fill: "var(--accent)" }} />
                  <text x="350" y="107" fontSize="10" textAnchor="end" style={{ fill: "var(--accent)" }}>observed</text>

                  {/* axis hints */}
                  <text x="330" y="170" fontSize="9" style={{ fill: "rgba(var(--fg-rgb),0.4)" }}>step →</text>
                  <text x="13" y="88" fontSize="9" transform="rotate(-90 13 88)" style={{ fill: "rgba(var(--fg-rgb),0.4)" }}>value</text>
                </svg>
              </div>

              <div className="space-y-2 mb-3">
                {([
                  ["Trajectory line + gradient area", "The simulation's predicted values over time, shown as a white polyline with a coloured gradient fill underneath. This is the full history of what the model expected to happen."],
                  ["Filled dot (end of trajectory)", "Where the simulation's prediction ended up at the comparison step. This is what the model predicted."],
                  ["Coloured gap zone", "The shaded rectangle between the trajectory endpoint and the observed value. The bigger this zone, the larger the divergence. Its colour matches the drift severity."],
                  ["Ring marker (observed value)", "A hollow ring with a centre dot placed at the level where you actually observed the variable. The gap between the filled dot and the ring IS the drift, made visible."],
                ] as [string, string][]).map(([label, desc]) => (
                  <div key={label} className="flex gap-3">
                    <span className="font-semibold shrink-0" style={{ color: "var(--accent)", minWidth: 200 }}>{label}</span>
                    <span>{desc}</span>
                  </div>
                ))}
              </div>
              <p>When the filled dot and the ring are far apart, the gap is large. When they overlap, the simulation was accurate. The coloured gap zone between them makes this immediately readable without needing to check the numbers.</p>
            </div>

            <div className="border-l-2" style={{ borderColor: "var(--accent)", paddingLeft: "20px" }}>
              <h3 className="font-semibold italic mb-2" style={{ color: "var(--accent)" }}>Drift formula</h3>
              <p className="mb-2">Drift is computed as a signed percentage:</p>
              <div style={{ background: "rgba(var(--fg-rgb),0.04)", border: "1px solid rgba(var(--fg-rgb),0.1)", borderRadius: "6px", padding: "10px 14px", fontFamily: "monospace", fontSize: "12px", color: "rgba(var(--fg-rgb),0.7)" }}>
                drift = (predicted − observed) / |observed|
              </div>
              <p className="mt-2">A positive drift means the simulation over-predicted (predicted &gt; observed). A negative drift means the simulation under-predicted. The percentage shown is the absolute value — direction is shown separately by the up or down arrow label.</p>
            </div>

            <div className="border-l-2" style={{ borderColor: "var(--accent)", paddingLeft: "20px" }}>
              <h3 className="font-semibold italic mb-2" style={{ color: "var(--accent)" }}>How suggestions are computed</h3>
              <p className="mb-3">When you click Analyze, the engine re-runs the simulation from scratch with the full computation graph kept in memory. This lets it trace exactly how each parameter's value propagated its influence — step by step, through every intermediate calculation — all the way to the output you observed. For an observation at step 12, it traces through all 12 steps, not just the last one.</p>
              <p className="mb-3">It then builds a joint equation across all parameters and all observations simultaneously: what combination of proportional adjustments minimises the total gap across everything you measured at once? Parameters are compared fairly regardless of their magnitude — a 10% change to a rate of 0.05 and a 10% change to a budget of 5,000,000 are treated as equally costly. Each suggested change is also capped at ±80% of the current value to keep suggestions realistic.</p>
              <p>The result is not a list of independent per-parameter fixes. It is a single jointly optimal solution — the set of changes that, applied together, best explains the full set of observations you provided.</p>
            </div>

            <div className="border-l-2" style={{ borderColor: "var(--accent)", paddingLeft: "20px" }}>
              <h3 className="font-semibold italic mb-2" style={{ color: "var(--accent)" }}>Review calibrations</h3>
              <p className="mb-3">The <strong style={{ color: "var(--fg)" }}>Calibrations</strong> panel lists the parameters the engine recommends adjusting, ranked by their share of the total correction.</p>
              <p className="mb-3">Each row shows: the variable's <strong style={{ color: "var(--fg)" }}>current value</strong>, the <strong style={{ color: "var(--fg)" }}>suggested value</strong>, the percentage change required, and an <strong style={{ color: "var(--fg)" }}>influence bar</strong>. The influence % is each variable's proportional share of the total causal correction — all candidates together sum to 100%, so a variable at 74% means it carries 74% of the total pull needed to close the gap. Impact labels (high, medium, low) are rank-based: the top variable is always high, the next two medium, the rest low.</p>
              <p className="mb-3">A yellow warning icon appears next to suggestions that require a very large change. This means the variable has limited leverage — closing the gap through it alone would require an unrealistic adjustment. Prioritise higher-influence variables instead; they produce the same effect with a much smaller change.</p>
              <p className="mb-3">Use the <strong style={{ color: "var(--fg)" }}>min. influence</strong> slider to focus on higher-signal suggestions. The counter shows how many are visible and what share of total influence they represent. If the slider filters everything out, a Reset filter button restores the view.</p>
              <p>Check the boxes next to suggestions you agree with — use <strong style={{ color: "var(--fg)" }}>Select all</strong> to check all visible — then click <strong style={{ color: "var(--fg)" }}>Apply selected</strong>. The values are written to the model and take effect on the next simulation run.</p>
            </div>

            <div className="border-l-2" style={{ borderColor: "var(--accent)", paddingLeft: "20px" }}>
              <h3 className="font-semibold italic mb-2" style={{ color: "var(--accent)" }}>What applying changes</h3>
              <p className="mb-2">Applying a suggestion writes the new value to the model immediately:</p>
              <div className="space-y-1.5">
                {([
                  ["No formula", "Updates the value used everywhere that parameter appears."],
                  ["Carries state", "Updates what it holds at step 0 — the starting point for the next run. Useful for quantities you control directly (budget, headcount, inventory). It will not fix a wrong formula or a missing relationship."],
                ] as [string, string][]).map(([label, desc]) => (
                  <div key={label} className="flex gap-3">
                    <span className="font-semibold shrink-0" style={{ color: "var(--accent)", minWidth: 160 }}>{label}</span>
                    <span>{desc}</span>
                  </div>
                ))}
              </div>
            </div>

            <div className="border-l-2" style={{ borderColor: "var(--accent)", paddingLeft: "20px" }}>
              <h3 className="font-semibold italic mb-2" style={{ color: "var(--accent)" }}>When no suggestions appear</h3>
              <p className="mb-2">There are two distinct cases. If the filter slider is set above zero and all suggestions fall below the threshold, a <em>No suggestions above X% influence</em> message appears — drag the slider down or click Reset to see the full list again.</p>
              <p>If no suggestions appear even at 0% filter, the variables you observed are the model's root-level inputs with nothing upstream driving them. Adjust their values directly on the parameter detail pages and re-simulate.</p>
            </div>

            <div className="border-l-2" style={{ borderColor: "var(--accent)", paddingLeft: "20px" }}>
              <h3 className="font-semibold italic mb-2" style={{ color: "var(--accent)" }}>Structural hint</h3>
              <p>If the overall drift exceeds 20%, a <strong style={{ color: "var(--fg)" }}>Structural hint</strong> banner appears at the bottom of the calibrations panel. This means the remaining gap is too large to explain by any combination of parameter adjustments — a causal relationship is likely missing from the model entirely. Applying suggestions will reduce the drift somewhat, but the model needs a new equation or connection before calibration can close the gap fully.</p>
            </div>

            <div style={{ background: "var(--accent-subtle)", border: "1px solid var(--accent-muted)", borderRadius: "8px", padding: "16px 20px" }}>
              <p style={{ margin: 0 }}>
                <strong style={{ color: "var(--fg)" }}>Nothing is applied automatically.</strong>{" "}
                Calibration is always a manual review step. The engine proposes; you decide. Re-run the simulation after applying to see how much the drift improved, then calibrate again if needed.
              </p>
            </div>

          </div>
          )}
        </section>

        {/* Building a Predictive Model */}
        <section>
          <button
            onClick={() => toggleSection('predictive')}
            className="w-full text-left flex items-center justify-between py-3 px-4 rounded-lg hover:bg-white/5 transition-colors"
            style={{ background: expandedSections.predictive ? "rgba(var(--fg-rgb),0.05)" : "transparent" }}
          >
            <h2 className="text-2xl font-bold italic" style={{ color: "var(--fg)" }}>Building a Predictive Model</h2>
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
              style={{ color: "rgba(var(--fg-rgb),0.5)", transform: expandedSections.predictive ? "rotate(180deg)" : "rotate(0deg)", transition: "transform 0.3s ease" }}>
              <polyline points="6 9 12 15 18 9"></polyline>
            </svg>
          </button>
          {expandedSections.predictive && (
          <div className="space-y-8 text-sm mt-4 px-4" style={{ color: "rgba(var(--fg-rgb),0.75)", lineHeight: "1.7" }}>
            <p>Once you have a working simulation model, you can train a predictive model directly on its data. It learns the dynamics of your system and can then forecast future states from any starting point — without re-running the full simulation engine. This is useful for fast what-if exploration and for understanding how sensitive your system is to different initial conditions.</p>

            {/* How it works — big picture */}
            <div style={{ background: "rgba(var(--fg-rgb),0.04)", border: "1px solid rgba(var(--fg-rgb),0.1)", borderRadius: "10px", padding: "20px" }}>
              <h3 className="font-semibold italic mb-4" style={{ color: "var(--fg)", fontSize: "14px", letterSpacing: "0.05em", textTransform: "uppercase" }}>How it works</h3>
              <Stepper steps={[
                { label: "Build", desc: "Name your parameters and give them formulas that describe your system." },
                { label: "Simulate", desc: "Run the engine to generate time-series trajectories for all variables." },
                { label: "Train", desc: "Select simulation runs as training data. The model fits in under a second." },
                { label: "Forecast", desc: "Set a starting point and project forward. Each step feeds the next." },
              ]} />
            </div>

            {/* Analytical training callout */}
            <div style={{ background: "var(--accent-subtle)", border: "1px solid var(--accent-muted)", borderRadius: "8px", padding: "16px 20px" }}>
              <p style={{ margin: 0 }}>
                <strong style={{ color: "var(--fg)" }}>Training is analytical, not learned.</strong>{" "}
                The model fits a linear transition matrix directly from your simulation data using linear algebra — no gradient descent, no epochs, no randomness. Training typically completes in under a second regardless of how many variables your model has. The more simulation runs you include as training data, the better the model captures the range of your system's behaviour.
              </p>
            </div>

            <div className="border-l-2" style={{ borderColor: "var(--accent)", paddingLeft: "20px" }}>
              <h3 className="font-semibold italic mb-2" style={{ color: "var(--accent)" }}>Step 1: Train the model</h3>
              <p>Open the <strong style={{ color: "var(--fg)" }}>Train Model</strong> panel and select which simulation runs to use as training data. Each run you include gives the model more trajectories to learn from. Click <em>Train</em> — the model fits and saves in under a second, associated with this state.</p>
            </div>
            <div className="border-l-2" style={{ borderColor: "var(--accent)", paddingLeft: "20px" }}>
              <h3 className="font-semibold italic mb-2" style={{ color: "var(--accent)" }}>Step 2: Open the Playground</h3>
              <p>Navigate to the <strong style={{ color: "var(--fg)" }}>Playground</strong> panel. The model selector lists all trained predictive models for this state. Select the model you just trained. The <strong style={{ color: "var(--fg)" }}>Starting point</strong> section pre-fills with your model&apos;s initial values, with every parameter shown for reference.</p>
            </div>
            <div className="border-l-2" style={{ borderColor: "var(--accent)", paddingLeft: "20px" }}>
              <h3 className="font-semibold italic mb-2" style={{ color: "var(--accent)" }}>Step 3: Set your starting point</h3>
              <p>The starting point defines where your system is <em>right now</em>. Override any pre-filled value with your current real-world figures. The model projects forward from exactly this state — the more accurate your starting point, the more meaningful the forecast.</p>
            </div>
            <div className="border-l-2" style={{ borderColor: "var(--accent)", paddingLeft: "20px" }}>
              <h3 className="font-semibold italic mb-2" style={{ color: "var(--accent)" }}>Step 4: Run a prediction</h3>
              <p>Use the <strong style={{ color: "var(--fg)" }}>How many steps into the future?</strong> slider to set your forecast horizon, then click <em>Run prediction</em>. The model generates one predicted state per step autoregressively — each step's output becomes the next step's input. Results are grouped by whether a parameter carries state, each with an interactive chart (X = simulation step, Y = value). Hover over any chart to read the exact value at that step.</p>
            </div>
            <div className="border-l-2" style={{ borderColor: "var(--accent)", paddingLeft: "20px" }}>
              <h3 className="font-semibold italic mb-2" style={{ color: "var(--accent)" }}>Step 5: Compare models against the simulation</h3>
              <p className="mb-3">The <strong style={{ color: "var(--fg)" }}>Compare vs Simulation</strong> button runs a fresh simulation from the same starting point and overlays every trained model's predictions on top of the ground truth. The dashed white line is the simulation. Each colored line is a model. A <strong style={{ color: "rgba(var(--c-neg-rgb),0.8)" }}>diverged</strong> badge means that model was more than 50% off the simulation at some point for that variable — a quick signal of where to not trust it.</p>
              <p>Use this view before committing to a prediction: if two models have similar Loss scores but one diverges on the quantities you care about, pick the other. As always, low loss does not guarantee accurate multi-step prediction.</p>
            </div>
            <div className="border-l-2" style={{ borderColor: "var(--accent)", paddingLeft: "20px" }}>
              <h3 className="font-semibold italic mb-2" style={{ color: "var(--accent)" }}>Understanding the model's nature and limitations</h3>
              <p className="mb-3">The predictive model is, at its core, a <em>compact representation</em> of your simulation's dynamics. It captures the shape and direction of your system's behaviour well, but it is only as good as the training data it was built from — if the simulation runs you trained on happened to sample toward one end of your parameter distributions, the model's forecasts will reflect that.</p>
              <p className="mb-3">The further your starting point deviates from the values seen during training, the wider the error margin becomes. Close to the training distribution, forecasts are reliable guides. Far from it, they are better understood as directional indicators — useful for knowing which variables are likely to grow or contract, but not precise enough to act on specific numbers without cross-checking against a full simulation run.</p>
              <p>For this reason, treat the Playground as a <em>thinking tool</em>, not a measurement instrument. It is at its best when asking "what direction does my system move if I start here?" — and at its worst when you need a precise answer. When precision matters, run the simulation engine. When you need to explore quickly across many starting conditions, the predictive model is the right tool.</p>
            </div>
          </div>
          )}
        </section>

        {/* Structure Graph */}
        <section>
          <button
            onClick={() => toggleSection('structure_graph')}
            className="w-full text-left flex items-center justify-between py-3 px-4 rounded-lg hover:bg-white/5 transition-colors"
            style={{ background: expandedSections.structure_graph ? "rgba(var(--fg-rgb),0.05)" : "transparent" }}
          >
            <h2 className="text-2xl font-bold italic" style={{ color: "var(--fg)" }}>
              Model graph and scenario overrides
            </h2>
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
              style={{ color: "rgba(var(--fg-rgb),0.68)", transform: expandedSections.structure_graph ? "rotate(180deg)" : "rotate(0deg)", transition: "transform 0.3s ease" }}>
              <polyline points="6 9 12 15 18 9"></polyline>
            </svg>
          </button>
          {expandedSections.structure_graph && (
          <div className="space-y-8 text-sm mt-4 px-4" style={{ color: "rgba(var(--fg-rgb),0.75)", lineHeight: "1.7" }}>

            <p>
              The <strong style={{ color: "var(--fg)" }}>Model graph</strong> is a live diagram of your model's structure. It shows every parameter and their operation dependencies as nodes, with arrows indicating which parameters feed into which operations. Unlike the post-simulation Influence Graph, the Model graph reflects your model's current definition — it updates as you add or remove parameters.
            </p>
            <p>
              It appears in two places: a <strong style={{ color: "var(--fg)" }}>read-only view</strong> on the model main page (click the graph icon next to Playground), useful for reviewing structure at a glance; and an <strong style={{ color: "var(--fg)" }}>interactive view</strong> inside the Simulation Engine card (click the graph icon in its header), where you can override values before running a simulation.
            </p>

            <div style={{ background: "rgba(var(--fg-rgb),0.04)", border: "1px solid rgba(var(--fg-rgb),0.1)", borderRadius: "10px", padding: "20px" }}>
              <h3 className="font-semibold italic mb-4" style={{ color: "var(--fg)", fontSize: "14px", letterSpacing: "0.05em", textTransform: "uppercase" }}>Node types</h3>
              <div className="space-y-3">
                {([
                  ["Amber nodes", "Dynamic parameters whose formula names themselves — they build on what they already hold. Their position reflects the value they carry over time."],
                  ["Emerald nodes", "Dynamic parameters with a formula that reads only other parameters, worked out fresh each step."],
                  ["Violet nodes", "Parameters with no formula — constant values that don't change unless manually updated or tuned."],
                  ["Arrow direction", "A → B means A is referenced inside B's formula. Follow the arrows to trace how any input propagates through the model."],
                ] as [string, string][]).map(([label, desc]) => (
                  <div key={label} className="flex gap-3">
                    <span className="font-semibold shrink-0" style={{ color: "var(--accent)", minWidth: 120 }}>{label}</span>
                    <span>{desc}</span>
                  </div>
                ))}
              </div>
            </div>

            <div className="border-l-2" style={{ borderColor: "var(--accent)", paddingLeft: "20px" }}>
              <h3 className="font-semibold italic mb-2" style={{ color: "var(--accent)" }}>Navigating: zoom and pan</h3>
              <p>Use the <strong style={{ color: "var(--fg)" }}>scroll wheel</strong> to zoom in and out. Click and drag on the background to pan. The <strong style={{ color: "var(--fg)" }}>+ / −</strong> buttons in the bottom-right adjust zoom by fixed steps. The <strong style={{ color: "var(--fg)" }}>⊙</strong> button resets the view to fit all nodes. Drag individual nodes to rearrange the layout.</p>
            </div>

            <div className="border-l-2" style={{ borderColor: "var(--accent)", paddingLeft: "20px" }}>
              <h3 className="font-semibold italic mb-2" style={{ color: "var(--accent)" }}>Setting scenario overrides</h3>
              <p className="mb-3">Open the interactive graph from the Simulation Engine card and click any parameter node. A small popup appears showing the parameter's current value and a number input — type your override, then press <strong style={{ color: "var(--fg)" }}>Enter</strong> or click <strong style={{ color: "var(--fg)" }}>Set</strong>. The node turns amber. A count badge on the graph button shows how many overrides are active, and a <strong style={{ color: "var(--fg)" }}>Reset N overrides</strong> button appears at the top of the graph modal.</p>
              <p>Overrides are temporary — they apply only to the next simulation run and do not modify the saved model. This is the fastest way to stress-test assumptions: set an override, run, inspect results, clear, repeat.</p>
            </div>

            <div className="border-l-2" style={{ borderColor: "var(--accent)", paddingLeft: "20px" }}>
              <h3 className="font-semibold italic mb-2" style={{ color: "var(--accent)" }}>Clearing overrides</h3>
              <p>Click the amber <strong style={{ color: "var(--fg)" }}>×</strong> badge on any overridden node to clear that specific override. To reset all at once, use the <strong style={{ color: "var(--fg)" }}>Reset N overrides</strong> button in the modal header.</p>
            </div>

            <div className="border-l-2" style={{ borderColor: "var(--accent)", paddingLeft: "20px" }}>
              <h3 className="font-semibold italic mb-2" style={{ color: "var(--accent)" }}>Focusing connections</h3>
              <p>Click any node to highlight it and all its direct dependencies — connected arrows brighten and the rest of the graph dims, making it easy to trace which variables feed into which. Click an arrow directly to focus just that connection and its two endpoint nodes. Click the same element again, or click elsewhere, to return to the normal view.</p>
            </div>

            <div className="border-l-2" style={{ borderColor: "var(--accent)", paddingLeft: "20px" }}>
              <h3 className="font-semibold italic mb-2" style={{ color: "var(--accent)" }}>Override behaviour with multiple dimensions</h3>
              <p>When your simulation has more than one dimension (N &gt; 1), each dimension still diverges based on its deviation setting — but all dimensions now start from your override value rather than the saved initial value. This means you can ask "what does the spread of outcomes look like if we begin with 10× capital?" and get all N paths anchored at the overridden starting point.</p>
            </div>

            <div style={{ background: "var(--accent-subtle)", border: "1px solid var(--accent-muted)", borderRadius: "8px", padding: "16px 20px" }}>
              <p style={{ margin: 0 }}>
                <strong style={{ color: "var(--fg)" }}>Overrides never touch your saved model.</strong>{" "}
                The initial values, parameter values, and operations stored in the database are completely untouched by a scenario override run. If you decide a scenario value should become the new default, open the element's detail page and update it there manually.
              </p>
            </div>

          </div>
          )}
        </section>

        {/* Influence Graph */}
        <section>
          <button
            onClick={() => toggleSection('influence_graph')}
            className="w-full text-left flex items-center justify-between py-3 px-4 rounded-lg hover:bg-white/5 transition-colors"
            style={{ background: expandedSections.influence_graph ? "rgba(var(--fg-rgb),0.05)" : "transparent" }}
          >
            <h2 className="text-2xl font-bold italic" style={{ color: "var(--fg)" }}>
              Simulation Influence Graph
            </h2>
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
              style={{ color: "rgba(var(--fg-rgb),0.68)", transform: expandedSections.influence_graph ? "rotate(180deg)" : "rotate(0deg)", transition: "transform 0.3s ease" }}>
              <polyline points="6 9 12 15 18 9"></polyline>
            </svg>
          </button>
          {expandedSections.influence_graph && (
          <div className="space-y-8 text-sm mt-4 px-4" style={{ color: "rgba(var(--fg-rgb),0.75)", lineHeight: "1.7" }}>

            <p>
              After running a simulation, Scillion builds an <strong style={{ color: "var(--fg)" }}>Influence Graph</strong> — a causal map of your model. Every parameter appears as a node. Every arrow shows that one parameter appears in another's operation, meaning it directly drives its behaviour. The graph is computed from real simulation data: edge direction comes from operation structure, edge colour from the measured influence direction, and edge thickness from the Pearson correlation between the two time-series.
            </p>

            <div style={{ background: "rgba(var(--accent-rgb),0.04)", border: "1px solid rgba(var(--accent-rgb),0.12)", borderRadius: "10px", padding: "20px" }}>
              <h3 className="font-semibold italic mb-3" style={{ color: "var(--accent)", fontSize: "13px", letterSpacing: "0.05em", textTransform: "uppercase" }}>How influence is measured</h3>
              <p className="mb-3">
                Scillion's simulation engine is fully <strong style={{ color: "var(--fg)" }}>differentiable</strong>. Every operation you write — stateless functions, stateful update rules — is evaluated as a node in a computational graph where every operation tracks its partial derivatives automatically. This is the same principle behind modern deep learning frameworks, applied directly to your causal dynamics model.
              </p>
              <p className="mb-3">
                When the influence graph is built, the engine performs a <strong style={{ color: "var(--fg)" }}>backward pass</strong> (reverse-mode automatic differentiation) from each target variable back through the entire formula graph. The result for each upstream variable is its <strong style={{ color: "var(--fg)" }}>gradient</strong> — ∂(target) / ∂(variable) — the exact rate at which a small change in that variable propagates to the output at each simulation step. This is not a statistical estimate: it is an analytic derivative computed directly from your equations.
              </p>
              <p>
                Arrow <strong style={{ color: "var(--fg)" }}>colour</strong> reflects the sign of this gradient — blue means the derivative is positive (the two variables move together), red means negative (they move in opposition). Arrow <strong style={{ color: "var(--fg)" }}>thickness</strong> reflects the absolute Pearson correlation between the two variables' full time-series, capturing how strongly they co-vary over the entire simulation horizon. Together these two signals let you distinguish between a variable that <em>drives</em> an outcome (high gradient) and one that merely <em>tracks</em> it (high correlation but low gradient).
              </p>
            </div>

            <div style={{ background: "rgba(var(--fg-rgb),0.04)", border: "1px solid rgba(var(--fg-rgb),0.1)", borderRadius: "10px", padding: "20px" }}>
              <h3 className="font-semibold italic mb-4" style={{ color: "var(--fg)", fontSize: "14px", letterSpacing: "0.05em", textTransform: "uppercase" }}>How to read the graph</h3>
              <div className="space-y-3">
                {([
                  ["Node colour", "Amber = stateful (carries history) · Emerald = stateless with operation (recomputed each step) · Violet = stateless without operation (fixed value). Each kind has a distinct colour so you can see the structure at a glance."],
                  ["Arrow direction", "An arrow from A → B means A appears in B's operation. A is referenced by a stateless function, or directly in a stateful parameter's update rule."],
                  ["Arrow colour", "Blue = positive influence (as A grows, B tends to grow). Red = negative influence (as A grows, B tends to fall). Grey = neutral or no measurable effect."],
                  ["Arrow thickness", "Proportional to |r| — the absolute Pearson correlation between the two variables' time-series. Thick blue arrows are the strongest positive drivers."],
                  ["r (in labels)", "When you click a node, each connected variable shows an r value — the Pearson correlation coefficient. 100% = perfectly correlated, 0% = no linear relationship."],
                ] as [string, string][]).map(([label, desc]) => (
                  <div key={label} className="flex gap-3">
                    <span className="font-semibold shrink-0" style={{ color: "var(--accent)", minWidth: 120 }}>{label}</span>
                    <span>{desc}</span>
                  </div>
                ))}
              </div>
            </div>

            <div className="border-l-2" style={{ borderColor: "var(--accent)", paddingLeft: "20px" }}>
              <h3 className="font-semibold italic mb-2" style={{ color: "var(--accent)" }}>Opening the graph</h3>
              <p>Run a simulation and open the results modal. Switch to the <strong style={{ color: "var(--fg)" }}>Graph</strong> tab at the top of the modal. The graph renders automatically — nodes are positioned by a force-directed layout that clusters densely connected parameters. If the graph is empty, make sure your model has at least one stateless function or stateful parameter with a defined operation that references other parameters.</p>
            </div>

            <div className="border-l-2" style={{ borderColor: "var(--accent)", paddingLeft: "20px" }}>
              <h3 className="font-semibold italic mb-2" style={{ color: "var(--accent)" }}>Navigating: zoom and pan</h3>
              <p className="mb-3">Use the <strong style={{ color: "var(--fg)" }}>scroll wheel</strong> to zoom in and out centred on your cursor. Click and drag on the background to pan the canvas. The <strong style={{ color: "var(--fg)" }}>+ / −</strong> buttons in the bottom-right corner adjust zoom by fixed increments. The <strong style={{ color: "var(--fg)" }}>⊙</strong> button resets the view to fit all nodes.</p>
            </div>

            <div className="border-l-2" style={{ borderColor: "var(--accent)", paddingLeft: "20px" }}>
              <h3 className="font-semibold italic mb-2" style={{ color: "var(--accent)" }}>Pinned information labels</h3>
              <p className="mb-3">Click any node to pin a floating label that shows the variable's name, type, initial and final simulation values, total change, and percentage change. The label stays visible until you click the node again to dismiss it. You can pin multiple labels at the same time to compare variables side by side.</p>
              <p>Each label is fully interactive: <strong style={{ color: "var(--fg)" }}>drag</strong> it anywhere on the canvas by clicking and dragging its body. <strong style={{ color: "var(--fg)" }}>Resize</strong> it by dragging any edge or corner — the cursor changes to show which direction you can drag. Minimum size is enforced to keep the content readable.</p>
            </div>

            <div className="border-l-2" style={{ borderColor: "var(--accent)", paddingLeft: "20px" }}>
              <h3 className="font-semibold italic mb-2" style={{ color: "var(--accent)" }}>Filtering by variable type</h3>
              <p>The category toggle pills at the top of the graph let you show or hide stateful and stateless nodes. This is useful when a model has many parameters and you want to focus only on the structural dynamics between stateful parameters, or trace how a fixed value propagates through computed stateless parameters into stateful update rules.</p>
            </div>

            <div className="border-l-2" style={{ borderColor: "var(--accent)", paddingLeft: "20px" }}>
              <h3 className="font-semibold italic mb-2" style={{ color: "var(--accent)" }}>Info panel</h3>
              <p>Click the <strong style={{ color: "var(--fg)" }}>ℹ</strong> button in the graph toolbar to open the legend and reading guide. It explains node colours, arrow directions, influence polarity, and edge thickness — useful when sharing the graph with someone unfamiliar with the format.</p>
            </div>

            <div className="border-l-2" style={{ borderColor: "var(--accent)", paddingLeft: "20px" }}>
              <h3 className="font-semibold italic mb-2" style={{ color: "var(--accent)" }}>Exporting the graph</h3>
              <p className="mb-3">Two export formats are available from the toolbar:</p>
              <ul className="list-disc list-inside space-y-2 mb-3">
                <li><strong style={{ color: "var(--fg)" }}>PDF/PNG</strong> — captures the current view as a static image. Useful for reports and presentations.</li>
                <li><strong style={{ color: "var(--fg)" }}>Interactive HTML</strong> — downloads a standalone HTML file that contains the full graph with zoom, pan, node-click labels, drag/resize labels, and the info panel — no internet connection required. The exported file is branded with a <em>scillion.com</em> link for easy reference. Share it with stakeholders who need to explore the graph themselves.</li>
              </ul>
              <p>The HTML export captures your current view exactly: any labels you have pinned open, the current zoom level, and the active type filters are all preserved in the exported file.</p>
            </div>

            <div style={{ background: "var(--accent-subtle)", border: "1px solid var(--accent-muted)", borderRadius: "8px", padding: "16px 20px" }}>
              <p style={{ margin: 0 }}>
                <strong style={{ color: "var(--fg)" }}>The graph shows both operation edges and composition edges.</strong>{" "}
                This means you see the full causal chain: how stateless constants feed into stateless functions, how those functions feed into stateful update rules, and ultimately how stateful parameters evolve. A stateless constant that is never referenced appears isolated — a useful signal that it is unused or that an operation reference is missing.
              </p>
            </div>

          </div>
          )}
        </section>

        {/* Vectorization / Monte Carlo Section */}
        <section>
          <button
            onClick={() => toggleSection('vectorization')}
            className="w-full text-left flex items-center justify-between py-3 px-4 rounded-lg hover:bg-white/5 transition-colors"
            style={{ background: expandedSections.vectorization ? "rgba(var(--fg-rgb),0.05)" : "transparent" }}
          >
            <h2 className="text-2xl font-bold italic" style={{ color: "var(--fg)" }}>
              Vectorization: Monte Carlo simulations and dimensions
            </h2>
            <svg
              width="24"
              height="24"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              style={{
                color: "rgba(var(--fg-rgb),0.68)",
                transform: expandedSections.vectorization ? "rotate(180deg)" : "rotate(0deg)",
                transition: "transform 0.3s ease"
              }}
            >
              <polyline points="6 9 12 15 18 9"></polyline>
            </svg>
          </button>
          {expandedSections.vectorization && (
          <div className="space-y-4 mt-4">
            <div className="border-l-2" style={{ borderColor: "var(--accent)", paddingLeft: "20px" }}>
              <h3 className="font-semibold italic mb-2" style={{ color: "var(--accent)" }}>What are dimensions?</h3>
              <p className="mb-3">
                Dimensions let you run several versions of your model in one go. Instead of simulating a single "what happens next" story, you simulate multiple — each starting from slightly different conditions. This is useful for:
              </p>
              <ul className="list-disc list-inside mb-3 space-y-1">
                <li>Scenario planning — best case, base case, and worst case side by side</li>
                <li>Stress testing — how much do outcomes vary if starting conditions shift slightly?</li>
                <li>Portfolio or segment analysis — one dimension per product, region, or customer type</li>
              </ul>
            </div>

            <div className="border-l-2" style={{ borderColor: "var(--accent)", paddingLeft: "20px" }}>
              <h3 className="font-semibold italic mb-2" style={{ color: "var(--accent)" }}>Multi-axis models</h3>
              <p className="mb-3">
                For more structured analysis you can define two independent groupings — for example <em>5 market scenarios × 10 product lines</em>. Each combination gets its own simulation path, so you can answer questions like "under the pessimistic scenario, which product line hits trouble first?" in a single run.
              </p>
              <p>
                Use the <strong>+ axis</strong> button in the model editor to add a second grouping and name each entry. Every variable in your model will then show a value per combination, and each can be connected to its own live data feed.
              </p>
            </div>

            <div className="border-l-2" style={{ borderColor: "var(--accent)", paddingLeft: "20px" }}>
              <h3 className="font-semibold italic mb-2" style={{ color: "var(--accent)" }}>Naming your dimensions</h3>
              <p className="mb-3">
                Give each dimension a meaningful name — "Optimistic", "Base", "Pessimistic", or "EMEA", "APAC", "Americas". Open <strong>Labels</strong> under any axis to set them. Unnamed dimensions fall back to D1, D2, … automatically.
              </p>
              <p>Names appear in charts, results tables, and exports — making it immediately clear which path is which.</p>
            </div>

            <div className="border-l-2" style={{ borderColor: "var(--accent)", paddingLeft: "20px" }}>
              <h3 className="font-semibold italic mb-2" style={{ color: "var(--accent)" }}>Setting values per dimension</h3>
              <p className="mb-3">
                Every parameter has a <strong>Default</strong> value that applies to all dimensions unless you override it. Open any parameter's detail page to set a specific value for each dimension — for example, different starting inventory levels per region or different growth rates per scenario.
              </p>
              <p>
                You can also connect each dimension to a live data feed from an external API, so the value is automatically updated before every simulation run.
              </p>
            </div>

            <div className="border-l-2" style={{ borderColor: "var(--accent)", paddingLeft: "20px" }}>
              <h3 className="font-semibold italic mb-2" style={{ color: "var(--accent)" }}>Reading the results</h3>
              <p className="mb-3">
                After running a multi-dimension simulation, the results panel shows all dimensions as separate lines on the same chart for each variable. Use the ← → arrows to move between variables and see how each one evolves differently across your scenarios or segments.
              </p>
            </div>
          </div>
          )}
        </section>

        {/* Examples Section */}
        <section>
          <button
            onClick={() => toggleSection('examples')}
            className="w-full text-left flex items-center justify-between py-3 px-4 rounded-lg hover:bg-white/5 transition-colors"
            style={{ background: expandedSections.examples ? "rgba(var(--fg-rgb),0.05)" : "transparent" }}
          >
            <h2 className="text-2xl font-bold italic" style={{ color: "var(--fg)" }}>
              Model blueprints (examples)
            </h2>
            <svg
              width="24"
              height="24"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              style={{
                color: "rgba(var(--fg-rgb),0.68)",
                transform: expandedSections.examples ? "rotate(180deg)" : "rotate(0deg)",
                transition: "transform 0.3s ease"
              }}
            >
              <polyline points="6 9 12 15 18 9"></polyline>
            </svg>
          </button>
          {expandedSections.examples && (
          <div className="space-y-4 mt-4">
            <BlueprintSection blueprintId="supply_chain" handleLoadTemplate={getAccessToken() ? handleLoadTemplate : undefined} />
            <BlueprintSection blueprintId="business_operations" handleLoadTemplate={getAccessToken() ? handleLoadTemplate : undefined} />
            <BlueprintSection blueprintId="saas_growth" handleLoadTemplate={getAccessToken() ? handleLoadTemplate : undefined} />

          </div>
          )}
        </section>

        {/* Best Practices */}
        <section>
          <button
            onClick={() => toggleSection('practices')}
            className="w-full text-left flex items-center justify-between py-3 px-4 rounded-lg hover:bg-white/5 transition-colors"
            style={{ background: expandedSections.practices ? "rgba(var(--fg-rgb),0.05)" : "transparent" }}
          >
            <h2 className="text-2xl font-bold italic" style={{ color: "var(--fg)" }}>
              Best practices and principles
            </h2>
            <svg
              width="24"
              height="24"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              style={{
                color: "rgba(var(--fg-rgb),0.68)",
                transform: expandedSections.practices ? "rotate(180deg)" : "rotate(0deg)",
                transition: "transform 0.3s ease"
              }}
            >
              <polyline points="6 9 12 15 18 9"></polyline>
            </svg>
          </button>
          {expandedSections.practices && (
          <div className="space-y-4 text-sm mt-4 px-4" style={{ color: "rgba(var(--fg-rgb),0.75)", lineHeight: "1.7" }}>
            <div>
              <h3 className="font-semibold italic mb-2" style={{ color: "var(--accent)" }}>Start small and expand</h3>
              <p>Build your model incrementally. Begin with 2–3 key stateful parameters and the stateless operations that drive them. Run simulations to validate this core behavior matches reality. Then gradually add complexity: new parameters, refined operations, feedback loops. This approach prevents you from getting lost in a complex model and builds understanding gradually.</p>
            </div>
            <div>
              <h3 className="font-semibold italic mb-2" style={{ color: "var(--accent)" }}>Validate against reality</h3>
              <p>Compare your model's output to historical data you have. If your business model predicts that cash grew 50% last year, but it actually grew 30%, your equations need adjustment. The best test of a model is whether it accurately predicts known behavior. Once it does, you can have more confidence in its future predictions.</p>
            </div>
            <div>
              <h3 className="font-semibold italic mb-2" style={{ color: "var(--accent)" }}>Document your assumptions</h3>
              <p>Write descriptions for every parameter that explain not just what it is, but why you defined it that way. This helps you remember your reasoning months later and lets others understand your thinking. Include data sources: did you base an assumption on industry research, company data, or a rough estimate?</p>
            </div>
            <div>
              <h3 className="font-semibold italic mb-2" style={{ color: "var(--accent)" }}>Test sensitivity</h3>
              <p>Run multiple simulations with slightly different parameters. If changing one parameter by 10% changes your outcome by 100%, that parameter is critical and you should understand it deeply. If changing it barely affects results, it's less important. This sensitivity analysis reveals which assumptions matter most and where you should focus data gathering efforts.</p>
            </div>
            <div>
              <h3 className="font-semibold italic mb-2" style={{ color: "var(--accent)" }}>Use constraints thoughtfully</h3>
              <p>Constraints should reflect real-world limits. A company can't hire negative people, cash can't be negative, and market share can't exceed 100%. These are hard constraints. Soft constraints—like "we won't let cash reserves fall below $50,000"—reflect risk tolerance or policy decisions. Use constraints to prevent unrealistic scenarios and to test how your system responds to limits.</p>
            </div>
            <div>
              <h3 className="font-semibold italic mb-2" style={{ color: "var(--accent)" }}>Iterate, don't predict</h3>
              <p>The value of causal dynamics modeling isn't perfect prediction — the future is inherently uncertain. Rather, the value is in understanding your system's structure and behavior. By building a model, you clarify causal relationships, identify critical assumptions, and gain insight into how different levers affect outcomes. Use simulations to inform decisions, not to predict the future with certainty.</p>
            </div>
          </div>
          )}
        </section>

        {/* Troubleshooting */}
        <section>
          <button
            onClick={() => toggleSection('troubleshooting')}
            className="w-full text-left flex items-center justify-between py-3 px-4 rounded-lg hover:bg-white/5 transition-colors"
            style={{ background: expandedSections.troubleshooting ? "rgba(var(--fg-rgb),0.05)" : "transparent" }}
          >
            <h2 className="text-2xl font-bold italic" style={{ color: "var(--fg)" }}>
              Common issues and how to fix them
            </h2>
            <svg
              width="24"
              height="24"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              style={{
                color: "rgba(var(--fg-rgb),0.68)",
                transform: expandedSections.troubleshooting ? "rotate(180deg)" : "rotate(0deg)",
                transition: "transform 0.3s ease"
              }}
            >
              <polyline points="6 9 12 15 18 9"></polyline>
            </svg>
          </button>
          {expandedSections.troubleshooting && (
          <div className="space-y-4 text-sm mt-4 px-4" style={{ color: "rgba(var(--fg-rgb),0.75)", lineHeight: "1.7" }}>
            <div>
              <h3 className="font-semibold italic mb-2" style={{ color: "var(--accent)" }}>Exponential growth that seems unrealistic</h3>
              <p>If a stateful parameter grows 100× in just a few steps, your model is missing growth constraints. Real systems have limits: market saturation, capacity constraints, or feedback effects that slow growth. Add stateless parameters that represent these limits, or use constraints to cap unrealistic values. For example, customer acquisition might slow as the market saturates, so make it depend on "available_market" rather than just a fixed rate.</p>
            </div>
            <div>
              <h3 className="font-semibold italic mb-2" style={{ color: "var(--accent)" }}>Values going negative or to zero unexpectedly</h3>
              <p>This often means a stateful parameter's operation is always negative with nothing balancing it. For example, if you subtract payroll from cash but have no revenue term, cash will drain forever. Review your stateful operations: does the net rate realistically go positive? You might need to add a missing revenue term, or use a constraint to prevent negative values if that's your business rule.</p>
            </div>
            <div>
              <h3 className="font-semibold italic mb-2" style={{ color: "var(--accent)" }}>Model doesn't match real data</h3>
              <p>Your parameters are probably off. Gather actual historical data and run a simulation of the model backward to see where it diverges from reality. This reveals which assumptions are wrong. Adjust parameters until the model accurately reproduces what actually happened. Only then can you have confidence in forward predictions.</p>
            </div>
            <div>
              <h3 className="font-semibold italic mb-2" style={{ color: "var(--accent)" }}>Feedback loops causing unstable behavior</h3>
              <p>Some systems have reinforcing cycles (like hiring leading to faster growth, which justifies more hiring) or balancing cycles (like growth creating pressure, which requires hiring, which grows costs). These can create oscillations or instability. This is often realistic—business systems do exhibit these behaviors. If it seems wrong, examine whether your time delays are realistic. Does hiring take effect instantly, or does it take months to be productive?</p>
            </div>
            <div>
              <h3 className="font-semibold italic mb-2" style={{ color: "var(--accent)" }}>Can't find the right parameters or operations</h3>
              <p>Step back and think about what you're trying to understand. What quantities matter most? What changes are you concerned about? Stateful parameters are things you can measure over time — quantities that carry forward. Stateless parameters are the rates, rules, and intermediate values that drive how stateful ones change. If you're having trouble, start with a simple question: "In month 1, what's different from month 0?" The differences you identify are the operations you need to model.</p>
            </div>
          </div>
          )}
        </section>

        {/* Advanced Topics */}
        <section>
          <button
            onClick={() => toggleSection('advanced')}
            className="w-full text-left flex items-center justify-between py-3 px-4 rounded-lg hover:bg-white/5 transition-colors"
            style={{ background: expandedSections.advanced ? "rgba(var(--fg-rgb),0.05)" : "transparent" }}
          >
            <h2 className="text-2xl font-bold italic" style={{ color: "var(--fg)" }}>
              Advanced topics
            </h2>
            <svg
              width="24"
              height="24"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              style={{
                color: "rgba(var(--fg-rgb),0.68)",
                transform: expandedSections.advanced ? "rotate(180deg)" : "rotate(0deg)",
                transition: "transform 0.3s ease"
              }}
            >
              <polyline points="6 9 12 15 18 9"></polyline>
            </svg>
          </button>
          {expandedSections.advanced && (
          <div className="space-y-4 text-sm mt-4 px-4" style={{ color: "rgba(var(--fg-rgb),0.75)", lineHeight: "1.7" }}>
            <div>
              <h3 className="font-semibold italic mb-2" style={{ color: "var(--accent)" }}>Time delays and delays</h3>
              <p>Real systems often have delays: it takes time to hire and onboard new employees, customer acquisition takes weeks to show results, inventory takes time to arrive. If these delays matter, model them explicitly with additional stateful parameters. For example, instead of immediately converting marketing spend to customers, add an <code>acquisition_pipeline</code> stateful parameter that fills with spend and drains into <code>customers</code> over time.</p>
            </div>
            <div>
              <h3 className="font-semibold italic mb-2" style={{ color: "var(--accent)" }}>Nonlinear relationships</h3>
              <p>Many real-world relationships aren't linear. For example, advertising effectiveness often decreases with increasing spend (diminishing returns). If your model should capture these effects, write operations that represent nonlinear relationships — multiplication, division, exponents, or combinations of these create curves that better match reality.</p>
            </div>
            <div>
              <h3 className="font-semibold italic mb-2" style={{ color: "var(--accent)" }}>Scenario analysis and structural overrides</h3>
              <p className="mb-3">The fastest way to explore scenarios is the <strong style={{ color: "var(--fg)" }}>Model graph</strong> — open it from the graph icon in the Simulation Engine card header. Click any parameter node to type a temporary override value. Overrides are highlighted in amber and a count badge appears on the graph icon. When you run the simulation, every overridden parameter starts from your custom value instead of the saved one — the model itself is never modified.</p>
              <p>This makes it trivial to ask questions like "what happens to cash if we start with 10× the capital?" or "what if our acquisition rate was half?" without touching the model definition. Compare multiple runs side-by-side in the simulation history strip to see the divergence clearly. Clear overrides with the × button on each badge, or reset all at once.</p>
            </div>
            <div>
              <h3 className="font-semibold italic mb-2" style={{ color: "var(--accent)" }}>Linking models</h3>
              <p>If you have multiple models, you might think about how they interact. For example, a customer acquisition model feeds into a revenue model, which feeds into a profitability model. You can build these as separate models and manually connect them, or you can build one comprehensive model that includes all relationships. The tradeoff is simplicity versus completeness.</p>
            </div>
            <div>
              <h3 className="font-semibold italic mb-2" style={{ color: "var(--accent)" }}>Use model structures learned from data patterns</h3>
              <p>
                CURRENTLY IN BETA
              </p>
              <p> 
                Scillion can discover equations from your historical data using the SINDy (<i>Steve L. Brunton</i>) (Sparse Identification of Nonlinear Dynamics) algorithm. This is powerful when you have time-series data but are uncertain about the exact relationships in your model. Instead of manually writing all equations, you can provide historical data and let the algorithm identify candidate equations that explain the observed behavior. The discovered equations are transformed in the output layer to fit in as stateful and stateless parameters in your model after analyzing the data, giving you a data-driven foundation that you can then refine with domain knowledge. This bridges the gap between data-driven and mechanistic modeling: you start with what the data shows, then adjust based on what you know should be true.
              </p>
            </div>
          </div>
          )}
        </section>

        {/* External Data Sources */}
        <section>
          <button
            onClick={() => toggleSection('data_sources')}
            className="w-full text-left flex items-center justify-between py-3 px-4 rounded-lg hover:bg-white/5 transition-colors"
            style={{ background: expandedSections.data_sources ? "rgba(var(--fg-rgb),0.05)" : "transparent" }}
          >
            <h2 className="text-2xl font-bold italic" style={{ color: "var(--fg)" }}>
              External Data Sources
            </h2>
            <svg
              width="24"
              height="24"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              style={{
                color: "rgba(var(--fg-rgb),0.68)",
                transform: expandedSections.data_sources ? "rotate(180deg)" : "rotate(0deg)",
                transition: "transform 0.3s ease"
              }}
            >
              <polyline points="6 9 12 15 18 9"></polyline>
            </svg>
          </button>
          {expandedSections.data_sources && (
          <div className="space-y-4 text-sm mt-4 px-4" style={{ color: "rgba(var(--fg-rgb),0.75)", lineHeight: "1.7" }}>
            <p>
              Parameters can be connected to live external APIs so that the model is seeded with real-world values before each simulation run. When you navigate to a model workspace, Scillion silently fetches the latest value from each connected endpoint and writes it back into the variable — keeping your model grounded in reality without requiring manual updates.
            </p>

            <div>
              <h3 className="font-semibold italic mb-2" style={{ color: "var(--accent)" }}>Connecting a variable</h3>
              <p>
                Open the detail page for any parameter and click the chain-link icon in the header. A modal lets you configure the endpoint URL and, optionally, authentication credentials. Once saved, a teal badge appears below the parameter's value showing the source domain. Clicking the badge reveals the full URL and JSON path configured for that source.
              </p>
            </div>

            <div>
              <h3 className="font-semibold italic mb-2" style={{ color: "var(--accent)" }}>Endpoint format</h3>
              <p>
                The endpoint must return either a bare numeric value (e.g. <code style={{ fontFamily: "monospace", fontSize: "0.85em" }}>42.5</code>) or a JSON object. For JSON responses, supply a JSON path expression in the <em>JSON path</em> field (e.g. <code style={{ fontFamily: "monospace", fontSize: "0.85em" }}>data[0].value</code> or the full <code style={{ fontFamily: "monospace", fontSize: "0.85em" }}>$.data[0].value</code> form). Scillion will extract the number at that path and use it as the variable's new value. If no JSON path is given, the entire response body is parsed as a float.
              </p>
            </div>

            <div>
              <h3 className="font-semibold italic mb-2" style={{ color: "var(--accent)" }}>Authentication</h3>
              <p>
                Two authentication methods are supported — use one or neither:
              </p>
              <ul className="list-disc list-inside space-y-1 mt-2 ml-2">
                <li><strong>API key (URL query parameter)</strong> — enter the secret key in the <em>API key</em> field and the query-parameter name (e.g. <code style={{ fontFamily: "monospace", fontSize: "0.85em" }}>apikey</code>) in the <em>Param name</em> field. Scillion injects <code style={{ fontFamily: "monospace", fontSize: "0.85em" }}>?{"{param}"}={"{key}"}</code> into the URL at fetch time so the raw key is never stored in plain text.</li>
                <li><strong>Bearer token</strong> — enter a token in the <em>Bearer token</em> field. Scillion sends it as an <code style={{ fontFamily: "monospace", fontSize: "0.85em" }}>Authorization: Bearer …</code> header.</li>
              </ul>
              <p className="mt-2">
                Both secrets are encrypted with AES-256 (Fernet) before being stored and are stripped from all API responses — they are write-only once saved.
              </p>
            </div>

            <div>
              <h3 className="font-semibold italic mb-2" style={{ color: "var(--accent)" }}>Save & test</h3>
              <p>
                The connect modal includes a <em>Save & test</em> button that immediately fires a live fetch after saving the configuration. If the fetch succeeds, the modal shows the retrieved value in a green banner before closing. If it fails, an error panel appears in the top-right corner describing the problem — allowing you to adjust the URL, path, or credentials without leaving the page.
              </p>
            </div>

            <div>
              <h3 className="font-semibold italic mb-2" style={{ color: "var(--accent)" }}>Connection indicators</h3>
              <p>
                Parameters with an active data source are marked throughout the UI: a chain-link icon appears next to the parameter name in list views and in the model workspace cards. On detail pages, the teal source badge is the primary indicator — it shows the source domain and opens a popover with the full configuration when clicked.
              </p>
            </div>

            <div>
              <h3 className="font-semibold italic mb-2" style={{ color: "var(--accent)" }}>Syncing values</h3>
              <p>
                When at least one variable has a data source configured, a <strong>Sync data sources</strong> button appears in the simulation panel. Clicking it fetches the latest value from every connected endpoint in one go and writes the results back into the model. A green toast summarises which variables were updated and what values they received. If any fetch fails, an error panel appears for each affected variable so you can diagnose the issue before running a simulation.
              </p>
            </div>
          </div>
          )}
        </section>

        {/* Prometheus */}
        <section>
          <button
            onClick={() => toggleSection('assistant')}
            className="w-full text-left flex items-center justify-between py-3 px-4 rounded-lg hover:bg-white/5 transition-colors"
            style={{ background: expandedSections.assistant ? "rgba(var(--fg-rgb),0.05)" : "transparent" }}
          >
            <h2 className="text-2xl font-bold italic" style={{ color: "var(--fg)" }}>
              Prometheus
            </h2>
            <svg
              width="24"
              height="24"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              style={{
                color: "rgba(var(--fg-rgb),0.68)",
                transform: expandedSections.assistant ? "rotate(180deg)" : "rotate(0deg)",
                transition: "transform 0.3s ease"
              }}
            >
              <polyline points="6 9 12 15 18 9"></polyline>
            </svg>
          </button>
          {expandedSections.assistant && (
          <div className="space-y-6 text-sm mt-4 px-4" style={{ color: "rgba(var(--fg-rgb),0.75)", lineHeight: "1.7" }}>
            <p>
              Prometheus is Scillion's AI — a reasoning system built into every model workspace. It reads your model, runs simulations, proposes changes, calibrates against real data, and answers questions — all from a single conversation. It is not a chatbot that describes what you should do. It does it, shows you what it intends to execute, and waits for your confirmation before anything changes.
            </p>

            <div>
              <h3 className="font-semibold italic mb-3" style={{ color: "var(--accent)" }}>What Prometheus can do</h3>
              <div className="space-y-3">
                {([
                  ["Build models from scratch", "Describe the system you want to model and Prometheus builds the full parameter structure — stateful accumulators, stateless constants, operations — with realistic domain defaults. It proposes everything for your review before creating anything."],
                  ["Modify existing models", "Add parameters, update values, change operations, delete what isn't needed. Prometheus reads your current model state before proposing any change, so it never overwrites something without knowing it exists."],
                  ["Run simulations and analyse results", "Ask it to simulate and Prometheus runs the engine, reads the output, and gives you a concise analysis — what grew, what collapsed, which variable is the binding constraint, and what to look at next."],
                  ["Calibrate against real data", "Provide observed values for any variable and Prometheus runs the calibration engine, computes the drift between your model and reality, and identifies which parameters to adjust and by how much — ranked by influence."],
                  ["What-if exploration", "Ask what happens if a parameter changes and Prometheus runs a simulation with that override without touching the saved model. You get the answer without side effects."],
                  ["Schedule operations", "Ask it to set up a recurring simulation run and Prometheus schedules it for you — specifying the time, frequency, and simulation parameters."],
                  ["Configure and propose actions", "Ask it to set up an outbound HTTP action — tell it the system you want to call and what data to send. Prometheus proposes the endpoint, method, body template with live parameter placeholders, and an optional trigger condition. A secure form opens for you to fill in credentials. It can also monitor the model and propose an existing action for execution when it judges conditions are right."],
                  ["Answer structural questions", "Ask why a variable behaves a certain way, what drives a given parameter, or how to model a specific real-world mechanism. Prometheus reads your model and answers from the actual structure, not from general knowledge."],
                ] as [string, string][]).map(([title, desc]) => (
                  <div key={title} className="flex gap-3">
                    <span className="font-semibold flex-shrink-0" style={{ color: "var(--accent)", minWidth: 220 }}>{title}</span>
                    <span style={{ color: "rgba(var(--fg-rgb),0.65)" }}>{desc}</span>
                  </div>
                ))}
              </div>
            </div>

            <div>
              <h3 className="font-semibold italic mb-2" style={{ color: "var(--accent)" }}>How confirmation works</h3>
              <p>
                Any action that modifies the model — creating parameters, updating values, deleting anything — goes through a confirmation step. Prometheus proposes a batch of changes, you review each one, select which to apply, and confirm. Nothing executes automatically. You can accept all, reject all, or pick individual actions from the list.
              </p>
              <p style={{ marginTop: "0.75rem" }}>
                Read-only actions — simulations, calibrations, questions — execute immediately without confirmation.
              </p>
            </div>

            <div>
              <h3 className="font-semibold italic mb-2" style={{ color: "var(--accent)" }}>Reasoning transparency</h3>
              <p>
                Every Prometheus response shows a collapsible reasoning section. You can see exactly which tools it called, in what order, and what it read before proposing an action. This makes its decisions auditable — you are never just trusting an answer, you can inspect the reasoning that produced it.
              </p>
            </div>

            <div>
              <h3 className="font-semibold italic mb-2" style={{ color: "var(--accent)" }}>Limits</h3>
              <p>
                Prometheus works within your model. It cannot access data sources you haven't connected, or make assumptions about your domain that aren't reflected in the model structure. When it's uncertain, it asks rather than guesses. Prometheus never sees your data source credentials — they are decrypted server-side only to fetch values, and are never included in anything the AI reads.
              </p>
            </div>
          </div>
          )}
        </section>


        {/* Actions */}
        <section>
          <button
            onClick={() => toggleSection('actions')}
            className="w-full text-left flex items-center justify-between py-3 px-4 rounded-lg hover:bg-white/5 transition-colors"
            style={{ background: expandedSections.actions ? "rgba(var(--fg-rgb),0.05)" : "transparent" }}
          >
            <h2 className="text-2xl font-bold italic" style={{ color: "var(--fg)" }}>Actions</h2>
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
              style={{ color: "rgba(var(--fg-rgb),0.68)", transform: expandedSections.actions ? "rotate(180deg)" : "rotate(0deg)", transition: "transform 0.3s ease" }}>
              <polyline points="6 9 12 15 18 9"></polyline>
            </svg>
          </button>
          {expandedSections.actions && (
          <div className="space-y-6 text-sm mt-4 px-4" style={{ color: "rgba(var(--fg-rgb),0.75)", lineHeight: "1.7" }}>
            <p>
              Actions close the loop between simulation and the real world. Each action is an outbound HTTP call — a webhook, an API request, anything with a REST endpoint — attached to a specific operation. When conditions in the model are met, the action is proposed for your approval. Once you approve, the call executes, the response is recorded, and a checkpoint notification confirms what happened.
            </p>
            <p>
              No hardcoded integrations — any system with a REST API works. Notion, HubSpot, Odoo, Slack, your own backend — if it has an endpoint, you can call it. Credentials are never handled by the agent and are never stored in plain text.
            </p>

            <div>
              <h3 className="font-semibold italic mb-3" style={{ color: "var(--accent)" }}>Creating an action</h3>
              <p className="mb-2">Actions are created from two places:</p>
              <ul className="list-disc list-inside space-y-1 ml-2 mb-3">
                <li><strong>Operation detail page</strong> — click the Actions button next to the Live indicator in the header. A panel opens listing all configured actions. Click New action to open the configuration form.</li>
                <li><strong>AI agent</strong> — tell the agent what you want to call and it proposes the endpoint, method, and body structure for your review. A form opens for you to fill in credentials before saving.</li>
              </ul>
              <p>
                The configuration form mirrors the external data source form: URL, HTTP method, optional custom headers, and a JSON body template. Body values can include <code style={{ fontFamily: "monospace", fontSize: "0.85em" }}>{"{{parameter_name}}"}</code> placeholders — they are substituted with the live parameter values from the simulation at execution time.
              </p>
            </div>

            <div>
              <h3 className="font-semibold italic mb-3" style={{ color: "var(--accent)" }}>Trigger conditions</h3>
              <p className="mb-3">
                An action can have an optional <strong>trigger condition</strong>: a parameter, a comparison operator, and a threshold value. After each simulation step, the engine checks all ready actions with trigger conditions. If the condition is met — for example, <code style={{ fontFamily: "monospace", fontSize: "0.85em" }}>cash &lt; 50000</code> — the action is automatically moved to <em>pending approval</em> and a checkpoint notification is written.
              </p>
              <p>
                Trigger-less actions are proposed manually — by the agent when it judges the moment is right, or by you directly from the actions panel. The agent is often the better trigger: it can factor in trend direction, proximity to multiple thresholds, and broader context, rather than waiting for a single hard value to cross a line.
              </p>
            </div>

            <div>
              <h3 className="font-semibold italic mb-3" style={{ color: "var(--accent)" }}>Action status lifecycle</h3>
              <div className="space-y-2">
                {([
                  ["Ready", "Configured and active. Watching for its trigger condition on every simulation step, or waiting to be proposed manually."],
                  ["Pending approval", "Trigger fired or agent proposed it. A checkpoint notification appears. You can review, ask the agent about it, and approve or reject."],
                  ["Approved", "You approved. The HTTP call is queued for execution."],
                  ["Executing", "The call is in flight."],
                  ["Executed", "The call completed. Response status and body are stored. A checkpoint notification confirms the outcome."],
                  ["Failed", "The call failed. A checkpoint notification shows the error. The action returns to a state where it can be re-proposed."],
                  ["Rejected", "You rejected the proposal. The action stays configured and can be proposed again later."],
                ] as [string, string][]).map(([label, desc]) => (
                  <div key={label} className="flex gap-3">
                    <span className="font-semibold flex-shrink-0" style={{ color: "var(--accent)", minWidth: 130 }}>{label}</span>
                    <span>{desc}</span>
                  </div>
                ))}
              </div>
            </div>

            <div>
              <h3 className="font-semibold italic mb-3" style={{ color: "var(--accent)" }}>The approval modal</h3>
              <p className="mb-3">
                When an action reaches <em>pending approval</em>, a checkpoint card appears in the Checkpoints panel. From there you can:
              </p>
              <ul className="list-disc list-inside space-y-1 ml-2 mb-3">
                <li><strong>Ask agent</strong> — opens the agent chat pre-filled with context about this action and why it was proposed, so you can interrogate it before deciding.</li>
                <li><strong>View</strong> — opens the full approval modal showing the resolved body (placeholders replaced with live values), endpoint, trigger reason, and editable fields.</li>
                <li><strong>Approve / Reject</strong> — inline, without opening the modal.</li>
              </ul>
              <p>
                The approval modal lets you edit the endpoint URL, body, and trigger condition before approving — useful if the agent's proposal needs a small adjustment. The auth section (Bearer token or API key) is always empty: credentials are filled in by you, never proposed by the agent, and encrypted before storage.
              </p>
            </div>

            <div>
              <h3 className="font-semibold italic mb-3" style={{ color: "var(--accent)" }}>Credentials and security</h3>
              <p>
                Bearer tokens and API keys are <strong>write-only</strong> once saved — they are encrypted with AES-256 (Fernet) at rest, stripped from all API responses, and decrypted only inside the execution task at the moment of the HTTP call. The agent never sees credentials and cannot propose them. You fill them in once in the approval modal; they persist encrypted and are used automatically on every future execution of that action.
              </p>
            </div>

            <div style={{ background: "var(--accent-subtle)", border: "1px solid var(--accent-muted)", borderRadius: "8px", padding: "16px 20px" }}>
              <p style={{ margin: 0 }}>
                <strong style={{ color: "var(--fg)" }}>Nothing executes without your approval.</strong>{" "}
                Actions move from <em>ready</em> → <em>pending approval</em> automatically or by agent proposal, but they only reach <em>executing</em> after you explicitly approve them. You always see exactly what will be sent and why before the call goes out.
              </p>
            </div>
          </div>
          )}
        </section>

        {/* CTA */}
        <section className="text-center py-8">
          <a
            href="/dashboard"
            className="inline-block px-8 py-3 rounded-lg font-semibold transition-all hover:scale-105 text-sm"
            style={{ background: "var(--accent)", color: "var(--bg-base)" }}
          >
            Go to dashboard
          </a>
        </section>

      </div>
      </div>
    </div>
  );
}
