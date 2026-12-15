"use client";

import { useMemo, useState } from "react";
import { useAction, useMutation, useQuery } from "convex/react";
import { AlertTriangle, Loader2, Sparkles } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { parseCopyRulesFromMatrix } from "@/convex/qaVisual/model/copies";
import { CopyBlockSelector } from "./CopyBlockSelector";
import { CopyItemCard } from "./CopyItemCard";
import { CopyFindingList } from "./CopyFindingList";

export function PieceCopyPanel({
  campaignId,
  pieceName,
}: {
  campaignId: string;
  pieceName: string;
}) {
  const typedCampaignId = campaignId as Id<"qaVisualCampaigns">;
  const data = useQuery(api.qaVisual.copies.forPiece, {
    campaignId: typedCampaignId,
    pieceName,
  });
  const analyzeCopies = useAction(api.qaVisual.copiesActions.analyzeCopies);
  const linkPieceBlock = useMutation(api.qaVisual.copies.linkPieceBlock);

  const [analyzing, setAnalyzing] = useState(false);
  const [savingLink, setSavingLink] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const pieceCopy = data?.pieceCopy ?? null;
  const blocks = data?.blocks ?? [];
  const copiesSync = data?.copiesSync ?? null;

  const rules = useMemo(
    () =>
      parseCopyRulesFromMatrix(
        pieceCopy?.matrixCopyRule,
        pieceCopy?.matrixCommentRule,
      ),
    [pieceCopy?.matrixCopyRule, pieceCopy?.matrixCommentRule],
  );

  async function handleAnalyzePiece() {
    setAnalyzing(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await analyzeCopies({
        campaignId: typedCampaignId,
        pieceName,
      });
      setFeedback(
        res.withIssues > 0
          ? "Revisión de copy completa: se encontraron observaciones."
          : "Revisión de copy completa: sin observaciones.",
      );
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : "No se pudo completar el análisis del copy.",
      );
    } finally {
      setAnalyzing(false);
    }
  }

  async function handleManualBlockChange(blockKey: string) {
    setSavingLink(true);
    setError(null);
    setFeedback(null);
    try {
      await linkPieceBlock({
        campaignId: typedCampaignId,
        pieceName,
        ...(blockKey ? { blockKey } : {}),
      });
      setFeedback(
        blockKey
          ? "Bloque vinculado manualmente. Para reemplazar el texto que ya tiene el CSV de Drive, usá «Reescribir copies en el CSV» en Recursos."
          : "Copy desvinculado de esta pieza.",
      );
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "No se pudo actualizar el vínculo.",
      );
    } finally {
      setSavingLink(false);
    }
  }

  if (data === undefined) {
    return (
      <div style={{ padding: 16, fontSize: 13, opacity: 0.7 }}>
        Cargando copies…
      </div>
    );
  }

  const isSyncing = copiesSync?.status === "syncing";

  return (
    <div
      style={{
        padding: 14,
        display: "flex",
        flexDirection: "column",
        gap: 14,
        overflowY: "auto",
        flex: 1,
      }}
    >
      {isSyncing && (
        <div
          role="status"
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            fontSize: 12,
            padding: "9px 11px",
            borderRadius: 6,
            background: "rgba(59, 130, 246, 0.08)",
            border: "1px solid rgba(59, 130, 246, 0.25)",
          }}
        >
          <Loader2 size={14} className="spin" />
          <span>
            Sincronizando copies de la campaña en segundo plano… aparecerán
            automáticamente en unos segundos.
          </span>
        </div>
      )}

      {!isSyncing &&
        (copiesSync?.status === "warning" || copiesSync?.status === "error") &&
        copiesSync.message && (
          <div
            role={copiesSync.status === "error" ? "alert" : "status"}
            style={{
              display: "flex",
              alignItems: "flex-start",
              gap: 6,
              fontSize: 12,
              padding: "8px 10px",
              borderRadius: 6,
              background:
                copiesSync.status === "error"
                  ? "rgba(239, 68, 68, 0.08)"
                  : "rgba(234, 179, 8, 0.08)",
              border: `1px solid ${copiesSync.status === "error" ? "rgba(239, 68, 68, 0.3)" : "rgba(234, 179, 8, 0.3)"}`,
            }}
          >
            <AlertTriangle size={14} style={{ flexShrink: 0, marginTop: 1 }} />
            <span>
              {copiesSync.message} Podés revisar o reintentar desde la pestaña{" "}
              <strong>Recursos</strong> o con{" "}
              <strong>Actualizar desde Drive</strong>.
            </span>
          </div>
        )}

      {/* Piece-level QA action */}
      {pieceCopy && pieceCopy.items.length > 0 && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
          <button
            type="button"
            className="primary-btn"
            disabled={analyzing || savingLink || isSyncing}
            onClick={handleAnalyzePiece}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 6,
              fontSize: 12,
            }}
          >
            {analyzing ? (
              <Loader2 size={13} className="spin" />
            ) : (
              <Sparkles size={13} />
            )}
            Analizar copy
          </button>
        </div>
      )}

      {feedback && (
        <div
          role="status"
          style={{
            fontSize: 12,
            padding: "8px 10px",
            borderRadius: 6,
            background: "rgba(59, 130, 246, 0.08)",
            border: "1px solid rgba(59, 130, 246, 0.25)",
          }}
        >
          {feedback}
        </div>
      )}

      {error && (
        <div
          role="alert"
          style={{
            fontSize: 12,
            padding: "8px 10px",
            borderRadius: 6,
            background: "rgba(239, 68, 68, 0.08)",
            border: "1px solid rgba(239, 68, 68, 0.3)",
            color: "#dc2626",
          }}
        >
          {error}
        </div>
      )}

      {/* Piece-level manual block selector */}
      {blocks.length > 0 && (
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: 5,
            fontSize: 12,
          }}
        >
          <span style={{ fontWeight: 600, opacity: 0.8 }}>
            Bloque de copy vinculado
          </span>
          <CopyBlockSelector
            blocks={blocks}
            value={pieceCopy?.blockKey ?? ""}
            disabled={analyzing || savingLink || isSyncing}
            onChange={handleManualBlockChange}
          />
          {pieceCopy?.linkReason && (
            <span style={{ fontSize: 11, opacity: 0.65 }}>
              {pieceCopy.linkReason}
            </span>
          )}
        </div>
      )}

      {/* Matrix rules (COPY primary + COMENTARIOS secondary, copy-only) */}
      {(rules.copyRuleLines.length > 0 || rules.commentRuleLines.length > 0) && (
        <section style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <h4
            style={{
              margin: 0,
              fontSize: 11,
              letterSpacing: "0.04em",
              opacity: 0.7,
            }}
          >
            REGLAS DE COPY · MATRIZ EXCEL
          </h4>
          {rules.copyRuleLines.length > 0 && (
            <div
              style={{
                fontSize: 12,
                padding: "8px 10px",
                borderRadius: 6,
                background: "rgba(148, 163, 184, 0.08)",
              }}
            >
              <strong
                style={{ fontSize: 11, display: "block", marginBottom: 3 }}
              >
                Columna COPY (principal)
              </strong>
              <div style={{ whiteSpace: "pre-wrap", lineHeight: 1.4 }}>
                {rules.copyRuleLines.join("\n")}
              </div>
            </div>
          )}
          {rules.commentRuleLines.length > 0 && (
            <div
              style={{
                fontSize: 12,
                padding: "8px 10px",
                borderRadius: 6,
                background: "rgba(148, 163, 184, 0.05)",
              }}
            >
              <strong
                style={{ fontSize: 11, display: "block", marginBottom: 3 }}
              >
                Columna COMENTARIOS (secundaria)
              </strong>
              <div
                style={{
                  whiteSpace: "pre-wrap",
                  lineHeight: 1.4,
                  opacity: 0.85,
                }}
              >
                {rules.commentRuleLines.join("\n")}
              </div>
            </div>
          )}
        </section>
      )}

      {/* Copy items with live char counters */}
      {pieceCopy && pieceCopy.items.length > 0 ? (
        <>
          <section style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <h4
              style={{
                margin: 0,
                fontSize: 11,
                letterSpacing: "0.04em",
                opacity: 0.7,
              }}
            >
              TEXTOS DEL COPY ({pieceCopy.items.length})
            </h4>
            {pieceCopy.items.map((item) => (
              <CopyItemCard key={item.id} item={item} rules={rules} />
            ))}
          </section>

          <section style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <h4
              style={{
                margin: 0,
                fontSize: 11,
                letterSpacing: "0.04em",
                opacity: 0.7,
              }}
            >
              REVISIÓN DE COPY
            </h4>
            <CopyFindingList
              findings={pieceCopy.qaFindings}
              qaStatus={pieceCopy.qaStatus}
              qaSummary={pieceCopy.qaSummary}
            />
          </section>
        </>
      ) : (
        !isSyncing && (
          <div
            style={{
              padding: 14,
              borderRadius: 8,
              border: "1px dashed rgba(148, 163, 184, 0.35)",
              fontSize: 12,
              opacity: 0.8,
              lineHeight: 1.5,
            }}
          >
            {blocks.length > 0 ? (
              <>
                Esta pieza no se vinculó automáticamente a ningún bloque de
                copy. Podés elegir uno en el selector de arriba.
              </>
            ) : (
              <>
                Esta campaña no tiene copies cargados todavía. Si agregaste una
                carpeta <strong>COPIES</strong> en Drive, usá{" "}
                <strong>Actualizar desde Drive</strong> en la barra superior
                para sincronizarlos.
              </>
            )}
          </div>
        )
      )}
    </div>
  );
}
