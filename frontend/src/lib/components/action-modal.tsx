"use client";

import { useState, useEffect, useRef } from "react";
import {
  createAction,
  updateAction,
  testAction,
  getParameters,
  type ActionRead,
  type ActionConfig,
  type ActionTestResult,
  type ParameterRead,
} from "@/lib/api";
import { InfoButton } from "./ui";

type HttpMethod = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
type AuthMethod = "none" | "bearer" | "api_key";
type TriggerOperator = ">" | "<" | ">=" | "<=" | "==" | "!=";

interface TriggerCondition {
  parameter: string;
  operator: TriggerOperator;
  value: number;
}

// ── Read-only JSON response tree (same visual as ConnectSourceModal) ──────────
function JsonNode({ value, path, depth }: { value: unknown; path: string; depth: number }) {
  const [expanded, setExpanded] = useState(depth < 2);
  const indent = depth * 12;

  if (value === null || value === undefined) {
    return <span className="text-[11px] font-mono px-2 py-0.5" style={{ paddingLeft: indent + 8, color: "rgba(var(--fg-rgb),0.35)" }}>{String(value)}</span>;
  }
  if (typeof value !== "object") {
    const isNum = typeof value === "number";
    return (
      <div className="flex items-center gap-2 px-2 py-0.5" style={{ paddingLeft: indent + 8 }}>
        <span className="text-[11px] font-mono opacity-50">{path.split(".").pop()?.replace(/\[.*\]$/, m => m)}:</span>
        <span className="text-[11px] font-mono" style={{ color: isNum ? "rgba(var(--c-pos-rgb),0.85)" : "rgba(var(--fg-rgb),0.65)" }}>{JSON.stringify(value)}</span>
      </div>
    );
  }
  if (Array.isArray(value)) {
    return (
      <div>
        <button type="button" onClick={() => setExpanded(v => !v)}
          className="flex items-center gap-1.5 w-full text-left px-2 py-0.5 transition-colors rounded"
          style={{ paddingLeft: indent + 8, color: "rgba(var(--fg-rgb),0.5)" }}
          onMouseEnter={(e) => { (e.currentTarget as HTMLElement).style.background = "rgba(var(--fg-rgb),0.04)"; }}
          onMouseLeave={(e) => { (e.currentTarget as HTMLElement).style.background = "transparent"; }}>
          <span className="text-[10px]">{expanded ? "▾" : "▸"}</span>
          <span className="text-[11px] font-mono opacity-60">{path.split(".").pop()}</span>
          <span className="text-[10px] opacity-30 ml-1">[{value.length}]</span>
        </button>
        {expanded && value.slice(0, 20).map((item, i) => <JsonNode key={i} value={item} path={`${path}[${i}]`} depth={depth + 1} />)}
        {expanded && value.length > 20 && <p className="text-[10px] opacity-30" style={{ paddingLeft: indent + 20 }}>…{value.length - 20} more</p>}
      </div>
    );
  }
  const entries = Object.entries(value as Record<string, unknown>);
  return (
    <div>
      <button type="button" onClick={() => setExpanded(v => !v)}
        className="flex items-center gap-1.5 w-full text-left px-2 py-0.5 transition-colors rounded"
        style={{ paddingLeft: indent + 8, color: "rgba(var(--fg-rgb),0.5)" }}
        onMouseEnter={(e) => { (e.currentTarget as HTMLElement).style.background = "rgba(var(--fg-rgb),0.04)"; }}
        onMouseLeave={(e) => { (e.currentTarget as HTMLElement).style.background = "transparent"; }}>
        <span className="text-[10px]">{expanded ? "▾" : "▸"}</span>
        <span className="text-[11px] font-mono opacity-60">{path === "$" ? "root" : path.split(".").pop()}</span>
        <span className="text-[10px] opacity-30 ml-1">{`{${entries.length}}`}</span>
      </button>
      {expanded && entries.map(([k, v]) => <JsonNode key={k} value={v} path={`${path}.${k}`} depth={depth + 1} />)}
    </div>
  );
}

function ResponseJsonTree({ raw }: { raw: string }) {
  const parsed = (() => { try { return JSON.parse(raw); } catch { return null; } })();
  if (!parsed) {
    return <pre className="text-[11px] font-mono px-4 whitespace-pre-wrap break-all" style={{ color: "rgba(var(--fg-rgb),0.5)" }}>{raw.slice(0, 2000)}</pre>;
  }
  return <JsonNode value={parsed} path="$" depth={0} />;
}

interface HeaderRow {
  key: string;
  value: string;
}

export interface ActionModalProps {
  operationId: number;
  operationName: string;
  stateId?: number;
  existingAction?: ActionRead | null;
  // Pre-filled values from agent proposal (create_action write tool)
  suggestedName?: string;
  suggestedUrl?: string;
  suggestedMethod?: string;
  suggestedBodyTemplate?: Record<string, unknown>;
  suggestedTriggerCondition?: { parameter: string; operator: string; value: number | string };
  suggestedDescription?: string;
  onSaved: (action: ActionRead) => void;
  onClose: () => void;
}

const HTTP_METHODS: HttpMethod[] = ["GET", "POST", "PATCH", "PUT", "DELETE"];
const METHODS_WITH_BODY: HttpMethod[] = ["POST", "PATCH", "PUT"];

