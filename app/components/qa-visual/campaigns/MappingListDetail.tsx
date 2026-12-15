"use client";

import { Undo2 } from "lucide-react";
import type { Id } from "@/convex/_generated/dataModel";
import { stem } from "@/app/lib/qa-visual/mapping-panel-helpers";
import { Name } from "./MappingSummary";

type OrphanRow = { csvLine: number; id: string };
type EquivalenceItem = {
  id: Id<"qaVisualEquivalences">;
  column: string;
  csvValue: string;
  matrixValue: string;
  scope: "campaign" | "piece" | "client";
  piece?: string;
};
type ExclusionItem = {
  id: Id<"qaVisualLinkOverrides">;
  name: string;
  note: string;
};

export function MappingListDetail({
  kind,
  orphanRows,
  equivalences,
  exclusions,
  locked,
  onRevokeEquivalence,
  onIncludeExclusion,
}: {
  kind: "orphans" | "equivalences" | "exclusions";
  orphanRows: OrphanRow[];
  equivalences: EquivalenceItem[];
  exclusions: ExclusionItem[];
  locked: boolean;
  onRevokeEquivalence: (id: Id<"qaVisualEquivalences">) => void;
  onIncludeExclusion: (item: ExclusionItem) => void;
}) {
  if (kind === "orphans") {
    return (
      <article className="qc-detail">
        <header className="qc-detail-head">
          <h3 className="qc-detail-title">
            {orphanRows.length}{" "}
            {orphanRows.length === 1
              ? "fila del CSV no corresponde"
              : "filas del CSV no corresponden"}{" "}
            a ninguna pieza
          </h3>
          <p className="qc-detail-why">
            Puede faltar una pieza en la carpeta o sobrar una fila en el CSV. Es
            solo un aviso: no bloquea el análisis. Estas filas se pueden elegir
            para las piezas sin fila.
          </p>
        </header>
        <ul className="qc-rows">
          {orphanRows.map((row) => (
            <li key={row.csvLine}>
              <b>Línea {row.csvLine}</b>
              <code>
                <Name text={row.id} />
              </code>
            </li>
          ))}
        </ul>
      </article>
    );
  }

  if (kind === "equivalences") {
    return (
      <article className="qc-detail">
        <header className="qc-detail-head">
          <h3 className="qc-detail-title">Equivalencias aprobadas</h3>
          <p className="qc-detail-why">
            Valores del CSV que dicen lo mismo que la matriz. El CSV no se
            modificó.
          </p>
        </header>
        <ul className="qc-rows">
          {equivalences.map((row) => (
            <li key={row.id}>
              <b>{row.column}</b>
              <span>
                «{row.csvValue}» = «{row.matrixValue}»
              </span>
              <small>
                {row.scope === "piece" && row.piece
                  ? `Solo para ${stem(row.piece)}`
                  : "Para toda esta campaña"}
              </small>
              <button
                type="button"
                className="qc-link-button"
                disabled={locked}
                onClick={() => onRevokeEquivalence(row.id)}
              >
                <Undo2 size={12} aria-hidden />
                Quitar
              </button>
            </li>
          ))}
        </ul>
      </article>
    );
  }

  return (
    <article className="qc-detail">
      <header className="qc-detail-head">
        <h3 className="qc-detail-title">Piezas excluidas del análisis</h3>
      </header>
      <ul className="qc-rows">
        {exclusions.map((row) => (
          <li key={row.id}>
            <code>
              <Name text={row.name} />
            </code>
            <small>{row.note}</small>
            <button
              type="button"
              className="qc-link-button"
              disabled={locked}
              onClick={() => onIncludeExclusion(row)}
            >
              <Undo2 size={12} aria-hidden />
              Volver a incluir
            </button>
          </li>
        ))}
      </ul>
    </article>
  );
}
