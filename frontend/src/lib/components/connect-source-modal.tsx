"use client";

import { useState } from "react";
import {
  updateParameter,
  testDataSource,
  loadExternalValues,
  type DataSourceConfig,
  type DataSourceTestResult,
} from "@/lib/api";
import { sameCoordinate } from "@/lib/utils";
import { InfoButton } from "./ui";

type AuthMethod = "none" | "api_key" | "bearer";

const InfoSection = ({ title, note, children }: { title: string; note?: string; children: React.ReactNode }) => (
  <div>
    <p className="text-[9px] font-bold uppercase tracking-widest text-white/30 mb-0.5">
      {title}{note && <span className="normal-case font-normal opacity-60"> {note}</span>}
    </p>
    <p className="text-[11px] leading-relaxed text-white/55">{children}</p>
  </div>
);

const ConnectSourceInfo = (
  <div className="px-3.5 py-3.5 space-y-2.5 max-h-[60vh] overflow-y-auto">
    <InfoSection title="What this does">
      Connects this parameter to live data from an external service (a bank, a market-data API, a spreadsheet…), so the model reads the number automatically instead of you typing it.
    </InfoSection>
    <InfoSection title="Endpoint URL">
      The web address the service gives you to read this value — found in its API docs.
    </InfoSection>
    <InfoSection title="Authentication">
      How you prove who you are: <span className="text-white/80">None</span> (public), <span className="text-white/80">API key</span> (a secret code), or <span className="text-white/80">Bearer token</span> (modern APIs like Notion/Stripe). Stored encrypted.
    </InfoSection>
    <InfoSection title="Headers" note="(optional)">
      Extra request info some APIs need (e.g. a version). Add only if the docs ask.
    </InfoSection>
    <InfoSection title="JSON path">
      Which field of the response holds the number. Leave empty if it&apos;s already a plain number — or just Test and click the numeric field.
    </InfoSection>
    <InfoSection title="Refetch" note="(top-right)">
      <span className="text-white/80">Off</span>: fetched once as the starting value. <span className="text-white/80">On</span>: re-fetched every operation step so the model tracks real data — the refetched value <span className="text-white/80">overrides the value of the previous time step</span>.
    </InfoSection>
    <p className="text-[10px] text-white/35 pt-2 border-t border-white/10">
      See the <a href="/usage" target="_blank" rel="noopener noreferrer" className="text-white/60 underline hover:text-white/90">user&apos;s guide</a> for more.
    </p>
  </div>
);

interface ConnectSourceModalProps {
  entityId: number;
  entityName: string;
  stateId: number;
  currentSource: DataSourceConfig | null;
  onSaved: (source: DataSourceConfig | DataSourceConfig[] | null, fetchedValue?: number) => void;
  onClose: () => void;
  /** Which component of the parameter this source feeds — one index per axis. Omitted binds the
   *  parameter's whole value, which is the scalar case. */
  coordinate?: number[];
  coordinateLabel?: string;
  existingSources?: DataSourceConfig[];
}

// ── JSON tree ─────────────────────────────────────────────────────────────────

function isNumericLeaf(value: unknown): boolean {
  return typeof value === "number" || (typeof value === "string" && !isNaN(Number(value)) && value.trim() !== "");
}

interface JsonTreeNodeProps {
  value: unknown;
  path: string;
  depth: number;
  onSelect: (path: string, value: number) => void;
}

