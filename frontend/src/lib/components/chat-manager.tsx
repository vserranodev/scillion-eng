"use client";

import { useEffect, useState } from "react";
// 1. Corregimos los nombres de las funciones importadas
import { getAgentChats, createAgentChat, updateAgentChat, deleteAgentChat, type ChatRead, type ChatCreate } from "@/lib/api";
import { GoldBtn, ConfirmModal } from "./ui";
import { Pencil, Trash2, Check, Plus } from "lucide-react";

type ChatManagerProps = {
  onChatSelect: (chat: ChatRead | null) => void;
  selectedChatId?: number;
  onClose?: () => void;
};

export function ChatManager({ onChatSelect, selectedChatId, onClose }: ChatManagerProps) {
  const [chats, setChats] = useState<ChatRead[]>([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editName, setEditName] = useState("");
  const [deletingId, setDeletingId] = useState<number | null>(null);

  useEffect(() => { loadChats(); }, []);

  async function loadChats() {
    try {
      // 2. Usamos getAgentChats (Plural) para traer la lista
      const res = await getAgentChats();
      const fetched = res.data || [];
      setChats(fetched);
      if (!selectedChatId && fetched.length > 0) {
        onChatSelect(fetched[0]);
      }
    } catch (err) { console.error(err); } finally { setLoading(false); }
  }

  async function handleCreate() {
    setCreating(true);
    try {
      const payload: ChatCreate = { name: "New chat", description: null, status: "active" };
      // 3. Corregido el nombre de la función aquí (createAgentChat)
      const res = await createAgentChat({ body: payload });
      if (res.data) {
        setChats((prev) => [res.data!, ...prev]);
        onChatSelect(res.data);
      }
    } catch (err) { console.error(err); } finally { setCreating(false); }
  }

  async function handleSaveEdit(chatId: number) {
    try {
      const res = await updateAgentChat({
        path: { chat_id: chatId },
        // @ts-ignore - Asegúrate de que el backend acepte este body parcial o completo
        body: { name: editName, description: null, status: "active" }
      });
      if (res.data) {
        setChats((prev) => prev.map((c) => (c.id === chatId ? res.data! : c)));
        setEditingId(null);
        if (chatId === selectedChatId) {
          onChatSelect(res.data);
        }
      }
    } catch (err) { console.error(err); }
  }

  async function handleDelete(chatId: number) {
    try {
      await deleteAgentChat({ path: { chat_id: chatId } });
      setDeletingId(null);
      // 4. Volvemos a usar getAgentChats (Plural)
      const res = await getAgentChats();
      const remaining = res.data || [];
      setChats(remaining);
      if (chatId === selectedChatId) {
        onChatSelect(remaining[0] ?? null);
      }
    } catch (err) { console.error(err); }
  }

  const deletingChat = chats.find((c) => c.id === deletingId);

  if (loading) return <div className="p-4 text-sm animate-pulse" style={{ color: "rgba(var(--fg-rgb),0.65)" }}>Loading history...</div>;

  return (
    <div className="flex flex-col h-full" style={{ background: "var(--bg-surface)", color: "var(--fg)" }}>
      <ConfirmModal
        open={deletingId !== null}
        title="Delete conversation?"
        description={deletingChat?.name ? `"${deletingChat.name}" will be permanently removed.` : "This conversation will be permanently removed."}
        confirmLabel="Delete"
        onConfirm={() => deletingId !== null && handleDelete(deletingId)}
        onCancel={() => setDeletingId(null)}
      />
      {/* Header */}
      <div className="px-3 pt-3 pb-1 flex items-center justify-between">
        <div className="flex items-center gap-2">
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="h-5 w-5 flex items-center justify-center rounded-md transition-colors duration-150"
              style={{ color: "rgba(var(--fg-rgb),0.4)", border: "1px solid rgba(var(--fg-rgb),0.08)" }}
              onMouseEnter={e => { (e.currentTarget as HTMLElement).style.color = "rgba(var(--fg-rgb),0.8)"; (e.currentTarget as HTMLElement).style.borderColor = "rgba(var(--fg-rgb),0.2)"; }}
              onMouseLeave={e => { (e.currentTarget as HTMLElement).style.color = "rgba(var(--fg-rgb),0.4)"; (e.currentTarget as HTMLElement).style.borderColor = "rgba(var(--fg-rgb),0.08)"; }}
              title="Close history"
            >
              <svg width="8" height="8" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"><path d="M15 18l-6-6 6-6"/></svg>
            </button>
          )}
          <span className="text-[10px] font-semibold uppercase tracking-widest" style={{ color: "rgba(var(--fg-rgb),0.55)" }}>History</span>
        </div>
        <button
          onClick={handleCreate}
          disabled={creating}
          title="New chat"
          className="flex items-center justify-center rounded-lg transition-all duration-150 disabled:opacity-40"
          style={{ width: "22px", height: "22px", background: "rgba(var(--accent-rgb),0.1)", border: "1px solid rgba(var(--accent-rgb),0.22)", color: "var(--accent)" }}
          onMouseEnter={e => { e.currentTarget.style.background = "rgba(var(--accent-rgb),0.2)"; e.currentTarget.style.borderColor = "rgba(var(--accent-rgb),0.4)"; }}
          onMouseLeave={e => { e.currentTarget.style.background = "rgba(var(--accent-rgb),0.1)"; e.currentTarget.style.borderColor = "rgba(var(--accent-rgb),0.22)"; }}
        >
          <Plus size={12} strokeWidth={2.5} />
        </button>
      </div>

      {/* Chat List */}
      <div className="flex-1 overflow-y-auto px-2 pt-2 space-y-0.5 custom-scrollbar">
        {chats.map((chat) => {
          const isSelected = selectedChatId === chat.id;
          return (
            <div
              key={chat.id}
              onClick={() => onChatSelect(chat)}
              className="group relative flex items-center gap-2 px-2.5 py-2.5 rounded-xl cursor-pointer transition-all duration-150"
              style={{
                background: isSelected ? "rgba(var(--accent-rgb),0.10)" : "transparent",
                border: `1px solid ${isSelected ? "rgba(var(--accent-rgb),0.20)" : "transparent"}`,
              }}
              onMouseEnter={e => { if (!isSelected) e.currentTarget.style.background = "rgba(var(--fg-rgb),0.05)"; }}
              onMouseLeave={e => { if (!isSelected) e.currentTarget.style.background = "transparent"; }}
            >
              {editingId === chat.id ? (
                <div className="flex items-center gap-1 w-full">
                  <input
                    autoFocus
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    className="rounded px-2 py-0.5 text-sm w-full outline-none"
                    style={{ background: "rgba(var(--fg-rgb),0.08)", border: "1px solid var(--accent)", color: "var(--fg)" }}
                    onKeyDown={(e) => e.key === "Enter" && handleSaveEdit(chat.id)}
                  />
                  <button onClick={() => handleSaveEdit(chat.id)} className="p-1" style={{ color: "var(--accent)" }}><Check size={14}/></button>
                </div>
              ) : (
                <>
                  <div className="flex-1 truncate min-w-0">
                    <p className="text-[12px] font-medium truncate" style={{ color: isSelected ? "var(--accent)" : "rgba(var(--fg-rgb),0.80)" }}>
                      {chat.name || "Untitled Chat"}
                    </p>
                    <p className="text-[10px]" style={{ color: "rgba(var(--fg-rgb),0.60)" }}>
                      {new Date(chat.updated_at).toLocaleDateString()}
                    </p>
                  </div>
                  <div className="hidden group-hover:flex items-center gap-0.5">
                    <button
                      onClick={(e) => { e.stopPropagation(); setEditingId(chat.id); setEditName(chat.name ?? ""); }}
                      className="p-1.5 rounded-lg transition-colors"
                      style={{ color: "rgba(var(--fg-rgb),0.60)" }}
                      onMouseEnter={e => { e.currentTarget.style.color = "var(--accent)"; e.currentTarget.style.background = "rgba(var(--fg-rgb),0.06)"; }}
                      onMouseLeave={e => { e.currentTarget.style.color = "rgba(var(--fg-rgb),0.60)"; e.currentTarget.style.background = "transparent"; }}
                    >
                      <Pencil size={12} />
                    </button>
                    <button
                      onClick={(e) => { e.stopPropagation(); setDeletingId(chat.id); }}
                      className="p-1.5 rounded-lg transition-colors"
                      style={{ color: "rgba(var(--fg-rgb),0.60)" }}
                      onMouseEnter={e => { e.currentTarget.style.color = "var(--error)"; e.currentTarget.style.background = "rgba(var(--fg-rgb),0.06)"; }}
                      onMouseLeave={e => { e.currentTarget.style.color = "rgba(var(--fg-rgb),0.60)"; e.currentTarget.style.background = "transparent"; }}
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                </>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}