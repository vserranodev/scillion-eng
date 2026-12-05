"use client";

import { useState, useEffect } from "react";
import { ChatManager } from "./chat-manager";
import { AIChatWidget, type AIChatWidgetProps } from "./ai-chat-widget";
import { type ChatRead } from "@/lib/api";

type ChatInterfaceProps = Omit<AIChatWidgetProps, 'chatId'> & {
  initialChatId?: number;
  onChatChange?: (chat: ChatRead | null) => void;
};

export function ChatInterface(props: ChatInterfaceProps) {
  // 1. Store the whole object instead of just the ID
  const [selectedChat, setSelectedChat] = useState<ChatRead | null>(null);

  const handleChatSelect = (chat: ChatRead | null) => {
    setSelectedChat(chat);
    if (props.onChatChange) {
      props.onChatChange(chat);
    }
  };

  const { initialChatId, onChatChange, ...widgetProps } = props;
  
  return (
    <div
      className="flex h-full overflow-hidden"
      style={{ background: "var(--bg-surface)", color: "var(--fg)", border: "1px solid rgba(var(--fg-rgb),0.06)" }}
    >
      {/* SIDEBAR: Chat List */}
      <div
        className="w-[280px] flex-shrink-0"
        style={{ borderRight: "1px solid rgba(var(--fg-rgb),0.06)", background: "var(--bg-surface)" }}
      >
        <ChatManager
          onChatSelect={handleChatSelect}
          selectedChatId={selectedChat?.id}
        />
      </div>

      {/* MAIN: AI Widget */}
      <div className="flex-1 relative" style={{ background: "var(--bg-raised)" }}>
        {selectedChat ? (
          <AIChatWidget
            {...widgetProps}
            chatId={selectedChat.id}
            chatName={selectedChat.name ?? ""}
          />
        ) : (
          <div className="h-full flex flex-col items-center justify-center gap-4" style={{ color: "rgba(var(--fg-rgb),0.65)" }}>
            <div
              className="p-4 rounded-full"
              style={{ background: "rgba(var(--accent-rgb),0.05)", border: "1px solid rgba(var(--accent-rgb),0.10)", color: "rgba(var(--accent-rgb),0.35)" }}
            >
              <span className="text-5xl">+</span>
            </div>
            <p className="text-sm font-medium">Select a conversation or start a new one</p>
          </div>
        )}
      </div>
    </div>
  );
}