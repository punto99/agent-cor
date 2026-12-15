"use client";

import {
  rowSize,
  shortDate,
  valueOf,
  type Candidate,
  type Problem,
  type Row,
} from "@/app/lib/qa-visual/mapping-panel-helpers";

/** A free row of the CSV, as the team recognizes it: format, size and date. */
export function RowFactTags({
  problem,
  row,
}: {
  problem: Problem;
  row: Row;
}) {
  const size = rowSize(row);
  const format = valueOf(row.values, "FORMATO_TIPO");
  const date = shortDate(valueOf(row.values, "SLOT_FECHA"));
  const otherSize =
    size &&
    problem.width &&
    (size.width !== problem.width || size.height !== problem.height);
  return (
    <span className="qc-tags">
      {format && <span className="qc-tag">{format}</span>}
      {size && (
        <span className={`qc-tag${otherSize ? " warn" : ""}`}>
          {size.width}×{size.height}
          {otherSize ? " · otra medida" : ""}
        </span>
      )}
      {date && <span className="qc-tag">{date}</span>}
    </span>
  );
}

export function OrderFactTags({
  problem,
  order,
}: {
  problem: Problem;
  order: Candidate;
}) {
  const otherSize =
    order.width &&
    problem.width &&
    (order.width !== problem.width || order.height !== problem.height);
  return (
    <span className="qc-tags">
      {valueOf(order.values, "FORMATO_TIPO") && (
        <span className="qc-tag">
          {valueOf(order.values, "FORMATO_TIPO")}
        </span>
      )}
      {valueOf(order.values, "MEDIO_PLATAFORMA") && (
        <span className="qc-tag">
          {valueOf(order.values, "MEDIO_PLATAFORMA")}
        </span>
      )}
      {order.width && order.height ? (
        <span className={`qc-tag${otherSize ? " warn" : ""}`}>
          {order.width}×{order.height}
          {otherSize ? " · otra medida" : ""}
        </span>
      ) : null}
      {order.date && <span className="qc-tag">{order.date}</span>}
    </span>
  );
}

/** The columns in which a row differs from the others of its group, as tags. */
export function RowDifferenceTags({
  row,
  group,
}: {
  row: Row;
  group: Row[];
}) {
  const columns = row.values
    .map((v) => v.column)
    .filter(
      (column) =>
        column !== "ID_PIEZA" &&
        group.some(
          (other) =>
            valueOf(other.values, column) !== valueOf(row.values, column),
        ),
    );
  for (const other of group)
    for (const v of other.values)
      if (
        v.column !== "ID_PIEZA" &&
        !columns.includes(v.column) &&
        valueOf(row.values, v.column) !== v.value
      )
        columns.push(v.column);
  if (!columns.length) return null;
  return (
    <span className="qc-tags">
      {columns.map((column) => (
        <span key={column} className="qc-tag">
          {column}: {valueOf(row.values, column) || "(vacío)"}
        </span>
      ))}
    </span>
  );
}
