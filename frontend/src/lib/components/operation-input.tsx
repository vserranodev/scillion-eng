"use client";

import { useRef, useLayoutEffect } from "react";
import type { ParameterRead } from "@/lib/api";
import { tokenizeOperation } from "@/lib/utils";

function escHtml(s: string) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function renderColored(el: HTMLElement, text: string, parameters: ParameterRead[]) {
  const tokens = tokenizeOperation(text, parameters);
  el.innerHTML = tokens
    .map(t => t.color ? `<span style="color:${t.color}">${escHtml(t.text)}</span>` : escHtml(t.text))
    .join("");
}

function getCaretOffset(el: HTMLElement): number {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount) return 0;
  const range = sel.getRangeAt(0).cloneRange();
  range.selectNodeContents(el);
  range.setEnd(sel.getRangeAt(0).endContainer, sel.getRangeAt(0).endOffset);
  return range.toString().length;
}

function setCaretOffset(el: HTMLElement, offset: number) {
  const sel = window.getSelection();
  if (!sel) return;
  let seen = 0;
  function walk(node: ChildNode): Range | null {
    if (node.nodeType === Node.TEXT_NODE) {
      const len = (node.textContent ?? "").length;
      if (seen + len >= offset) {
        const r = document.createRange();
        r.setStart(node, offset - seen);
        r.collapse(true);
        return r;
      }
      seen += len;
      return null;
    }
    for (const child of Array.from(node.childNodes)) {
      const r = walk(child);
      if (r) return r;
    }
    return null;
  }
  const range = walk(el) ?? (() => {
    const r = document.createRange();
    r.selectNodeContents(el);
    r.collapse(false);
    return r;
  })();
  sel.removeAllRanges();
  sel.addRange(range);
}

export function OperationInput({
  value,
  onChange,
  placeholder = "",
  parameters,
  focused,
  onFocus,
  onBlur,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  parameters: ParameterRead[];
  focused?: boolean;
  onFocus?: () => void;
  onBlur?: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);

  // Sync DOM when value changes externally (e.g. operand chip inserted)
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    if ((el.textContent ?? "") === value) return;
    renderColored(el, value, parameters);
    if (document.activeElement === el) setCaretOffset(el, value.length);
  }, [value, parameters]);

  function handleInput() {
    const el = ref.current;
    if (!el) return;
    const text = el.textContent ?? "";
    const offset = getCaretOffset(el);
    renderColored(el, text, parameters);
    setCaretOffset(el, offset);
    onChange(text);
  }

  function handleKeyDown(e: React.KeyboardEvent) {
    if (e.key === "Enter") e.preventDefault();
  }

  function handlePaste(e: React.ClipboardEvent) {
    e.preventDefault();
    const text = e.clipboardData.getData("text/plain").replace(/\n/g, " ");
    document.execCommand("insertText", false, text);
  }

  return (
    <div className="relative w-full">
      {!value && (
        <div
          aria-hidden="true"
          className="absolute inset-0 px-3 text-[12px] font-mono pointer-events-none flex items-center"
          style={{ color: "rgba(var(--fg-rgb),0.3)" }}
        >
          {placeholder}
        </div>
      )}
      <div
        ref={ref}
        contentEditable
        suppressContentEditableWarning
        onInput={handleInput}
        onKeyDown={handleKeyDown}
        onPaste={handlePaste}
        onFocus={onFocus}
        onBlur={onBlur}
        className="w-full h-10 rounded-lg px-3 text-[12px] font-mono whitespace-nowrap overflow-hidden"
        style={{
          background: "var(--bg-surface)",
          border: `1px solid ${focused ? "rgba(var(--accent-rgb),0.35)" : "var(--border-subtle)"}`,
          transition: "border-color 150ms",
          outline: "none",
          caretColor: "var(--fg)",
          lineHeight: "40px",
        }}
      />
    </div>
  );
}
