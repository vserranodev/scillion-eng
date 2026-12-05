"use client";

import { useState, useRef, useEffect } from "react";
import { createPortal } from "react-dom";
import {
  approveAction,
  rejectAction,
  updateAction,
  getParameters,
  type ActionRead,
  type ParameterRead,
} from "@/lib/api";
import { getAccessToken } from "@/lib/utils";

export interface ActionApprovalModalProps {
  action: ActionRead;
  stateId?: number;
  onApproved: () => void;
  onRejected: () => void;
  onClose: () => void;
}

type AuthMethod = "none" | "bearer" | "api_key";

function Row({ label, children, border = true }: { label: string; children: React.ReactNode; border?: boolean }) {
  return (
    <div className="flex items-start gap-3 px-4 py-2.5" style={{ borderBottom: border ? "1px solid rgba(var(--fg-rgb),0.06)" : undefined }}>
      <span className="text-[11px] font-semibold uppercase tracking-widest w-20 shrink-0 mt-0.5" style={{ color: "rgba(var(--fg-rgb),0.35)" }}>
        {label}
      </span>
      <div className="flex-1 min-w-0">{children}</div>
    </div>
  );
}

function InlineEditText({ value, onChange, mono = false, placeholder }: { value: string; onChange: (v: string) => void; mono?: boolean; placeholder?: string }) {
  const [editing, setEditing] = useState(false);
  const [hovered, setHovered] = useState(false);
  const ref = useRef<HTMLInputElement>(null);

  if (editing) {
    return (
      <input
        ref={ref}
        autoFocus
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onBlur={() => setEditing(false)}
        onKeyDown={(e) => { if (e.key === "Enter") setEditing(false); }}
        placeholder={placeholder}
        style={{
          width: "100%", fontSize: 11, padding: "3px 7px", borderRadius: 6,
          fontFamily: mono ? "monospace" : undefined,
          background: "rgba(var(--fg-rgb),0.05)",
          border: "1px solid rgba(var(--fg-rgb),0.15)",
          color: "var(--fg)", outline: "none",
        }}
      />
    );
  }

  return (
    <div
      className="cursor-text"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onClick={() => setEditing(true)}
      style={{ padding: "2px 0", borderBottom: hovered ? "1px solid rgba(var(--fg-rgb),0.15)" : "1px solid transparent", transition: "border-color 0.15s" }}
    >
      <span style={{ fontSize: 11, fontFamily: mono ? "monospace" : undefined, color: "rgba(var(--fg-rgb),0.75)", wordBreak: "break-all" }}>
        {value || <span style={{ color: "rgba(var(--fg-rgb),0.3)" }}>{placeholder}</span>}
      </span>
    </div>
  );
}


