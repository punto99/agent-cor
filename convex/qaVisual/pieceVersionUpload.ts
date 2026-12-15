"use node";

import { createHash } from "node:crypto";
import sharp from "sharp";
import { ConvexError, v } from "convex/values";
import { internal } from "../_generated/api";
import { action } from "../_generated/server";
import {
  DriveRequestError,
  deleteDriveRevision,
  downloadDriveRevision,
  getDriveFile,
  imageLimit,
  listDriveFileRevisions,
  updateDriveFileContent,
} from "./driveClient";

/** Access and availability errors keep their own message instead of reading as a Drive failure. */
function accessError(error: unknown): string | null {
  if (error instanceof ConvexError) {
    const data = error.data as unknown;
    if (typeof data === "string") return data;
    if (data && typeof data === "object" && "message" in data)
      return String((data as { message: unknown }).message);
  }
  if (error instanceof Error && /Acceso denegado|QA Visual no está habilitado/.test(error.message))
    return "No tenés acceso a esta pieza.";
  return null;
}

export type PieceVersionUploadResult =
  | { ok: true; driveVersion?: string }
  | { ok: false; error: string };

export type PieceVersionRestoreResult =
  | {
      ok: true;
      restoredNumber: number;
      deletedPreviousRevision: boolean;
      driveVersion?: string;
    }
  | { ok: false; error: string };

/**
 * Validates an uploaded PNG/JPEG image from temporary Convex Storage, pushes it to Google Drive
 * as a new revision of the existing piece file (preserving Drive's version history), cleans up
 * the temporary blob, and queues a campaign sync so the new version appears automatically.
 */
export const uploadNewVersion = action({
  args: {
    pieceId: v.id("qaVisualPieces"),
    storageId: v.id("_storage"),
  },
  handler: async (
    ctx,
    { pieceId, storageId },
  ): Promise<PieceVersionUploadResult> => {
    // The temporary upload is deleted only for someone allowed to upload to this piece, and only
    // when it is a fresh image upload: a storage id is never a way to delete another file.
    let ownsUpload = false;
    try {
      const target = await ctx.runQuery(
        internal.qaVisual.pieceVersions.uploadTarget,
        { pieceId },
      );
      ownsUpload = Boolean(
        await ctx.runQuery(internal.qaVisual.pieceVersions.freshImageUpload, {
          storageId,
        }),
      );
      if (!target) {
        return {
          ok: false,
          error: "La pieza ya no está disponible en esta campaña.",
        };
      }

      const blob = await ctx.storage.get(storageId);
      if (!blob || blob.size <= 0) {
        return { ok: false, error: "El archivo está vacío o no se pudo leer." };
      }
      if (blob.size > imageLimit) {
        return {
          ok: false,
          error: "La imagen supera el tamaño máximo admitido (20 MB).",
        };
      }

      const bytes = Buffer.from(await blob.arrayBuffer());
      let format: string | undefined;
      try {
        const meta = await sharp(bytes, {
          limitInputPixels: 32_000_000,
        }).metadata();
        if (!meta.width || !meta.height) {
          return {
            ok: false,
            error: "El archivo no es una imagen PNG o JPEG válida.",
          };
        }
        format = meta.format;
      } catch (err) {
        const msg = err instanceof Error ? err.message : "";
        if (/pixel|limit/i.test(msg)) {
          return {
            ok: false,
            error: "La imagen supera el límite admitido de 32 megapíxeles.",
          };
        }
        return {
          ok: false,
          error: "El archivo no es una imagen PNG o JPEG válida.",
        };
      }

      if (format !== "png" && format !== "jpeg") {
        return {
          ok: false,
          error: "Solo se admiten imágenes en formato PNG o JPEG.",
        };
      }

      const expectsPng = /\.png$/i.test(target.fileName);
      const expectsJpeg = /\.jpe?g$/i.test(target.fileName);
      if (expectsPng && format !== "png") {
        return {
          ok: false,
          error:
            "Esta pieza es PNG. Subí la versión corregida en formato PNG para mantener la extensión en Drive.",
        };
      }
      if (expectsJpeg && format !== "jpeg") {
        return {
          ok: false,
          error:
            "Esta pieza es JPEG. Subí la versión corregida en formato JPG/JPEG para mantener la extensión en Drive.",
        };
      }

      const driveFile = await getDriveFile(target.driveFileId);
      if (!driveFile || driveFile.trashed) {
        return {
          ok: false,
          error:
            "El archivo ya no está disponible en Google Drive. Actualizá desde Drive para revisar la carpeta.",
        };
      }
      if (!driveFile.capabilities?.canEdit) {
        return {
          ok: false,
          error:
            "La cuenta de servicio solo tiene permiso de lectura sobre este archivo en Drive. Compartí la carpeta como Editor para subir versiones desde QA Visual.",
        };
      }

      const uploadedMd5 = createHash("md5").update(bytes).digest("hex");
      if (driveFile.md5Checksum && driveFile.md5Checksum === uploadedMd5) {
        return {
          ok: false,
          error: "Esta imagen es idéntica a la versión actual en Drive.",
        };
      }

      const mimeType = format === "png" ? "image/png" : "image/jpeg";
      const updated = await updateDriveFileContent(
        { ...driveFile, mimeType },
        bytes,
        driveFile.version,
      );

      await ctx.runMutation(
        internal.qaVisual.pieceVersions.triggerSyncAfterUpload,
        { campaignId: target.campaignId },
      );

      return { ok: true, driveVersion: updated.version };
    } catch (error) {
      if (error instanceof DriveRequestError) {
        if (error.status === 403) {
          return {
            ok: false,
            error:
              "Google Drive rechazó la escritura. Verificá que la cuenta de servicio tenga permiso de Editor.",
          };
        }
        if (error.status === 409) {
          return {
            ok: false,
            error:
              "El archivo cambió en Drive mientras subías esta versión. Actualizá desde Drive e intentá de nuevo.",
          };
        }
      }
      const denied = accessError(error);
      if (denied) return { ok: false, error: denied };
      console.error("QA Visual: error al subir nueva versión a Drive", error);
      return {
        ok: false,
        error:
          "No se pudo subir la nueva versión a Google Drive. Intentá de nuevo en unos segundos.",
      };
    } finally {
      if (ownsUpload) await ctx.storage.delete(storageId).catch(() => {});
    }
  },
});