function JsonTreeNode({ value, path, depth, onSelect }: JsonTreeNodeProps) {
  const [expanded, setExpanded] = useState(depth < 2);
  const indent = depth * 12;

  if (isNumericLeaf(value)) {
    const numeric = Number(value);
    return (
      <button
        type="button"
        onClick={() => onSelect(path, numeric)}
        className="flex items-center gap-2 w-full text-left rounded px-2 py-0.5 transition-colors"
        style={{ paddingLeft: indent + 8, color: "rgba(var(--c-pos-rgb),0.9)" }}
        onMouseEnter={(e) => (e.currentTarget.style.background = "rgba(var(--c-pos-rgb),0.08)")}
        onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
      >
        <span className="text-[11px] font-mono opacity-60">{path.split(".").pop()?.replace(/\[.*\]$/, m => m)}:</span>
        <span className="text-[11px] font-mono font-semibold">{String(value)}</span>
        <span className="text-[9px] uppercase tracking-wider opacity-40 ml-auto">use</span>
      </button>
    );
  }

  if (Array.isArray(value)) {
    return (
      <div>
        <button
          type="button"
          onClick={() => setExpanded(e => !e)}
          className="flex items-center gap-1.5 w-full text-left rounded px-2 py-0.5 transition-colors"
          style={{ paddingLeft: indent + 8, color: "rgba(var(--fg-rgb),0.5)" }}
          onMouseEnter={(e) => (e.currentTarget.style.background = "rgba(var(--fg-rgb),0.04)")}
          onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
        >
          <span className="text-[10px]">{expanded ? "▾" : "▸"}</span>
          <span className="text-[11px] font-mono opacity-60">{path.split(".").pop()}</span>
          <span className="text-[10px] opacity-30 ml-1">[{value.length}]</span>
        </button>
        {expanded && value.slice(0, 20).map((item, i) => (
          <JsonTreeNode key={i} value={item} path={`${path}[${i}]`} depth={depth + 1} onSelect={onSelect} />
        ))}
        {expanded && value.length > 20 && (
          <p className="text-[10px] opacity-30 pl-6" style={{ paddingLeft: indent + 20 }}>…{value.length - 20} more</p>
        )}
      </div>
    );
  }

  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>);
    return (
      <div>
        <button
          type="button"
          onClick={() => setExpanded(e => !e)}
          className="flex items-center gap-1.5 w-full text-left rounded px-2 py-0.5 transition-colors"
          style={{ paddingLeft: indent + 8, color: "rgba(var(--fg-rgb),0.5)" }}
          onMouseEnter={(e) => (e.currentTarget.style.background = "rgba(var(--fg-rgb),0.04)")}
          onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
        >
          <span className="text-[10px]">{expanded ? "▾" : "▸"}</span>
          <span className="text-[11px] font-mono opacity-60">{path === "$" ? "root" : path.split(".").pop()}</span>
          <span className="text-[10px] opacity-30 ml-1">{`{${entries.length}}`}</span>
        </button>
        {expanded && entries.map(([key, val]) => (
          <JsonTreeNode key={key} value={val} path={`${path}.${key}`} depth={depth + 1} onSelect={onSelect} />
        ))}
      </div>
    );
  }

  return (
    <div
      className="flex items-center gap-2 px-2 py-0.5"
      style={{ paddingLeft: indent + 8, color: "rgba(var(--fg-rgb),0.3)" }}
    >
      <span className="text-[11px] font-mono">{path.split(".").pop()}:</span>
      <span className="text-[11px] font-mono">{JSON.stringify(value)}</span>
    </div>
  );
}

// ── Modal ──────────────────────────────────────────────────────────────────────

