"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import ReactMarkdown from "react-markdown";
import { getCurrentUser, getUserSettings, updateUserSettings, getMcpToken, regenerateMcpToken, type UserSettings } from "@/lib/api";
import { InfoButton } from "./ui";

const CONTEXT_TEMPLATE = `# About us
We are [what you do, in one sentence — product, market, scale].

e.g. "We produce specialty packaging for the food and beverage industry. 35-person team, established business, operating across Western Europe."

# What we are trying to understand
[The decisions or questions that drive your use of Scillion — what are you modelling or predicting?]

e.g. "We want to understand how raw material price volatility affects our margins across different customer contracts, and how much buffer stock we need to hold."

# Key metrics
[The 3–6 numbers you track most closely, with their typical values or ranges]

- Monthly production volume: ~180,000 units
- Raw material lead time: 10–14 days
- Gross margin target: 38%
- Cash conversion cycle: 45 days

# Terminology and rules
[Terms, thresholds, or constraints the agent should know — what counts as a warning, what is never acceptable]

e.g. "We call our core product line the Series A laminate. Safety stock policy is 3 weeks minimum. Flag anything that implies margin below 30% or inventory shortfall within 6 weeks."

# Preferences
[How you want the agent to respond — units, level of detail, tone]

e.g. "Use days as the default time unit. Keep analyses concise and actionable. Always surface the binding constraint first before giving recommendations."
`;

const PERSONAL_TEMPLATE = `# About me
I am [what you do, in one sentence — profession, focus, goals].

e.g. "I am a software engineer building a personal investment plan to reach financial independence in 12 years."

# What I am trying to understand
[The financial or personal decisions you are modelling — what are you planning or optimising for?]

e.g. "I want to model how different savings rates and investment allocations affect my portfolio over time, and how major expenses like a home purchase affect my runway."

# Key numbers
[Your key financial figures — current state, targets, constraints]

- Monthly net income: €4,200
- Monthly savings rate: ~30%
- Current portfolio value: €48,000
- Target retirement portfolio: €800,000
- Investment horizon: 15 years

# Terminology and rules
[Any rules, thresholds, or constraints that matter to your decisions]

e.g. "I use a 70/30 equity/bond allocation. I never withdraw from the investment portfolio except in emergencies. Flag any scenario where my cash buffer drops below 3 months of expenses."

# Preferences
[How you want the agent to respond]

e.g. "Use months as the default time unit. Show compound growth effects clearly. Keep explanations plain — I am not a finance professional."
`;

type UserProfile = {
  email: string;
  name?: string | null;
  isOrganization?: boolean;
};

