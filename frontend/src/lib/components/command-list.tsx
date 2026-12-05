"use client";

import { useEffect, useState } from "react";

type CommandListProps = {
  input: string;
  schemas: Record<string, any> | null;
  onSelect: (cmd: string) => void;
};

export function CommandList({ input, schemas, onSelect }: CommandListProps) {
  const match = input.match(/^\/(\w+)$/);
  const [selectedIdx, setSelectedIdx] = useState(0);

  const prefix = match?.[1]?.toLowerCase() ?? "";
  const filtered = schemas ? Object.keys(schemas).filter((cmd) => cmd.includes(prefix)) : [];

  useEffect(() => { setSelectedIdx(0); }, [filtered.length]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).tagName === "INPUT") return;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setSelectedIdx((i) => (i + 1) % filtered.length);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setSelectedIdx((i) => (i - 1 + filtered.length) % filtered.length);
      } else if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        onSelect(filtered[selectedIdx]);
      }
    };

    if (filtered.length > 0) {
      document.addEventListener("keydown", handleKeyDown);
      return () => document.removeEventListener("keydown", handleKeyDown);
    }
  }, [filtered, selectedIdx, onSelect]);

  if (!match || filtered.length === 0) return null;

  return (
    <div className="absolute bottom-full mb-2 w-48 rounded-lg py-1 max-h-48 overflow-y-auto z-50" style={{ background: "var(--bg-overlay)", border: "1px solid var(--border-default)", boxShadow: "0 10px 30px rgba(0,0,0,0.4)" }}>
      {filtered.map((cmd, i) => (
        <div
          key={cmd}
          onClick={() => onSelect(cmd)}
          className="px-3 py-2 text-[11px] cursor-pointer transition-all"
          style={{
            background: i === selectedIdx ? "rgba(var(--accent-rgb),0.2)" : "transparent",
            color: i === selectedIdx ? "var(--accent)" : "rgba(var(--fg-rgb),0.65)",
            borderLeft: i === selectedIdx ? "2px solid var(--accent)" : "2px solid transparent",
          }}
        >
          /{cmd}
        </div>
      ))}
    </div>
  );
}
