"use client";

import { Fragment } from "react";
import {
  AlertCircle,
  Check,
  CircleCheck,
  LoaderCircle,
  RefreshCw,
  Square,
} from "lucide-react";

type StepId = "summary" | "table" | "changes";

export function MappingHeaderBar({
  complete,
  linked,
  total,
  extraDuplicateFiles = 0,
  excluded,
  pendingCount,
  editsCount,
  linkedPercent,
  excludedPercent,
  loading,
  reviewing,
  reviewedCount,
  problemsCount,
  failedCount,
  busy,
  locked,
  refreshing,
  steps,
  activeStep,
  notice,
  error,
  onStopReview,
  onRefresh,
  onSelectStep,
}: {
  complete: boolean;
  linked: number;
  total: number;
  extraDuplicateFiles?: number;
  excluded: number;
  pendingCount: number;
  editsCount: number;
  linkedPercent: string;
  excludedPercent: string;
  loading: boolean;
  reviewing?: { done: number; total: number };
  reviewedCount: number;
  problemsCount: number;
  failedCount: number;
  busy: boolean;
  locked: boolean;
  refreshing: boolean;
  steps: { id: StepId; label: string; enabled: boolean }[];
  activeStep: StepId;
  notice?: string;
  error?: string;
  onStopReview: () => void;
  onRefresh: () => void;
  onSelectStep: (step: StepId) => void;
}) {
  return (
    <>
      <header className="qc-mapping-toolbar">
        <div className="qc-mapping-summary">
          <span className={`qc-check-icon ${complete ? "ok" : "choose"}`}>
            {complete ? (
              <Check size={14} aria-hidden />
            ) : (
              <AlertCircle size={14} aria-hidden />
            )}
          </span>
          <div>
            <strong id="qc-mapping-title">
              {extraDuplicateFiles > 0
                ? `${linked} de ${total} piezas únicas vinculadas (${total + extraDuplicateFiles} archivos con ${extraDuplicateFiles} ${extraDuplicateFiles === 1 ? "duplicado" : "duplicados"})`
                : `${linked} de ${total} piezas vinculadas`}
            </strong>
            <p>
              {complete
                ? "Cada pieza tiene su fila en el CSV y su pedido en la matriz."
                : [
                    `${pendingCount} ${pendingCount === 1 ? "pendiente" : "pendientes"}`,
                    editsCount
                      ? `${editsCount} ${editsCount === 1 ? "cambio marcado" : "cambios marcados"}`
                      : "",
                    excluded
                      ? `${excluded} ${excluded === 1 ? "excluida" : "excluidas"}`
                      : "",
                  ]
                    .filter(Boolean)
                    .join(" · ")}
            </p>
          </div>
          <div className="qc-progress qc-mapping-progress" aria-hidden>
            <span className="validated" style={{ width: linkedPercent }} />
            <span className="partial" style={{ width: excludedPercent }} />
          </div>
        </div>
        <div className="qc-mapping-tools">
          {loading && (
            <span className="qc-loading inline" role="status">
              <LoaderCircle size={14} className="qc-spin" aria-hidden />
              Comprobando Drive…
            </span>
          )}
          {reviewing ? (
            <span className="qc-loading inline" role="status">
              <LoaderCircle size={14} className="qc-spin" aria-hidden />
              IA revisando · {reviewing.done} de {reviewing.total}
            </span>
          ) : (
            reviewedCount > 0 && (
              <span className="qc-loading inline" role="status">
                {reviewedCount} de {problemsCount} revisadas por IA
                {failedCount > 0 && ` · ${failedCount} con error`}
              </span>
            )
          )}
          {reviewing && (
            <button
              type="button"
              className="qc-button secondary small"
              disabled={busy}
              onClick={onStopReview}
            >
              <Square size={13} aria-hidden /> Detener revisión
            </button>
          )}
          <button
            type="button"
            className="qc-button ghost small"
            disabled={locked}
            onClick={onRefresh}
            title="Volver a leer el CSV y la matriz después de corregirlos en Drive"
          >
            <RefreshCw
              size={14}
              className={refreshing ? "qc-spin" : undefined}
              aria-hidden
            />
            Actualizar
          </button>
        </div>
      </header>
      {!complete && (
        <nav className="qc-mapping-steps" aria-label="Pasos del mapeo">
          {steps.map((step, i) => (
            <Fragment key={step.id}>
              {i > 0 && <span className="qc-mapping-steps-line" aria-hidden />}
              <button
                type="button"
                disabled={!step.enabled}
                aria-current={activeStep === step.id ? "step" : undefined}
                onClick={() => onSelectStep(step.id)}
              >
                <span className="qc-mapping-steps-dot">{i + 1}</span>
                {step.label}
              </button>
            </Fragment>
          ))}
          {reviewing && (
            <span className="qc-mapping-steps-note">
              Podés cerrar esta ventana mientras la IA revisa las piezas.
            </span>
          )}
        </nav>
      )}
      {notice && (
        <div className="qc-callout success" role="status">
          <CircleCheck size={16} aria-hidden />
          <p>{notice}</p>
        </div>
      )}
      {error && (
        <div className="qc-callout danger" role="alert">
          <AlertCircle size={16} aria-hidden />
          <p>{error}</p>
        </div>
      )}
    </>
  );
}
