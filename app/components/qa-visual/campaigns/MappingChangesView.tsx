"use client";

import {
  AlertCircle,
  ArrowRight,
  Check,
  Download,
  LoaderCircle,
  ShieldCheck,
} from "lucide-react";
import {
  columnName,
  downloadCsvFile,
  nextSteps,
  type Edit,
} from "@/app/lib/qa-visual/mapping-panel-helpers";
import { ValueChange } from "./ValueChange";

export type CheckedEdits = {
  key: string;
  errors?: string[];
  warnings?: string[];
  next?: string[];
};

export function MappingChangesView({
  csvName,
  csvCanEdit,
  edits,
  editsKey,
  checked,
  verified,
  authorized,
  locked,
  pending,
  fixed,
  proposer,
  onViewPiece,
  onToggleAuthorized,
  onVerify,
  onAuthorize,
  onDismiss,
}: {
  csvName: string;
  csvCanEdit: boolean;
  edits: Edit[];
  editsKey: string;
  checked: CheckedEdits | undefined;
  verified: CheckedEdits | undefined;
  authorized: boolean;
  locked: boolean;
  pending: string | null;
  fixed: { name: string; content: string } | undefined;
  proposer: (piece: string) => "code" | "ai";
  onViewPiece: (piece: string | undefined) => void;
  onToggleAuthorized: (checked: boolean) => void;
  onVerify: () => void;
  onAuthorize: () => void;
  onDismiss: () => void;
}) {
  return (
    <article className="qc-detail">
      <header className="qc-detail-head">
        <h3 className="qc-detail-title">
          {edits.length} {edits.length === 1 ? "cambio" : "cambios"} en «
          {csvName}»
        </h3>
        <p className="qc-detail-why">
          Solo cambian estas celdas del CSV interno. La matriz del cliente no se
          modifica.
        </p>
      </header>
      {edits.length > 0 ? (
        <ol className="qc-changes">
          {edits.map((edit) => (
            <li key={`${edit.csvLine}:${edit.column}`}>
              <div className="qc-change-head">
                <b>Línea {edit.csvLine}</b>
                <span>{columnName[edit.column] ?? edit.column}</span>
                <em
                  className={`qc-tag ${edit.origin === "ai" ? "ai" : ""}`}
                  title={
                    edit.reason !== "Fila elegida a mano en el panel."
                      ? edit.reason
                      : undefined
                  }
                >
                  {edit.origin === "ai"
                    ? "Propuesta de la IA"
                    : edit.reason === "Fila elegida a mano en el panel." ||
                        !edit.piece ||
                        proposer(edit.piece) !== "code"
                      ? "Elegido a mano"
                      : "Encontrada por nombre"}
                </em>
                <button
                  type="button"
                  className="qc-link-button"
                  onClick={() => onViewPiece(edit.piece)}
                >
                  Ver pieza
                </button>
              </div>
              <ValueChange
                before={edit.from}
                after={edit.to}
                mono={edit.column === "ID_PIEZA"}
              />
            </li>
          ))}
        </ol>
      ) : (
        <p className="qc-mapping-note">Todavía no elegiste ningún cambio.</p>
      )}
      {checked?.key === editsKey && checked.errors?.length ? (
        <div className="qc-callout danger" role="alert">
          <AlertCircle size={16} aria-hidden />
          <div>
            <strong>Los cambios no pasaron la verificación</strong>
            <ul className="qc-plain-list">
              {checked.errors.map((e) => (
                <li key={e}>{e}</li>
              ))}
            </ul>
          </div>
        </div>
      ) : null}
      {verified && (
        <div className="qc-verify">
          <div className="qc-callout success">
            <ShieldCheck size={16} aria-hidden />
            <p>
              Verificado: solo cambian estas celdas, cada pieza queda con su
              propia fila del CSV, los pedidos elegidos son los que quedan
              vinculados y ninguna pieza vinculada pierde su vínculo.
            </p>
          </div>
          {verified.warnings?.map((w) => (
            <div key={w} className="qc-callout warning">
              <AlertCircle size={16} aria-hidden />
              <p>Revisá antes de autorizar: {w}</p>
            </div>
          ))}
          {nextSteps(verified.next ?? []).map(({ key, text, items }) => (
            <div key={key} className="qc-callout info">
              <ArrowRight size={16} aria-hidden />
              <div>
                <p>{text} Lo vas a poder resolver después de aplicar.</p>
                {items.length > 0 && (
                  <details className="qc-callout-list">
                    <summary>Ver las piezas</summary>
                    <ul>
                      {items.map((item) => (
                        <li key={item}>
                          <code>{item}</code>
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </div>
            </div>
          ))}
          {!csvCanEdit && (
            <p className="qc-mapping-note">
              La cuenta de servicio no tiene permiso de <b>Editor</b> sobre «
              {csvName}». Si Drive rechaza el cambio, vas a poder descargar el
              CSV corregido y reemplazarlo a mano.
            </p>
          )}
          <label className="qc-authorize">
            <input
              type="checkbox"
              checked={authorized}
              disabled={locked}
              onChange={(event) => onToggleAuthorized(event.target.checked)}
            />
            <span>
              Autorizo reemplazar el contenido de «{csvName}» en Drive con estos{" "}
              {edits.length} cambios. Drive guarda la versión anterior.
            </span>
          </label>
        </div>
      )}
      {edits.length > 0 && (
        <div className="qc-detail-actions">
          {!verified ? (
            <button
              type="button"
              className="qc-button primary small"
              disabled={locked}
              onClick={onVerify}
            >
              {pending === "check" ? (
                <LoaderCircle size={14} className="qc-spin" aria-hidden />
              ) : (
                <ShieldCheck size={14} aria-hidden />
              )}
              {pending === "check" ? "Verificando…" : "Verificar cambios"}
            </button>
          ) : (
            <button
              type="button"
              className="qc-button primary small"
              disabled={locked || !authorized}
              onClick={onAuthorize}
            >
              {pending === "apply" ? (
                <LoaderCircle size={14} className="qc-spin" aria-hidden />
              ) : (
                <Check size={14} aria-hidden />
              )}
              {pending === "apply"
                ? "Aplicando…"
                : `Aplicar ${edits.length} ${edits.length === 1 ? "cambio" : "cambios"}`}
            </button>
          )}
          <button
            type="button"
            className="qc-button ghost small"
            disabled={locked}
            onClick={onDismiss}
          >
            Descartar cambios
          </button>
        </div>
      )}
      {fixed && (
        <div className="qc-detail-actions">
          <button
            type="button"
            className="qc-button secondary small"
            onClick={() => downloadCsvFile(fixed.name, fixed.content)}
          >
            <Download size={14} aria-hidden />
            Descargar CSV corregido
          </button>
        </div>
      )}
    </article>
  );
}
