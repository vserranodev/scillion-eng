import Link from "next/link";
import { Navbar } from "@/lib/components";
import {
  Reveal,
  Parallax,
  HeroScroll,
  ScrollProgress,
} from "@/lib/components/landing-motion";
import { CausalField } from "@/lib/components/causal-field";
import { ScillionMark } from "@/lib/components/scillion-mark";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const enter = (
    <Link
      href="/auth"
      className="lp-shine inline-block rounded-full px-9 py-3 text-[14px] font-medium tracking-wide transition-all duration-300 hover:brightness-110 hover:-translate-y-0.5"
      style={{ background: "var(--accent)", color: "var(--bg-base)", boxShadow: "0 12px 44px -12px rgba(var(--accent-rgb),0.6)" }}
    >
      Enter
    </Link>
  );

  return (
    <main className="relative min-h-screen overflow-x-hidden" style={{ background: "var(--bg-base)" }}>
      {/* ── The art: two aurora layers · living causal field · film grain · vignette — fixed behind all ── */}
      <div aria-hidden className="fixed inset-0 z-0 pointer-events-none">
        <div className="lp-mesh absolute inset-0 opacity-[0.42]" />
        <div className="lp-mesh absolute inset-0 opacity-[0.28]" style={{ animationDelay: "-13s", transform: "scaleX(-1)" }} />
        <div className="absolute inset-0"><CausalField className="h-full w-full" /></div>
        <div className="lp-grain absolute inset-0" />
        <div className="lp-vignette absolute inset-0" />
        <div className="absolute inset-x-0 top-0 h-40" style={{ background: "linear-gradient(to bottom, var(--bg-base), transparent)" }} />
        <div className="absolute inset-x-0 bottom-0 h-44" style={{ background: "linear-gradient(to top, var(--bg-base), transparent)" }} />
      </div>

      <div className="relative z-10">
        <ScrollProgress />
        <Navbar
          rightSlot={
            <Link
              href="/auth"
              className="rounded-full px-5 py-1.5 text-[13px] font-medium tracking-wide transition-all duration-300 hover:brightness-110"
              style={{ border: "1px solid rgba(var(--fg-rgb),0.16)", color: "var(--fg)" }}
            >
              Enter
            </Link>
          }
        />

        {/* ── Hero ── */}
        <section className="relative flex min-h-[calc(100vh-52px)] items-center justify-center overflow-hidden">
          <Parallax speed={0.25} className="pointer-events-none absolute inset-0">
            <div className="absolute left-1/2 top-1/2 h-[720px] w-[720px] -translate-x-1/2 -translate-y-1/2 opacity-[0.14] blur-[130px] lp-orb"
              style={{ background: "radial-gradient(circle, var(--accent), transparent 66%)" }} />
          </Parallax>

          <HeroScroll className="relative z-10 mx-auto w-full max-w-3xl px-6 text-center">
            <Reveal y={20} blur={10}>
              <div className="mb-10 flex justify-center">
                <div className="lp-float" style={{ filter: "drop-shadow(0 0 40px rgba(var(--accent-rgb),0.4))" }}>
                  <ScillionMark variant="crest" size={60} />
                </div>
              </div>
            </Reveal>

            <Reveal delay={160} y={30} blur={14}>
              <h1 className="lp-aurora-text italic leading-[1.02]" style={{ fontSize: "clamp(2.9rem, 7.5vw, 5.6rem)", color: "var(--fg)" }}>
                See cause before<br />
                <span className="lp-aurora-text italic"> consequence.</span>
              </h1>
            </Reveal>

            <Reveal delay={340} y={18}>
              <p className="mt-8 text-[11.5px] font-medium uppercase tracking-[0.42em]" style={{ color: "rgba(var(--fg-rgb),0.42)" }}>
                The causal dynamics engine
              </p>
            </Reveal>

            <Reveal delay={480} y={16}>
              <div className="mt-12 flex flex-col items-center gap-3.5">
                {enter}
              </div>
            </Reveal>
          </HeroScroll>

          {/* scroll cue */}
          <div aria-hidden className="pointer-events-none absolute bottom-8 left-1/2 -translate-x-1/2 lp-float" style={{ color: "rgba(var(--fg-rgb),0.28)" }}>
            <svg width="14" height="22" viewBox="0 0 24 40" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 4v26M5 23l7 7 7-7" />
            </svg>
          </div>
        </section>

        {/* ── Footer ── */}
        <footer className="relative py-12">
          <div className="mx-auto flex max-w-5xl flex-col items-center gap-3 px-6">
            <ScillionMark variant="crest" size={18} />
            <p className="text-[10.5px] uppercase tracking-[0.34em]" style={{ color: "rgba(var(--fg-rgb),0.3)" }}>
              Scillion 
            </p>
          </div>
        </footer>
      </div>
    </main>
  );
}
