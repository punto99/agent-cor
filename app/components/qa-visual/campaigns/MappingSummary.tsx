"use client";

import { Fragment } from "react";
import { AlertCircle, ArrowRight, Check } from "lucide-react";
import { foldName as fold } from "@/convex/qaVisual/model/similarity";
import type { Mapping } from "@/app/lib/qa-visual/mapping-panel-helpers";

/**
 * A file name or an ID that wraps between its words. Words that are not in `other` are
 * highlighted, so two long names can be compared at a glance.
 */
export function Name({
  text,
  other,
  prefix = "",
}: {
  text: string;
  other?: Set<string>;
  prefix?: string;
}) {
  const shown =
    prefix && text.startsWith(prefix) ? text.slice(prefix.length) : text;
  const parts = shown.split(/([^\p{L}\p{N}]+)/u);
  return (
    <>
      {prefix && text.startsWith(prefix) && (
        <span className="qc-name-prefix">
          {prefix.split("_").map((part, i, all) => (
            <Fragment key={i}>
              {part}
              {i < all.length - 1 && (
                <>
                  _<wbr />
                </>
              )}
            </Fragment>
          ))}
        </span>
      )}
      {parts.map((part, i) =>
        i % 2 ? (
          <Fragment key={i}>
            {part}
            <wbr />
          </Fragment>
        ) : part && other && !other.has(fold(part)) ? (
          <mark key={i} className="qc-diff-word">
            {part}
          </mark>
        ) : (
          <Fragment key={i}>{part}</Fragment>
        ),
      )}
    </>
  );
}

/** One line in «Fuentes»: how many pieces are linked; the details are in «Piezas». */
export function MappingSummary({
  mapping,
  canContinue,
  onOpen,
}: {
  mapping: Mapping;
  canContinue: boolean;
  onOpen: () => void;
}) {
  const complete = mapping.status === "ready" && mapping.unmapped === 0;
  return (
    <div className="qc-mapping-summary-card">
      <span
        className={`qc-check-icon ${mapping.status === "error" ? "missing" : complete ? "ok" : "choose"}`}
      >
        {complete ? (
          <Check size={14} aria-hidden />
        ) : (
          <AlertCircle size={14} aria-hidden />
        )}
      </span>
      <div>
        <strong>
          Mapeo de piezas
          {mapping.status === "ready"
            ? ` · ${mapping.linked} de ${mapping.total} vinculadas`
            : ""}
        </strong>
        <p>
          {mapping.status === "error"
            ? mapping.error
            : complete
              ? "Cada pieza tiene su fila en el CSV y su pedido en la matriz."
              : `${mapping.unmapped} ${mapping.unmapped === 1 ? "pieza para revisar" : "piezas para revisar"} en el paso siguiente.`}
        </p>
      </div>
      {canContinue && mapping.status === "ready" && (
        <button
          type="button"
          className="qc-button secondary small"
          onClick={onOpen}
        >
          {complete ? "Ver piezas" : "Revisar piezas"}
          <ArrowRight size={14} aria-hidden />
        </button>
      )}
    </div>
  );
}