function ContextFileEditor({ value, onChange, isOrganization = true }: { value: string; onChange: (v: string) => void; isOrganization?: boolean }) {
  const [preview, setPreview] = useState(false);
  const isEmpty = !value.trim();
  const template = isOrganization ? CONTEXT_TEMPLATE : PERSONAL_TEMPLATE;

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between">
        <label className="text-[10px] uppercase tracking-[0.14em] font-medium" style={{ color: "rgba(var(--fg-rgb),0.58)" }}>
          Context
        </label>
        <div className="flex items-center gap-2">
          {isEmpty && (
            <button
              type="button"
              onClick={() => onChange(template)}
              className="text-[9px] transition-opacity hover:opacity-80"
              style={{ color: "rgba(var(--accent-rgb),0.7)" }}
            >
              Use template
            </button>
          )}
          <button
            type="button"
            onClick={() => setPreview(v => !v)}
            className="text-[9px] px-2 py-0.5 rounded-md transition-all"
            style={{
              background: preview ? "rgba(var(--accent-rgb),0.1)" : "rgba(var(--fg-rgb),0.05)",
              color: preview ? "rgba(var(--accent-rgb),0.8)" : "rgba(var(--fg-rgb),0.45)",
              border: `1px solid ${preview ? "rgba(var(--accent-rgb),0.2)" : "rgba(var(--fg-rgb),0.08)"}`,
            }}
          >
            {preview ? "Edit" : "Preview"}
          </button>
        </div>
      </div>

      {preview ? (
        <div
          className="rounded-xl px-4 py-3 overflow-y-auto custom-scrollbar prose-sm"
          style={{
            background: "rgba(var(--fg-rgb),0.03)",
            border: "1px solid rgba(var(--fg-rgb),0.08)",
            color: "rgba(var(--fg-rgb),0.75)",
            fontSize: "11px",
            lineHeight: "1.7",
            minHeight: "120px",
            maxHeight: "200px",
          }}
        >
          {isEmpty ? (
            <span style={{ color: "rgba(var(--fg-rgb),0.3)" }}>Nothing to preview yet.</span>
          ) : (
            <ReactMarkdown
              components={{
                h1: (p) => <h1 style={{ fontSize: "13px", fontWeight: 600, color: "var(--fg)", marginBottom: "4px", marginTop: "12px" }} {...p} />,
                h2: (p) => <h2 style={{ fontSize: "11.5px", fontWeight: 600, color: "rgba(var(--fg-rgb),0.85)", marginBottom: "3px", marginTop: "10px" }} {...p} />,
                p: (p) => <p style={{ marginBottom: "6px" }} {...p} />,
                li: (p) => <li style={{ marginBottom: "2px" }} {...p} />,
                ul: (p) => <ul style={{ paddingLeft: "16px", marginBottom: "6px" }} {...p} />,
                // eslint-disable-next-line @typescript-eslint/no-unused-vars
                a: ({ href: _href, ...p }) => <span style={{ color: "var(--accent)" }} {...p} />,
              }}
            >
              {value}
            </ReactMarkdown>
          )}
        </div>
      ) : (
        <textarea
          rows={8}
          placeholder={template}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="resize-none rounded-xl px-3 py-2.5 text-[11px] font-mono leading-relaxed outline-none custom-scrollbar"
          style={{
            background: "rgba(var(--fg-rgb),0.03)",
            border: "1px solid rgba(var(--fg-rgb),0.08)",
            color: "rgba(var(--fg-rgb),0.8)",
          }}
          maxLength={8000}
        />
      )}
      <span className="text-right text-[9px]" style={{ color: "rgba(var(--fg-rgb),0.35)" }}>
        {value.length} / 8000
      </span>
    </div>
  );
}

const DOMAIN_OPTIONS = [
  "",
  "Finance & Unit Economics",
  "Operations & Supply Chain",
  "Hardware & Electronics Manufacturing",
  "Workforce & HR",
  "Marketing & Growth",
  "Healthcare & Epidemiology",
  "Real Estate & Asset Management",
  "Project & Programme Management",
  "Sustainability & Energy",
];

