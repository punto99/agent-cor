"use client";

import { ArrowRight, CircleCheck, EyeOff, LoaderCircle } from "lucide-react";

export function MappingFooterBars({
  chosenCount,
  reason,
  editsCount,
  csvName,
  busy,
  locked,
  excluding,
  onChangesScreen,
  onReasonChange,
  onClearChosen,
  onExcludeChosen,
  onDiscardEdits,
  onReviewEdits,
}: {
  chosenCount: number;
  reason: string;
  editsCount: number;
  csvName: string;
  busy: boolean;
  locked: boolean;
  excluding: boolean;
  onChangesScreen: boolean;
  onReasonChange: (value: string) => void;
  onClearChosen: () => void;
  onExcludeChosen: () => void;
  onDiscardEdits: () => void;
  onReviewEdits: () => void;
}) {
  if (chosenCount === 0 && editsCount === 0) return null;
  return (
    <div className="qc-mapping-bars">
      {chosenCount > 0 && (
        <div className="qc-mapping-bar">
          <EyeOff size={15} aria-hidden />
          <strong>
            {chosenCount}{" "}
            {chosenCount === 1 ? "pieza para excluir" : "piezas para excluir"}
          </strong>
          <input
            value={reason}
            maxLength={500}
            disabled={busy}
            aria-label="Motivo de la exclusión"
            placeholder="Motivo (por ejemplo: es el logo, no se revisa)"
            onChange={(event) => onReasonChange(event.target.value)}
          />
          <button
            type="button"
            className="qc-button ghost small"
            disabled={busy}
            onClick={onClearChosen}
          >
            Desmarcar
          </button>
          <button
            type="button"
            className="qc-button secondary small"
            disabled={locked || !reason.trim()}
            onClick={onExcludeChosen}
          >
            {excluding ? (
              <LoaderCircle size={14} className="qc-spin" aria-hidden />
            ) : (
              <EyeOff size={14} aria-hidden />
            )}
            Excluir del análisis
          </button>
        </div>
      )}
      {editsCount > 0 && (
        <div className="qc-mapping-bar primary">
          <CircleCheck size={15} aria-hidden />
          <strong>
            {editsCount}{" "}
            {editsCount === 1 ? "cambio marcado" : "cambios marcados"}
          </strong>
          <span className="qc-mapping-bar-text">
            Todavía no se escribieron en «{csvName}»
          </span>
          <button
            type="button"
            className="qc-button ghost small"
            disabled={locked}
            onClick={onDiscardEdits}
          >
            Descartar
          </button>
          {!onChangesScreen && (
            <button
              type="button"
              className="qc-button primary small"
              disabled={busy}
              onClick={onReviewEdits}
            >
              Revisar y aplicar
              <ArrowRight size={14} aria-hidden />
            </button>
          )}
        </div>
      )}
    </div>
  );
}
