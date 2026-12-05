"use client";

import { useState, useEffect } from "react";
import { createPortal } from "react-dom";
import { AIChatWidget, type AIChatWidgetProps } from "./ai-chat-widget";
import { ScillionMark } from "./scillion-mark";

export function useAskAgent() {
  const [open, setOpen] = useState(false);
  return {
    open,
    activate: () => setOpen(true),
    deactivate: () => setOpen(false),
  };
}

type AskAgentPopupProps = {
  stateId: number;
  sessionId: string;
  message: string;
  onClose: () => void;
  zIndex?: number;
} & Pick<AIChatWidgetProps, "operationId" | "onActionSaved">;

export function AskAgentPopup({ stateId, sessionId, message, onClose, zIndex = 600, operationId, onActionSaved }: AskAgentPopupProps) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  if (typeof document === "undefined") return null;

  return createPortal(
    // React portals bubble *synthetic* events through the React tree, not the DOM tree — so without
    // this guard a click inside the popup (e.g. the backdrop that closes it) bubbles up to whatever
    // clickable ancestor rendered the trigger (e.g. a checkpoint <Link> card) and navigates away.
    // Stopping propagation here contains every click to the overlay.
    <div onClick={e => e.stopPropagation()}>
      <div onClick={onClose} style={{ position: "fixed", inset: 0, zIndex }} />
      <AIChatWidget
        stateId={stateId}
        sessionId={sessionId}
        initialMessage={message}
        initialOpen
        zIndex={zIndex + 1}
        operationId={operationId}
        onActionSaved={onActionSaved}
        onClose={onClose}
      />
    </div>,
    document.body,
  );
}

export function AskAgentButton({ onClick, title }: { onClick: () => void; title?: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title ?? "Ask agent"}
      className="flex items-center gap-1 px-2 py-0.5 rounded-md transition-all"
      style={{
        color: "var(--status-notification)",
        background: "color-mix(in srgb, var(--status-notification) 10%, transparent)",
        border: "1px solid color-mix(in srgb, var(--status-notification) 25%, transparent)",
        fontSize: 9, fontWeight: 700, letterSpacing: "0.06em", textTransform: "uppercase",
      }}
      onMouseEnter={e => { (e.currentTarget as HTMLElement).style.background = "color-mix(in srgb, var(--status-notification) 20%, transparent)"; }}
      onMouseLeave={e => { (e.currentTarget as HTMLElement).style.background = "color-mix(in srgb, var(--status-notification) 10%, transparent)"; }}
    >
      <ScillionMark variant="crest" size={9} strokeWidth={1.7} />
      Ask agent
    </button>
  );
}