function SettingsModal({ onClose }: { onClose: () => void }) {
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [settings, setSettings] = useState<UserSettings>({ custom_instructions: "", preferred_domain: "" });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [mcpToken, setMcpToken] = useState<string | null>(null);
  const [mcpUrl, setMcpUrl] = useState<string | null>(null);
  const [mcpCopied, setMcpCopied] = useState(false);
  const [mcpRegenerating, setMcpRegenerating] = useState(false);
  const [mcpOpen, setMcpOpen] = useState(false);

  useEffect(() => {
    Promise.all([getCurrentUser(), getUserSettings(), getMcpToken()])
      .then(([me, s, mcp]) => {
        if (me.data) setProfile({ email: me.data.email, name: me.data.name, isOrganization: (me.data as any).account_type ?? true });
        if (s.data) setSettings({
          custom_instructions: s.data.custom_instructions ?? "",
          preferred_domain: s.data.preferred_domain ?? "",
          ...(s.data.agent_memory !== undefined ? { agent_memory: s.data.agent_memory } : {}),
          block_action_execution: s.data.block_action_execution ?? false,
          sdg: s.data.sdg ?? false,  // preserved (not shown) so saving other settings doesn't clear it
        } as any);
        if (mcp.data) { setMcpToken(mcp.data.mcp_token); setMcpUrl(mcp.data.mcp_url); }
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  async function handleRegenerateMcp() {
    setMcpRegenerating(true);
    const res = await regenerateMcpToken();
    if (res.data) { setMcpToken(res.data.mcp_token); setMcpUrl(res.data.mcp_url); }
    setMcpRegenerating(false);
  }

  function handleCopyMcpUrl() {
    if (!mcpUrl) return;
    navigator.clipboard.writeText(mcpUrl);
    setMcpCopied(true);
    setTimeout(() => setMcpCopied(false), 2000);
  }

  async function handleSave() {
    setSaving(true);
    setSaved(false);
    try {
      await updateUserSettings({ body: settings });
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } finally {
      setSaving(false);
    }
  }

  return createPortal(
    <div
      className="fixed inset-0 z-[9999] flex items-end justify-start p-6"
      style={{ pointerEvents: "none" }}
    >
      <div
        className="relative rounded-2xl flex flex-col gap-5 p-6 overflow-y-auto custom-scrollbar"
        style={{
          width: "400px",
          maxWidth: "calc(100vw - 32px)",
          maxHeight: "calc(100vh - 48px)",
          pointerEvents: "auto",
          background: "var(--bg-overlay)",
          border: "1px solid rgba(var(--fg-rgb),0.09)",
          boxShadow: "0 24px 64px rgba(0,0,0,0.7), 0 0 0 1px rgba(var(--accent-rgb),0.04)",
        }}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <h2 className="text-[13px] font-medium" style={{ color: "rgba(var(--fg-rgb),0.9)" }}>
                Settings
              </h2>
              <InfoButton align="center">
                <div className="px-3 py-2.5 flex flex-col gap-1.5">
                  <p className="text-[11px] font-semibold" style={{ color: "rgba(var(--fg-rgb),0.85)" }}>Context &amp; memory</p>
                  <p className="text-[10.5px] leading-relaxed" style={{ color: "rgba(var(--fg-rgb),0.55)" }}>Context and memory are written in Markdown and injected into the agent before every conversation. The agent reads them as established facts — no need to repeat yourself.</p>
                </div>
              </InfoButton>
            </div>
            {profile && (
              <p className="text-[11px] mt-0.5 truncate" style={{ color: "rgba(var(--fg-rgb),0.58)" }}>
                {profile.name ? `${profile.name} · ` : ""}{profile.email}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex-shrink-0 h-7 w-7 flex items-center justify-center rounded-lg text-[11px] transition-colors duration-150"
            style={{ color: "rgba(var(--fg-rgb),0.65)", border: "1px solid rgba(var(--fg-rgb),0.09)" }}
            onMouseEnter={(e) => { e.currentTarget.style.color = "rgba(var(--fg-rgb),0.8)"; }}
            onMouseLeave={(e) => { e.currentTarget.style.color = "rgba(var(--fg-rgb),0.65)"; }}
          >
            ✕
          </button>
        </div>

        {loading ? (
          <div className="text-[11px] text-center py-4" style={{ color: "rgba(var(--fg-rgb),0.58)" }}>Loading…</div>
        ) : (
          <>
            {/* Context file — markdown editor */}
            <ContextFileEditor
              value={settings.custom_instructions ?? ""}
              onChange={(v) => setSettings((s) => ({ ...s, custom_instructions: v }))}
              isOrganization={profile?.isOrganization ?? true}
            />

            {/* Agent memory — shown right below context file */}
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between">
                <label className="text-[10px] uppercase tracking-[0.14em] font-medium" style={{ color: "rgba(var(--fg-rgb),0.58)" }}>
                  Agent memory
                </label>
                {(settings as any).agent_memory && (
                  <button
                    type="button"
                    onClick={() => setSettings((s) => ({ ...s, agent_memory: "" } as any))}
                    className="text-[9px] transition-opacity hover:opacity-80"
                    style={{ color: "rgba(var(--c-neg-rgb),0.6)" }}
                  >
                    Clear
                  </button>
                )}
              </div>
              <div
                className="rounded-xl px-3 py-2.5 text-[11px] leading-relaxed custom-scrollbar"
                style={{
                  background: "rgba(var(--fg-rgb),0.03)",
                  border: "1px solid rgba(var(--fg-rgb),0.06)",
                  maxHeight: "120px",
                  overflowY: "auto",
                  minHeight: "48px",
                }}
              >
                {(settings as any).agent_memory ? (
                  <ReactMarkdown
                    components={{
                      ul: (p) => <ul style={{ paddingLeft: "14px", margin: 0 }} {...p} />,
                      li: (p) => <li style={{ color: "rgba(var(--fg-rgb),0.65)", marginBottom: "2px" }} {...p} />,
                      em: (p) => <em style={{ color: "rgba(var(--fg-rgb),0.35)", fontSize: "10px", fontStyle: "italic" }} {...p} />,
                      p: (p) => <p style={{ color: "rgba(var(--fg-rgb),0.65)", margin: 0 }} {...p} />,
                    }}
                  >
                    {(settings as any).agent_memory}
                  </ReactMarkdown>
                ) : (
                  <span style={{ color: "rgba(var(--fg-rgb),0.25)" }}>Nothing remembered yet.</span>
                )}
              </div>
            </div>

            {/* Preferred domain */}
            <div className="flex flex-col gap-1.5">
              <label className="text-[10px] uppercase tracking-[0.14em] font-medium" style={{ color: "rgba(var(--fg-rgb),0.58)" }}>
                Primary domain
              </label>
              <div className="relative">
                <select
                  value={settings.preferred_domain}
                  onChange={(e) => setSettings((s) => ({ ...s, preferred_domain: e.target.value }))}
                  className="w-full rounded-xl px-3 py-2.5 text-[11px] outline-none appearance-none pr-8"
                  style={{
                    background: "rgba(var(--fg-rgb),0.04)",
                    border: "1px solid rgba(var(--fg-rgb),0.08)",
                    color: settings.preferred_domain ? "rgba(var(--fg-rgb),0.8)" : "rgba(var(--fg-rgb),0.58)",
                  }}
                >
                  {DOMAIN_OPTIONS.map((d) => (
                    <option key={d} value={d} style={{ background: "var(--bg-overlay)" }}>
                      {d || "No preference"}
                    </option>
                  ))}
                </select>
                {/* Chevron */}
                <svg
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                  width="10" height="10" viewBox="0 0 24 24" fill="none"
                  stroke="rgba(var(--fg-rgb),0.58)" strokeWidth="2.5"
                >
                  <polyline points="6 9 12 15 18 9" />
                </svg>
              </div>
            </div>

            {/* Block action execution — hard kill-switch */}
            <div className="flex items-start justify-between gap-3 rounded-xl px-3 py-2.5"
              style={{
                background: settings.block_action_execution ? "rgba(var(--c-neg-rgb),0.06)" : "rgba(var(--fg-rgb),0.03)",
                border: `1px solid ${settings.block_action_execution ? "rgba(var(--c-neg-rgb),0.22)" : "rgba(var(--fg-rgb),0.06)"}`,
              }}>
              <div className="flex flex-col gap-0.5 min-w-0">
                <span className="text-[10px] uppercase tracking-[0.14em] font-medium" style={{ color: "rgba(var(--fg-rgb),0.58)" }}>
                  Block action execution
                </span>
                <span className="text-[10px] leading-snug" style={{ color: "rgba(var(--fg-rgb),0.4)" }}>
                  Prevents from executing any action.
                </span>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={!!settings.block_action_execution}
                onClick={() => setSettings((s) => ({ ...s, block_action_execution: !s.block_action_execution }))}
                className="relative flex-shrink-0 mt-0.5 rounded-full transition-colors duration-200"
                style={{
                  width: "40px",
                  height: "22px",
                  background: settings.block_action_execution ? "rgba(var(--c-neg-rgb),0.85)" : "rgba(var(--fg-rgb),0.18)",
                }}
              >
                <span
                  className="absolute rounded-full transition-transform duration-200"
                  style={{
                    top: "2px",
                    left: "2px",
                    width: "18px",
                    height: "18px",
                    background: "#fff",
                    boxShadow: "0 1px 3px rgba(0,0,0,0.3)",
                    transform: settings.block_action_execution ? "translateX(18px)" : "translateX(0)",
                  }}
                />
              </button>
            </div>

            {/* MCP Connect */}
            <div className="flex flex-col gap-1.5">
              <button
                type="button"
                onClick={() => setMcpOpen((o) => !o)}
                className="flex items-center gap-2 text-left"
              >
                <span className="text-[10px] uppercase tracking-[0.14em] font-medium" style={{ color: "rgba(var(--fg-rgb),0.58)" }}>
                  Connect via MCP
                </span>
                <svg
                  width="9" height="9" viewBox="0 0 24 24" fill="none"
                  stroke="rgba(var(--fg-rgb),0.4)" strokeWidth="2.5"
                  style={{ transform: mcpOpen ? "rotate(180deg)" : "rotate(0deg)", transition: "transform 150ms" }}
                >
                  <polyline points="6 9 12 15 18 9" />
                </svg>
              </button>
              {mcpOpen && (
                <div
                  className="flex flex-col gap-2 rounded-xl px-3 py-2.5"
                  style={{ background: "rgba(var(--fg-rgb),0.04)", border: "1px solid rgba(var(--fg-rgb),0.08)" }}
                >
                  <p className="text-[10px] leading-relaxed" style={{ color: "rgba(var(--fg-rgb),0.5)" }}>
                    Connect any MCP-compatible AI into Prometheus. Paste the URL below into your AI's MCP settings.
                  </p>
                  <div className="flex items-center gap-2">
                    <code
                      className="flex-1 text-[10px] rounded-lg px-2 py-1.5 truncate font-mono"
                      style={{ background: "rgba(var(--fg-rgb),0.06)", color: "rgba(var(--fg-rgb),0.7)", border: "1px solid rgba(var(--fg-rgb),0.06)" }}
                    >
                      {mcpUrl ?? "—"}
                    </code>
                    <button
                      type="button"
                      onClick={handleCopyMcpUrl}
                      disabled={!mcpUrl}
                      className="flex-shrink-0 h-7 px-3 rounded-lg text-[10px] font-medium transition-all duration-150"
                      style={{
                        background: mcpCopied ? "rgba(80,200,120,0.1)" : "rgba(var(--fg-rgb),0.06)",
                        border: `1px solid ${mcpCopied ? "rgba(80,200,120,0.25)" : "rgba(var(--fg-rgb),0.09)"}`,
                        color: mcpCopied ? "var(--success)" : "rgba(var(--fg-rgb),0.65)",
                      }}
                    >
                      {mcpCopied ? "Copied" : "Copy"}
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={handleRegenerateMcp}
                    disabled={mcpRegenerating}
                    className="self-start text-[10px] transition-colors duration-150"
                    style={{ color: mcpRegenerating ? "rgba(var(--fg-rgb),0.35)" : "rgba(var(--fg-rgb),0.45)" }}
                    onMouseEnter={(e) => { if (!mcpRegenerating) e.currentTarget.style.color = "rgba(var(--fg-rgb),0.65)"; }}
                    onMouseLeave={(e) => { if (!mcpRegenerating) e.currentTarget.style.color = "rgba(var(--fg-rgb),0.45)"; }}
                  >
                    {mcpRegenerating ? "Regenerating…" : "Regenerate token"}
                  </button>
                </div>
              )}
            </div>

            {/* Save */}
            <div className="flex justify-end">
              <button
                type="button"
                onClick={handleSave}
                disabled={saving}
                className="h-8 px-5 rounded-xl text-[11px] font-medium transition-all duration-150"
                style={{
                  background: saved ? "rgba(40,160,80,0.15)" : "rgba(var(--accent-rgb),0.12)",
                  border: `1px solid ${saved ? "rgba(40,160,80,0.45)" : "rgba(var(--accent-rgb),0.25)"}`,
                  color: saved ? "rgba(20,120,55,1)" : "rgba(var(--accent-rgb),0.9)",
                  opacity: saving ? 0.6 : 1,
                }}
              >
                {saving ? "Saving…" : saved ? "Saved" : "Save"}
              </button>
            </div>
          </>
        )}
      </div>
    </div>,
    document.body,
  );
}

export function UserSettingsWidget({ defaultOpen = false }: { defaultOpen?: boolean }) {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (defaultOpen) setOpen(true);
  }, [defaultOpen]);

  return (
    <>
      {/* Fixed trigger — bottom-left, symmetric to the chat widget */}
      <div className="fixed bottom-6 left-6 z-[9990]">
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          className="flex items-center justify-center rounded-2xl transition-all duration-200"
          style={{
            width: "48px",
            height: "48px",
            background: open
              ? "rgba(var(--accent-rgb),0.15)"
              : "var(--bg-surface)",
            border: `1px solid ${open ? "rgba(var(--accent-rgb),0.3)" : "rgba(var(--fg-rgb),0.09)"}`,
            boxShadow: "0 8px 24px rgba(0,0,0,0.4)",
            color: open ? "rgba(var(--accent-rgb),0.9)" : "rgba(var(--fg-rgb),0.68)",
          }}
          onMouseEnter={(e) => {
            if (!open) {
              e.currentTarget.style.color = "rgba(var(--fg-rgb),0.75)";
              e.currentTarget.style.borderColor = "rgba(var(--fg-rgb),0.18)";
            }
          }}
          onMouseLeave={(e) => {
            if (!open) {
              e.currentTarget.style.color = "rgba(var(--fg-rgb),0.68)";
              e.currentTarget.style.borderColor = "rgba(var(--fg-rgb),0.09)";
            }
          }}
          title="Settings"
          aria-label="Open settings"
        >
          {/* Gear icon */}
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
          </svg>
        </button>
      </div>

      {open && <SettingsModal onClose={() => setOpen(false)} />}
    </>
  );
}
