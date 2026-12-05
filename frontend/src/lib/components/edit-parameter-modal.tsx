"use client";

import { useEffect, useState } from "react";
import type { ParameterRead, ParameterUnitInfo } from "@/lib/api";
import { createParameter, updateParameter, getParameterUnits } from "@/lib/api";
import type { Operand } from "./ui";
import { Input, GoldBtn, Hint, M, InfoButton } from "./ui";
import { OperandPicker } from "./operand-picker";
import { OperationInput } from "./operation-input";

const OperationInfoContent = (
  <div className="px-3 py-3 space-y-2.5">
    <p className="text-[9px] font-bold uppercase tracking-widest text-white/30">Formula</p>
    <p className="text-[11px] leading-relaxed text-white/55">Reference any parameter by its exact name. The formula gives this parameter&apos;s value at each step. Name the parameter itself in it — <code className="font-mono text-white/70">cash + revenue - burn</code> — and each step builds on the one before; leave it out and the value is computed fresh every step.</p>
    <div>
      <p className="text-[9px] font-bold uppercase tracking-widest text-white/25 mb-1.5">Supported operators</p>
      <div className="flex gap-1 flex-wrap">
        {["+", "−", "×", "÷", "( )"].map(op => (
          <code key={op} className="px-1.5 py-0.5 rounded text-[10px] font-mono text-white/50" style={{ background: "rgba(var(--fg-rgb),0.06)", border: "1px solid rgba(var(--fg-rgb),0.08)" }}>{op}</code>
        ))}
      </div>
    </div>
    <div>
      <p className="text-[9px] font-bold uppercase tracking-widest mb-0.5" style={{ color: "rgba(var(--c-amber-rgb),0.45)" }}>Example</p>
      <code className="text-[10px] font-mono" style={{ color: "rgba(var(--c-amber-rgb),0.8)" }}>interest_rate * capital_base</code>
    </div>
  </div>
);

type Props =
  | { mode: "create"; stateId: number; parameters: ParameterRead[]; onClose: () => void; onSaved: () => void; suggestedOperation?: string; suggestedName?: string; suggestedOperands?: Operand[]; suggestedValue?: string; suggestedDescription?: string }
  | { mode: "edit"; variable: ParameterRead; parameters: ParameterRead[]; onClose: () => void; onSaved: () => void; suggestedOperation?: string; suggestedName?: string; suggestedOperands?: Operand[]; suggestedValue?: string; suggestedDescription?: string };

