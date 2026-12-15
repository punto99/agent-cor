"use client";

import { Check, AlertTriangle } from "lucide-react";
import type { CopyItem, CopyRules } from "@/convex/qaVisual/model/copies";
import { resolveItemLimit } from "@/convex/qaVisual/model/copies";

export function CopyItemCard({
  item,
  rules,
}: {
  item: CopyItem;
  rules: CopyRules;
}) {
  const text = item.text.trim();
  const len = text.length;
  const { limit, source } = resolveItemLimit(item, rules);
  const over = limit !== undefined && len > limit;

  return (
    <div
      style={{
        border: `1px solid ${over ? "rgba(239, 68, 68, 0.45)" : "rgba(148, 163, 184, 0.25)"}`,
        background: over
          ? "rgba(239, 68, 68, 0.06)"
          : "rgba(148, 163, 184, 0.05)",
        borderRadius: 8,
        padding: "10px 12px",
        display: "flex",
        flexDirection: "column",
        gap: 6,
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          fontSize: 12,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <strong style={{ fontWeight: 600 }}>{item.kind}</strong>
          {item.version && (
            <span
              style={{
                fontSize: 11,
                padding: "1px 6px",
                borderRadius: 999,
                background: "rgba(148, 163, 184, 0.18)",
              }}
            >
              {item.version}
            </span>
          )}
        </div>
        <span
          title={source ? `Límite según: ${source}` : "Conteo exacto de caracteres"}
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 4,
            fontSize: 11,
            fontWeight: 600,
            padding: "2px 7px",
            borderRadius: 999,
            color: over ? "#dc2626" : limit ? "#15803d" : "inherit",
            background: over
              ? "rgba(239, 68, 68, 0.14)"
              : limit
                ? "rgba(34, 197, 94, 0.12)"
                : "rgba(148, 163, 184, 0.15)",
          }}
        >
          {over ? (
            <AlertTriangle size={12} aria-hidden />
          ) : limit ? (
            <Check size={12} aria-hidden />
          ) : null}
          {limit !== undefined ? `${len} / ${limit}` : `${len} car.`}
        </span>
      </div>
      <p
        style={{
          margin: 0,
          fontSize: 13,
          lineHeight: 1.45,
          whiteSpace: "pre-wrap",
          wordBreak: "break-word",
        }}
      >
        {text}
      </p>
    </div>
  );
}
