"use client";

import { useState } from "react";
import type { ParameterRead } from "@/lib/api";

/** Multi-select picker for the parameters the optimizer is allowed to tune. */
export function ParameterPicker({
  label,
  selectedIds,
  onChange,
  parameters,
}: {
  label: string;
  selectedIds: number[];
  onChange: (ids: number[]) => void;
  parameters: ParameterRead[];
}) {
  const [selected, setSelected] = useState("");

  function handleAdd() {
    if (!selected) return;
    const id = parseInt(selected, 10);
    if (!selectedIds.includes(id)) {
      onChange([...selectedIds, id]);
    }
    setSelected("");
  }

  function handleRemove(id: number) {
    onChange(selectedIds.filter((i) => i !== id));
  }

  // A parameter is amber wherever it appears.
  const paramColor = "rgba(var(--c-amber-rgb),0.95)";

  return (
    <div>
      <label
        className="mb-1.5 block text-[11px] font-semibold uppercase tracking-widest"
        style={{ color: "var(--fg)", opacity: 0.5 }}
      >
        {label}
      </label>

      {selectedIds.length > 0 && (
        <div className="flex flex-wrap gap-1.5 mb-2">
          {selectedIds.map((id) => {
            const parameter = parameters.find((p) => p.id === id);
            return (
              <span
                key={id}
                className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[11px] font-mono"
                style={{
                  background: "var(--bg-surface)",
                  border: "1px solid rgba(var(--c-amber-rgb),0.25)",
                  color: paramColor,
                }}
              >
                <span title={parameter?.stateful ? "Builds on its own previous value" : undefined}>
                  {parameter?.stateful && "↻ "}{parameter?.name ?? `parameter ${id}`}
                </span>
                <button
                  type="button"
                  onClick={() => handleRemove(id)}
                  className="ml-0.5 text-[12px] leading-none transition-colors duration-150"
                  style={{ color: "var(--fg)", opacity: 0.3 }}
                  onMouseEnter={(e) => {
                    e.currentTarget.style.color = "var(--error)";
                    e.currentTarget.style.opacity = "1";
                  }}
                  onMouseLeave={(e) => {
                    e.currentTarget.style.color = "var(--fg)";
                    e.currentTarget.style.opacity = "0.3";
                  }}
                >
                  ×
                </button>
              </span>
            );
          })}
        </div>
      )}

      <div className="flex items-center gap-2">
        <select
          value={selected}
          onChange={(e) => setSelected(e.target.value)}
          className="flex-1 h-[34px] rounded-lg px-3 text-[12px] transition-all duration-200"
          style={{
            background: "var(--bg-surface)",
            border: "1px solid var(--border-subtle)",
            color: "var(--fg)",
          }}
          onFocus={(e) => (e.currentTarget.style.borderColor = "rgba(129, 140, 248, 0.4)")}
          onBlur={(e) => (e.currentTarget.style.borderColor = "var(--border-subtle)")}
        >
          <option value="">Select parameter…</option>
          {parameters.filter((p) => !selectedIds.includes(p.id)).map((p) => (
            <option key={p.id} value={p.id}>
              {p.stateful ? "↻ " : ""}{p.name}
            </option>
          ))}
        </select>
        <button
          type="button"
          onClick={handleAdd}
          disabled={!selected}
          className="h-[34px] rounded-lg px-3 text-[11px] font-semibold transition-all duration-200 disabled:opacity-30"
          style={{
            background: "var(--bg-surface)",
            border: "1px solid var(--border-subtle)",
            color: "var(--fg)",
          }}
          onMouseEnter={(e) => {
            if (selected) e.currentTarget.style.borderColor = "rgba(129, 140, 248, 0.4)";
          }}
          onMouseLeave={(e) => (e.currentTarget.style.borderColor = "var(--border-subtle)")}
        >
          + Add
        </button>
      </div>
    </div>
  );
}
