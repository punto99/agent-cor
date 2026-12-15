import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useMutation } from "convex/react";
import {
  AlertCircle,
  Archive,
  ArchiveRestore,
  ArrowRight,
  Check,
  FileSpreadsheet,
  FolderOpen,
  LoaderCircle,
  MoreVertical,
  RefreshCw,
  RotateCcw,
  Trash2,
} from "lucide-react";
import { api } from "@/convex/_generated/api";
import {
  campaignDate,
  campaignError,
  type CampaignCardData,
} from "@/app/lib/qa-visual/campaign-model";
import { useCampaignSummary } from "@/app/hooks/qa-visual/use-campaign-summary";
import {
  importStages,
  importStageLabels,
} from "@/convex/qaVisual/model/importProgress";
import { PIECE_STAGES } from "@/app/lib/qa-visual/piece-filters";
import { STAGE_TONES } from "@/app/components/qa-visual/campaign/PieceStatusOverview";

const TRASH_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

function daysLeftInTrash(trashedAt?: number) {
  if (!trashedAt) return TRASH_DAYS;
  const elapsed = Date.now() - trashedAt;
  return Math.max(0, Math.ceil((TRASH_DAYS * DAY_MS - elapsed) / DAY_MS));
}

export function CampaignCard({
  campaign,
  onChooseSources,
  onActionNotice,
}: {
  campaign: CampaignCardData;
  onChooseSources: (
    campaign: CampaignCardData,
    initialStep?: "sources" | "pieces",
  ) => void;
  onActionNotice?: (message: string) => void;
}) {
  const summary = useCampaignSummary(campaign);
  const refresh = useMutation(api.qaVisual.campaignSnapshots.refresh);
  const archiveCampaign = useMutation(api.qaVisual.campaignLifecycle.archive);
  const unarchiveCampaign = useMutation(
    api.qaVisual.campaignLifecycle.unarchive,
  );
  const trashCampaign = useMutation(api.qaVisual.campaignLifecycle.trash);
  const restoreCampaign = useMutation(api.qaVisual.campaignLifecycle.restore);
  const purgeNow = useMutation(api.qaVisual.campaignLifecycle.purgeNow);
  const [retrying, setRetrying] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [error, setError] = useState("");
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    function onPointerDown(event: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setMenuOpen(false);
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setMenuOpen(false);
    }
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [menuOpen]);

  const archived = campaign.status === "archived";
  const trashed = campaign.status === "trashed";
  const inactive = archived || trashed;
  const importing = !inactive && (campaign.syncing || retrying);
  const failed = !importing && !inactive && Boolean(campaign.syncError);
  const needsSources = failed && campaign.needsSources;
  const analyzing = campaign.analyzing && !inactive;
  // §5.5: a new campaign opens only when every piece is linked or excluded.
  const mappingLocked =
    !inactive && !importing && !failed && campaign.mapping.locked;
  const unlinked = campaign.mapping.unmapped;
  const daysLeft = trashed ? daysLeftInTrash(campaign.trashedAt) : undefined;
  const stage = Math.max(
    0,
    importStages.indexOf(campaign.importStage ?? "listing"),
  );
  const tone = trashed
    ? "warning"
    : archived
      ? "neutral"
      : importing
        ? "primary"
        : needsSources || mappingLocked
          ? "warning"
          : failed
            ? "danger"
            : analyzing
              ? "primary"
              : "neutral";
  const label = trashed
    ? "En papelera"
    : archived
      ? "Archivada"
      : importing
        ? "Importando"
        : needsSources || mappingLocked
          ? "Requiere acción"
          : failed
            ? "No se pudo actualizar"
            : analyzing
              ? `Analizando${summary ? ` · ${summary.done} de ${summary.pieces}` : ""}`
              : summary?.pieces
                ? summary.done === summary.pieces
                  ? "Análisis completo"
                  : "Lista para revisar"
                : summary
                  ? "Sin piezas"
                  : "Cargando…";
  const Icon = trashed
    ? Trash2
    : archived
      ? Archive
      : importing || analyzing
        ? LoaderCircle
        : failed || mappingLocked
          ? AlertCircle
          : Check;

  async function runLifecycleAction(
    fn: () => Promise<string>,
  ) {
    if (actionBusy) return;
    setMenuOpen(false);
    setActionBusy(true);
    setError("");
    try {
      const msg = await fn();
      onActionNotice?.(msg);
    } catch (cause) {
      setError(campaignError(cause));
    } finally {
      setActionBusy(false);
    }
  }

  async function retry() {
    setRetrying(true);
    setError("");
    try {
      await refresh({ campaignId: campaign._id });
    } catch (cause) {
      setError(campaignError(cause));
    } finally {
      setRetrying(false);
    }
  }

  return (
    <li className="qa-campaign-card" aria-label={campaign.name}>
      <div className="qc-card-top">
        <span className="qc-folder-icon">
          <FolderOpen size={20} aria-hidden />
        </span>
        <div className="qc-card-top-right">
          <span className={`qc-chip ${tone}`}>
            <Icon
              size={12}
              className={importing || analyzing ? "qc-spin" : undefined}
              aria-hidden
            />
            {label}
          </span>
          <div className="qc-card-menu" ref={menuRef}>
            <button
              type="button"
              className="qc-card-menu-trigger"
              aria-label={`Opciones de ${campaign.name}`}
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              disabled={actionBusy}
              onClick={() => setMenuOpen((prev) => !prev)}
            >
              {actionBusy ? (
                <LoaderCircle size={15} className="qc-spin" aria-hidden />
              ) : (
                <MoreVertical size={15} aria-hidden />
              )}
            </button>
            {menuOpen && (
              <div className="qc-card-menu-popover" role="menu">
                {campaign.status === "active" && (
                  <>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() =>
                        void runLifecycleAction(async () => {
                          await archiveCampaign({ campaignId: campaign._id });
                          return `Se archivó «${campaign.name}».`;
                        })
                      }
                    >
                      <Archive size={14} aria-hidden />
                      Archivar campaña
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      className="danger"
                      onClick={() =>
                        void runLifecycleAction(async () => {
                          await trashCampaign({ campaignId: campaign._id });
                          return `«${campaign.name}» se movió a la papelera (se conserva 30 días).`;
                        })
                      }
                    >
                      <Trash2 size={14} aria-hidden />
                      Eliminar campaña
                    </button>
                  </>
                )}
                {archived && (
                  <>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() =>
                        void runLifecycleAction(async () => {
                          await unarchiveCampaign({ campaignId: campaign._id });
                          return `Se restauró «${campaign.name}» a Activas.`;
                        })
                      }
                    >
                      <ArchiveRestore size={14} aria-hidden />
                      Restaurar a activas
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      className="danger"
                      onClick={() =>
                        void runLifecycleAction(async () => {
                          await trashCampaign({ campaignId: campaign._id });
                          return `«${campaign.name}» se movió a la papelera (se conserva 30 días).`;
                        })
                      }
                    >
                      <Trash2 size={14} aria-hidden />
                      Eliminar campaña
                    </button>
                  </>
                )}
                {trashed && (
                  <>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() =>
                        void runLifecycleAction(async () => {
                          const res = await restoreCampaign({
                            campaignId: campaign._id,
                          });
                          return `Se restauró «${res.name}» a ${res.status === "archived" ? "Archivadas" : "Activas"}.`;
                        })
                      }
                    >
                      <RotateCcw size={14} aria-hidden />
                      Restaurar campaña
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      className="danger"
                      onClick={() => {
                        setMenuOpen(false);
                        const ok = window.confirm(
                          `¿Eliminar definitivamente «${campaign.name}»?\n\nSe borrarán todos los análisis, comentarios e imágenes guardadas en QA Visual. Los archivos de Google Drive no se modifican. Esta acción no se puede deshacer.`,
                        );
                        if (!ok) return;
                        void runLifecycleAction(async () => {
                          await purgeNow({ campaignId: campaign._id });
                          return `Se inició la eliminación definitiva de «${campaign.name}».`;
                        });
                      }}
                    >
                      <Trash2 size={14} aria-hidden />
                      Eliminar definitivamente
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
      <div>
        <h2>{campaign.name}</h2>
        <p className="qc-meta">
          {failed && campaign.lastSyncedAt
            ? "Datos visibles del "
            : "Google Drive · " +
              (campaign.lastSyncedAt ? "actualizada " : "agregada ")}
          <time
            dateTime={new Date(
              campaign.lastSyncedAt ?? campaign.createdAt,
            ).toISOString()}
          >
            {campaignDate(campaign.lastSyncedAt ?? campaign.createdAt)}
          </time>
        </p>
      </div>
      {importing ? (
        <>
          <div
            className="qc-indeterminate"
            role="progressbar"
            aria-label="Importando campaña"
          />
          <ol className="qc-import-steps" aria-label="Etapas de importación">
            {importStageLabels.map((name, index) => (
              <li
                key={name}
                className={
                  index < stage ? "done" : index === stage ? "current" : ""
                }
                aria-current={index === stage ? "step" : undefined}
              >
                {index < stage && <Check size={12} aria-hidden />}
                {name}
              </li>
            ))}
          </ol>
          <p className="qc-help">
            {campaign.imported
              ? "La última importación sigue disponible mientras se actualiza."
              : "Podés abrir la campaña cuando termine. Las imágenes se preparan después, sin bloquear el editor."}
          </p>
        </>
      ) : failed ? (
        <div className={`qc-callout ${needsSources ? "warning" : "danger"}`}>
          {needsSources ? (
            <FileSpreadsheet size={16} aria-hidden />
          ) : (
            <AlertCircle size={16} aria-hidden />
          )}
          <div>
            <strong>
              {needsSources
                ? "Elegí las fuentes de esta campaña"
                : "No se pudo completar la importación"}
            </strong>
            <p>{campaign.syncError}</p>
            {campaign.imported && (
              <p>Mientras tanto se muestra la última importación.</p>
            )}
          </div>
        </div>
      ) : mappingLocked ? (
        <div className="qc-callout warning">
          <FileSpreadsheet size={16} aria-hidden />
          <div>
            <strong>
              {unlinked}{" "}
              {unlinked === 1
                ? "pieza no se puede vincular"
                : "piezas no se pueden vincular"}{" "}
              con el CSV o la matriz
            </strong>
            <p>
              El editor se habilita cuando cada pieza tenga su fila en el CSV y
              su pedido en la matriz, o cuando la excluyas del análisis.
            </p>
          </div>
        </div>
      ) : summary ? (
        <>
          {/* Stages up to the client's final approval; AI validation is a separate line. */}
          <div
            className="qc-progress qc-stages"
            role="img"
            aria-label={PIECE_STAGES.map((s) => `${summary.stages[s.key]} ${s.label.toLowerCase()}`).join(", ")}
          >
            {PIECE_STAGES.map((s) =>
              summary.stages[s.key] ? (
                <span
                  key={s.key}
                  className={`stage-${STAGE_TONES[s.key]}`}
                  style={{ flexGrow: summary.stages[s.key] }}
                  title={`${summary.stages[s.key]} · ${s.label}`}
                />
              ) : null,
            )}
          </div>
          <dl className="qc-stats">
            <div>
              <dt>piezas</dt>
              <dd>{summary.pieces}</dd>
            </div>
            <div className="client">
              <dt>enviadas al cliente</dt>
              <dd>
                {summary.stages.sent + summary.stages.viewed + summary.stages.clientChanges + summary.stages.final}
              </dd>
            </div>
            <div className={summary.stages.clientChanges ? "danger" : ""}>
              <dt>pidió cambios</dt>
              <dd>{summary.stages.clientChanges}</dd>
            </div>
            <div className="final">
              <dt>aprobación final</dt>
              <dd>
                {summary.stages.final}
                <small>/{summary.pieces}</small>
              </dd>
            </div>
          </dl>
          <p className="qc-ai-line">
            <span>IA</span>
            <b className="success">{summary.validated}</b> validadas
            <i>·</i>
            <b className="warning">{summary.findings}</b> con hallazgos
            <i>·</i>
            <b>{summary.stages.ready}</b> listas para enviar
          </p>
          {unlinked > 0 && !archived && (
            <p className="qc-mapping-line">
              <AlertCircle size={12} aria-hidden />
              {unlinked} {unlinked === 1 ? "pieza nueva" : "piezas nuevas"} sin
              vincular: no se analizan hasta resolverlas.
              <button
                type="button"
                className="qc-link-button"
                onClick={() => onChooseSources(campaign, "pieces")}
              >
                Resolver
              </button>
            </p>
          )}
        </>
      ) : (
        <p className="qc-help" role="status">
          Cargando resumen…
        </p>
      )}
      {error && (
        <p className="qc-error" role="alert">
          {error}
        </p>
      )}
      <div className="qc-card-footer">
        <span className="qc-muted">
          {trashed
            ? daysLeft === 0
              ? "Se elimina definitivamente hoy"
              : daysLeft === 1
                ? "Se elimina definitivamente en 1 día"
                : `Se elimina definitivamente en ${daysLeft} días`
            : importing && campaign.importImages !== undefined
              ? `${campaign.importImages} imágenes encontradas`
              : failed
                ? campaign.imported && summary
                  ? `${summary.pieces} piezas · ${summary.validated} validadas`
                  : "Sin importación lista"
                : summary
                  ? `${summary.notices} ${summary.notices === 1 ? "aviso" : "avisos"} de fuente`
                  : ""}
        </span>
        {trashed ? (
          <button
            type="button"
            className="qc-button secondary small"
            disabled={actionBusy}
            onClick={() =>
              void runLifecycleAction(async () => {
                const res = await restoreCampaign({ campaignId: campaign._id });
                return `Se restauró «${res.name}» a ${res.status === "archived" ? "Archivadas" : "Activas"}.`;
              })
            }
          >
            <RotateCcw size={13} aria-hidden />
            Restaurar
          </button>
        ) : needsSources || mappingLocked ? (
          <button
            className="qc-button secondary small"
            onClick={() => onChooseSources(campaign)}
          >
            {mappingLocked ? "Resolver mapeo" : "Elegir fuentes"}
          </button>
        ) : failed ? (
          <button
            className="qc-button secondary small"
            onClick={retry}
            disabled={retrying}
          >
            <RefreshCw size={14} aria-hidden />
            Reintentar
          </button>
        ) : !inactive && campaign.imported && !campaign.mapping.locked ? (
          <Link
            className="qc-review-link"
            href={`/workspace/qa-visual/${campaign._id}`}
            prefetch={false}
          >
            {importing ? "Abrir última revisión" : "Abrir revisión"}
            <ArrowRight size={14} aria-hidden />
          </Link>
        ) : null}
      </div>
      {failed && campaign.imported && !campaign.mapping.locked && (
        <Link
          className="qc-review-link"
          href={`/workspace/qa-visual/${campaign._id}`}
          prefetch={false}
        >
          Abrir última revisión
          <ArrowRight size={14} aria-hidden />
        </Link>
      )}
    </li>
  );
}
