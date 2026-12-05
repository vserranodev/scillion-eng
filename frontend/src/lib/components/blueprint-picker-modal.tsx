"use client";

import { useEffect, useState } from "react";
import { listBlueprints, applyBlueprint, getUserSettings, type BlueprintSummary } from "@/lib/api";
import { GoldBtn, ExpandableText } from "./ui";

type Props = {
  onClose: () => void;
  onSuccess: (stateId: number, stateName: string) => void;
  showUseButton?: boolean;
};

const CATEGORY_COLORS: Record<string, string> = {
  ecology: "rgba(74, 222, 128, 0.15)",
  epidemiology: "rgba(251, 146, 60, 0.15)",
  business: "rgba(96, 165, 250, 0.15)",
  general: "rgba(var(--fg-rgb), 0.06)",
};

const CATEGORY_TEXT: Record<string, string> = {
  ecology: "rgb(134, 239, 172)",
  epidemiology: "rgb(253, 186, 116)",
  business: "rgb(147, 197, 253)",
  general: "rgba(var(--fg-rgb),0.5)",
};

export function BlueprintPickerModal({ onClose, onSuccess, showUseButton = true }: Props) {
  const [blueprints, setBlueprints] = useState<BlueprintSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [applying, setApplying] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    Promise.all([listBlueprints(), getUserSettings()])
      .then(([res, settingsRes]) => {
        // Handle both direct array response and wrapped data property
        const data = (Array.isArray(res) ? res : res?.data) as BlueprintSummary[];
        // SDG users only see financial-model blueprints (category finance / finance_psychology).
        const sdg = settingsRes?.data?.sdg ?? false;
        const visible = sdg ? (data ?? []).filter((bp) => bp.category === "finance") : data;
        if (visible && visible.length > 0) {
          setBlueprints(visible);
        } else {
          setError("No blueprints available.");
        }
      })
      .catch(() => {
        setError("Failed to load blueprints.");
      })
      .finally(() => setLoading(false));
  }, []);

  async function handleApply(blueprintId: string) {
    setApplying(blueprintId);
    setError(null);
    try {
      const res = await applyBlueprint({ path: { blueprint_id: blueprintId } });
      if (res.error) throw new Error("Failed to apply blueprint.");
      const data = res.data as { state_id: number; state_name: string };
      window.dispatchEvent(new CustomEvent("ob:blueprint-applied", { detail: { stateId: data.state_id } }));
      onSuccess(data.state_id, data.state_name);
      onClose();
    } catch {
      setError("Failed to apply blueprint. Please try again.");
    } finally {
      setApplying(null);
    }
  }

  return (
    <div className="fixed inset-0 z-[200] dv-overlay-in flex items-center justify-center pt-[72px] px-6 pb-6" onClick={onClose}>
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" />
      <div
        className="relative rounded-2xl p-4 dv-scale-in max-h-[calc(100vh-120px)] flex flex-col overflow-hidden"
        style={{
          width: "min(calc(100vw - 3rem), 28rem)",
          background: "var(--bg-raised)",
          border: "1px solid var(--border-default)",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-3 flex items-center justify-between flex-shrink-0">
          <div>
            <h3 className="text-[13px] font-semibold" style={{ color: "var(--fg)" }}>Blueprints</h3>
            <p className="text-[10px] mt-0.5" style={{ color: "rgba(var(--fg-rgb),0.65)" }}>
              Start from a pre-built model template
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-[18px] leading-none transition-opacity duration-150"
            style={{ color: "var(--fg)", opacity: 0.4 }}
            onMouseEnter={(e) => (e.currentTarget.style.opacity = "1")}
            onMouseLeave={(e) => (e.currentTarget.style.opacity = "0.4")}
          >
            ×
          </button>
        </div>

        {error && (
          <p className="mb-3 text-[12px]" style={{ color: "var(--error)" }}>{error}</p>
        )}

        <div className="overflow-y-auto flex-1 space-y-2 pr-2">
          {loading ? (
            <p className="text-[12px] py-6 text-center" style={{ color: "rgba(var(--fg-rgb),0.58)" }}>
              Loading blueprints…
            </p>
          ) : blueprints.length === 0 ? (
            <p className="text-[12px] py-6 text-center" style={{ color: "rgba(var(--fg-rgb),0.58)" }}>
              No blueprints available.
            </p>
          ) : (
            blueprints.map((bp) => {
              const catBg = CATEGORY_COLORS[bp.category] ?? CATEGORY_COLORS.general;
              const catText = CATEGORY_TEXT[bp.category] ?? CATEGORY_TEXT.general;
              const isBusy = applying === bp.id;
              return (
                <div
                  key={bp.id}
                  data-onboarding={bp.id === "gtm_sales_pipeline" ? "ob-gtm-blueprint" : undefined}
                  className="flex items-center justify-between gap-2 rounded-lg p-2.5"
                  style={{ background: "rgba(var(--fg-rgb),0.03)", border: "1px solid rgba(var(--fg-rgb),0.06)" }}
                >
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-1.5 mb-0.5">
                      <span className="text-[12px] font-medium" style={{ color: "var(--fg)" }}>{bp.name}</span>
                      <span
                        className="text-[8px] font-medium px-1.5 py-0.5 rounded-full tracking-wide uppercase"
                        style={{ background: catBg, color: catText }}
                      >
                        {bp.category}
                      </span>
                    </div>
                    <ExpandableText
                      text={bp.description ?? ""}
                      limit={150}
                      className="text-[10px] leading-snug"
                      style={{ color: "rgba(var(--fg-rgb),0.65)" }}
                    />
                  </div>
                  {showUseButton && (
                    <GoldBtn
                      type="button"
                      onClick={() => handleApply(bp.id)}
                      disabled={isBusy || applying !== null}
                    >
                      {isBusy ? "…" : "Use"}
                    </GoldBtn>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