export function EditVariableModal(props: Props) {
  const { onClose, onSaved, parameters } = props;
  const isCreate = props.mode === "create";
  const suggestedName = "suggestedName" in props ? props.suggestedName : undefined;
  const suggestedOp = "suggestedOperation" in props ? props.suggestedOperation : undefined;
  const suggestedVal = "suggestedValue" in props ? props.suggestedValue : undefined;
  const suggestedDescription = "suggestedDescription" in props ? props.suggestedDescription : undefined;

  const existingValue = isCreate ? undefined : (Array.isArray(props.variable.value) ? Number(props.variable.value[0] ?? 0) : Number(props.variable.value ?? 0));
  const existingDeviation = isCreate ? undefined : (typeof props.variable.deviation === "number" ? props.variable.deviation : 0);

  const [name, setName] = useState(isCreate ? (suggestedName ?? "") : (suggestedName ?? (props as {variable: ParameterRead}).variable.name));
  const [value, setValue] = useState(isCreate ? (suggestedVal ?? "0") : (suggestedVal ?? String(existingValue ?? 0)));
  const [deviation, setDeviation] = useState(isCreate ? "0" : String((existingDeviation ?? 0) * 100));
  const [operation, setOperation] = useState(isCreate ? (suggestedOp ?? "") : (suggestedOp ?? (props as {variable: ParameterRead}).variable.operation ?? ""));
  const [description, setDescription] = useState(isCreate ? (suggestedDescription ?? "") : (suggestedDescription ?? (props as {variable: ParameterRead}).variable.description ?? ""));
  const [operands, setOperands] = useState<Operand[]>([]);
  const existingUnit = isCreate ? "" : ((props as { variable: ParameterRead }).variable.unit ?? "");
  const [unit, setUnit] = useState<string>(existingUnit);
  const [units, setUnits] = useState<ParameterUnitInfo[]>([]);
  useEffect(() => { getParameterUnits().then((res) => { if (res.data) setUnits(res.data); }); }, []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [opFocused, setOpFocused] = useState(false);

  // Whether this parameter carries state is not a setting — it is whether its own name appears in
  // its formula. Derived live so the form reflects what the user is typing.
  const trimmedName = name.trim();
  const carriesState = trimmedName.length > 0 && new RegExp(`\\b${trimmedName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(operation);
  const accent = "rgba(var(--c-amber-rgb),0.9)";

  async function handleSave() {
    if (!name.trim()) return;
    setBusy(true);
    setError(null);

    const trimmedOperation = operation.trim() || null;
    const dev = Math.max(0, Math.min(1, (parseFloat(deviation) || 0) / 100));

    if (isCreate) {
      const createRes = await createParameter({
        body: {
          state_id: props.mode === "create" ? props.stateId : 0,
          name: name.trim(),
          value: parseFloat(value) || 0,
          deviation: dev,
          operation: trimmedOperation,
          description: description.trim() || null,
          unit: (unit || null) as ParameterRead["unit"],
        },
      });
      if (createRes.error) {
        setError((createRes.error as { detail?: string })?.detail ?? "Couldn't create the parameter. Name may be taken or operation references unknown parameters.");
        setBusy(false);
        return;
      }
    } else {
      const patchRes = await updateParameter({
        path: { parameter_id: (props as {variable: ParameterRead}).variable.id },
        body: {
          name: name.trim(),
          value: parseFloat(value) || 0,
          deviation: dev,
          operation: trimmedOperation,
          description: description.trim() || null,
          unit: (unit || null) as ParameterRead["unit"],
        },
      });
      if (patchRes.error) {
        setError((patchRes.error as { detail?: string })?.detail ?? "Couldn't save the parameter. Name may be taken or operation references unknown parameters.");
        setBusy(false);
        return;
      }
    }

    setBusy(false);
    onSaved();
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center dv-overlay-in pt-[72px] px-6 pb-6" onClick={onClose}>
      <div className="absolute inset-0" style={{ background: "rgba(0,0,0,0.6)", backdropFilter: "blur(4px)" }} />
      <div
        className="relative w-full max-w-md rounded-2xl p-6 dv-scale-in flex flex-col max-h-[calc(100vh-120px)]"
        style={{ background: "var(--bg-raised)", border: "1px solid var(--border-subtle)" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between mb-4 shrink-0">
          <h3 className="text-[14px] font-semibold" style={{ color: accent }}>
            {carriesState && <span className="font-mono mr-1" title="Its formula names itself, so each step builds on the one before">↻</span>}
            {isCreate ? "New parameter" : "Edit parameter"}
          </h3>
          <button type="button" onClick={onClose} className="text-[18px] leading-none transition-opacity duration-150" style={{ color: "var(--fg)", opacity: 0.4 }} onMouseEnter={(e) => (e.currentTarget.style.opacity = "1")} onMouseLeave={(e) => (e.currentTarget.style.opacity = "0.4")}>×</button>
        </div>

        <div className="overflow-y-auto flex-1 pr-1 space-y-4">
          {error && <p className="text-[12px]" style={{ color: "var(--error)" }}>{error}</p>}

          <div className="flex items-end gap-2.5">
            <Input label="Name" value={name} onChange={setName} placeholder="birth_rate" grow required maxLength={30} />
            {/* The value is what the parameter holds at step 0. A formula that does not name this
                parameter overwrites it on the first step, so there is nothing to set. */}
            {(carriesState || !operation.trim()) && (
              <div className="flex flex-col">
                <div className="flex items-center mb-1.5">
                  <span className="text-[10px] font-semibold uppercase tracking-[0.14em]" style={{ color: "var(--fg)", opacity: 0.7 }}>
                    {carriesState ? "Initial value" : "Value"}
                  </span>
                  <InfoButton text={carriesState ? "What it holds before the first step. Its formula builds every later value on this one." : "Fixed value used directly at every step. Set a formula above to make it computed instead."} />
                </div>
                <input type="number" step="any" value={value} onChange={(e) => setValue(e.target.value)} placeholder="0" className="w-20 h-10 rounded-lg px-3 text-[12px] font-mono bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-white/85 outline-none focus:border-[rgba(var(--accent-rgb),0.35)]" />
              </div>
            )}
            {/* Deviation applies to a value that is set rather than computed. */}
            {!operation.trim() && (
              <div className="flex flex-col">
                <div className="flex items-center mb-1.5"><span className="text-[10px] font-semibold uppercase tracking-[0.14em]" style={{ color: "var(--fg)", opacity: 0.7 }}>Deviation</span><InfoButton text="Monte Carlo noise range as a percentage of the value. At 35%, each simulation run samples this parameter from ±35% of its base value — revealing how sensitive your model is to uncertainty in this parameter." /></div>
                <input type="number" step="any" value={deviation} onChange={(e) => setDeviation(e.target.value)} placeholder="35" className="w-20 h-10 rounded-lg px-3 text-[12px] font-mono bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-white/85 outline-none focus:border-[rgba(var(--accent-rgb),0.35)]" />
              </div>
            )}
          </div>

          <div>
            <div className="relative flex items-center mb-1.5">
              <label className="text-[11px] font-semibold uppercase tracking-widest" style={{ color: "var(--fg)", opacity: 0.5 }}>Operation</label>
              <InfoButton align="center">{OperationInfoContent}</InfoButton>
            </div>
            <OperationInput
              value={operation}
              onChange={setOperation}
              placeholder={trimmedName ? `${trimmedName} + inflow - outflow` : "interest_rate * capital_base"}
              parameters={parameters}
              focused={opFocused}
              onFocus={() => setOpFocused(true)}
              onBlur={() => setOpFocused(false)}
            />
          </div>

          <OperandPicker
            operands={operands}
            onChange={setOperands}
            parameters={parameters}
            onInsert={(token) => setOperation((prev) => prev ? `${prev} ${token}` : token)}
          />

          <Hint>
            Reference any parameter by name. Use <M>+</M> <M>-</M> <M>*</M> <M>/</M> between names and numbers.
            {carriesState
              ? <> Names itself, so each step builds on the one before.</>
              : trimmedName && operation.trim()
                ? <> Computed fresh each step. Write <M>{trimmedName}</M> into the formula to build on its previous value instead.</>
                : null}
          </Hint>

          <div>
            <label className="mb-1.5 block text-[11px] font-semibold uppercase tracking-widest" style={{ color: "var(--fg)", opacity: 0.5 }}>
              Unit <span style={{ fontWeight: 400, opacity: 0.5 }}>(optional)</span>
            </label>
            <select
              value={unit}
              onChange={(e) => setUnit(e.target.value)}
              className="w-full rounded-lg px-3 h-10 text-[12px] transition-all"
              style={{ background: "var(--bg-surface)", border: "1px solid var(--border-subtle)", color: "rgba(var(--fg-rgb),0.85)", outline: "none" }}
            >
              <option value="">None (plain number)</option>
              {units.map((u) => (
                <option key={u.value} value={u.value}>
                  {u.value.toUpperCase()}{u.symbol ? ` (${u.symbol})` : ""}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="mb-1.5 block text-[11px] font-semibold uppercase tracking-widest" style={{ color: "var(--fg)", opacity: 0.5 }}>
              Description <span style={{ fontWeight: 400, opacity: 0.5 }}>(optional)</span>
            </label>
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value.slice(0, 500))}
              placeholder="What this parameter represents…"
              rows={4}
              maxLength={500}
              className="w-full rounded-lg px-3 py-2 text-[12px] resize-none transition-all"
              style={{ background: "var(--bg-surface)", border: "1px solid var(--border-subtle)", color: "rgba(var(--fg-rgb),0.85)", outline: "none", fontFamily: "inherit" }}
              onFocus={(e) => (e.currentTarget.style.borderColor = "rgba(var(--accent-rgb), 0.35)")}
              onBlur={(e) => (e.currentTarget.style.borderColor = "var(--border-subtle)")}
            />
            <p className="text-right text-[10px] mt-1 font-mono tabular-nums" style={{ color: description.length >= 450 ? "rgba(var(--c-neg-rgb),0.8)" : "rgba(var(--fg-rgb),0.55)" }}>
              {500 - description.length} left
            </p>
          </div>
        </div>

        <div className="flex justify-end gap-2.5 pt-3 shrink-0 border-t border-white/[0.06] mt-1">
          <button type="button" onClick={onClose} className="h-[36px] rounded-lg px-4 text-[12px] font-medium transition-all duration-200" style={{ color: "var(--fg)", opacity: 0.6, border: "1px solid var(--border-subtle)" }} onMouseEnter={(e) => (e.currentTarget.style.opacity = "1")} onMouseLeave={(e) => (e.currentTarget.style.opacity = "0.6")}>
            Cancel
          </button>
          <GoldBtn type="button" onClick={handleSave} disabled={busy}>
            {busy ? "Saving…" : "Save"}
          </GoldBtn>
        </div>
      </div>
    </div>
  );
}
