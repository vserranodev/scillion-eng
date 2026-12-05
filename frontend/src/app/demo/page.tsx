"use client";

import Link from "next/link";
import { useState } from "react";
import { Navbar } from "@/lib/components";

const DEMO_PASSWORD = "PasswordRequired";

function PasswordGate({ onUnlock }: { onUnlock: () => void }) {
  const [value, setValue] = useState("");
  const [error, setError] = useState(false);

  function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (value === DEMO_PASSWORD) {
      onUnlock();
    } else {
      setError(true);
      setValue("");
    }
  }

  return (
    <div className="min-h-screen flex flex-col" style={{ background: "var(--bg-base)" }}>
      <Navbar />
      <div className="flex-1 flex items-center justify-center px-6">
        <div className="w-full max-w-sm">
          <div className="rounded-2xl p-8" style={{ background: "var(--bg-raised)", border: "1px solid var(--border-subtle)" }}>
            <div className="text-[10px] font-bold uppercase tracking-widest mb-4" style={{ color: "var(--accent)", opacity: 0.7 }}>
              Restricted
            </div>
            <h1 className="text-[1.4rem] font-bold mb-2" style={{ color: "var(--fg)" }}>
              Demo access
            </h1>
            <p className="text-[13px] mb-6" style={{ color: "rgba(var(--fg-rgb),0.45)" }}>
              This page requires a password to view.
            </p>
            <form onSubmit={handleSubmit} className="space-y-3">
              <input
                type="password"
                autoFocus
                value={value}
                onChange={e => { setValue(e.target.value); setError(false); }}
                placeholder="Password"
                className="w-full rounded-xl px-4 py-3 text-[13.5px] outline-none transition-all"
                style={{
                  background: "var(--bg-surface)",
                  border: `1px solid ${error ? "#f87171" : "var(--border-subtle)"}`,
                  color: "var(--fg)",
                }}
              />
              {error && (
                <p className="text-[12px]" style={{ color: "#f87171" }}>Incorrect password.</p>
              )}
              <button
                type="submit"
                className="w-full rounded-xl px-4 py-3 text-[13.5px] font-semibold transition-opacity hover:opacity-80"
                style={{ background: "var(--accent)", color: "var(--bg-base)" }}
              >
                Continue
              </button>
            </form>
          </div>
        </div>
      </div>
    </div>
  );
}

/* ── Chart data ───────────────────────────────────────────────── */

// Section 7 — SD model skill vs naive persistence (274-day test set)
// Labels map to actual DataCo dataset columns
const SKILL_BY_VAR = [
  { key: "orders",    label: "orders",          pct: 38.4 },
  { key: "lag",       label: "ship days",       pct:  3.1 },
  { key: "margin",    label: "profit ratio",    pct: 50.3 },
  { key: "revenue",   label: "sales",           pct: 42.0 },
  { key: "profit",    label: "profit",          pct:  0.1 },
  { key: "discount",  label: "discount rate",   pct: 60.3 },
  { key: "ord_val",   label: "order value",     pct: -9.9 },
  { key: "ord_qty",   label: "items/order",     pct: 59.9 },
  { key: "std_ship",  label: "std class %",     pct: 47.6 },
  { key: "consumer",  label: "consumer %",      pct: 42.5 },
  { key: "complete",  label: "complete %",      pct: 29.6 },
];

// Section 7, MASE < 1.0 = beats naive random walk
const MODEL_GRADES = [
  { model: "Scillion",       orders: true,  lag: true,  margin: true,  revenue: true,  profit: true  },
  { model: "AR(p,d)",        orders: true,  lag: true,  margin: true,  revenue: true,  profit: true  },
  { model: "XGBoost",        orders: true,  lag: true,  margin: true,  revenue: true,  profit: true  },
  { model: "LSTM",           orders: true,  lag: true,  margin: true,  revenue: false, profit: true  },
  { model: "Naive seasonal", orders: false, lag: false, margin: true,  revenue: false, profit: false },
];