/**
 * Restores a previous version of the EXACT same Drive file by downloading its original bytes
 * from Google Drive's revision history (matched strictly by md5Checksum), re-uploading them as
 * the current head revision, attempting to delete the replaced head revision, and queuing a sync.
 */
export const restoreVersion = action({
  args: {
    pieceVersionId: v.id("qaVisualPieceVersions"),
  },
  handler: async (
    ctx,
    { pieceVersionId },
  ): Promise<PieceVersionRestoreResult> => {
    try {
      const target = await ctx.runQuery(
        internal.qaVisual.pieceVersions.restoreTarget,
        { pieceVersionId },
      );
      if (!target) {
        return {
          ok: false,
          error: "La versión ya no está disponible en esta campaña.",
        };
      }
      if ("alreadyCurrent" in target && target.alreadyCurrent) {
        return {
          ok: false,
          error: "Esta versión ya es la versión actual de la pieza.",
        };
      }
      if ("differentDriveFile" in target && target.differentDriveFile) {
        return {
          ok: false,
          error:
            "Esa versión pertenece a otro archivo de Drive y no se puede restaurar sobre este.",
        };
      }

      const driveFile = await getDriveFile(target.driveFileId);
      if (!driveFile || driveFile.trashed) {
        return {
          ok: false,
          error:
            "El archivo ya no está disponible en Google Drive. Actualizá desde Drive para revisar la carpeta.",
        };
      }
      if (!driveFile.capabilities?.canEdit) {
        return {
          ok: false,
          error:
            "La cuenta de servicio solo tiene permiso de lectura sobre este archivo en Drive. Compartí la carpeta como Editor para restaurar versiones.",
        };
      }
      if (
        driveFile.md5Checksum &&
        driveFile.md5Checksum === target.targetContentHash
      ) {
        await ctx.runMutation(
          internal.qaVisual.pieceVersions.triggerSyncAfterUpload,
          { campaignId: target.campaignId },
        );
        return {
          ok: true,
          restoredNumber: target.targetNumber,
          deletedPreviousRevision: false,
          driveVersion: driveFile.version,
        };
      }

      const revisions = await listDriveFileRevisions(target.driveFileId);
      // Match strictly by md5Checksum so we never restore the wrong revision.
      const matchingRevision = [...revisions]
        .reverse()
        .find(
          (rev) =>
            rev.md5Checksum && rev.md5Checksum === target.targetContentHash,
        );
      if (!matchingRevision) {
        return {
          ok: false,
          error:
            "Google Drive ya no conserva los bytes originales de esta versión en su historial de revisiones.",
        };
      }

      const currentHeadRevision = [...revisions]
        .reverse()
        .find(
          (rev) =>
            rev.id !== matchingRevision.id &&
            (!driveFile.md5Checksum ||
              rev.md5Checksum === driveFile.md5Checksum),
        );

      const bytes = await downloadDriveRevision(
        target.driveFileId,
        matchingRevision.id,
        imageLimit,
        target.targetContentHash,
      );

      const mimeType =
        matchingRevision.mimeType ||
        driveFile.mimeType ||
        (/\.png$/i.test(target.fileName) ? "image/png" : "image/jpeg");

      const updated = await updateDriveFileContent(
        { ...driveFile, mimeType },
        bytes,
        driveFile.version,
      );

      let deletedPreviousRevision = false;
      if (currentHeadRevision) {
        try {
          await deleteDriveRevision(target.driveFileId, currentHeadRevision.id);
          deletedPreviousRevision = true;
        } catch (err) {
          // Non-owners on personal My Drive files may not be allowed to delete older revisions;
          // the file itself is already restored to the exact original bytes of targetNumber.
          console.warn(
            "QA Visual: se restauró la versión pero Drive no permitió borrar la revisión anterior",
            err,
          );
        }
      }

      await ctx.runMutation(
        internal.qaVisual.pieceVersions.triggerSyncAfterUpload,
        { campaignId: target.campaignId },
      );

      return {
        ok: true,
        restoredNumber: target.targetNumber,
        deletedPreviousRevision,
        driveVersion: updated.version,
      };
    } catch (error) {
      if (error instanceof DriveRequestError) {
        if (error.status === 403) {
          return {
            ok: false,
            error:
              "Google Drive rechazó la operación (403). Es posible que el propietario restrinja el acceso a revisiones anteriores.",
          };
        }
        if (error.status === 409) {
          return {
            ok: false,
            error:
              "El archivo cambió en Drive mientras se restauraba la versión. Actualizá desde Drive e intentá de nuevo.",
          };
        }
      }
      const denied = accessError(error);
      if (denied) return { ok: false, error: denied };
      console.error("QA Visual: error al restaurar versión en Drive", error);
      return {
        ok: false,
        error:
          "No se pudo restaurar la versión anterior en Google Drive. Intentá de nuevo en unos segundos.",
      };
    }
  },
});
