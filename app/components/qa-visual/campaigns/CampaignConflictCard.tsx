"use client";

import { AlertCircle, ArchiveRestore, RotateCcw, Trash2 } from "lucide-react";

export type CampaignFolderConflict = {
  status: "archived" | "trashed";
  name: string;
};

export function CampaignConflictCard({
  conflict,
  disabled,
  onRestore,
  onReplaceTrashed,
}: {
  conflict: CampaignFolderConflict;
  disabled: boolean;
  onRestore: () => void;
  onReplaceTrashed: () => void;
}) {
  return (
    <div className="qc-conflict-card" role="alert">
      <div className="qc-conflict-head">
        <AlertCircle size={16} aria-hidden />
        <strong>
          {conflict.status === "trashed"
            ? `«${conflict.name}» ya existe en la papelera`
            : `«${conflict.name}» ya existe en Archivadas`}
        </strong>
      </div>
      {conflict.status === "trashed" ? (
        <>
          <p>
            Esta carpeta ya corresponde a una campaña en la papelera. Podés
            restaurarla para conservar sus análisis anteriores, o crear una
            campaña nueva — en ese caso, la que está en la papelera se{" "}
            <b>eliminará definitivamente</b> de inmediato (aunque no se hayan
            cumplido los 30 días) para no duplicar la campaña.
          </p>
          <div className="qc-conflict-actions">
            <button
              type="button"
              className="qc-button primary small"
              disabled={disabled}
              onClick={onRestore}
            >
              <RotateCcw size={14} aria-hidden />
              Restaurar de la papelera
            </button>
            <button
              type="button"
              className="qc-button secondary small danger"
              disabled={disabled}
              onClick={onReplaceTrashed}
            >
              <Trash2 size={14} aria-hidden />
              Eliminar la de papelera y crear nueva
            </button>
          </div>
        </>
      ) : (
        <>
          <p>
            Esta carpeta pertenece a una campaña archivada. Para crear una
            campaña nueva de cero, primero tenés que eliminar la archivada
            desde la pestaña <b>Archivadas</b>. También podés volver a
            activarla ahora.
          </p>
          <div className="qc-conflict-actions">
            <button
              type="button"
              className="qc-button primary small"
              disabled={disabled}
              onClick={onRestore}
            >
              <ArchiveRestore size={14} aria-hidden />
              Volver a activar campaña
            </button>
          </div>
        </>
      )}
    </div>
  );
}
