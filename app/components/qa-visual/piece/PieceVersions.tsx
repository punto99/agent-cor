"use client";

import { useRef, useState, type ChangeEvent } from "react";
import { useAction, useMutation } from "convex/react";
import {
  AlertCircle,
  Check,
  Layers,
  LoaderCircle,
  RotateCcw,
  Upload,
} from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { ReviewSession } from "@/app/hooks/qa-visual/use-review-session";
import { ClientAsks, VersionApprovals } from "./VersionTrail";
import { formatDateTime } from "@/app/lib/qa-visual/dates";

const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;

export function PieceVersions({ session }: { session: ReviewSession }) {
  const generateUploadUrl = useMutation(
    api.qaVisual.pieceVersions.generateUploadUrl,
  );
  const uploadNewVersion = useAction(
    api.qaVisual.pieceVersionUpload.uploadNewVersion,
  );
  const restoreVersion = useAction(
    api.qaVisual.pieceVersionUpload.restoreVersion,
  );
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [error, setError] = useState("");

  const nextVersion =
    (session.detail?.versions.length ?? session.piece.versions) + 1;
  const isPng = /\.png$/i.test(session.piece.filename);
  const isJpeg = /\.jpe?g$/i.test(session.piece.filename);
  const accept = isPng
    ? "image/png,.png"
    : isJpeg
      ? "image/jpeg,.jpg,.jpeg"
      : "image/png,image/jpeg,.png,.jpg,.jpeg";
  const formatHint = isPng ? "PNG" : isJpeg ? "JPEG" : "PNG o JPEG";

  async function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || !session.piece.pieceId) return;

    if (file.size <= 0) {
      setError("El archivo seleccionado está vacío.");
      return;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      setError("La imagen supera el tamaño máximo admitido (20 MB).");
      return;
    }

    setUploading(true);
    setError("");
    try {
      const postUrl = await generateUploadUrl({});
      const uploadResponse = await fetch(postUrl, {
        method: "POST",
        headers: { "Content-Type": file.type || "application/octet-stream" },
        body: file,
      });
      if (!uploadResponse.ok) {
        throw new Error("No se pudo transferir el archivo.");
      }
      const { storageId } = (await uploadResponse.json()) as {
        storageId: Id<"_storage">;
      };
      const result = await uploadNewVersion({
        pieceId: session.piece.pieceId,
        storageId,
      });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      session.setToast(
        `Nueva versión subida a Drive. Aparecerá como versión ${nextVersion} en unos segundos.`,
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "No se pudo subir la nueva versión. Intentá de nuevo.",
      );
    } finally {
      setUploading(false);
    }
  }

  async function handleRestore(
    versionId: Id<"qaVisualPieceVersions">,
    versionNumber: number,
    fileName: string,
  ) {
    const confirmed = window.confirm(
      `¿Restaurar la Versión ${versionNumber} del archivo "${fileName}" en Google Drive?\n\nSe volverán a subir los bytes originales de la Versión ${versionNumber} como versión actual y se intentará eliminar la versión más reciente del historial de Drive.`,
    );
    if (!confirmed) return;

    setRestoringId(versionId);
    setError("");
    try {
      const result = await restoreVersion({ pieceVersionId: versionId });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      session.setToast(
        result.deletedPreviousRevision
          ? `Versión ${result.restoredNumber} restaurada en Drive y revisión anterior eliminada. Sincronizando…`
          : `Versión ${result.restoredNumber} restaurada en Drive (la revisión anterior quedó como temporal). Sincronizando…`,
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "No se pudo restaurar la versión en Google Drive. Intentá de nuevo.",
      );
    } finally {
      setRestoringId(null);
    }
  }

  return (
    <div className="versions-panel">
      <div className="requirements-title">
        <span className="document-icon">
          <Layers size={21} />
        </span>
        <div>
          <h3>Versiones de la pieza</h3>
          <p>{session.piece.name}</p>
        </div>
      </div>
      <p className="versions-intro">
        Cada versión tiene su propio análisis de IA, aprobación del equipo y
        revisión del cliente. Un pedido de cambios se resuelve con una versión
        nueva: la anterior conserva su historia.
      </p>
      <ClientAsks asks={session.detail?.clientAsks ?? null} />
      {(session.detail?.versions ?? []).map((v) => {
        const isCurrent = session.detail?.currentVersionId === v.id;
        const isRestoring = restoringId === v.id;
        return (
          <div className="version-card-group" key={v.id}>
            <button
              className={`version-card ${session.version === v.number ? "active" : ""}`}
              onClick={() => session.changeVersion(v.number)}
            >
              <div>
                <strong>Versión {v.number}</strong>
                <span className="version-file" title={v.fileName}>
                  {v.fileName}
                </span>
                <small>{formatDateTime(v.at)}</small>
                <VersionApprovals version={v} />
              </div>
              {session.version === v.number && <Check size={14} />}
            </button>
            {session.detail?.currentVersionId && !isCurrent && (
              <button
                type="button"
                className="button secondary version-restore-button"
                disabled={uploading || restoringId !== null}
                onClick={() => void handleRestore(v.id, v.number, v.fileName)}
              >
                {isRestoring ? (
                  <>
                    <LoaderCircle size={13} className="state-progress-icon" />
                    Restaurando en Drive…
                  </>
                ) : (
                  <>
                    <RotateCcw size={13} />
                    Restaurar versión {v.number} en Drive
                  </>
                )}
              </button>
            )}
          </div>
        );
      })}
      {!session.detail && <p>Cargando versiones…</p>}
      {session.detail?.moreVersions && (
        <p>Se muestran las 200 versiones más recientes.</p>
      )}
      <section
        className="version-howto"
        aria-label="Cargar una versión corregida"
      >
        <h4>
          <Upload size={14} />
          Cargar una versión corregida
        </h4>
        <p className="version-upload-copy">
          Subí el archivo {formatHint} corregido acá: se guarda como nueva
          revisión en Google Drive (conservando la anterior) y aparece
          automáticamente como <b>versión {nextVersion}</b>.
        </p>
        {session.piece.pieceId && (
          <div className="version-upload-actions">
            <input
              ref={fileInputRef}
              type="file"
              accept={accept}
              className="sr-only"
              onChange={(e) => void handleFileChange(e)}
            />
            <button
              type="button"
              className="button primary version-upload-button"
              disabled={uploading || restoringId !== null}
              onClick={() => fileInputRef.current?.click()}
            >
              {uploading ? (
                <>
                  <LoaderCircle size={14} className="state-progress-icon" />
                  Subiendo a Drive…
                </>
              ) : (
                <>
                  <Upload size={14} />
                  Subir versión {nextVersion}
                </>
              )}
            </button>
            <span className="version-upload-hint">
              Formato {formatHint} · hasta 20 MB
            </span>
          </div>
        )}
        {error && (
          <p className="version-upload-error" role="alert">
            <AlertCircle size={14} />
            <span>{error}</span>
          </p>
        )}
        <details className="version-howto-manual">
          <summary>O subila manualmente desde Google Drive</summary>
          <ol>
            <li>
              En Drive, abrí el archivo y usá{" "}
              <b>Administrar versiones → Subir versión nueva</b>.
            </li>
            <li>
              Acá, tocá <b>Actualizar desde Drive</b>. Aparece como versión{" "}
              {nextVersion}, sin análisis ni aprobación.
            </li>
            <li>
              Analizala con <b>Volver a analizar esta versión</b> o con{" "}
              <b>Analizar piezas</b>.
            </li>
          </ol>
        </details>
      </section>
      <div className="info-note">
        <Layers size={16} />
        <span>
          Una imagen corregida tiene su propio análisis, aprobación del equipo y
          del cliente. Si la campaña ya se analizó, la versión nueva se analiza
          sola al incorporarse. Un cambio en el pedido conserva la decisión con
          una advertencia.
        </span>
      </div>
    </div>
  );
}
