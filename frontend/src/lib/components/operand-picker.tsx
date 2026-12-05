"use client";

import type { ParameterRead } from "@/lib/api";
import type { Operand } from "./ui";

/** Chip-based operand selector. Clicking a name chip adds it as the next operand and optionally
 *  calls onInsert(name) so the parent can append it to the operation input.
 *
 *  ↻ marks a parameter whose formula names itself — worth seeing while writing one, since those
 *  are the names that reach back in time.
 */
export function OperandPicker({
  operands,
  onChange,
  parameters,
  onInsert,
}: {
  operands: Operand[];
  onChange: (ops: Operand[]) => void;
  parameters: ParameterRead[];
  onInsert?: (token: string) => void;
}) {
  function handleAdd(stateful: boolean, id: number, name: string) {
    onChange([...operands, { stateful, id, name }]);
    onInsert?.(name);
  }

  function handleRemove(idx: number) {
    onChange(operands.filter((_, i) => i !== idx));
  }

  // A parameter is amber wherever it appears. ↻ is the only thing that sets one apart.
  const paramColor = "rgba(var(--c-amber-rgb),0.95)";

  return (
    <div className="space-y-2">
      {/* Selected operands */}
      {operands.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {operands.map((op, i) => {
            return (
              <span
                key={`${op.id}-${i}`}
                className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[11px] font-mono"
                style={{
                  background: "rgba(var(--c-amber-rgb),0.08)",
                  border: "1px solid rgba(var(--c-amber-rgb),0.25)",
                }}
              >
                <span style={{ color: paramColor }} title={op.stateful ? "Builds on its own previous value" : undefined}>
                  {op.stateful && "↻ "}{op.name}
                </span>
                <button
                  type="button"
                  onClick={() => handleRemove(i)}
                  className="ml-0.5 leading-none transition-colors duration-150"
                  style={{ fontSize: 13, color: "var(--fg)", opacity: 0.3 }}
                  onMouseEnter={(e) => { e.currentTarget.style.color = "var(--error)"; e.currentTarget.style.opacity = "1"; }}
                  onMouseLeave={(e) => { e.currentTarget.style.color = "var(--fg)"; e.currentTarget.style.opacity = "0.3"; }}
                >
                  ×
                </button>
              </span>
            );
          })}
        </div>
      )}

      {/* Available chips — scrollable, grouped by type */}
      {parameters.length > 0 && (
        <div className="rounded-lg" style={{ background: "rgba(var(--fg-rgb),0.02)", border: "1px solid var(--border-subtle)" }}>
          <p className="px-2 pt-2 pb-1 text-[9px] font-semibold uppercase tracking-widest" style={{ color: "rgba(var(--fg-rgb),0.58)" }}>
            Click to add to operation
          </p>
          <div className="overflow-y-auto px-2 pb-2" style={{ maxHeight: 96 }}>
            <div className="flex flex-wrap gap-1">
              {parameters.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => handleAdd(!!p.stateful, p.id, p.name)}
                  className="rounded px-2 py-0.5 text-[11px] font-medium"
                  style={{
                    background: "var(--bg-surface)",
                    border: "1px solid var(--border-subtle)",
                    color: paramColor,
                    cursor: "pointer",
                    transition: "border-color 150ms",
                  }}
                  onMouseEnter={(e) => { e.currentTarget.style.borderColor = "rgba(var(--c-amber-rgb),0.4)"; }}
                  onMouseLeave={(e) => { e.currentTarget.style.borderColor = "var(--border-subtle)"; }}
                  title={p.stateful ? "Builds on its own previous value" : undefined}
                >
                  {p.stateful && "↻ "}{p.name}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
