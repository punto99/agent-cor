"use client";

import { AlertCircle, AlertTriangle, CheckCircle2 } from "lucide-react";
import type { CopyFinding } from "@/convex/qaVisual/model/copies";

const kindLabels: Record<CopyFinding["kind"], string> = {
  char_limit: "Límite de caracteres",
  punctuation_rule: "Regla de formato",
  spelling: "Ortografía y redacción",
  matrix_rule: "Regla de matriz",
  coherence: "Coherencia con pedido",
};

export function CopyFindingList({
  findings,
  qaStatus,
  qaSummary,
}: {
  findings: CopyFinding[];
  qaStatus: "pending" | "passed" | "issues" | "no_copy";
  qaSummary?: string;
}) {
  if (qaStatus === "passed" && findings.length === 0) {
    return (
      <div
        style={{
          display: "flex",
          alignItems: "flex-start",
          gap: 8,
          padding: "10px 12px",
          borderRadius: 8,
          background: "rgba(34, 197, 94, 0.08)",
          border: "1px solid rgba(34, 197, 94, 0.3)",
          fontSize: 12,
        }}
      >
        <CheckCircle2 size={15} style={{ color: "#16a34a", flexShrink: 0, marginTop: 1 }} />
        <div>
          <strong style={{ display: "block", marginBottom: 2 }}>
            Copy validado sin observaciones
          </strong>
          {qaSummary && <p style={{ margin: 0, opacity: 0.85 }}>{qaSummary}</p>}
        </div>
      </div>
    );
  }

  if (findings.length === 0) {
    return (
      <p style={{ margin: 0, fontSize: 12, opacity: 0.7 }}>
        Sin hallazgos determinísticos. Hacé clic en «Analizar copy» para correr la revisión completa con IA (ortografía, reglas de COPY/COMENTARIOS y coherencia).
      </p>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      {qaSummary && (
        <p style={{ margin: 0, fontSize: 12, opacity: 0.85 }}>{qaSummary}</p>
      )}
      {findings.map((f) => {
        const isError = f.severity === "error";
        const Icon = isError ? AlertCircle : AlertTriangle;
        return (
          <div
            key={f.id}
            style={{
              border: `1px solid ${isError ? "rgba(239, 68, 68, 0.4)" : "rgba(234, 179, 8, 0.4)"}`,
              background: isError
                ? "rgba(239, 68, 68, 0.06)"
                : "rgba(234, 179, 8, 0.06)",
              borderRadius: 8,
              padding: "9px 11px",
              display: "flex",
              flexDirection: "column",
              gap: 4,
              fontSize: 12,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <Icon
                size={14}
                style={{ color: isError ? "#dc2626" : "#ca8a04", flexShrink: 0 }}
              />
              <strong>{kindLabels[f.kind] ?? f.kind}</strong>
              <span
                style={{
                  marginLeft: "auto",
                  fontSize: 10,
                  padding: "1px 6px",
                  borderRadius: 999,
                  background: "rgba(148, 163, 184, 0.18)",
                }}
              >
                {f.method === "deterministic" ? "Código" : "IA"}
              </span>
            </div>
            <p style={{ margin: 0, lineHeight: 1.4 }}>{f.message}</p>
            {f.suggestion && (
              <p style={{ margin: 0, opacity: 0.8, fontSize: 11 }}>
                <strong>Sugerencia:</strong> {f.suggestion}
              </p>
            )}
            {f.source && (
              <span style={{ fontSize: 10, opacity: 0.65 }}>{f.source}</span>
            )}
          </div>
        );
      })}
    </div>
  );
}