export function ConnectSourceModal({
  entityId, entityName, stateId, currentSource, onSaved, onClose,
  coordinate, coordinateLabel, existingSources,
}: ConnectSourceModalProps) {
  const [step, setStep] = useState<1 | 2>(1);

  // Step 1 fields
  const [url, setUrl] = useState(currentSource?.url ?? "");
  const [authMethod, setAuthMethod] = useState<AuthMethod>(
    currentSource?.token ? "bearer" : currentSource?.api_key ? "api_key" : "none"
  );
  const [bearerToken, setBearerToken] = useState(currentSource?.token ?? "");
  const [apiKey, setApiKey] = useState(currentSource?.api_key ?? "");
  const [apiKeyParam, setApiKeyParam] = useState(currentSource?.api_key_param ?? "");
  const [headerRows, setHeaderRows] = useState<{ key: string; value: string }[]>(
    currentSource?.headers ? Object.entries(currentSource.headers).map(([key, value]) => ({ key, value })) : []
  );

  // Step 1 test state
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<DataSourceTestResult | null>(null);
  const [testError, setTestError] = useState<string | null>(null);

  // Step 2 state
  const [jsonPath, setJsonPath] = useState(currentSource?.json_path ?? "");
  const [previewValue, setPreviewValue] = useState<number | null>(null);
  const [refresh, setRefresh] = useState(currentSource?.refresh ?? false);

  // Save state
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const inputCls = "h-9 w-full rounded-lg px-3 text-[12px] font-mono outline-none transition-colors";
  const inputStyle = { background: "var(--bg-surface)", border: "1px solid var(--border-subtle)", color: "rgba(var(--fg-rgb),0.85)" };
  const inputFocus = (e: React.FocusEvent<HTMLInputElement>) => (e.currentTarget.style.borderColor = "rgba(var(--accent-rgb),0.4)");
  const inputBlur = (e: React.FocusEvent<HTMLInputElement>) => (e.currentTarget.style.borderColor = "var(--border-subtle)");

  async function runTest() {
    if (!url.trim()) { setTestError("URL is required"); return; }
    setTesting(true);
    setTestResult(null);
    setTestError(null);

    const activeHeaders = Object.fromEntries(headerRows.filter(r => r.key.trim()).map(r => [r.key.trim(), r.value]));
    const { data, error } = await testDataSource({
      path: { state_id: stateId },
      body: {
        url: url.trim(),
        ...(authMethod === "bearer" && bearerToken.trim() ? { token: bearerToken.trim() } : {}),
        ...(authMethod === "api_key" && apiKey.trim() ? { api_key: apiKey.trim(), api_key_param: apiKeyParam.trim() || "api_key" } : {}),
        ...(Object.keys(activeHeaders).length > 0 ? { headers: activeHeaders } : {}),
      },
    });

    if (error || !data) { setTestError("Request failed"); setTesting(false); return; }
    setTestResult(data);
    setTesting(false);

    if (data.extraction_error && !data.parsed_json) {
      setTestError(data.extraction_error);
    }
  }

  function selectJsonPath(selectedPath: string, value: number) {
    setJsonPath(selectedPath);
    setPreviewValue(value);
    setStep(2);
  }

  function usePlainValue(value: number) {
    setJsonPath("");
    setPreviewValue(value);
    setStep(2);
  }

  async function save() {
    setSaving(true);
    setSaveError(null);

    const activeHeaders = Object.fromEntries(headerRows.filter(r => r.key.trim()).map(r => [r.key.trim(), r.value]));
    const source: DataSourceConfig = {
      url: url.trim(),
      ...(authMethod === "bearer" && bearerToken.trim() ? { token: bearerToken.trim() } : {}),
      ...(authMethod === "api_key" && apiKey.trim() ? { api_key: apiKey.trim(), api_key_param: apiKeyParam.trim() || "api_key" } : {}),
      ...(jsonPath.trim() ? { json_path: jsonPath.trim() } : {}),
      ...(coordinate !== undefined ? { coordinate } : {}),
      ...(Object.keys(activeHeaders).length > 0 ? { headers: activeHeaders } : {}),
      ...(refresh ? { refresh: true } : {}),
    };

    const dataSourcePayload: DataSourceConfig | DataSourceConfig[] =
      coordinate !== undefined
        ? [...(existingSources ?? []).filter(s => !sameCoordinate(s.coordinate, coordinate)), source]
        : source;

    const saveRes = await updateParameter({ path: { parameter_id: entityId }, body: { data_source: dataSourcePayload } });

    if (saveRes.error) { setSaveError("Failed to save"); setSaving(false); return; }

    const { data: results } = await loadExternalValues({ path: { state_id: stateId } });
    const hit = results?.find(r =>
      r.name === entityName &&
      (coordinate === undefined || sameCoordinate(r.coordinate, coordinate))
    );

    setSaving(false);

    if (hit?.status === "error") { setSaveError(hit.error ?? "Fetch failed"); return; }

    const fetchedValue = hit?.status === "ok" ? (hit.value ?? undefined) : undefined;
    onSaved(dataSourcePayload, fetchedValue);
  }

  async function disconnect() {
    setSaving(true);
    let newDataSource: DataSourceConfig[] | null = null;
    if (coordinate !== undefined && existingSources) {
      const remaining = existingSources.filter(s => !sameCoordinate(s.coordinate, coordinate));
      newDataSource = remaining.length > 0 ? remaining : null;
    }
    const res = await updateParameter({ path: { parameter_id: entityId }, body: { data_source: newDataSource } });
    if (res.error) { setSaveError("Failed to disconnect"); setSaving(false); return; }
    onSaved(newDataSource);
  }

  const statusOk = testResult && testResult.status_code >= 200 && testResult.status_code < 300;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center pt-[72px] px-6 pb-6" onClick={onClose}>
      <div className="absolute inset-0" style={{ background: "rgba(0,0,0,0.6)", backdropFilter: "blur(4px)" }} />
      <div
        className="relative w-full max-w-lg rounded-2xl flex flex-col"
        style={{ background: "var(--bg-raised)", border: "1px solid var(--border-subtle)", maxHeight: "calc(100vh - 120px)" }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between px-6 pt-5 pb-4" style={{ borderBottom: "1px solid rgba(var(--fg-rgb),0.06)" }}>
          <div>
            <div className="flex items-center gap-2">
              <h3 className="text-[14px] font-semibold" style={{ color: "var(--fg)" }}>
                Connect data source
              </h3>
              <InfoButton align="left" panelWidth="w-80">{ConnectSourceInfo}</InfoButton>
              {coordinateLabel && (
                <span className="text-[10px] font-mono px-1.5 py-0.5 rounded" style={{ background: "rgba(var(--fg-rgb),0.06)", color: "rgba(var(--fg-rgb),0.5)" }}>
                  {coordinateLabel}
                </span>
              )}
            </div>
            <p className="text-[11px] mt-0.5" style={{ color: "rgba(var(--fg-rgb),0.4)" }}>
              {step === 1 ? "Configure the endpoint and test the connection." : "Select a field from the response to use as the value."}
            </p>
          </div>
          <div className="flex items-center gap-2 ml-4 shrink-0">
            {/* Live source — re-fetched at the start of every operation step. Persistent across both
                steps and independent of the connection test succeeding. */}
            <button
              type="button"
              onClick={() => setRefresh(r => !r)}
              title="Refetch — re-fetch this source at the start of every operation step. Off = fetch once at the start."
              className="inline-flex items-center gap-2"
              role="switch"
              aria-checked={refresh}
            >
              <span className="text-[10px] font-semibold uppercase tracking-wide transition-colors" style={{ color: refresh ? "rgba(var(--accent-rgb),0.95)" : "rgba(var(--fg-rgb),0.4)" }}>Refetch</span>
              <span className="relative inline-block h-4 w-7 rounded-full transition-colors" style={{ background: refresh ? "rgba(var(--accent-rgb),0.9)" : "rgba(var(--fg-rgb),0.2)" }}>
                <span className="absolute top-0.5 h-3 w-3 rounded-full bg-white transition-all" style={{ left: refresh ? "14px" : "2px" }} />
              </span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="text-[18px] leading-none mt-0.5 transition-opacity"
              style={{ color: "var(--fg)", opacity: 0.35 }}
              onMouseEnter={(e) => (e.currentTarget.style.opacity = "0.8")}
              onMouseLeave={(e) => (e.currentTarget.style.opacity = "0.35")}
            >
              ×
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="overflow-y-auto flex-1 px-6 py-5 space-y-4">
          {step === 1 && (
            <>
              {/* URL */}
              <div className="space-y-1.5">
                <label className="text-[10px] font-semibold uppercase tracking-widest" style={{ color: "rgba(var(--fg-rgb),0.45)" }}>
                  Endpoint URL
                </label>
                <input
                  type="url"
                  value={url}
                  onChange={(e) => { setUrl(e.target.value); setTestResult(null); setTestError(null); }}
                  placeholder="https://api.example.com/value"
                  className={inputCls}
                  style={inputStyle}
                  onFocus={inputFocus}
                  onBlur={inputBlur}
                />
              </div>

              {/* Auth method */}
              <div className="space-y-2">
                <label className="text-[10px] font-semibold uppercase tracking-widest" style={{ color: "rgba(var(--fg-rgb),0.45)" }}>
                  Authentication
                </label>
                <div className="flex gap-2">
                  {(["none", "api_key", "bearer"] as AuthMethod[]).map((method) => {
                    const labels: Record<AuthMethod, string> = { none: "None", api_key: "API Key", bearer: "Bearer Token" };
                    const active = authMethod === method;
                    return (
                      <button
                        key={method}
                        type="button"
                        onClick={() => { setAuthMethod(method); setTestResult(null); }}
                        className="h-7 rounded-md px-3 text-[11px] font-medium transition-all"
                        style={{
                          background: active ? "rgba(var(--accent-rgb),0.15)" : "var(--bg-surface)",
                          border: `1px solid ${active ? "rgba(var(--accent-rgb),0.4)" : "var(--border-subtle)"}`,
                          color: active ? "rgba(var(--accent-rgb),0.95)" : "rgba(var(--fg-rgb),0.5)",
                        }}
                      >
                        {labels[method]}
                      </button>
                    );
                  })}
                </div>

                {authMethod === "bearer" && (
                  <input
                    type="password"
                    value={bearerToken}
                    onChange={(e) => { setBearerToken(e.target.value); setTestResult(null); }}
                    placeholder="Token"
                    className={inputCls}
                    style={inputStyle}
                    onFocus={inputFocus}
                    onBlur={inputBlur}
                  />
                )}

                {authMethod === "api_key" && (
                  <div className="flex gap-2">
                    <input
                      type="password"
                      value={apiKey}
                      onChange={(e) => { setApiKey(e.target.value); setTestResult(null); }}
                      placeholder="Key value"
                      className={inputCls}
                      style={{ ...inputStyle, flex: "1 1 0" }}
                      onFocus={inputFocus}
                      onBlur={inputBlur}
                    />
                    <input
                      type="text"
                      value={apiKeyParam}
                      onChange={(e) => { setApiKeyParam(e.target.value); setTestResult(null); }}
                      placeholder="Param name (api_key)"
                      className={inputCls}
                      style={{ ...inputStyle, flex: "1 1 0" }}
                      onFocus={inputFocus}
                      onBlur={inputBlur}
                    />
                  </div>
                )}
              </div>

              {/* Headers */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <label className="text-[10px] font-semibold uppercase tracking-widest" style={{ color: "rgba(var(--fg-rgb),0.45)" }}>
                    Headers <span className="normal-case font-normal opacity-60">(optional)</span>
                  </label>
                  <button
                    type="button"
                    onClick={() => setHeaderRows(r => [...r, { key: "", value: "" }])}
                    className="text-[10px] transition-opacity"
                    style={{ color: "rgba(var(--accent-rgb),0.7)" }}
                    onMouseEnter={(e) => (e.currentTarget.style.opacity = "1")}
                    onMouseLeave={(e) => (e.currentTarget.style.opacity = "0.7")}
                  >
                    + Add header
                  </button>
                </div>
                {headerRows.map((row, i) => (
                  <div key={i} className="flex gap-2 items-center">
                    <input
                      type="text"
                      value={row.key}
                      onChange={(e) => setHeaderRows(r => r.map((x, j) => j === i ? { ...x, key: e.target.value } : x))}
                      placeholder="Key"
                      className={inputCls}
                      style={{ ...inputStyle, flex: "1 1 0" }}
                      onFocus={inputFocus}
                      onBlur={inputBlur}
                    />
                    <input
                      type="text"
                      value={row.value}
                      onChange={(e) => setHeaderRows(r => r.map((x, j) => j === i ? { ...x, value: e.target.value } : x))}
                      placeholder="Value"
                      className={inputCls}
                      style={{ ...inputStyle, flex: "1 1 0" }}
                      onFocus={inputFocus}
                      onBlur={inputBlur}
                    />
                    <button
                      type="button"
                      onClick={() => setHeaderRows(r => r.filter((_, j) => j !== i))}
                      className="text-[14px] leading-none shrink-0 transition-opacity"
                      style={{ color: "rgba(var(--fg-rgb),0.3)" }}
                      onMouseEnter={(e) => (e.currentTarget.style.opacity = "1")}
                      onMouseLeave={(e) => (e.currentTarget.style.opacity = "0.3")}
                    >
                      ×
                    </button>
                  </div>
                ))}
              </div>

              {/* JSON path — always visible, tree auto-fills it */}
              <div className="space-y-1.5">
                <label className="text-[10px] font-semibold uppercase tracking-widest" style={{ color: "rgba(var(--fg-rgb),0.45)" }}>
                  JSON path <span className="normal-case font-normal opacity-60">(optional — leave empty if response is a plain number)</span>
                </label>
                <input
                  type="text"
                  value={jsonPath}
                  onChange={(e) => setJsonPath(e.target.value)}
                  placeholder="$.data.value"
                  className={inputCls}
                  style={inputStyle}
                  onFocus={inputFocus}
                  onBlur={inputBlur}
                />
              </div>

              {testError && !testResult && (
                <p className="text-[12px]" style={{ color: "var(--error)" }}>{testError}</p>
              )}

              {/* Response panel */}
              {testResult && (
                <div className="rounded-xl overflow-hidden" style={{ border: "1px solid var(--border-subtle)" }}>
                  {/* Status bar */}
                  <div
                    className="flex items-center gap-2 px-3 py-2"
                    style={{ background: statusOk ? "rgba(var(--c-pos-rgb),0.06)" : "rgba(var(--c-neg-rgb),0.06)", borderBottom: "1px solid var(--border-subtle)" }}
                  >
                    <span
                      className="text-[11px] font-mono font-semibold"
                      style={{ color: statusOk ? "rgba(var(--c-pos-rgb),0.9)" : "rgba(var(--c-neg-rgb),0.9)" }}
                    >
                      {testResult.status_code || "ERR"}
                    </span>
                    <span className="text-[11px] opacity-40 font-mono">{testResult.content_type.split(";")[0]}</span>
                    {testResult.extraction_error && (
                      <span className="text-[11px] ml-auto" style={{ color: "rgba(var(--c-neg-rgb),0.7)" }}>
                        {testResult.extraction_error}
                      </span>
                    )}
                  </div>

                  {/* Plain value shortcut */}
                  {testResult.parsed_json === null && testResult.extracted_value !== null && testResult.extracted_value !== undefined && (
                    <div className="px-3 py-3 flex items-center justify-between">
                      <span className="text-[13px] font-mono font-semibold" style={{ color: "rgba(var(--c-pos-rgb),0.9)" }}>
                        {testResult.extracted_value}
                      </span>
                      <button
                        type="button"
                        onClick={() => usePlainValue(testResult.extracted_value!)}
                        className="h-7 rounded-md px-3 text-[11px] font-medium transition-all"
                        style={{ background: "rgba(var(--c-pos-rgb),0.1)", border: "1px solid rgba(var(--c-pos-rgb),0.25)", color: "rgba(var(--c-pos-rgb),0.9)" }}
                      >
                        Use this value →
                      </button>
                    </div>
                  )}

                  {/* JSON tree */}
                  {testResult.parsed_json !== null && testResult.parsed_json !== undefined && (
                    <div className="py-2 max-h-64 overflow-y-auto">
                      <p className="px-3 pb-1.5 text-[10px] uppercase tracking-widest" style={{ color: "rgba(var(--fg-rgb),0.3)" }}>
                        Click a numeric field to use it
                      </p>
                      <JsonTreeNode
                        value={testResult.parsed_json}
                        path="$"
                        depth={0}
                        onSelect={selectJsonPath}
                      />
                    </div>
                  )}

                  {/* Non-numeric / non-JSON fallback: show raw body */}
                  {testResult.parsed_json === null && testResult.extracted_value === null && (
                    <div className="px-3 py-2 max-h-32 overflow-y-auto" style={{ borderTop: testResult.extraction_error ? "1px solid var(--border-subtle)" : undefined }}>
                      <pre className="text-[11px] font-mono whitespace-pre-wrap break-all" style={{ color: "rgba(var(--fg-rgb),0.4)" }}>
                        {testResult.raw_body || "(empty body)"}
                      </pre>
                    </div>
                  )}
                </div>
              )}

              {/* Continue — fallback for when tree didn't auto-advance */}
              {statusOk && (
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={() => { setPreviewValue(null); setStep(2); }}
                    className="h-9 shrink-0 rounded-lg px-3 text-[11px] font-medium transition-all"
                    style={{ background: "rgba(var(--fg-rgb),0.06)", border: "1px solid var(--border-subtle)", color: "rgba(var(--fg-rgb),0.6)" }}
                    onMouseEnter={(e) => (e.currentTarget.style.background = "rgba(var(--fg-rgb),0.1)")}
                    onMouseLeave={(e) => (e.currentTarget.style.background = "rgba(var(--fg-rgb),0.06)")}
                  >
                    Continue →
                  </button>
                </div>
              )}
            </>
          )}

          {step === 2 && (
            <div className="space-y-4">
              {/* Extracted value preview */}
              <div className="flex items-center gap-3 rounded-xl px-4 py-3" style={{ background: "rgba(var(--c-pos-rgb),0.07)", border: "1px solid rgba(var(--c-pos-rgb),0.15)" }}>
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" style={{ color: "rgba(var(--c-pos-rgb),0.8)", flexShrink: 0 }}>
                  <polyline points="20 6 9 17 4 12" />
                </svg>
                <div>
                  <p className="text-[10px] uppercase tracking-widest opacity-50" style={{ color: "rgba(var(--c-pos-rgb),1)" }}>Extracted value</p>
                  <p className="text-[15px] font-mono font-semibold" style={{ color: "rgba(var(--c-pos-rgb),0.95)" }}>
                    {previewValue ?? "—"}
                  </p>
                </div>
              </div>

              {/* JSON path (editable) */}
              {jsonPath && (
                <div className="space-y-1.5">
                  <label className="text-[10px] font-semibold uppercase tracking-widest" style={{ color: "rgba(var(--fg-rgb),0.45)" }}>
                    JSON path
                  </label>
                  <input
                    type="text"
                    value={jsonPath}
                    onChange={(e) => setJsonPath(e.target.value)}
                    className={inputCls}
                    style={inputStyle}
                    onFocus={inputFocus}
                    onBlur={inputBlur}
                  />
                  <p className="text-[10px]" style={{ color: "rgba(var(--fg-rgb),0.3)" }}>
                    Edit the path directly if needed.
                  </p>
                </div>
              )}

              {saveError && <p className="text-[12px]" style={{ color: "var(--error)" }}>{saveError}</p>}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between px-6 py-4" style={{ borderTop: "1px solid rgba(var(--fg-rgb),0.06)" }}>
          <div>
            {step === 1 && currentSource && (
              <button
                type="button"
                onClick={disconnect}
                disabled={saving}
                className="text-[11px] transition-colors disabled:opacity-40"
                style={{ color: "rgba(var(--c-neg-rgb),0.65)" }}
                onMouseEnter={(e) => (e.currentTarget.style.color = "rgba(var(--c-neg-rgb),1)")}
                onMouseLeave={(e) => (e.currentTarget.style.color = "rgba(var(--c-neg-rgb),0.65)")}
              >
                Disconnect
              </button>
            )}
            {step === 2 && (
              <button
                type="button"
                onClick={() => { setStep(1); setSaveError(null); }}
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
                onClick={runTest}
                disabled={testing || !url.trim()}
                className="h-8 rounded-lg px-4 text-[12px] font-semibold transition-all disabled:opacity-40"
                style={{ background: "rgba(var(--accent-rgb),0.12)", border: "1px solid rgba(var(--accent-rgb),0.3)", color: "rgba(var(--accent-rgb),0.9)" }}
                onMouseEnter={(e) => { if (!testing) e.currentTarget.style.background = "rgba(var(--accent-rgb),0.22)"; }}
                onMouseLeave={(e) => (e.currentTarget.style.background = "rgba(var(--accent-rgb),0.12)")}
              >
                {testing ? "Testing…" : "Test connection"}
              </button>
            )}

            {step === 2 && (
              <button
                type="button"
                onClick={save}
                disabled={saving}
                className="h-8 rounded-lg px-4 text-[12px] font-semibold transition-all disabled:opacity-40"
                style={{ background: "rgba(var(--accent-rgb),0.15)", border: "1px solid rgba(var(--accent-rgb),0.4)", color: "rgba(var(--accent-rgb),0.95)" }}
                onMouseEnter={(e) => { if (!saving) e.currentTarget.style.background = "rgba(var(--accent-rgb),0.25)"; }}
                onMouseLeave={(e) => (e.currentTarget.style.background = "rgba(var(--accent-rgb),0.15)")}
              >
                {saving ? "Saving…" : "Save & connect"}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