const SCENARIOS = [
  { name: "Keep current pricing",     pct: 0,     profit: "$220k", icon: "◆" },
  { name: "Reduce discounts (5%)",    pct: +5.5,  profit: "$233k", icon: "↑" },
  { name: "Increase discounts (18%)", pct: -8.8,  profit: "$202k", icon: "↓" },
  { name: "Logistics disruption",     pct: -0.3,  profit: "$219k", icon: "~" },
  { name: "Improve delivery speed",   pct: -0.2,  profit: "$220k", icon: "~" },
  { name: "Demand drops 27%",         pct: -27.6, profit: "$160k", icon: "↓↓" },
  { name: "Demand surges 29%",        pct: +28.5, profit: "$283k", icon: "↑↑" },
];

/* ── Skill bar chart ──────────────────────────────────────────── */

function SkillChart() {
  const W = 680;
  const H = 210;
  const padL = 12;
  const padR = 12;
  const padT = 24;
  const padB = 40;
  const innerW = W - padL - padR;
  const innerH = H - padT - padB;

  const MAX_V = 72;
  const MIN_V = -18;
  const RANGE = MAX_V - MIN_V;
  const yOf = (v: number) => padT + ((MAX_V - v) / RANGE) * innerH;
  const zeroY = yOf(0);
  const barW = innerW / SKILL_BY_VAR.length;
  const barPad = barW * 0.22;
  const bestPct = Math.max(...SKILL_BY_VAR.map(d => d.pct));

  return (
    <svg viewBox={`0 0 ${W} ${H}`} style={{ width: "100%", height: "auto", display: "block" }}>
      {/* zero line */}
      <line
        x1={padL} y1={zeroY} x2={W - padR} y2={zeroY}
        stroke="rgba(255,255,255,0.15)" strokeWidth="1" strokeDasharray="4 3"
      />
      <text x={padL + 4} y={zeroY - 5} fontSize="8.5" fill="rgba(255,255,255,0.28)">
        0 — same as doing nothing
      </text>

      {SKILL_BY_VAR.map((d, i) => {
        const x = padL + i * barW + barPad / 2;
        const w = barW - barPad;
        const isPeak = d.pct === bestPct;
        const isNeg = d.pct < 0;
        const barTop = isNeg ? zeroY : yOf(d.pct);
        const barH = Math.max(Math.abs(yOf(d.pct) - zeroY), 1);

        return (
          <g key={d.key}>
            <rect
              x={x} y={barTop} width={w} height={barH}
              fill={isPeak ? "#d4a843" : isNeg ? "#f87171" : "#34d399"}
              opacity={isPeak ? 1 : isNeg ? 0.5 : 0.65}
              rx="2" ry="2"
            />
            {isPeak && (
              <text x={x + w / 2} y={yOf(d.pct) - 6} textAnchor="middle" fontSize="8.5" fontWeight="700" fill="#d4a843">
                +{d.pct}%
              </text>
            )}
            <text
              x={x + w / 2} y={H - padB + 14}
              textAnchor="middle" fontSize="7.5" fill="rgba(255,255,255,0.38)"
            >
              {d.label}
            </text>
          </g>
        );
      })}

      <text x={W / 2} y={H - 2} textAnchor="middle" fontSize="8.5" fill="rgba(255,255,255,0.22)">
        modeled variable (274-day out-of-sample test set)
      </text>
    </svg>
  );
}

/* ── Head-to-head grid ────────────────────────────────────────── */

