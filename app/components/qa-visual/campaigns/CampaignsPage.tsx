"use client";

import { useState } from "react";
import { usePaginatedQuery, useQuery } from "convex/react";
import {
  Archive,
  FolderOpen,
  Info,
  LoaderCircle,
  Plus,
  ScanLine,
  Trash2,
} from "lucide-react";
import { api } from "@/convex/_generated/api";
import { useWorkspaceTabState } from "@/app/contexts/WorkspaceContext";
import type { CampaignCardData } from "@/app/lib/qa-visual/campaign-model";
import { CampaignCard } from "./CampaignCard";
import { CampaignForm, type CampaignDraft } from "./CampaignForm";
import { DraftList } from "./DraftList";
import "./campaigns.css";

export function CampaignsPage() {
  const [tabState, setTabState] = useWorkspaceTabState("qaVisual");
  const tab = tabState.tab;
  const setTab = (value: "active" | "archived" | "trashed") =>
    setTabState({ tab: value });
  const {
    results: campaigns,
    status,
    loadMore,
  } = usePaginatedQuery(
    api.qaVisual.campaigns.list,
    { status: tab },
    { initialNumItems: 12 },
  );
  const counts = useQuery(api.qaVisual.campaigns.counts, {});
  const drafts = useQuery(api.qaVisual.campaigns.drafts, {});
  const [dialog, setDialog] = useState<
    | "new"
    | { campaign: CampaignCardData; step?: "sources" | "pieces" }
    | { draft: CampaignDraft }
    | null
  >(null);
  const [notice, setNotice] = useState("");
  const adding = dialog === "new" || (!!dialog && "draft" in dialog);

  function openForm() {
    setNotice("");
    setDialog("new");
  }

  return (
    <div className="qa-campaigns">
      <header className="qc-page-header">
        <div>
          <div className="qc-eyebrow">
            <ScanLine size={14} aria-hidden />
            QA Visual
          </div>
          <h1>Campañas</h1>
          <p>Abrí una campaña para revisar sus piezas y resultados.</p>
        </div>
        <button
          className="qc-button primary"
          onClick={openForm}
          aria-haspopup="dialog"
        >
          <Plus size={16} aria-hidden />
          Agregar campaña
        </button>
      </header>
      <main className="qc-page-body">
        {notice && (
          <p role="status" className="qc-page-notice">
            {notice}
          </p>
        )}
        <div
          className="qc-segmented"
          role="group"
          aria-label="Estado de las campañas"
        >
          {(["active", "archived", "trashed"] as const).map((value) => {
            const count = counts?.[value];
            return (
              <button
                key={value}
                aria-pressed={tab === value}
                onClick={() => setTab(value)}
              >
                {value === "active"
                  ? "Activas"
                  : value === "archived"
                    ? "Archivadas"
                    : "Papelera"}{" "}
                · {count ? `${count.value}${count.more ? "+" : ""}` : "…"}
              </button>
            );
          })}
        </div>
        {tab === "trashed" && (
          <div className="qc-trash-banner" role="note">
            <Info size={16} aria-hidden />
            <p>
              Las campañas en la papelera se guardan durante <b>30 días</b> y
              luego se eliminan definitivamente junto con sus análisis e
              imágenes en QA Visual (Google Drive no se modifica). Podés
              restaurarlas antes de ese plazo.
            </p>
          </div>
        )}
        {tab === "active" && drafts && drafts.length > 0 && (
          <DraftList
            drafts={drafts}
            onContinue={(draft) => {
              setNotice("");
              setDialog({ draft });
            }}
            onDiscarded={(name) => setNotice(`Se descartó ${name}.`)}
          />
        )}
        {status === "LoadingFirstPage" ? (
          <p role="status" className="qc-loading">
            <LoaderCircle size={16} className="qc-spin" aria-hidden />
            Cargando campañas…
          </p>
        ) : campaigns.length ? (
          <ul
            className="qc-cards"
            aria-label={
              tab === "active"
                ? "Campañas activas"
                : tab === "archived"
                  ? "Campañas archivadas"
                  : "Campañas en la papelera"
            }
          >
            {campaigns.map((campaign) => (
              <CampaignCard
                key={campaign._id}
                campaign={campaign}
                onChooseSources={(chosen, step) =>
                  setDialog({ campaign: chosen, step })
                }
                onActionNotice={(msg) => setNotice(msg)}
              />
            ))}
          </ul>
        ) : (
          <section className="qc-empty">
            <span className="qc-folder-icon">
              {tab === "active" ? (
                <FolderOpen size={22} aria-hidden />
              ) : tab === "archived" ? (
                <Archive size={22} aria-hidden />
              ) : (
                <Trash2 size={22} aria-hidden />
              )}
            </span>
            <h2>
              {tab === "active"
                ? "Todavía no hay campañas activas"
                : tab === "archived"
                  ? "No hay campañas archivadas"
                  : "La papelera está vacía"}
            </h2>
            <p>
              {tab === "active"
                ? "Agregá una carpeta de Google Drive para empezar a revisar sus piezas."
                : tab === "archived"
                  ? "Las campañas archivadas aparecerán acá."
                  : "Las campañas que elimines se guardarán acá durante 30 días antes de borrarse definitivamente."}
            </p>
            {tab === "active" && (
              <button
                className="qc-button secondary"
                onClick={openForm}
                aria-haspopup="dialog"
              >
                Agregar primera campaña
              </button>
            )}
          </section>
        )}
        {(status === "CanLoadMore" || status === "LoadingMore") && (
          <div className="qc-load-more">
            <button
              className="qc-button secondary"
              disabled={status === "LoadingMore"}
              onClick={() => loadMore(12)}
            >
              {status === "LoadingMore" ? (
                <>
                  <LoaderCircle size={16} className="qc-spin" aria-hidden />
                  Cargando…
                </>
              ) : (
                "Ver más campañas"
              )}
            </button>
          </div>
        )}
      </main>
      {dialog && (
        <CampaignForm
          campaign={
            typeof dialog === "object" && "campaign" in dialog
              ? dialog.campaign
              : undefined
          }
          initialStep={
            typeof dialog === "object" && "campaign" in dialog
              ? dialog.step
              : undefined
          }
          draft={
            typeof dialog === "object" && "draft" in dialog
              ? dialog.draft
              : undefined
          }
          onClose={() => setDialog(null)}
          onCreated={(name) => {
            setNotice(
              adding
                ? `Se agregó la campaña ${name}. La importación está en curso.`
                : `Se guardaron las fuentes de ${name}. La importación está en curso.`,
            );
            setTab("active");
            setDialog(null);
          }}
        />
      )}
    </div>
  );
}
