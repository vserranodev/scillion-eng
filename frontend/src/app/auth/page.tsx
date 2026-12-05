"use client";

import { FormEvent, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { loginWithPassword, registerWithPassword } from "@/lib/utils";
import { updateUserSettings } from "@/lib/api";
import { ScillionLockup } from "@/lib/components/scillion-mark";

export default function AuthPage() {
  const router = useRouter();
  const [mode, setMode] = useState<"login" | "register">("login");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [accessCode, setAccessCode] = useState("");
  const [isOrganization, setIsOrganization] = useState(true);
  const [organization, setOrganization] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Hidden SDG flag — revealed by pressing the logo for 3s on the register form.
  const [sdg, setSdg] = useState(false);
  const [sdgRevealed, setSdgRevealed] = useState(false);
  const sdgHoldTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearSdgHold = () => { if (sdgHoldTimer.current) { clearTimeout(sdgHoldTimer.current); sdgHoldTimer.current = null; } };

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLoading(true);
    setError(null);
    try {
      if (mode === "register") {
        await registerWithPassword(email, password, name, accessCode, isOrganization, organization);
      }
      await loginWithPassword(email, password);
      if (mode === "register" && sdg) {
        try { await updateUserSettings({ body: { sdg: true } }); } catch {}
      }
      await new Promise(resolve => setTimeout(resolve, 1000));
      window.location.href = "/dashboard";

    } catch (submitError) {
      const msg = submitError instanceof Error ? submitError.message : "";
      setError(
        msg === "ACCESS_CODE_INVALID"
          ? "Access code is incorrect. Ask for one."
          : mode === "login"
            ? "Unable to login"
            : "Unable to register",
      );
    } finally {
      setLoading(false);
    }
  }

  return (
    <main
      className="fixed inset-0 overflow-y-auto"
      style={{ background: "var(--bg-base)" }}
    >
      {/* Ambient glow */}
      <div
        className="pointer-events-none fixed top-0 left-1/2 -translate-x-1/2 h-[500px] w-[600px] opacity-[0.04] blur-[100px]"
        style={{ background: "radial-gradient(circle, var(--accent), transparent 70%)" }}
      />

      <div className="min-h-full flex items-center justify-center px-4 py-8">
      <div className="relative w-full max-w-[400px]">
        {/* Brand lockup — hold 3s on register to reveal the SDG flag */}
        <div className="mb-8 flex justify-center">
          <div
            className="cursor-pointer select-none"
            onPointerDown={() => {
              if (mode !== "register") return;
              clearSdgHold();
              sdgHoldTimer.current = setTimeout(() => { setSdgRevealed(true); setSdg(true); }, 3000);
            }}
            onPointerUp={clearSdgHold}
            onPointerLeave={clearSdgHold}
          >
            <ScillionLockup width={150} />
          </div>
        </div>

        {mode === "register" && sdgRevealed && (
          <button
            type="button"
            onClick={() => setSdg(v => !v)}
            role="switch"
            aria-checked={sdg}
            className="mb-5 w-full flex items-center justify-between rounded-lg px-3 py-2.5 transition-colors"
            style={{ background: sdg ? "rgba(var(--accent-rgb),0.08)" : "transparent", border: `1px solid ${sdg ? "rgba(var(--accent-rgb),0.4)" : "var(--border-subtle)"}` }}
          >
            <span className="text-[12px] font-semibold uppercase tracking-wide transition-colors" style={{ color: sdg ? "rgba(var(--accent-rgb),0.95)" : "rgba(var(--fg-rgb),0.5)" }}>SDG</span>
            <span className="relative inline-block h-4 w-7 rounded-full transition-colors shrink-0" style={{ background: sdg ? "rgba(var(--accent-rgb),0.9)" : "rgba(var(--fg-rgb),0.2)" }}>
              <span className="absolute top-0.5 h-3 w-3 rounded-full bg-white transition-all" style={{ left: sdg ? "14px" : "2px" }} />
            </span>
          </button>
        )}

        <Link
          href="/"
          className="mb-8 inline-flex items-center gap-1.5 text-[13px] font-medium transition-opacity duration-200"
          style={{ color: "var(--fg)" }}
          onMouseEnter={(e) => (e.currentTarget.style.opacity = "0.6")}
          onMouseLeave={(e) => (e.currentTarget.style.opacity = "1")}
        >
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" className="opacity-60">
            <path d="M10 12L6 8l4-4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
          </svg>
          Home
        </Link>

        {/* Card */}
        <div
          className="rounded-2xl p-8"
          style={{
            background: "var(--bg-raised)",
            border: "1px solid var(--border-subtle)",
            boxShadow: "0 0 0 1px var(--border-subtle), 0 16px 48px -8px rgba(0,0,0,0.4)",
          }}
        >
          {/* Header */}
          <h1
            className="text-[22px] font-semibold tracking-[-0.02em]"
            style={{ color: "var(--fg)" }}
          >
            {mode === "login" ? "Sign in" : "Create account"}
          </h1>
          <p className="mt-1 text-[13px] leading-snug" style={{ color: "var(--fg)", opacity: 0.6 }}>
            {mode === "login"
              ? "Access your models and simulations."
              : "Start building complex dynamic system models."}
          </p>

          {/* Toggle */}
          <div
            className="mt-6 inline-flex rounded-full p-[3px]"
            style={{ background: "var(--bg-surface)", border: "1px solid var(--border-subtle)" }}
          >
            {(["login", "register"] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => { setMode(m); setError(null); }}
                className="rounded-full px-4 py-[5px] text-[12px] font-semibold transition-all duration-200"
                style={{
                  background: mode === m ? "var(--accent)" : "transparent",
                  color: mode === m ? "var(--bg-base)" : "var(--fg)",
                }}
              >
                {m === "login" ? "Login" : "Register"}
              </button>
            ))}
          </div>

          {/* Form */}
          <form className="mt-7 space-y-5" onSubmit={handleSubmit}>
            {mode === "register" && (
              <>
                {/* Account type */}
                <div>
                  <label className="mb-2 block text-[12px] font-semibold tracking-wide" style={{ color: "var(--fg)", opacity: 0.7 }}>
                    Account type
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    {([{ value: true, label: "Organization", desc: "Team or company" }, { value: false, label: "Personal", desc: "Individual use" }] as const).map(({ value, label, desc }) => (
                      <button
                        key={label}
                        type="button"
                        onClick={() => setIsOrganization(value)}
                        className="flex flex-col gap-0.5 rounded-xl px-3 py-2.5 text-left transition-all duration-200"
                        style={{
                          background: isOrganization === value ? "rgba(var(--accent-rgb),0.1)" : "var(--bg-surface)",
                          border: `1px solid ${isOrganization === value ? "rgba(var(--accent-rgb),0.35)" : "var(--border-subtle)"}`,
                        }}
                      >
                        <span className="text-[12px] font-semibold" style={{ color: isOrganization === value ? "var(--accent)" : "var(--fg)" }}>{label}</span>
                        <span className="text-[10px]" style={{ color: "rgba(var(--fg-rgb),0.45)" }}>{desc}</span>
                      </button>
                    ))}
                  </div>
                </div>
                <InputGroup label="Name" type="text" value={name} onChange={setName} placeholder="Maria Lopez" />
                {isOrganization && (
                  <InputGroup label="Organization" type="text" value={organization} onChange={setOrganization} placeholder="Acme Corp" />
                )}
              </>
            )}
            <InputGroup label="Email" type="email" value={email} onChange={setEmail} placeholder="maria@acme.com" required />
            <InputGroup label="Password" type="password" value={password} onChange={setPassword} placeholder="••••••••" required />
            {mode === "register" && (
              <div>
                <InputGroup label="Access code" type="password" value={accessCode} onChange={setAccessCode} placeholder="••••••••" />
                <p className="mt-1.5 text-[11px]" style={{ color: "rgba(var(--fg-rgb),0.45)" }}>Provide your given access code.</p>
              </div>
            )}

            {error && (
              <div
                className="rounded-xl px-3.5 py-2.5 text-[13px]"
                style={{
                  background: "rgba(var(--c-neg-rgb),0.08)",
                  border: "1px solid rgba(var(--c-neg-rgb),0.15)",
                  color: "var(--error)",
                }}
              >
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="relative w-full rounded-xl py-3 text-[13px] font-semibold transition-all duration-200 disabled:opacity-40"
              style={{
                background: "var(--accent)",
                color: "var(--bg-base)",
              }}
              onMouseEnter={(e) => { if (!loading) e.currentTarget.style.filter = "brightness(1.1)"; }}
              onMouseLeave={(e) => (e.currentTarget.style.filter = "none")}
            >
              {loading
                ? mode === "login"
                  ? "Signing in…"
                  : "Creating account…"
                : mode === "login"
                  ? "Sign in"
                  : "Create account"}
            </button>
          </form>
        </div>
      </div>
      </div>
    </main>
  );
}

/* ── Input component ── */

function InputGroup({
  label,
  type,
  value,
  onChange,
  placeholder,
  required,
}: {
  label: string;
  type: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  required?: boolean;
}) {
  return (
    <div>
      <label
        className="mb-2 block text-[12px] font-semibold tracking-wide"
        style={{ color: "var(--fg)", opacity: 0.7 }}
      >
        {label}
      </label>
      <input
        type={type}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        required={required}
        className="w-full rounded-xl px-4 py-3 text-[14px] transition-all duration-200 placeholder:font-normal"
        style={{
          background: "var(--bg-surface)",
          border: "1px solid var(--border-subtle)",
          color: "var(--fg)",
        }}
        onFocus={(e) => (e.currentTarget.style.borderColor = "rgba(var(--accent-rgb), 0.35)")}
        onBlur={(e) => (e.currentTarget.style.borderColor = "var(--border-subtle)")}
      />
    </div>
  );
}