function ActionApprovalModalContent({ action, stateId, onApproved, onRejected, onClose }: ActionApprovalModalProps) {
  const [approving, setApproving] = useState(false);
  const [rejecting, setRejecting] = useState(false);

  // Read-only config from agent
  const actionConfig = action.config as Record<string, unknown>;
  const httpMethod = (actionConfig?.method as string) ?? "—";
  const endpointUrl = (actionConfig?.url as string) ?? "—";
  const bodyTemplate = actionConfig?.body_template as Record<string, unknown> | null | undefined;
  const snapshot = action.trigger_snapshot as Record<string, unknown> | null | undefined;

  function resolveBody(body: Record<string, unknown>): Record<string, unknown> {
    if (!snapshot) return body;
    const raw = JSON.stringify(body).replace(/"?\{\{([^}]+)\}\}"?/g, (_, name: string) => {
      const val = snapshot[name.trim()];
      return val !== undefined ? String(val) : `"{{${name}}}"`;
    });
    try { return JSON.parse(raw) as Record<string, unknown>; } catch { return body; }
  }

  const resolvedBody = bodyTemplate ? resolveBody(bodyTemplate) : undefined;

  // Editable fields — pre-filled from agent proposal
  const [editUrl, setEditUrl] = useState(endpointUrl === "—" ? "" : endpointUrl);
  // Use original bodyTemplate (with {{placeholders}}) — resolved values are display-only via resolvedBody
  const [editBody, setEditBody] = useState(bodyTemplate ? JSON.stringify(bodyTemplate, null, 2) : "");
  const [bodyError, setBodyError] = useState<string | null>(null);

  // Trigger condition — pre-filled from action, user can edit
  const existingTrigger = action.trigger_condition as { parameter?: string; operator?: string; value?: number | string } | null | undefined;
  const [triggerEnabled, setTriggerEnabled] = useState(!!existingTrigger);
  const [triggerParameter, setTriggerParameter] = useState(existingTrigger?.parameter ?? "");
  const [triggerOperator, setTriggerOperator] = useState(existingTrigger?.operator ?? ">");
  const existingValue = existingTrigger?.value;
  const [triggerValueMode, setTriggerValueMode] = useState<"fixed" | "param">(typeof existingValue === "string" ? "param" : "fixed");
  const [triggerValue, setTriggerValue] = useState(typeof existingValue === "number" ? String(existingValue) : "");
  const [triggerValueParam, setTriggerValueParam] = useState(typeof existingValue === "string" ? existingValue : "");

  // Headers — pre-filled from existing config, user can add/remove
  const existingHeaders = actionConfig?.headers as Record<string, string> | null | undefined;
  const [headerRows, setHeaderRows] = useState<{ key: string; value: string }[]>(
    existingHeaders ? Object.entries(existingHeaders).map(([key, value]) => ({ key, value })) : []
  );
  const [headersExpanded, setHeadersExpanded] = useState(headerRows.length > 0);

  // Parameters for trigger dropdown
  const [parameters, setParameters] = useState<ParameterRead[]>([]);
  useEffect(() => {
    if (!stateId) return;
    const token = getAccessToken();
    getParameters({ query: { state_id: stateId }, headers: token ? { Authorization: `Bearer ${token}` } : {} })
      .then((res) => { if (res.data) setParameters(res.data); });
  }, [stateId]);

  // Auth — always empty, user fills in
  const [authMethod, setAuthMethod] = useState<AuthMethod>("none");
  const [bearerToken, setBearerToken] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [apiKeyParam, setApiKeyParam] = useState("api_key");

  const isProcessing = approving || rejecting;

  async function handleApprove() {
    // Validate body JSON if edited
    let parsedBody: Record<string, unknown> | undefined;
    if (editBody.trim()) {
      try { parsedBody = JSON.parse(editBody) as Record<string, unknown>; }
      catch { setBodyError("Invalid JSON — fix before approving."); return; }
    }
    setApproving(true);
    try {
      const parsedHeaders = Object.fromEntries(
        headerRows.filter((r) => r.key.trim()).map((r) => [r.key.trim(), r.value])
      );
      const resolvedTriggerValue = triggerValueMode === "param" ? triggerValueParam : parseFloat(triggerValue);
      const triggerCondition = triggerEnabled && triggerParameter && (triggerValueMode === "param" ? triggerValueParam : triggerValue)
        ? { parameter: triggerParameter, operator: triggerOperator, value: resolvedTriggerValue }
        : null;
      const hasAuth = (authMethod === "bearer" && bearerToken.trim()) || (authMethod === "api_key" && apiKey.trim());
      const urlChanged = editUrl.trim() && editUrl.trim() !== endpointUrl;
      if (hasAuth || urlChanged || parsedBody !== undefined || headerRows.length > 0 || triggerCondition !== null) {
        await updateAction({
          path: { action_id: action.id },
          body: {
            config: {
              ...(actionConfig as object),
              url: editUrl.trim() || endpointUrl,
              body_template: parsedBody ?? bodyTemplate,
              headers: Object.keys(parsedHeaders).length > 0 ? parsedHeaders : undefined,
              token: authMethod === "bearer" ? bearerToken.trim() : undefined,
              api_key: authMethod === "api_key" ? apiKey.trim() : undefined,
              api_key_param: authMethod === "api_key" ? (apiKeyParam.trim() || "api_key") : undefined,
            } as Parameters<typeof updateAction>[0]["body"]["config"],
            trigger_condition: triggerCondition ?? undefined,
          } as Parameters<typeof updateAction>[0]["body"],
        });
      }
      await approveAction({ path: { action_id: action.id } });
      onApproved();
    } finally {
      setApproving(false);
    }
  }

  async function handleReject() {
    setRejecting(true);
    try {
      await rejectAction({ path: { action_id: action.id } });
      onRejected();
    } finally {
      setRejecting(false);
    }
  }

  const inputStyle: React.CSSProperties = {
    width: "100%", fontSize: 12, padding: "5px 9px", borderRadius: 7,
    background: "rgba(var(--fg-rgb),0.04)",
    border: "1px solid rgba(var(--fg-rgb),0.1)",
    color: "var(--fg)", outline: "none",
  };

  const authPill = (value: AuthMethod, label: string) => (
    <button
      type="button"
      onClick={() => setAuthMethod(value)}
      style={{
        fontSize: 10, padding: "3px 10px", borderRadius: 6, cursor: "pointer",
        background: authMethod === value ? "rgba(var(--fg-rgb),0.1)" : "transparent",
        border: `1px solid ${authMethod === value ? "rgba(var(--fg-rgb),0.2)" : "rgba(var(--fg-rgb),0.08)"}`,
        color: authMethod === value ? "var(--fg)" : "rgba(var(--fg-rgb),0.45)",
        fontWeight: authMethod === value ? 600 : 400,
      }}
    >
      {label}
    </button>
  );

  return (
    <div className="fixed inset-0 flex items-center justify-center px-6" style={{ zIndex: 99999 }} onClick={onClose}>
      <div className="absolute inset-0" style={{ background: "rgba(0,0,0,0.65)", backdropFilter: "blur(5px)" }} />

      <div
        className="relative w-full max-w-md rounded-2xl overflow-y-auto"
        style={{ background: "var(--bg-raised)", border: "1px solid var(--border-default)", maxHeight: "90vh" }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 pt-5 pb-4" style={{ borderBottom: "1px solid rgba(var(--fg-rgb),0.06)" }}>
          <div className="flex items-center gap-2.5">
            <div className="flex items-center justify-center w-7 h-7 rounded-lg shrink-0" style={{ background: "rgba(251,191,36,0.12)", border: "1px solid rgba(251,191,36,0.25)" }}>
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" style={{ color: "rgb(251,191,36)" }}>
                <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
                <line x1="12" y1="9" x2="12" y2="13" /><line x1="12" y1="17" x2="12.01" y2="17" />
              </svg>
            </div>
            <div>
              <h3 className="text-[13px] font-semibold leading-tight" style={{ color: "var(--fg)" }}>Action proposed</h3>
              <p className="text-[11px] mt-0.5 leading-tight" style={{ color: "rgba(var(--fg-rgb),0.4)" }}>Add credentials if needed, then approve.</p>
            </div>
          </div>
          <button type="button" onClick={onClose} className="text-[18px] leading-none ml-3 shrink-0 transition-opacity" style={{ color: "var(--fg)", opacity: 0.3 }}
            onMouseEnter={(e) => (e.currentTarget.style.opacity = "0.8")} onMouseLeave={(e) => (e.currentTarget.style.opacity = "0.3")}>×</button>
        </div>

        <div className="px-5 py-4 space-y-3">
          <p className="text-[14px] font-semibold" style={{ color: "var(--fg)" }}>{action.name}</p>

          {/* Read-only config */}
          <div className="rounded-xl overflow-hidden" style={{ border: "1px solid rgba(var(--fg-rgb),0.08)" }}>
            <Row label="Method">
              <span className="text-[12px] font-mono font-semibold" style={{ color: "rgba(var(--accent-rgb),0.9)" }}>{httpMethod}</span>
            </Row>
            <Row label="Endpoint" border={!!(resolvedBody || action.trigger_note)}>
              <InlineEditText value={editUrl} onChange={setEditUrl} mono placeholder="https://…" />
            </Row>
            {resolvedBody && (
              <Row label="Body" border={!!action.trigger_note}>
                <textarea
                  value={editBody}
                  onChange={(e) => { setEditBody(e.target.value); setBodyError(null); }}
                  rows={6}
                  spellCheck={false}
                  style={{
                    width: "100%", fontSize: 11, fontFamily: "monospace", padding: "6px 8px", borderRadius: 6,
                    background: "rgba(var(--fg-rgb),0.04)", border: "1px solid rgba(var(--fg-rgb),0.08)",
                    color: "rgba(var(--fg-rgb),0.75)", outline: "none", resize: "vertical", lineHeight: 1.5,
                  }}
                />
                {bodyError && <p style={{ fontSize: 10, color: "var(--status-failed)", marginTop: 3 }}>{bodyError}</p>}
              </Row>
            )}
            {action.trigger_note && (
              <Row label="Reason" border={false}>
                <span className="text-[12px]" style={{ color: "rgba(var(--fg-rgb),0.65)" }}>{action.trigger_note}</span>
              </Row>
            )}
          </div>

          {/* Trigger condition */}
          <div className="rounded-xl overflow-hidden" style={{ border: "1px solid rgba(var(--fg-rgb),0.08)" }}>
            <div className="px-4 py-2.5">
              <div className="flex items-center justify-between mb-2">
                <span className="text-[11px] font-semibold uppercase tracking-widest" style={{ color: "rgba(var(--fg-rgb),0.35)" }}>Trigger</span>
                <button type="button" onClick={() => setTriggerEnabled(v => !v)}
                  className="text-[9px] px-2 py-0.5 rounded-md transition-all"
                  style={{
                    background: triggerEnabled ? "rgba(var(--accent-rgb),0.1)" : "rgba(var(--fg-rgb),0.05)",
                    color: triggerEnabled ? "rgba(var(--accent-rgb),0.85)" : "rgba(var(--fg-rgb),0.4)",
                    border: `1px solid ${triggerEnabled ? "rgba(var(--accent-rgb),0.25)" : "rgba(var(--fg-rgb),0.1)"}`,
                  }}>
                  {triggerEnabled ? "Enabled" : "Off"}
                </button>
              </div>
              {triggerEnabled && (
                <div className="space-y-2">
                  <div className="flex items-center gap-2">
                    {parameters.length > 0 ? (
                      <select value={triggerParameter} onChange={(e) => setTriggerParameter(e.target.value)}
                        style={{ ...inputStyle, flex: 1, fontSize: 11, fontFamily: "monospace", appearance: "none" }}>
                        <option value="">Select parameter…</option>
                        {parameters.map((p) => <option key={p.id} value={p.name}>{p.name}</option>)}
                      </select>
                    ) : (
                      <input type="text" value={triggerParameter} onChange={(e) => setTriggerParameter(e.target.value)}
                        placeholder="parameter name" style={{ ...inputStyle, flex: 1, fontSize: 11, fontFamily: "monospace" }} />
                    )}
                    <div className="flex gap-1 flex-shrink-0">
                      {([">", "<", ">=", "<=", "==", "!="] as const).map((op) => (
                        <button key={op} type="button" onClick={() => setTriggerOperator(op)}
                          className="h-8 px-1.5 rounded-lg text-[10px] font-mono transition-all"
                          style={{
                            background: triggerOperator === op ? "rgba(var(--accent-rgb),0.15)" : "rgba(var(--fg-rgb),0.04)",
                            border: `1px solid ${triggerOperator === op ? "rgba(var(--accent-rgb),0.35)" : "rgba(var(--fg-rgb),0.08)"}`,
                            color: triggerOperator === op ? "rgba(var(--accent-rgb),0.9)" : "rgba(var(--fg-rgb),0.45)",
                          }}>{op}</button>
                      ))}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <div className="flex rounded-lg overflow-hidden flex-shrink-0" style={{ border: "1px solid rgba(var(--fg-rgb),0.08)" }}>
                      {(["fixed", "param"] as const).map((mode) => (
                        <button key={mode} type="button" onClick={() => setTriggerValueMode(mode)}
                          className="px-2.5 h-8 text-[9px] uppercase tracking-wide transition-colors"
                          style={{
                            background: triggerValueMode === mode ? "rgba(var(--accent-rgb),0.12)" : "rgba(var(--fg-rgb),0.04)",
                            color: triggerValueMode === mode ? "rgba(var(--accent-rgb),0.85)" : "rgba(var(--fg-rgb),0.4)",
                          }}>
                          {mode === "fixed" ? "Fixed" : "Param"}
                        </button>
                      ))}
                    </div>
                    {triggerValueMode === "fixed"
                      ? <input type="number" value={triggerValue} onChange={(e) => setTriggerValue(e.target.value)}
                          placeholder="threshold" style={{ ...inputStyle, flex: 1, fontSize: 11, fontFamily: "monospace" }} />
                      : parameters.length > 0 ? (
                          <select value={triggerValueParam} onChange={(e) => setTriggerValueParam(e.target.value)}
                            style={{ ...inputStyle, flex: 1, fontSize: 11, fontFamily: "monospace", appearance: "none" }}>
                            <option value="">Compare against…</option>
                            {parameters
                              .filter(p => p.name !== triggerParameter)
                              .map((p) => <option key={p.id} value={p.name}>{p.name}</option>)}
                          </select>
                        ) : (
                          <input type="text" value={triggerValueParam} onChange={(e) => setTriggerValueParam(e.target.value)}
                            placeholder="parameter name" style={{ ...inputStyle, flex: 1, fontSize: 11, fontFamily: "monospace" }} />
                        )
                    }
                  </div>
                  {triggerParameter && (triggerValueMode === "fixed" ? triggerValue : triggerValueParam) && (
                    <p style={{ fontSize: 10, color: "rgba(var(--fg-rgb),0.4)" }}>
                      Fires when <strong style={{ color: "rgba(var(--fg-rgb),0.65)" }}>{triggerParameter}</strong> {triggerOperator} <strong style={{ color: "rgba(var(--fg-rgb),0.65)" }}>{triggerValueMode === "param" ? triggerValueParam : triggerValue}</strong>
                    </p>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Headers */}
          <div className="rounded-xl overflow-hidden" style={{ border: "1px solid rgba(var(--fg-rgb),0.08)" }}>
            <div className="px-4 py-2.5">
              <button
                type="button"
                onClick={() => setHeadersExpanded((v) => !v)}
                className="flex items-center gap-2 w-full text-left"
                style={{ fontSize: 11, fontWeight: 600, textTransform: "uppercase", letterSpacing: "0.1em", color: "rgba(var(--fg-rgb),0.35)" }}
              >
                Headers
                {headerRows.length > 0 && (
                  <span style={{ fontFamily: "monospace", fontSize: 10, padding: "0 5px", borderRadius: 4, background: "rgba(var(--fg-rgb),0.07)", color: "rgba(var(--fg-rgb),0.5)", textTransform: "none", letterSpacing: 0 }}>
                    {headerRows.length}
                  </span>
                )}
                <span style={{ fontSize: 9, marginLeft: 2 }}>{headersExpanded ? "▲" : "▼"}</span>
              </button>

              {headersExpanded && (
                <div className="space-y-1.5 mt-2.5">
                  {headerRows.map((row, i) => (
                    <div key={i} className="flex gap-2 items-center">
                      <input type="text" value={row.key} placeholder="Name"
                        onChange={(e) => setHeaderRows((prev) => prev.map((r, ri) => ri === i ? { ...r, key: e.target.value } : r))}
                        style={{ ...inputStyle, flex: "1 1 0", fontSize: 11 }} />
                      <input type="text" value={row.value} placeholder="Value"
                        onChange={(e) => setHeaderRows((prev) => prev.map((r, ri) => ri === i ? { ...r, value: e.target.value } : r))}
                        style={{ ...inputStyle, flex: "1 1 0", fontSize: 11 }} />
                      <button type="button" onClick={() => setHeaderRows((prev) => prev.filter((_, ri) => ri !== i))}
                        style={{ fontSize: 16, lineHeight: 1, color: "rgba(var(--fg-rgb),0.3)", flexShrink: 0 }}
                        onMouseEnter={(e) => (e.currentTarget.style.opacity = "1")}
                        onMouseLeave={(e) => (e.currentTarget.style.opacity = "0.5")}>×</button>
                    </div>
                  ))}
                  <button type="button"
                    onClick={() => setHeaderRows((prev) => [...prev, { key: "", value: "" }])}
                    className="h-7 rounded-md px-3 text-[11px] font-medium transition-all"
                    style={{ background: "rgba(var(--fg-rgb),0.04)", border: "1px solid rgba(var(--fg-rgb),0.08)", color: "rgba(var(--fg-rgb),0.45)" }}
                    onMouseEnter={(e) => (e.currentTarget.style.background = "rgba(var(--fg-rgb),0.08)")}
                    onMouseLeave={(e) => (e.currentTarget.style.background = "rgba(var(--fg-rgb),0.04)")}>
                    + Add header
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* Auth — always empty, user fills */}
          <div className="rounded-xl overflow-hidden" style={{ border: "1px solid rgba(var(--fg-rgb),0.08)" }}>
            <div className="px-4 py-2.5" style={{ borderBottom: authMethod !== "none" ? "1px solid rgba(var(--fg-rgb),0.06)" : undefined }}>
              <div className="flex items-center justify-between mb-2">
                <span className="text-[11px] font-semibold uppercase tracking-widest" style={{ color: "rgba(var(--fg-rgb),0.35)" }}>Auth</span>
                <span className="text-[9px]" style={{ color: "rgba(var(--fg-rgb),0.25)" }}>credentials are never stored by the agent</span>
              </div>
              <div className="flex items-center gap-1.5">
                {authPill("none", "None")}
                {authPill("bearer", "Bearer token")}
                {authPill("api_key", "API key")}
              </div>
            </div>
            {authMethod === "bearer" && (
              <div className="px-4 py-2.5">
                <input
                  type="password"
                  placeholder="Bearer token"
                  value={bearerToken}
                  onChange={(e) => setBearerToken(e.target.value)}
                  style={inputStyle}
                  autoComplete="off"
                />
              </div>
            )}
            {authMethod === "api_key" && (
              <div className="px-4 py-2.5 space-y-2">
                <input type="password" placeholder="API key value" value={apiKey} onChange={(e) => setApiKey(e.target.value)} style={inputStyle} autoComplete="off" />
                <input type="text" placeholder="Query param name (default: api_key)" value={apiKeyParam} onChange={(e) => setApiKeyParam(e.target.value)} style={inputStyle} autoComplete="off" />
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2.5 px-5 py-4" style={{ borderTop: "1px solid rgba(var(--fg-rgb),0.06)" }}>
          <button type="button" onClick={handleReject} disabled={isProcessing}
            className="h-9 rounded-lg px-5 text-[12px] font-semibold transition-all disabled:opacity-40"
            style={{ background: "rgba(var(--c-neg-rgb),0.08)", border: "1px solid rgba(var(--c-neg-rgb),0.25)", color: "rgba(var(--c-neg-rgb),0.85)" }}
            onMouseEnter={(e) => { if (!isProcessing) e.currentTarget.style.background = "rgba(var(--c-neg-rgb),0.15)"; }}
            onMouseLeave={(e) => (e.currentTarget.style.background = "rgba(var(--c-neg-rgb),0.08)")}>
            {rejecting ? "Rejecting…" : "Reject"}
          </button>
          <button type="button" onClick={handleApprove} disabled={isProcessing}
            className="h-9 rounded-lg px-5 text-[12px] font-semibold transition-all disabled:opacity-40"
            style={{ background: "rgba(var(--c-pos-rgb),0.12)", border: "1px solid rgba(var(--c-pos-rgb),0.3)", color: "rgba(var(--c-pos-rgb),0.9)" }}
            onMouseEnter={(e) => { if (!isProcessing) e.currentTarget.style.background = "rgba(var(--c-pos-rgb),0.2)"; }}
            onMouseLeave={(e) => (e.currentTarget.style.background = "rgba(var(--c-pos-rgb),0.12)")}>
            {approving ? "Saving & approving…" : "Approve"}
          </button>
        </div>
      </div>
    </div>
  );
}

export function ActionApprovalModal(props: ActionApprovalModalProps) {
  if (typeof document === "undefined") return null;
  return createPortal(<ActionApprovalModalContent {...props} />, document.body);
}