function ReportCard() {
  const cols = [
    { key: "orders"  as const, label: "Orders"  },
    { key: "lag"     as const, label: "Ship lag" },
    { key: "margin"  as const, label: "Margin"  },
    { key: "revenue" as const, label: "Revenue" },
    { key: "profit"  as const, label: "Profit"  },
  ];

  return (
    <div className="rounded-xl overflow-hidden" style={{ border: "1px solid var(--border-subtle)" }}>
      <table className="w-full text-[13px]" style={{ borderCollapse: "collapse" }}>
        <thead>
          <tr style={{ background: "var(--bg-overlay)" }}>
            <th className="text-left py-3 px-5 font-medium" style={{ color: "rgba(var(--fg-rgb),0.45)", fontSize: "11px", textTransform: "uppercase", letterSpacing: "0.05em" }}>
              Model
            </th>
            {cols.map(c => (
              <th key={c.key} className="text-center py-3 px-2 font-medium" style={{ color: "rgba(var(--fg-rgb),0.45)", fontSize: "11px", textTransform: "uppercase", letterSpacing: "0.05em" }}>
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {MODEL_GRADES.map((row, i) => (
            <tr
              key={row.model}
              style={{
                background: i % 2 === 0 ? "var(--bg-raised)" : "var(--bg-surface)",
                borderTop: "1px solid var(--border-subtle)",
              }}
            >
              <td className="py-3.5 px-5 font-semibold" style={{ color: "rgba(var(--fg-rgb),0.85)" }}>
                {row.model}
              </td>
              {cols.map(c => (
                <td key={c.key} className="text-center py-3.5 px-2">
                  {row[c.key]
                    ? <span className="text-[17px]" style={{ color: "#34d399" }}>✓</span>
                    : <span className="text-[17px]" style={{ color: "#f87171" }}>✗</span>
                  }
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/* ── Scenario bars ────────────────────────────────────────────── */

function ScenarioBars() {
  const maxAbs = 30;
  return (
    <div className="space-y-2.5">
      {SCENARIOS.map(s => {
        const isBase = s.pct === 0;
        const barW = isBase ? 0 : (Math.abs(s.pct) / maxAbs) * 100;
        const pos = s.pct > 0;
        return (
          <div key={s.name} className="flex items-center gap-3">
            <div className="w-48 shrink-0 text-[12px] font-medium text-right" style={{ color: isBase ? "rgba(var(--fg-rgb),0.4)" : "rgba(var(--fg-rgb),0.75)" }}>
              {s.name}
            </div>
            <div className="flex-1 flex items-center gap-2">
              <div className="w-full relative h-6 flex items-center">
                <div className="absolute left-1/2 top-0 bottom-0 w-px" style={{ background: "rgba(255,255,255,0.1)" }} />
                {isBase
                  ? <div className="absolute left-1/2 -translate-x-1/2 w-2 h-2 rounded-full" style={{ background: "rgba(var(--fg-rgb),0.2)" }} />
                  : pos
                    ? <div className="absolute h-4 rounded-r-full" style={{ left: "50%", width: `${barW / 2}%`, background: "#34d399", opacity: 0.65 }} />
                    : <div className="absolute h-4 rounded-l-full" style={{ right: `${50}%`, width: `${barW / 2}%`, background: "#f87171", opacity: 0.55 }} />
                }
              </div>
              <div className="w-20 shrink-0 text-[12px] font-semibold" style={{ color: isBase ? "rgba(var(--fg-rgb),0.35)" : pos ? "#34d399" : "#f87171" }}>
                {isBase ? "baseline" : `${pos ? "+" : ""}${s.pct}%`}
              </div>
              <div className="w-14 shrink-0 text-[11px] font-mono text-right" style={{ color: "rgba(var(--fg-rgb),0.38)" }}>
                {s.profit}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

/* ── Page ─────────────────────────────────────────────────────── */

export default function DemoPage() {
  const [unlocked, setUnlocked] = useState(false);

  if (!unlocked) return <PasswordGate onUnlock={() => setUnlocked(true)} />;

  return (
    <div className="min-h-screen" style={{ background: "var(--bg-base)" }}>
      <Navbar />

      {/* Hero */}
      <section className="border-b" style={{ borderColor: "var(--border-default)" }}>
        <div className="max-w-3xl mx-auto px-6 py-14">
          <div className="text-[10.5px] font-semibold uppercase tracking-widest mb-4 flex items-center gap-2" style={{ color: "rgba(var(--fg-rgb),0.35)" }}>
            <span>DataCo Global Supply Chain · Jan 2015 – Dec 2017 · 1,093 daily observations</span>
            <a
              href="https://www.kaggle.com/datasets/shashwatwork/dataco-smart-supply-chain-for-big-data-analysis"
              target="_blank"
              rel="noopener noreferrer"
              title="View dataset on Kaggle"
              className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold transition-all hover:opacity-80"
              style={{ background: "rgba(var(--fg-rgb),0.07)", border: "1px solid rgba(var(--fg-rgb),0.12)", color: "rgba(var(--fg-rgb),0.45)", textTransform: "none", letterSpacing: "normal" }}
            >
              <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor">
                <path d="M18.825 23.859c-.022.092-.117.141-.281.141h-3.139c-.187 0-.351-.082-.492-.248l-5.178-6.589-1.448 1.374v5.111c0 .235-.117.352-.351.352H5.505c-.236 0-.354-.117-.354-.352V.353c0-.233.118-.353.354-.353h2.431c.234 0 .351.12.351.353v14.343l6.203-6.272c.165-.165.33-.246.495-.246h3.239c.144 0 .236.06.285.18.046.149.034.255-.036.315l-6.555 6.344 6.836 8.507c.095.104.117.208.07.336z" />
              </svg>
              Kaggle
            </a>
          </div>
          <h1
            className="font-bold tracking-tight leading-[1.15] mb-4"
            style={{ fontSize: "clamp(1.8rem,4vw,2.8rem)", color: "var(--fg)" }}
          >
            Supply chain model — validation <i>benchmarking</i>
          </h1>
          <p className="text-[14px] max-w-xl leading-relaxed" style={{ color: "rgba(var(--fg-rgb),0.5)" }}>
            A Scillion blueprint model calibrated on 730 days of real operational data, then evaluated
            on a 274-day held-out period alongside XGBoost, LSTM, AR, and naive seasonal models.
            Same dataset, same split, same test window for all approaches.
          </p>
        </div>
      </section>

      <div className="max-w-3xl mx-auto px-6 py-14 space-y-20">

        {/* Dataset stats */}
        <section>
          <div className="grid grid-cols-3 gap-4 mb-6">
            {[
              { n: "1,093",    label: "daily observations" },
              { n: "730 days", label: "calibration window (2015–2016)" },
              { n: "274 days", label: "held-out test set (2017)" },
            ].map(s => (
              <div key={s.label} className="rounded-xl p-5 text-center" style={{ background: "var(--bg-raised)", border: "1px solid var(--border-subtle)" }}>
                <div className="text-[1.8rem] font-bold mb-1" style={{ color: "var(--accent)" }}>{s.n}</div>
                <div className="text-[11.5px]" style={{ color: "rgba(var(--fg-rgb),0.45)" }}>{s.label}</div>
              </div>
            ))}
          </div>
          <p className="text-[11.5px] mb-5" style={{ color: "rgba(var(--fg-rgb),0.35)" }}>
            730 + 274 = 1,004 days used. The remaining 89 days (Q4 2017, Oct–Dec) were excluded to keep
            the test window clean and avoid year-end unnecessary (for Scillion's use-case purposes) abnormal effects.
          </p>
          <p className="text-[13.5px] leading-relaxed" style={{ color: "rgba(var(--fg-rgb),0.55)" }}>
            The{" "}
            <a
              href="https://data.mendeley.com/datasets/8gx2fvg2k6/5"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 hover:opacity-80 transition-opacity"
              style={{ color: "rgba(var(--fg-rgb),0.8)", textDecoration: "underline", textUnderlineOffset: "3px" }}
            >
              <strong>DataCo Global Supply Chain dataset</strong>
              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ opacity: 0.5 }}>
                <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
                <polyline points="15 3 21 3 21 9" />
                <line x1="10" y1="14" x2="21" y2="3" />
              </svg>
            </a>{" "}
            is a publicly available real-world operational dataset covering orders, shipments, revenues, and margins
            across four global markets. The model was calibrated exclusively on 2015–2016.
            January–September 2017 was withheld and used strictly for evaluation.
          </p>
        </section>

        {/* Key numbers */}
        <section>
          <p className="text-[10px] font-bold uppercase tracking-widest mb-2" style={{ color: "var(--accent)", opacity: 0.7 }}>Results</p>
          <h2 className="text-[1.6rem] font-bold mb-2" style={{ color: "var(--fg)" }}>What the test set showed</h2>
          <p className="text-[13.5px] leading-relaxed mb-6" style={{ color: "rgba(var(--fg-rgb),0.55)" }}>
            274-day out-of-sample test. NRMSE normalized by the variable&rsquo;s standard deviation.
            MASE &lt; 1.0 means average error is smaller than a naive day-ahead random walk.
          </p>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {[
              {
                value: "Lowest error on 6 / 11",
                sub: "directly modelled variables on the 274-day test",
                note: "Revenue, discount rate, order quantity, consumer mix, completion rate, and margin (statistical tie — Δ=0.01). On the remaining 5, AR or XGBoost had marginally lower NRMSE — most differences are under 0.2%.",
              },
              {
                value: "MASE < 1.0 on all 11",
                sub: "every directly modelled variable, same test window",
                note: "Average error smaller than a naive random walk across all 11 variables. XGBoost and AR show similar results on most. LSTM does not hold on revenue.",
              },
              {
                value: "15–18% NRMSE",
                sub: "orders, revenue, and margin on 274-day test",
                note: "Margin: 18.30%. Revenue: 17.85%. Orders: 14.92%. Held-out figures — the model had no access to this data during calibration.",
              },
            ].map(s => (
              <div key={s.value} className="rounded-xl p-5" style={{ background: "var(--bg-raised)", border: "1px solid var(--border-subtle)" }}>
                <div className="text-[1.3rem] font-bold mb-1 leading-tight" style={{ color: "var(--accent)" }}>{s.value}</div>
                <div className="text-[12px] font-semibold mb-2" style={{ color: "rgba(var(--fg-rgb),0.7)" }}>{s.sub}</div>
                <div className="text-[11.5px] leading-relaxed" style={{ color: "rgba(var(--fg-rgb),0.42)" }}>{s.note}</div>
              </div>
            ))}
          </div>
        </section>

        {/* Skill chart */}
        <section>
          <p className="text-[10px] font-bold uppercase tracking-widest mb-2" style={{ color: "var(--accent)", opacity: 0.7 }}>Relative to a naive baseline</p>
          <h2 className="text-[1.6rem] font-bold mb-2" style={{ color: "var(--fg)" }}>Skill vs naive persistence — by variable</h2>
          <p className="text-[13.5px] leading-relaxed mb-5" style={{ color: "rgba(var(--fg-rgb),0.55)" }}>
            Each bar shows the percentage improvement in error compared to a naive baseline of{" "}
            <em>&ldquo;tomorrow will look like today&rdquo;</em>, across all 11 modelled variables
            on the 274-day test set. One variable is negative (order value), where the structural
            mean-reversion equation did not add value over raw persistence at daily scale.
          </p>
          <div className="rounded-xl overflow-hidden px-3 pt-3" style={{ background: "var(--bg-raised)", border: "1px solid var(--border-subtle)" }}>
            <SkillChart />
            <div className="flex flex-wrap items-center gap-4 px-2 pb-3 text-[10.5px]" style={{ color: "rgba(var(--fg-rgb),0.35)" }}>
              <span className="flex items-center gap-1.5">
                <span className="inline-block w-3 h-2 rounded-sm" style={{ background: "#d4a843" }} />
                largest improvement (+60.3%, discount rate)
              </span>
              <span className="flex items-center gap-1.5">
                <span className="inline-block w-3 h-2 rounded-sm" style={{ background: "#34d399", opacity: 0.65 }} />
                lower error than naive persistence
              </span>
              <span className="flex items-center gap-1.5">
                <span className="inline-block w-3 h-2 rounded-sm" style={{ background: "#f87171", opacity: 0.5 }} />
                higher error than naive persistence (order value)
              </span>
            </div>
          </div>
        </section>

        {/* Model comparison */}
        <section>
          <p className="text-[10px] font-bold uppercase tracking-widest mb-2" style={{ color: "var(--accent)", opacity: 0.7 }}>How it compared</p>
          <h2 className="text-[1.6rem] font-bold mb-2" style={{ color: "var(--fg)" }}>Across approaches, same test window</h2>
          <p className="text-[13.5px] leading-relaxed mb-5" style={{ color: "rgba(var(--fg-rgb),0.55)" }}>
            All models evaluated on the same 274-day held-out period.
            ✓ means MASE &lt; 1.0 — average error smaller than a naive random walk.
            ✗ means average error larger than a naive random walk on that variable.
          </p>
          <ReportCard />
          <div
            className="mt-4 rounded-xl p-4 text-[13px] leading-relaxed"
            style={{ background: "var(--accent-subtle)", border: "1px solid rgba(var(--accent-rgb),0.15)", color: "rgba(var(--fg-rgb),0.65)" }}
          >
            Scillion and AR produce useful predictions on all five variables shown. LSTM does not hold on
            revenue in this test. Naive seasonal does not hold on orders or shipping lag. Whether those
            gaps matter depends on which variables are most relevant to your use case.
          </div>
        </section>

        {/* Head-to-head table */}
        <section>
          <p className="text-[10px] font-bold uppercase tracking-widest mb-2" style={{ color: "var(--accent)", opacity: 0.7 }}>Variable-by-variable</p>
          <h2 className="text-[1.6rem] font-bold mb-2" style={{ color: "var(--fg)" }}>Scillion alongside other approaches</h2>
          <p className="text-[13.5px] leading-relaxed mb-5" style={{ color: "rgba(var(--fg-rgb),0.55)" }}>
            274-day test set. Δ = Scillion NRMSE minus the lowest NRMSE across all other models.
            Negative means Scillion had lower error; positive means another approach did.
            Gaps under 0.2% are within statistical noise.
          </p>
          <div className="rounded-xl overflow-hidden" style={{ border: "1px solid var(--border-subtle)" }}>
            <table className="w-full text-[12.5px]" style={{ borderCollapse: "collapse" }}>
              <thead>
                <tr style={{ background: "var(--bg-overlay)" }}>
                  {["Dataset column → daily series", "Scillion NRMSE%", "Best other", "Model", "Δ"].map((h, i) => (
                    <th key={i} className={`py-3 px-4 font-medium ${i === 0 ? "text-left" : "text-center"}`}
                      style={{ color: "rgba(var(--fg-rgb),0.45)", fontSize: "11px", textTransform: "uppercase", letterSpacing: "0.05em" }}>
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {([
                  // dataset col → aggregation → parameter (direct forecasts)
                  { var: "sales → total_sales",                          sd: 17.85, best: 18.74, bestModel: "AR",          tag: "win",  proxy: false },
                  { var: "order_item_discount_rate → avg_discount_rate", sd: 17.17, best: 17.27, bestModel: "AR",          tag: "win",  proxy: false },
                  { var: "order_item_quantity → avg_order_quantity",     sd: 18.57, best: 18.58, bestModel: "AR",          tag: "tie",  proxy: false },
                  { var: "customer_segment → pct_consumer",              sd: 17.10, best: 17.12, bestModel: "AR",          tag: "tie",  proxy: false },
                  { var: "order_status → pct_complete",                  sd: 15.30, best: 15.34, bestModel: "AR",          tag: "tie",  proxy: false },
                  { var: "order_item_profit_ratio → avg_profit_ratio",   sd: 18.30, best: 18.29, bestModel: "AR",          tag: "tie",  proxy: false },
                  { var: "shipping_mode → pct_standard_class",           sd: 15.35, best: 15.34, bestModel: "AR",          tag: "tie",  proxy: false },
                  { var: "order_profit_per_order → total_profit",        sd: 11.24, best: 11.21, bestModel: "AR",          tag: "tie",  proxy: false },
                  { var: "shipping_date − order_date → avg_shipping_lag",sd: 16.91, best: 16.75, bestModel: "AR",          tag: "tie",  proxy: false },
                  { var: "order_id.nunique() → orders/day",              sd: 14.92, best: 14.77, bestModel: "XGBoost",     tag: "loss", proxy: false },
                  { var: "sales / orders → avg_order_value",             sd: 14.69, best: 13.37, bestModel: "Persistence", tag: "loss", proxy: false },
                ] as { var: string; sd: number | null; best: number; bestModel: string; tag: string; proxy: boolean }[]).map((row, i) => {
                  const delta = row.sd !== null ? (row.sd - row.best) : null;
                  return (
                    <tr key={row.var} style={{
                      background: i % 2 === 0 ? "var(--bg-raised)" : "var(--bg-surface)",
                      borderTop: "1px solid var(--border-subtle)",
                    }}>
                      <td className="py-2.5 px-4 font-mono text-[11.5px]" style={{ color: "rgba(var(--fg-rgb),0.6)" }}>
                        {row.var}
                      </td>
                      <td className="py-2.5 px-4 text-center font-mono" style={{ color: "rgba(var(--fg-rgb),0.6)" }}>
                        {row.sd !== null ? row.sd.toFixed(2) : "—"}
                      </td>
                      <td className="py-2.5 px-4 text-center font-mono" style={{ color: "rgba(var(--fg-rgb),0.5)" }}>
                        {row.best.toFixed(2)}
                      </td>
                      <td className="py-2.5 px-4 text-center text-[11px]" style={{ color: "rgba(var(--fg-rgb),0.4)" }}>
                        {row.bestModel}
                      </td>
                      <td className="py-2.5 px-4 text-center font-mono font-semibold text-[12px]" style={{
                        color: delta === null ? "rgba(var(--fg-rgb),0.2)" :
                          delta < -0.2 ? "#34d399" :
                          delta > 0.2  ? "#f87171" :
                          "rgba(var(--fg-rgb),0.35)",
                      }}>
                        {delta !== null ? (delta > 0 ? `+${delta.toFixed(2)}` : delta.toFixed(2)) : "—"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="mt-3 text-[11.5px]" style={{ color: "rgba(var(--fg-rgb),0.35)" }}>
            Green Δ = Scillion lower error. Gray Δ = within noise (&lt;0.2%). Red Δ = another approach had clearly lower error.
          </p>
        </section>

        {/* Scenario analysis */}
        <section>
          <p className="text-[10px] font-bold uppercase tracking-widest mb-2" style={{ color: "var(--accent)", opacity: 0.7 }}>What-if analysis</p>
          <h2 className="text-[1.6rem] font-bold mb-2" style={{ color: "var(--fg)" }}>Scenario simulation on the calibrated model</h2>
          <p className="text-[13.5px] leading-relaxed mb-5" style={{ color: "rgba(var(--fg-rgb),0.55)" }}>
            Seven illustrative business scenarios, each simulated 400 times to propagate uncertainty.
            Bars show the model&rsquo;s estimated change in 2-year cumulative profit relative to the baseline.
            These are model outputs, not guarantees — they reflect the structural assumptions encoded in the blueprint.
          </p>
          <div className="rounded-xl p-5" style={{ background: "var(--bg-raised)", border: "1px solid var(--border-subtle)" }}>
            <ScenarioBars />
          </div>
          <div className="mt-5 grid grid-cols-1 sm:grid-cols-3 gap-3">
            {[
              { heading: "Demand sensitivity dominates", body: "In this model, a 29% demand surge produces an impact that dwarfs any pricing change. That suggests demand acquisition may matter more than discount optimisation." },
              { heading: "Discount rate has a signal",   body: "Reducing discounts from 10% to 5% is estimated at +5.5% to 2-year profit. Whether that holds in practice depends on how price-sensitive your customers are." },
              { heading: "Logistics effect is small",    body: "Improving delivery by 15 days shifts the model output by 0.2%. The structure suggests this system absorbs logistics variation relatively quickly." },
            ].map(f => (
              <div key={f.heading} className="rounded-xl p-4" style={{ background: "var(--bg-surface)", border: "1px solid var(--border-subtle)" }}>
                <div className="text-[12.5px] font-semibold mb-1.5" style={{ color: "var(--fg)" }}>{f.heading}</div>
                <p className="text-[12px] leading-relaxed" style={{ color: "rgba(var(--fg-rgb),0.5)" }}>{f.body}</p>
              </div>
            ))}
          </div>
        </section>

        {/* Why it works */}
        <section>
          <p className="text-[10px] font-bold uppercase tracking-widest mb-2" style={{ color: "var(--accent)", opacity: 0.7 }}>The approach</p>
          <h2 className="text-[1.6rem] font-bold mb-2" style={{ color: "var(--fg)" }}>The approach</h2>
          <p className="text-[13.5px] leading-relaxed mb-6" style={{ color: "rgba(var(--fg-rgb),0.55)" }}>
            Statistical models find patterns in historical data and extrapolate them. Scillion encodes
            the causal relationships you know (or test) govern the system, then calibrates their strength
            against the data. At 1-step horizons, AR and XGBoost are roughly equivalent. Results at
            longer horizons depend on whether the encoded relationships actually reflect how the system works.
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {[
              { n: "01", title: "Find the causes",  desc: "Analyse historical data to discover which variables actually drive which outcomes — and by how much." },
              { n: "02", title: "Build the model",  desc: "Those relationships get encoded as a causal dynamics model, not a statistical fit. Parameters are grounded in evidence." },
              { n: "03", title: "Simulate forward", desc: "The model runs forward in time — or under any what-if scenario — producing forecasts and uncertainty ranges." },
            ].map(s => (
              <div key={s.n} className="rounded-xl p-5" style={{ background: "var(--bg-raised)", border: "1px solid var(--border-subtle)" }}>
                <div className="font-mono text-[10px] font-bold mb-3" style={{ color: "var(--accent)", opacity: 0.55 }}>{s.n}</div>
                <div className="text-[13px] font-semibold mb-2" style={{ color: "var(--fg)" }}>{s.title}</div>
                <p className="text-[12px] leading-relaxed" style={{ color: "rgba(var(--fg-rgb),0.5)" }}>{s.desc}</p>
              </div>
            ))}
          </div>
        </section>

        {/* Pullquote */}
        <blockquote
          className="rounded-2xl px-7 py-6 text-[14px] leading-[1.8] italic"
          style={{
            background: "var(--bg-surface)",
            borderLeft: "3px solid var(--accent)",
            color: "rgba(var(--fg-rgb),0.65)",
          }}
        >
          A publicly available real-world operational dataset, a causal dynamics model built from it,
          calibrated on two years of data, and evaluated on nine months it had never seen —
          alongside AR, XGBoost, LSTM, and naive seasonal. On most variables the results are comparable.
          On some variables the results differ from the other approaches.
          <footer className="mt-3 not-italic text-[11px]" style={{ color: "rgba(var(--fg-rgb),0.32)" }}>
          </footer>
        </blockquote>

      </div>

      {/* CTA */}
      <section
        className="relative overflow-hidden border-t pb-28 pt-20 text-center"
        style={{ borderColor: "var(--border-subtle)" }}
      >
        <div
          className="pointer-events-none absolute inset-0 opacity-[0.035]"
          style={{ background: "radial-gradient(ellipse 80% 50% at 50% 100%, var(--accent), transparent)" }}
        />
        <div className="relative max-w-lg mx-auto px-6">
          <h2
            className="font-bold tracking-tight leading-tight mb-4"
            style={{ fontSize: "clamp(1.6rem,3.5vw,2.2rem)", color: "var(--fg)" }}
          >
            Build your model
          </h2>
          <p className="text-[14px] mb-8 leading-relaxed" style={{ color: "rgba(var(--fg-rgb),0.5)" }}>
            The DataCo blueprint is available to load directly in Scillion.
          </p>
          <div className="flex items-center justify-center gap-3 flex-wrap">
            <Link
              href="/auth"
              className="inline-flex items-center gap-2 rounded-full px-7 py-2.5 text-[13px] font-semibold hover:brightness-110 transition-all"
              style={{ background: "var(--accent)", color: "var(--bg-base)" }}
            >
              Get started 
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                <path d="M5 12h14M12 5l7 7-7 7" />
              </svg>
            </Link>
            <Link
              href="/usage"
              className="inline-flex items-center gap-2 rounded-full px-7 py-2.5 text-[13px] font-semibold hover:bg-white/5 transition-all"
              style={{ border: "1px solid var(--border-default)", color: "rgba(var(--fg-rgb),0.65)" }}
            >
              Read the guide
            </Link>
          </div>
        </div>
      </section>
    </div>
  );
}
