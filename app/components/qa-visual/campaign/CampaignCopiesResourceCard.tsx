"use client";

import { useState } from "react";
import { useAction, useQuery } from "convex/react";
import {
  AlertTriangle,
  CheckCircle2,
  FileText,
  Loader2,
  RefreshCw,
  Upload,
} from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";

/**
 * Copies document of the campaign. Each import fills only the empty cells of the CSV's COPY
 * column; replacing what is already written is a separate action the person confirms.
 */
export function CampaignCopiesResourceCard({
  campaignId,
}: {
  campaignId: string;
}) {
  const typedCampaignId = campaignId as Id<"qaVisualCampaigns">;
  const data = useQuery(api.qaVisual.copies.listForCampaign, {
    campaignId: typedCampaignId,
  });
  const syncFromDrive = useAction(api.qaVisual.copiesActions.syncFromDrive);
  const [busy, setBusy] = useState<"sync" | "write" | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  if (data === undefined || data === null) return null;

  const { copiesSync, blocks, hasCopiesSelection } = data;
  const docName = copiesSync?.docName ?? blocks[0]?.sourceFileName ?? null;

  if (!hasCopiesSelection && !copiesSync && blocks.length === 0) {
    return (
      <div className="resource-card">
        <span className="document-icon">
          <FileText size={20} />
        </span>
        <div>
          <strong>Copies de la campaña</strong>
          <span>DOCX · COPIES (opcional)</span>
        </div>
        <p>No configurado</p>
      </div>
    );
  }

  const isSyncing = copiesSync?.status === "syncing" || busy !== null;
  const isWarning = copiesSync?.status === "warning";
  const isError = copiesSync?.status === "error" || Boolean(actionError);
  const isReady = copiesSync?.status === "ready";
  const showRetry =
    !isSyncing &&
    (isWarning ||
      isError ||
      (hasCopiesSelection && !copiesSync && blocks.length === 0));
  const canWriteCsv = !isSyncing && isReady && blocks.length > 0;

  async function run(kind: "sync" | "write") {
    if (
      kind === "write" &&
      !window.confirm(
        "Se va a reemplazar la columna COPY del CSV de producción en Google Drive con el texto actual de los copies, también en las filas que ya tienen texto (Drive guarda la versión anterior). ¿Continuar?",
      )
    )
      return;
    setBusy(kind);
    setActionError(null);
    try {
      await syncFromDrive({
        campaignId: typedCampaignId,
        writeToCsv: kind === "write",
      });
    } catch (e) {
      setActionError(
        e instanceof Error ? e.message : "No se pudieron sincronizar los copies.",
      );
    } finally {
      setBusy(null);
    }
  }

  const statusStyle = { display: "flex", alignItems: "flex-start", gap: 6, fontSize: 12 } as const;
  return (
    <div className="resource-card">
      <span className="document-icon">
        <FileText size={20} />
      </span>
      <div>
        <strong>Copies de la campaña</strong>
        <span>DOCX · COPIES</span>
      </div>
      <p>{docName ?? "Documento de copies"}</p>

      <section style={{ width: "100%", display: "flex", flexDirection: "column", gap: 8 }}>
        {isSyncing && (
          <div role="status" style={{ ...statusStyle, alignItems: "center", opacity: 0.85 }}>
            <Loader2 size={13} className="spin" />
            <span>
              {busy === "write"
                ? "Reescribiendo la columna COPY en el CSV…"
                : "Sincronizando copies de la campaña…"}
            </span>
          </div>
        )}

        {!isSyncing && isReady && copiesSync?.message && (
          <div style={{ ...statusStyle, color: "#16a34a" }}>
            <CheckCircle2 size={13} style={{ flexShrink: 0, marginTop: 2 }} />
            <span>{copiesSync.message}</span>
          </div>
        )}

        {!isSyncing && (isWarning || isError) && (
          <div
            role={isError ? "alert" : "status"}
            style={{
              ...statusStyle,
              padding: "7px 9px",
              borderRadius: 6,
              background: isError ? "rgba(239, 68, 68, 0.08)" : "rgba(234, 179, 8, 0.08)",
              border: `1px solid ${isError ? "rgba(239, 68, 68, 0.3)" : "rgba(234, 179, 8, 0.3)"}`,
              color: isError ? "#ef4444" : "inherit",
            }}
          >
            <AlertTriangle size={13} style={{ flexShrink: 0, marginTop: 2 }} />
            <span>{actionError ?? copiesSync?.message}</span>
          </div>
        )}

        {(showRetry || canWriteCsv) && (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            {showRetry && (
              <button
                type="button"
                className="button secondary"
                onClick={() => void run("sync")}
                style={{ height: 30, width: "100%", fontSize: 11, padding: "0 8px", gap: 5 }}
              >
                <RefreshCw size={12} />
                {isWarning || isError ? "Reintentar sincronización" : "Sincronizar copies"}
              </button>
            )}
            {canWriteCsv && (
              <button
                type="button"
                className="button secondary"
                onClick={() => void run("write")}
                title="Reemplaza la columna COPY del CSV de producción en Drive con el texto actual de los copies. Cada importación ya completa sola las celdas vacías."
                style={{ height: 30, width: "100%", fontSize: 11, padding: "0 8px", gap: 5 }}
              >
                <Upload size={12} />
                Reescribir copies en el CSV
              </button>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