function parseExistingHeaders(config: Record<string, unknown>): HeaderRow[] {
  const headers = config.headers as Record<string, string> | null | undefined;
  if (!headers || typeof headers !== "object") return [];
  return Object.entries(headers).map(([key, value]) => ({ key, value: String(value) }));
}

function parseExistingBodyTemplate(config: Record<string, unknown>): string {
  const bodyTemplate = config.body_template;
  if (!bodyTemplate) return "";
  try {
    return JSON.stringify(bodyTemplate, null, 2);
  } catch {
    return "";
  }
}

export function ActionModal({
  operationId,
  operationName,
  stateId,
  existingAction,
  suggestedName,
  suggestedUrl,
  suggestedMethod,
  suggestedBodyTemplate,
  suggestedTriggerCondition,
  suggestedDescription,
  onSaved,
  onClose,
}: ActionModalProps) {
  const isEditMode = existingAction != null;
  const existingConfig = existingAction?.config as Record<string, unknown> | undefined;

  const [step, setStep] = useState<1 | 2>(1);

  // Step 1 — configure fields (fall back to agent-suggested values when not editing)
  const [actionName, setActionName] = useState(existingAction?.name ?? suggestedName ?? "");
  const [description, setDescription] = useState(existingAction?.description ?? suggestedDescription ?? "");
  const [httpMethod, setHttpMethod] = useState<HttpMethod>(
    (existingConfig?.method as HttpMethod) ?? (suggestedMethod as HttpMethod) ?? "POST"
  );
  const [url, setUrl] = useState((existingConfig?.url as string) ?? suggestedUrl ?? "");
  // Action kind: "standard" = outbound HTTP call; "prometheus" = a plain-text prompt run by the agent.
  const [actionKind, setActionKind] = useState<"standard" | "prometheus">(
    existingConfig?.kind === "standard" ? "standard" : "prometheus"
  );
  const [prompt, setPrompt] = useState((existingConfig?.prompt as string) ?? "");
  const [authMethod, setAuthMethod] = useState<AuthMethod>(
    existingConfig?.token ? "bearer" : existingConfig?.api_key ? "api_key" : "none"
  );
  const [bearerToken, setBearerToken] = useState((existingConfig?.token as string) ?? "");
  const [apiKey, setApiKey] = useState((existingConfig?.api_key as string) ?? "");
  const [apiKeyParam, setApiKeyParam] = useState((existingConfig?.api_key_param as string) ?? "");
  const [headerRows, setHeaderRows] = useState<HeaderRow[]>(() =>
    parseExistingHeaders(existingConfig ?? {})
  );
  const [headersExpanded, setHeadersExpanded] = useState(headerRows.length > 0);
  const [bodyTemplateText, setBodyTemplateText] = useState(() =>
    parseExistingBodyTemplate(existingConfig ?? {}) ||
    (suggestedBodyTemplate ? JSON.stringify(suggestedBodyTemplate, null, 2) : "")
  );
  const [bodyTemplateError, setBodyTemplateError] = useState<string | null>(null);
  const bodyTextareaRef = useRef<HTMLTextAreaElement>(null);

  function insertParameterPlaceholder(paramName: string) {
    const textarea = bodyTextareaRef.current;
    const placeholder = `"{{${paramName}}}"`;
    if (!textarea) {
      setBodyTemplateText((prev) => prev + placeholder);
      return;
    }
    const start = textarea.selectionStart ?? bodyTemplateText.length;
    const end = textarea.selectionEnd ?? bodyTemplateText.length;
    const updated = bodyTemplateText.slice(0, start) + placeholder + bodyTemplateText.slice(end);
    setBodyTemplateText(updated);
    setBodyTemplateError(null);
    requestAnimationFrame(() => {
      textarea.focus();
      const pos = start + placeholder.length;
      textarea.setSelectionRange(pos, pos);
    });
  }

  // Test state
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<ActionTestResult | null>(null);
  const [testError, setTestError] = useState<string | null>(null);

  // Save state
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  // Trigger condition — prefer existingAction, fall back to agent suggestion
  const existingTrigger = (existingAction?.trigger_condition ?? suggestedTriggerCondition) as TriggerCondition | null | undefined;
  const [triggerEnabled, setTriggerEnabled] = useState(!!existingTrigger);
  const [triggerParameter, setTriggerParameter] = useState(existingTrigger?.parameter ?? "");
  const [triggerOperator, setTriggerOperator] = useState<TriggerOperator>(existingTrigger?.operator ?? ">");
  const existingValue = existingTrigger?.value;
  const [triggerValueMode, setTriggerValueMode] = useState<"fixed" | "param">(
    typeof existingValue === "string" ? "param" : "fixed"
  );
  const [triggerValue, setTriggerValue] = useState(
    typeof existingValue === "string" ? "" : (existingValue?.toString() ?? "")
  );
  const [triggerValueParam, setTriggerValueParam] = useState(
    typeof existingValue === "string" ? existingValue : ""
  );
  const [modelParameters, setModelParameters] = useState<ParameterRead[]>([]);

  useEffect(() => {
    if (!stateId) return;
    getParameters({ query: { state_id: stateId } }).then((res) => {
      if (res.data) setModelParameters(res.data);
    });
  }, [stateId]);

  const inputCls = "h-9 w-full rounded-lg px-3 text-[12px] font-mono outline-none transition-colors";
  const inputStyle = {
    background: "var(--bg-surface)",
    border: "1px solid var(--border-subtle)",
    color: "rgba(var(--fg-rgb),0.85)",
  };
  const onInputFocus = (e: React.FocusEvent<HTMLInputElement | HTMLTextAreaElement>) =>
    (e.currentTarget.style.borderColor = "rgba(var(--accent-rgb),0.4)");
  const onInputBlur = (e: React.FocusEvent<HTMLInputElement | HTMLTextAreaElement>) =>
    (e.currentTarget.style.borderColor = "var(--border-subtle)");

  function buildActionConfig(): ActionConfig {
    if (actionKind === "prometheus") {
      // url is required by the type but unused for this kind — the backend ignores it.
      return { kind: "prometheus", prompt: prompt.trim(), url: "" };
    }

    const parsedHeaders = headerRows
      .filter((row) => row.key.trim())
      .reduce<Record<string, string>>((accumulator, row) => {
        accumulator[row.key.trim()] = row.value;
        return accumulator;
      }, {});

    let parsedBodyTemplate: Record<string, unknown> | null = null;
    if (METHODS_WITH_BODY.includes(httpMethod) && bodyTemplateText.trim()) {
      try {
        parsedBodyTemplate = JSON.parse(bodyTemplateText);
      } catch {
        // validation happens before save
      }
    }

    return {
      method: httpMethod,
      url: url.trim(),
      ...(authMethod === "bearer" && bearerToken.trim() ? { token: bearerToken.trim() } : {}),
      ...(authMethod === "api_key" && apiKey.trim()
        ? { api_key: apiKey.trim(), api_key_param: apiKeyParam.trim() || "api_key" }
        : {}),
      ...(Object.keys(parsedHeaders).length > 0 ? { headers: parsedHeaders } : {}),
      ...(parsedBodyTemplate ? { body_template: parsedBodyTemplate } : {}),
    };
  }

  function validateBodyTemplate(): boolean {
    if (!METHODS_WITH_BODY.includes(httpMethod) || !bodyTemplateText.trim()) {
      setBodyTemplateError(null);
      return true;
    }
    try {
      JSON.parse(bodyTemplateText);
      setBodyTemplateError(null);
      return true;
    } catch {
      setBodyTemplateError("Invalid JSON");
      return false;
    }
  }

  async function runTest() {
    if (!url.trim()) {
      setTestError("URL is required");
      return;
    }
    if (!validateBodyTemplate()) return;

    setTesting(true);
    setTestResult(null);
    setTestError(null);

    const { data, error } = await testAction({
      body: { config: buildActionConfig(), operation_id: operationId ?? undefined } as Parameters<typeof testAction>[0]["body"],
    });

    setTesting(false);

    if (error || !data) {
      setTestError("Request failed — could not reach the endpoint");
      return;
    }

    setTestResult(data);

    if (data.error) {
      setTestError(data.error);
    }

    setStep(2);
  }

  async function handleSave() {
    if (!actionName.trim()) return;
    if (actionKind === "prometheus") {
      if (!prompt.trim()) { setSaveError("A prompt is required"); return; }
    } else {
      if (!url.trim()) { setSaveError("URL is required"); return; }
      if (!validateBodyTemplate()) return;
    }

    setSaving(true);
    setSaveError(null);

    const config = buildActionConfig();
    const resolvedValue = triggerValueMode === "param" ? triggerValueParam : parseFloat(triggerValue);
    const trigger_condition = triggerEnabled && triggerParameter && (triggerValueMode === "param" ? triggerValueParam : triggerValue)
      ? { parameter: triggerParameter, operator: triggerOperator, value: resolvedValue }
      : null;

    if (isEditMode && existingAction) {
      const { data, error } = await updateAction({
        path: { action_id: existingAction.id },
        body: { name: actionName.trim(), description: description.trim() || null, config, trigger_condition } as Parameters<typeof updateAction>[0]["body"],
      });
      setSaving(false);
      if (error || !data) { setSaveError("Failed to update action"); return; }
      onSaved(data);
    } else {
      const { data, error } = await createAction({
        path: { operation_id: operationId },
        body: { name: actionName.trim(), description: description.trim() || null, config, trigger_condition } as Parameters<typeof createAction>[0]["body"],
      });
      setSaving(false);
      if (error || !data) { setSaveError("Failed to create action"); return; }
      onSaved(data);
    }
  }

  function addHeaderRow() {
    setHeaderRows((previous) => [...previous, { key: "", value: "" }]);
  }

  function updateHeaderKey(rowIndex: number, newKey: string) {
    setHeaderRows((previous) =>
      previous.map((row, index) => (index === rowIndex ? { ...row, key: newKey } : row))
    );
  }

  function updateHeaderValue(rowIndex: number, newValue: string) {
    setHeaderRows((previous) =>
      previous.map((row, index) => (index === rowIndex ? { ...row, value: newValue } : row))
    );
  }

  function removeHeaderRow(rowIndex: number) {
    setHeaderRows((previous) => previous.filter((_, index) => index !== rowIndex));
  }

  const testStatusIsOk = testResult && testResult.status_code >= 200 && testResult.status_code < 300;
  const showBodyTemplate = METHODS_WITH_BODY.includes(httpMethod);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center pt-[72px] px-6 pb-6"
      onClick={onClose}
    >
      <div
        className="absolute inset-0"
        style={{ background: "rgba(0,0,0,0.6)", backdropFilter: "blur(4px)" }}
      />
      <div
        className="relative w-full max-w-lg rounded-2xl flex flex-col"
        style={{
          background: "var(--bg-raised)",
          border: "1px solid var(--border-subtle)",
          maxHeight: "calc(100vh - 120px)",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          className="flex items-start justify-between px-6 pt-5 pb-4"
          style={{ borderBottom: "1px solid rgba(var(--fg-rgb),0.06)" }}
        >
          <div>
            <div className="flex items-center gap-2">
              <h3 className="text-[14px] font-semibold" style={{ color: "var(--fg)" }}>
                {isEditMode ? "Edit action" : "New action"}
              </h3>
              <span
                className="text-[10px] font-mono px-1.5 py-0.5 rounded"
                style={{ background: "rgba(var(--fg-rgb),0.06)", color: "rgba(var(--fg-rgb),0.5)" }}
              >
                {operationName}
              </span>
              <InfoButton align="center">
                <div className="px-3.5 py-3 flex flex-col gap-2">
                  <p className="text-[11px] font-semibold" style={{ color: "rgba(var(--fg-rgb),0.85)" }}>How actions work</p>
                  <p className="text-[10.5px] leading-relaxed" style={{ color: "rgba(var(--fg-rgb),0.55)" }}>An action is an outbound HTTP call attached to this operation. Configure the endpoint, auth, and body template — then set an optional trigger condition.</p>
                  <p className="text-[10.5px] leading-relaxed" style={{ color: "rgba(var(--fg-rgb),0.55)" }}>When the condition is met after a simulation step, the action is proposed for your approval. You approve it in the sidebar and Scillion executes the HTTP call with live parameter values substituted.</p>
                  <p className="text-[10.5px] leading-relaxed" style={{ color: "rgba(var(--fg-rgb),0.55)" }}>Use <code style={{ fontFamily: "monospace", fontSize: 10 }}>{"{{param_name}}"}</code> in the body to inject the live value of any model parameter at execution time. The Test button uses the latest simulation values so you can verify the real call before saving.</p>
                  <p className="text-[10px]" style={{ color: "rgba(var(--fg-rgb),0.3)" }}>Actions without a trigger condition can be proposed manually via the AI agent.</p>
                </div>
              </InfoButton>
            </div>
            <p className="text-[11px] mt-0.5" style={{ color: "rgba(var(--fg-rgb),0.4)" }}>
              {step === 2
                ? "Review the test result before saving."
                : actionKind === "prometheus"
                  ? "Tell Prometheus what to do."
                  : "Configure the outbound HTTP call for this operation."}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-[18px] leading-none ml-4 mt-0.5 shrink-0 transition-opacity"
            style={{ color: "var(--fg)", opacity: 0.35 }}
            onMouseEnter={(e) => (e.currentTarget.style.opacity = "0.8")}
            onMouseLeave={(e) => (e.currentTarget.style.opacity = "0.35")}
          >
            ×
          </button>
        </div>

        {/* Body */}
        <div className="overflow-y-auto flex-1 px-6 py-5 space-y-4">
          {step === 1 && (
            <>
              {/* Action kind tabs */}
              <div className="flex gap-1 p-0.5 rounded-lg" style={{ background: "rgba(var(--fg-rgb),0.04)", border: "1px solid rgba(var(--fg-rgb),0.06)" }}>
                {([["prometheus", "Prometheus"], ["standard", "HTTP call"]] as const).map(([k, label]) => {
                  const active = actionKind === k;
                  return (
                    <button
                      key={k}
                      type="button"
                      onClick={() => { setActionKind(k); setSaveError(null); setStep(1); }}
                      className="flex-1 h-7 rounded-md text-[11px] font-semibold transition-all"
                      style={{
                        background: active ? "rgba(var(--accent-rgb),0.14)" : "transparent",
                        color: active ? "rgba(var(--accent-rgb),0.95)" : "rgba(var(--fg-rgb),0.5)",
                        border: `1px solid ${active ? "rgba(var(--accent-rgb),0.3)" : "transparent"}`,
                      }}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>

              {/* Name */}
              <div className="space-y-1.5">
                <label
                  className="text-[10px] font-semibold uppercase tracking-widest"
                  style={{ color: "rgba(var(--fg-rgb),0.45)" }}
                >
                  Name <span className="normal-case font-normal opacity-70">*</span>
                </label>
                <input
                  type="text"
                  value={actionName}
                  onChange={(e) => setActionName(e.target.value)}
                  placeholder="e.g. Send order confirmation"
                  className={inputCls}
                  style={inputStyle}
                  onFocus={onInputFocus}
                  onBlur={onInputBlur}
                />
              </div>

              {/* Description */}
              <div className="space-y-1.5">
                <label
                  className="text-[10px] font-semibold uppercase tracking-widest"
                  style={{ color: "rgba(var(--fg-rgb),0.45)" }}
                >
                  Description{" "}
                  <span className="normal-case font-normal opacity-60">(optional)</span>
                </label>
                <textarea
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="What does this action do?"
                  rows={2}
                  className="w-full rounded-lg px-3 py-2 text-[12px] font-mono outline-none transition-colors resize-none"
                  style={inputStyle}
                  onFocus={onInputFocus}
                  onBlur={onInputBlur}
                />
              </div>

              {/* Trigger condition */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <label className="text-[10px] font-semibold uppercase tracking-widest" style={{ color: "rgba(var(--fg-rgb),0.45)" }}>
                    Trigger condition
                  </label>
                  <button
                    type="button"
                    onClick={() => setTriggerEnabled(v => !v)}
                    className="text-[9px] px-2 py-0.5 rounded-md transition-all"
                    style={{
                      background: triggerEnabled ? "rgba(var(--accent-rgb),0.1)" : "rgba(var(--fg-rgb),0.05)",
                      color: triggerEnabled ? "rgba(var(--accent-rgb),0.85)" : "rgba(var(--fg-rgb),0.4)",
                      border: `1px solid ${triggerEnabled ? "rgba(var(--accent-rgb),0.25)" : "rgba(var(--fg-rgb),0.1)"}`,
                    }}
                  >
                    {triggerEnabled ? "Enabled" : "Off"}
                  </button>
                </div>
                {triggerEnabled && (
                  <div className="space-y-2">
                    {/* Row 1: parameter + operator */}
                    <div className="flex items-center gap-2">
                      <select
                        value={triggerParameter}
                        onChange={(e) => setTriggerParameter(e.target.value)}
                        className="flex-1 h-9 rounded-lg px-2 text-[12px] outline-none appearance-none"
                        style={{ background: "var(--bg-surface)", border: "1px solid var(--border-subtle)", color: "rgba(var(--fg-rgb),0.85)" }}
                      >
                        <option value="">Select parameter…</option>
                        {modelParameters.map((p) => <option key={p.id} value={p.name}>{p.name}</option>)}
                      </select>
                      <div className="flex gap-1 flex-shrink-0">
                        {([">", "<", ">=", "<=", "==", "!="] as TriggerOperator[]).map((op) => (
                          <button key={op} type="button" onClick={() => setTriggerOperator(op)}
                            className="h-9 px-2 rounded-lg text-[11px] font-mono transition-all"
                            style={{
                              background: triggerOperator === op ? "rgba(var(--accent-rgb),0.15)" : "var(--bg-surface)",
                              border: `1px solid ${triggerOperator === op ? "rgba(var(--accent-rgb),0.35)" : "var(--border-subtle)"}`,
                              color: triggerOperator === op ? "rgba(var(--accent-rgb),0.9)" : "rgba(var(--fg-rgb),0.55)",
                            }}
                          >{op}</button>
                        ))}
                      </div>
                    </div>
                    {/* Row 2: threshold value — fixed number or another parameter */}
                    <div className="flex items-center gap-2">
                      <div className="flex rounded-lg overflow-hidden flex-shrink-0" style={{ border: "1px solid var(--border-subtle)" }}>
                        {(["fixed", "param"] as const).map((mode) => (
                          <button key={mode} type="button" onClick={() => setTriggerValueMode(mode)}
                            className="px-2.5 h-9 text-[10px] uppercase tracking-wide transition-colors"
                            style={{
                              background: triggerValueMode === mode ? "rgba(var(--accent-rgb),0.12)" : "var(--bg-surface)",
                              color: triggerValueMode === mode ? "rgba(var(--accent-rgb),0.85)" : "rgba(var(--fg-rgb),0.4)",
                            }}>
                            {mode === "fixed" ? "Fixed" : "Parameter"}
                          </button>
                        ))}
                      </div>
                      {triggerValueMode === "fixed" ? (
                        <input type="number" value={triggerValue} onChange={(e) => setTriggerValue(e.target.value)}
                          placeholder="threshold value" className="flex-1 h-9 rounded-lg px-3 text-[12px] font-mono outline-none"
                          style={{ background: "var(--bg-surface)", border: "1px solid var(--border-subtle)", color: "rgba(var(--fg-rgb),0.85)" }}
                          onFocus={onInputFocus} onBlur={onInputBlur} />
                      ) : (
                        <select value={triggerValueParam} onChange={(e) => setTriggerValueParam(e.target.value)}
                          className="flex-1 h-9 rounded-lg px-2 text-[12px] outline-none appearance-none"
                          style={{ background: "var(--bg-surface)", border: "1px solid var(--border-subtle)", color: "rgba(var(--fg-rgb),0.85)" }}>
                          <option value="">Compare against…</option>
                          {modelParameters
                            .filter(p => p.name !== triggerParameter)
                            .map((p) => <option key={p.id} value={p.name}>{p.name}</option>)}
                        </select>
                      )}
                    </div>
                  </div>
                )}
                {triggerEnabled && triggerParameter && (triggerValueMode === "fixed" ? triggerValue : triggerValueParam) && (
                  <p className="text-[10px]" style={{ color: "rgba(var(--fg-rgb),0.4)" }}>
                    Propose automatically when <strong style={{ color: "rgba(var(--fg-rgb),0.65)" }}>{triggerParameter}</strong> {triggerOperator} <strong style={{ color: "rgba(var(--fg-rgb),0.65)" }}>{triggerValueMode === "param" ? triggerValueParam : triggerValue}</strong> after any simulation step.
                  </p>
                )}
              </div>

              {/* Prometheus prompt */}
              {actionKind === "prometheus" && (
                <div className="space-y-1.5">
                  <label className="text-[10px] font-semibold uppercase tracking-widest" style={{ color: "rgba(var(--fg-rgb),0.45)" }}>
                    Prompt <span className="normal-case font-normal opacity-70">*</span>
                  </label>
                  <textarea
                    value={prompt}
                    onChange={(e) => setPrompt(e.target.value)}
                    placeholder="What should Prometheus do? e.g. Analyse why cash dropped and summarise the top drivers."
                    rows={5}
                    className="w-full rounded-lg px-3 py-2 text-[12px] font-mono outline-none transition-colors resize-none"
                    style={inputStyle}
                    onFocus={onInputFocus}
                    onBlur={onInputBlur}
                  />
                </div>
              )}

              {actionKind === "standard" && (<>
              {/* Method + URL */}
              <div className="space-y-2">
                <label
                  className="text-[10px] font-semibold uppercase tracking-widest"
                  style={{ color: "rgba(var(--fg-rgb),0.45)" }}
                >
                  Method &amp; Endpoint
                </label>
                <div className="flex gap-2">
                  {HTTP_METHODS.map((method) => {
                    const isActive = httpMethod === method;
                    return (
                      <button
                        key={method}
                        type="button"
                        onClick={() => {
                          setHttpMethod(method);
                          setTestResult(null);
                          setTestError(null);
                        }}
                        className="h-7 rounded-md px-3 text-[11px] font-medium transition-all"
                        style={{
                          background: isActive
                            ? "rgba(var(--accent-rgb),0.15)"
                            : "var(--bg-surface)",
                          border: `1px solid ${
                            isActive ? "rgba(var(--accent-rgb),0.4)" : "var(--border-subtle)"
                          }`,
                          color: isActive
                            ? "rgba(var(--accent-rgb),0.95)"
                            : "rgba(var(--fg-rgb),0.5)",
                        }}
                      >
                        {method}
                      </button>
                    );
                  })}
                </div>
                <input
                  type="url"
                  value={url}
                  onChange={(e) => {
                    setUrl(e.target.value);
                    setTestResult(null);
                    setTestError(null);
                  }}
                  placeholder="https://api.example.com/endpoint"
                  className={inputCls}
                  style={inputStyle}
                  onFocus={onInputFocus}
                  onBlur={onInputBlur}
                />
              </div>

              {/* Authentication */}
              <div className="space-y-2">
                <label
                  className="text-[10px] font-semibold uppercase tracking-widest"
                  style={{ color: "rgba(var(--fg-rgb),0.45)" }}
                >
                  Authentication
                </label>
                <div className="flex gap-2">
                  {(["none", "bearer", "api_key"] as AuthMethod[]).map((method) => {
                    const labels: Record<AuthMethod, string> = {
                      none: "None",
                      bearer: "Bearer Token",
                      api_key: "API Key",
                    };
                    const isActive = authMethod === method;
                    return (
                      <button
                        key={method}
                        type="button"
                        onClick={() => {
                          setAuthMethod(method);
                          setTestResult(null);
                        }}
                        className="h-7 rounded-md px-3 text-[11px] font-medium transition-all"
                        style={{
                          background: isActive
                            ? "rgba(var(--accent-rgb),0.15)"
                            : "var(--bg-surface)",
                          border: `1px solid ${
                            isActive ? "rgba(var(--accent-rgb),0.4)" : "var(--border-subtle)"
                          }`,
                          color: isActive
                            ? "rgba(var(--accent-rgb),0.95)"
                            : "rgba(var(--fg-rgb),0.5)",
                        }}
                      >
                        {labels[method]}
                      </button>
                    );
                  })}
                </div>

                {authMethod === "bearer" && (
                  <div className="space-y-1">
                    <input
                      type="password"
                      value={bearerToken}
                      onChange={(e) => {
                        setBearerToken(e.target.value);
                        setTestResult(null);
                      }}
                      placeholder={isEditMode && !bearerToken ? "Re-enter token (stored securely)" : "Bearer token"}
                      className={inputCls}
                      style={{
                        ...inputStyle,
                        borderColor: isEditMode && !bearerToken ? "rgba(251,146,60,0.4)" : undefined,
                      }}
                      onFocus={onInputFocus}
                      onBlur={onInputBlur}
                    />
                    {isEditMode && !bearerToken && (
                      <p className="text-[10px]" style={{ color: "rgba(251,146,60,0.75)" }}>
                        Token was saved but is not shown for security — re-enter it to test or save.
                      </p>
                    )}
                  </div>
                )}

                {authMethod === "api_key" && (
                  <div className="flex gap-2">
                    <input
                      type="password"
                      value={apiKey}
                      onChange={(e) => {
                        setApiKey(e.target.value);
                        setTestResult(null);
                      }}
                      placeholder="Key value"
                      className={inputCls}
                      style={{ ...inputStyle, flex: "1 1 0" }}
                      onFocus={onInputFocus}
                      onBlur={onInputBlur}
                    />
                    <input
                      type="text"
                      value={apiKeyParam}
                      onChange={(e) => {
                        setApiKeyParam(e.target.value);
                        setTestResult(null);
                      }}
                      placeholder="Param name (api_key)"
                      className={inputCls}
                      style={{ ...inputStyle, flex: "1 1 0" }}
                      onFocus={onInputFocus}
                      onBlur={onInputBlur}
                    />
                  </div>
                )}
              </div>

              {/* Headers */}
              <div className="space-y-2">
                <button
                  type="button"
                  onClick={() => setHeadersExpanded((previous) => !previous)}
                  className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-widest transition-opacity"
                  style={{ color: "rgba(var(--fg-rgb),0.45)" }}
                  onMouseEnter={(e) => (e.currentTarget.style.opacity = "1")}
                  onMouseLeave={(e) => (e.currentTarget.style.opacity = "0.7")}
                >
                  Headers
                  {headerRows.length > 0 && (
                    <span
                      className="normal-case font-mono text-[10px] px-1.5 rounded"
                      style={{
                        background: "rgba(var(--fg-rgb),0.07)",
                        color: "rgba(var(--fg-rgb),0.5)",
                      }}
                    >
                      {headerRows.length}
                    </span>
                  )}
                  <span className="text-[10px] ml-0.5">{headersExpanded ? "▲" : "▼"}</span>
                </button>

                {headersExpanded && (
                  <div className="space-y-1.5">
                    {headerRows.map((row, rowIndex) => (
                      <div key={rowIndex} className="flex gap-2 items-center">
                        <input
                          type="text"
                          value={row.key}
                          onChange={(e) => updateHeaderKey(rowIndex, e.target.value)}
                          placeholder="Header name"
                          className={inputCls}
                          style={{ ...inputStyle, flex: "1 1 0" }}
                          onFocus={onInputFocus}
                          onBlur={onInputBlur}
                        />
                        <input
                          type="text"
                          value={row.value}
                          onChange={(e) => updateHeaderValue(rowIndex, e.target.value)}
                          placeholder="Value"
                          className={inputCls}
                          style={{ ...inputStyle, flex: "1 1 0" }}
                          onFocus={onInputFocus}
                          onBlur={onInputBlur}
                        />
                        <button
                          type="button"
                          onClick={() => removeHeaderRow(rowIndex)}
                          className="text-[14px] leading-none shrink-0 transition-opacity"
                          style={{ color: "rgba(var(--fg-rgb),0.3)" }}
                          onMouseEnter={(e) => (e.currentTarget.style.opacity = "1")}
                          onMouseLeave={(e) => (e.currentTarget.style.opacity = "0.5")}
                        >
                          ×
                        </button>
                      </div>
                    ))}
                    <button
                      type="button"
                      onClick={addHeaderRow}
                      className="h-7 rounded-md px-3 text-[11px] font-medium transition-all"
                      style={{
                        background: "rgba(var(--fg-rgb),0.04)",
                        border: "1px solid var(--border-subtle)",
                        color: "rgba(var(--fg-rgb),0.45)",
                      }}
                      onMouseEnter={(e) =>
                        (e.currentTarget.style.background = "rgba(var(--fg-rgb),0.08)")
                      }
                      onMouseLeave={(e) =>
                        (e.currentTarget.style.background = "rgba(var(--fg-rgb),0.04)")
                      }
                    >
                      + Add header
                    </button>
                  </div>
                )}
              </div>

              {/* Body template */}
              {showBodyTemplate && (
                <div className="space-y-1.5">
                  <label
                    className="text-[10px] font-semibold uppercase tracking-widest"
                    style={{ color: "rgba(var(--fg-rgb),0.45)" }}
                  >
                    Body template{" "}
                    <span className="normal-case font-normal opacity-60">(optional)</span>
                  </label>
                  <textarea
                    ref={bodyTextareaRef}
                    value={bodyTemplateText}
                    onChange={(e) => {
                      setBodyTemplateText(e.target.value);
                      setBodyTemplateError(null);
                      setTestResult(null);
                    }}
                    placeholder={'{\n  "key": "value"\n}'}
                    rows={5}
                    className="w-full rounded-lg px-3 py-2 text-[12px] font-mono outline-none transition-colors resize-none"
                    style={inputStyle}
                    onFocus={onInputFocus}
                    onBlur={onInputBlur}
                  />
                  {/* Live value chips — click to insert {{param}} at cursor */}
                  {modelParameters.length > 0 && (
                    <div className="space-y-1.5">
                      <p className="text-[9px] uppercase tracking-wider" style={{ color: "rgba(var(--fg-rgb),0.3)" }}>
                        Insert live value →
                      </p>
                      <div className="flex flex-wrap gap-1.5 overflow-y-auto custom-scrollbar" style={{ maxHeight: 96 }}>
                        {modelParameters.map((p) => (
                          <button
                            key={p.id}
                            type="button"
                            onClick={() => insertParameterPlaceholder(p.name)}
                            className="flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-mono transition-all hover:scale-105"
                            style={{
                              background: "rgba(var(--c-amber-rgb),0.08)",
                              border: "1px solid rgba(var(--c-amber-rgb),0.2)",
                              color: "rgba(var(--c-amber-rgb),0.85)",
                            }}
                            title={p.stateful ? `Insert {{${p.name}}} — builds on its own previous value` : `Insert {{${p.name}}}`}
                          >
                            <span style={{ opacity: 0.5 }}>{"{{"}</span>
                            {p.stateful && "↻ "}{p.name}
                            <span style={{ opacity: 0.5 }}>{"}}"}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                  {bodyTemplateError ? (
                    <p className="text-[11px]" style={{ color: "var(--error)" }}>
                      {bodyTemplateError}
                    </p>
                  ) : (
                    <p className="text-[10px]" style={{ color: "rgba(var(--fg-rgb),0.3)" }}>
                      JSON body sent on execution · use <code style={{ fontFamily: "monospace" }}>{"{{param}}"}</code> for live values
                    </p>
                  )}
                </div>
              )}
              </>)}

              {testError && (
                <p className="text-[12px]" style={{ color: "var(--error)" }}>
                  {testError}
                </p>
              )}
            </>
          )}

          {step === 2 && (
            <div className="space-y-4">
              {testResult && (
                <div
                  className="rounded-xl overflow-hidden"
                  style={{ border: "1px solid var(--border-subtle)" }}
                >
                  {/* Status bar */}
                  <div
                    className="flex items-center gap-3 px-4 py-2.5"
                    style={{
                      background: testStatusIsOk
                        ? "rgba(var(--c-pos-rgb),0.06)"
                        : "rgba(var(--c-neg-rgb),0.06)",
                      borderBottom: "1px solid var(--border-subtle)",
                    }}
                  >
                    <span
                      className="text-[13px] font-mono font-semibold"
                      style={{
                        color: testStatusIsOk
                          ? "rgba(var(--c-pos-rgb),0.9)"
                          : "rgba(var(--c-neg-rgb),0.9)",
                      }}
                    >
                      {testResult.status_code}
                    </span>
                    {testResult.content_type && (
                      <span className="text-[11px] font-mono opacity-40">
                        {testResult.content_type.split(";")[0]}
                      </span>
                    )}
                    {testResult.error && (
                      <span
                        className="text-[11px] ml-auto"
                        style={{ color: "rgba(var(--c-neg-rgb),0.7)" }}
                      >
                        {testResult.error}
                      </span>
                    )}
                  </div>

                  {/* Response body — interactive JSON tree */}
                  {testResult.response_body && (
                    <div className="py-2 max-h-64 overflow-y-auto custom-scrollbar">
                      <ResponseJsonTree raw={testResult.response_body} />
                    </div>
                  )}
                </div>
              )}

              {saveError && (
                <p className="text-[12px]" style={{ color: "var(--error)" }}>
                  {saveError}
                </p>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div
          className="flex items-center justify-between px-6 py-4"
          style={{ borderTop: "1px solid rgba(var(--fg-rgb),0.06)" }}
        >
          <div>
            {step === 2 && (
              <button
                type="button"
                onClick={() => {
                  setStep(1);
                  setSaveError(null);
                }}
                className="text-[11px] transition-opacity"
                style={{ color: "rgba(var(--fg-rgb),0.5)" }}
                onMouseEnter={(e) => (e.currentTarget.style.opacity = "1")}
                onMouseLeave={(e) => (e.currentTarget.style.opacity = "0.7")}
              >
                ← Back
              </button>
            )}
          </div>

          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="h-8 rounded-lg px-4 text-[12px] font-medium transition-all"
              style={{ color: "var(--fg)", opacity: 0.5, border: "1px solid var(--border-subtle)" }}
              onMouseEnter={(e) => (e.currentTarget.style.opacity = "1")}
              onMouseLeave={(e) => (e.currentTarget.style.opacity = "0.5")}
            >
              Cancel
            </button>

            {step === 1 && (
              <button
                type="button"
                onClick={actionKind === "prometheus" ? handleSave : runTest}
                disabled={actionKind === "prometheus"
                  ? (saving || !prompt.trim() || !actionName.trim())
                  : (testing || !url.trim() || !actionName.trim())}
                className="h-8 rounded-lg px-4 text-[12px] font-semibold transition-all disabled:opacity-40"
                style={{
                  background: "rgba(var(--accent-rgb),0.12)",
                  border: "1px solid rgba(var(--accent-rgb),0.3)",
                  color: "rgba(var(--accent-rgb),0.9)",
                }}
                onMouseEnter={(e) => {
                  if (!testing && !saving) e.currentTarget.style.background = "rgba(var(--accent-rgb),0.22)";
                }}
                onMouseLeave={(e) =>
                  (e.currentTarget.style.background = "rgba(var(--accent-rgb),0.12)")
                }
              >
                {actionKind === "prometheus"
                  ? (saving ? "Saving…" : "Save action")
                  : (testing ? "Testing…" : "Test connection")}
              </button>
            )}

            {step === 2 && (
              <button
                type="button"
                onClick={handleSave}
                disabled={saving}
                className="h-8 rounded-lg px-4 text-[12px] font-semibold transition-all disabled:opacity-40"
                style={{
                  background: "rgba(var(--accent-rgb),0.15)",
                  border: "1px solid rgba(var(--accent-rgb),0.4)",
                  color: "rgba(var(--accent-rgb),0.95)",
                }}
                onMouseEnter={(e) => {
                  if (!saving) e.currentTarget.style.background = "rgba(var(--accent-rgb),0.25)";
                }}
                onMouseLeave={(e) =>
                  (e.currentTarget.style.background = "rgba(var(--accent-rgb),0.15)")
                }
              >
                {saving ? "Saving…" : "Save action"}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
