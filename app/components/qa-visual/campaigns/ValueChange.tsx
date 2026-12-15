import { Fragment } from "react";
import {
  diffSummary,
  diffText,
  type DiffPart,
} from "@/app/lib/qa-visual/text-diff";

/** Text that can wrap after each separator, so long IDs break between their words. */
function Breakable({ text }: { text: string }) {
  const parts = text.split(/(?<=[_\-./])/);
  return (
    <>
      {parts.map((part, i) => (
        <Fragment key={i}>
          {part}
          {i < parts.length - 1 && <wbr />}
        </Fragment>
      ))}
    </>
  );
}

function Parts({ parts }: { parts: DiffPart[] }) {
  return (
    <>
      {parts.map((part, i) =>
        part.kind === "added" ? (
          <ins key={i}>
            <Breakable text={part.text} />
          </ins>
        ) : part.kind === "removed" ? (
          <del key={i}>
            <Breakable text={part.text} />
          </del>
        ) : (
          <Breakable key={i} text={part.text} />
        ),
      )}
    </>
  );
}

/**
 * A cell of the CSV before and after the change, one under the other, with what is removed
 * in red and what is added in green. Long IDs start with a summary: «+ OFFLINE_ + _HOY».
 */
export function ValueChange({
  before,
  after,
  label,
  mono = false,
}: {
  before: string;
  after: string;
  /** What changes: «ID_PIEZA de la línea 68», «Formato». */
  label?: string;
  mono?: boolean;
}) {
  const diff = diffText(before, after);
  const summary = mono ? diffSummary(diff) : null;
  return (
    <div className="qc-vchange">
      {(label || summary) && (
        <div className="qc-vchange-head">
          {label && <span>{label}</span>}
          {summary && (
            <span className="qc-vchange-chips" aria-label="Qué cambia">
              {summary.added.map((text, i) => (
                <span key={`a${i}`} className="qc-vchange-chip added">
                  + {text}
                </span>
              ))}
              {summary.removed.map((text, i) => (
                <span key={`r${i}`} className="qc-vchange-chip removed">
                  − {text}
                </span>
              ))}
            </span>
          )}
        </div>
      )}
      <dl className={`qc-vchange-values${mono ? " mono" : ""}`}>
        <dt>Antes</dt>
        <dd>{before ? <Parts parts={diff.before} /> : <em>(vacío)</em>}</dd>
        <dt>Después</dt>
        <dd>{after ? <Parts parts={diff.after} /> : <em>(vacío)</em>}</dd>
      </dl>
    </div>
  );
}

/** «POST → Post Estático»: a short value of the matrix copied into the CSV, in one line. */
export function InlineChange({
  before,
  after,
}: {
  before: string;
  after: string;
}) {
  return (
    <span className="qc-inline-change">
      <del>{before || "(vacío)"}</del>
      <span aria-label="pasa a ser">→</span>
      <ins>{after}</ins>
    </span>
  );
}

/**
 * A cell of the table of the CSV that would change: the current value, struck through, over
 * the new one, with the words that change highlighted.
 */
export function CellChange({
  before,
  after,
  mono = false,
}: {
  before: string;
  after: string;
  mono?: boolean;
}) {
  const diff = diffText(before, after);
  return (
    <span className={`qc-cell-change${mono ? " mono" : ""}`}>
      <span className="qc-cell-before">
        <span className="qc-sr-only">Ahora: </span>
        {before ? <Parts parts={diff.before} /> : <em>(vacío)</em>}
      </span>
      <span className="qc-cell-after">
        <span className="qc-sr-only">Quedaría: </span>
        {after ? <Parts parts={diff.after} /> : <em>(vacío)</em>}
      </span>
    </span>
  );
}
