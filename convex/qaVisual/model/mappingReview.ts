import { v, type Infer } from "convex/values";
import type { ColumnValue, MappingProblem, OrderCandidate } from "./mapping";
import { rankRows } from "./similarity";

export const REVIEW_BATCH = 5;
/**
 * Free rows sent to the model for each piece without a row: the most similar ones. Sending
 * every free row with every piece made the request too long for large campaigns.
 */
export const ROWS_PER_PIECE = 8;
/** Changes when what the model receives or how it is asked changes: old answers expire. */
export const REVIEW_INPUT_VERSION = 3;

export const mappingSources = v.object({
  excelFileId: v.optional(v.string()),
  csvFileId: v.optional(v.string()),
  copiesFileId: v.optional(v.string()),
  resourcesFolderId: v.optional(v.string()),
  editablesFolderId: v.optional(v.string()),
  deploymentFolderId: v.optional(v.string()),
  copiesFolderId: v.optional(v.string()),
});

/** Same sources, same key: used to know if a saved folder check still applies. */
export const sourceSelectionKey = (s: Infer<typeof mappingSources> = {}) =>
  JSON.stringify([
    s.excelFileId ?? "",
    s.csvFileId ?? "",
    s.resourcesFolderId ?? "",
    s.editablesFolderId ?? "",
    s.deploymentFolderId ?? "",
  ]);

/**
 * What an answer of Gemini depends on (§5.5), like the input hash of the editor's analysis of
 * a piece: the piece, its own CSV rows, the candidate orders and the free rows it was offered,
 * each by the hash of its content. The answer applies while those are the same, so a change in
 * another row, in the folder or in the Drive version of the CSV does not lose it.
 */
export const reviewDeps = v.object({
  version: v.number(),
  kind: v.optional(v.union(v.literal("row"), v.literal("order"))),
  /** Name, state and size of the piece. */
  piece: v.string(),
  /** Hashes of its own rows: the CSV row of a matrix problem, the rows of a repeated ID. */
  own: v.array(v.string()),
  orders: v.array(v.object({ row: v.string(), hash: v.string() })),
  offered: v.array(v.object({ line: v.number(), hash: v.string() })),
  /**
   * Rank of the last offered row when there were more free rows than offered: an unseen row
   * ranked above it (new or changed) would have been offered, so the answer expires.
   */
  floor: v.optional(
    v.object({ score: v.number(), sized: v.boolean(), line: v.number() }),
  ),
});
export type ReviewDeps = Infer<typeof reviewDeps>;

export const mappingProposal = v.object({
  piece: v.string(),
  source: v.union(v.literal("ai"), v.literal("code")),
  explanation: v.string(),
  csvLine: v.optional(v.number()),
  order: v.optional(v.string()),
  recommendedMode: v.optional(v.union(v.literal("same"), v.literal("csv"))),
  hasEdits: v.boolean(),
  rejected: v.optional(v.string()),
  /** {@link reviewInputKey} of what the model saw for this piece. */
  inputKey: v.optional(v.string()),
  deps: v.optional(reviewDeps),
});

export type Proposal = Infer<typeof mappingProposal>;

/**
 * A row or an order chosen in the panel for a piece, with the hash of its content. An empty
 * choice with `dismissed` records that the user set aside the automatic choice of the answer
 * with that key; a new answer of Gemini is not affected.
 */
export const mappingChoice = v.object({
  piece: v.string(),
  csvLine: v.optional(v.number()),
  rowHash: v.optional(v.string()),
  order: v.optional(v.string()),
  orderHash: v.optional(v.string()),
  mode: v.optional(v.union(v.literal("csv"), v.literal("same"))),
  /** `client` comes from choices saved before equivalences were per campaign. */
  scope: v.optional(
    v.union(v.literal("campaign"), v.literal("piece"), v.literal("client")),
  ),
  dismissed: v.optional(v.string()),
});
export type MappingChoice = Infer<typeof mappingChoice>;

type KeyRow = { csvLine: number; id: string; values: ColumnValue[] };
const valueOf = (values: ColumnValue[], column: string) =>
  values.find((item) => item.column === column)?.value ?? "";

/** Size written in a CSV row, to rank the rows offered to a piece. */
export const freeRowSize = (row: KeyRow) => {
  const width = Number(valueOf(row.values, "ANCHO_PX"));
  const height = Number(valueOf(row.values, "ALTO_PX"));
  return width && height ? { width, height } : undefined;
};

/** The free rows offered to a piece without a row: the model only chooses among them. */
export function offeredRows<T extends KeyRow>(
  problem: Pick<MappingProblem, "piece" | "width" | "height">,
  freeRows: T[],
) {
  return rankRows(
    { name: problem.piece, width: problem.width, height: problem.height },
    freeRows,
    freeRowSize,
  )
    .slice(0, ROWS_PER_PIECE)
    .map(({ row }) => row);
}

/** cyrb53: a short, stable hash that runs the same in the browser and in Convex. */
function hash(text: string) {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

const pairs = (values: ColumnValue[] = []) =>
  values.map(({ column, value }) => [column, value]);

/** Content of a CSV row as the panel and the model see it; the same row, the same hash. */
export const rowHash = (values: ColumnValue[] = []) =>
  hash(JSON.stringify(pairs(values)));

type KeyOrder = Pick<
  OrderCandidate,
  "row" | "values" | "width" | "height" | "date" | "differences"
>;
/** An order of the matrix with its differences with the CSV row of the piece. */
export const orderHash = (c: KeyOrder) =>
  hash(
    JSON.stringify([
      c.row,
      pairs(c.values),
      c.width ?? 0,
      c.height ?? 0,
      c.date ?? "",
      c.differences.map((d) => [d.column, d.csvValue, d.matrixValue]),
    ]),
  );

type DepsProblem = Pick<
  MappingProblem,
  "piece" | "status" | "width" | "height" | "csvLines" | "csv" | "candidates"
>;
const isRowProblem = (status: MappingProblem["status"]) =>
  status === "csv_missing" || status === "csv_duplicate";

function ranked(problem: DepsProblem, freeRows: KeyRow[]) {
  return rankRows(
    { name: problem.piece, width: problem.width, height: problem.height },
    freeRows,
    freeRowSize,
  );
}

/**
 * Whether a saved answer is about the kind of problem the piece has now: the row of the piece
 * (it was offered rows) or its order. When the piece got its row, an answer that proposed it is
 * about a solved problem, not an outdated one.
 */
export const answerFits = (
  deps: ReviewDeps | undefined,
  status: MappingProblem["status"],
) => {
  if (!deps) return true;
  if (deps.kind) return (deps.kind === "row") === isRowProblem(status);
  return deps.offered.length > 0 === isRowProblem(status);
};

/** {@link reviewDeps} of a piece with the current data of the panel or of the review. */
export function reviewDepsOf(
  problem: DepsProblem,
  freeRows: KeyRow[],
): ReviewDeps {
  const rowProblem = isRowProblem(problem.status);
  const own =
    problem.status === "csv_duplicate"
      ? freeRows
          .filter((row) => problem.csvLines?.includes(row.csvLine))
          .map((row) => rowHash(row.values))
      : problem.csv
        ? [rowHash(problem.csv)]
        : [];
  const all = rowProblem ? ranked(problem, freeRows) : [];
  const offered = all.slice(0, ROWS_PER_PIECE);
  const last = offered[offered.length - 1];
  return {
    version: REVIEW_INPUT_VERSION,
    kind: rowProblem ? "row" : "order",
    piece: hash(
      JSON.stringify([
        problem.piece,
        problem.status,
        problem.width ?? 0,
        problem.height ?? 0,
      ]),
    ),
    own: own.sort(),
    orders: (problem.candidates ?? []).map((c) => ({
      row: c.row,
      hash: orderHash(c),
    })),
    offered: offered.map(({ row }) => ({
      line: row.csvLine,
      hash: rowHash(row.values),
    })),
    ...(last && all.length > offered.length
      ? {
          floor: {
            score: last.score,
            sized: last.sized,
            line: last.row.csvLine,
          },
        }
      : {}),
  };
}

/** Key of an answer: what the model saw. A dismissed automatic choice is tied to it. */
export const reviewInputKey = (deps: ReviewDeps) => hash(JSON.stringify(deps));

/**
 * The line of a row that may have moved: the same line while its content is the same, or the
 * only row with that content among `rows`. Two rows with the same content: no line.
 */
export function locateRow(
  rows: KeyRow[],
  line: number,
  contentHash: string,
): number | undefined {
  const same = rows.find((row) => row.csvLine === line);
  if (same && rowHash(same.values) === contentHash) return line;
  const found = rows.filter((row) => rowHash(row.values) === contentHash);
  return found.length === 1 ? found[0].csvLine : undefined;
}

export type AnswerCheck =
  | { current: true; csvLine?: number }
  | { current: false; reason: string };

const sameList = (a: string[], b: string[]) =>
  a.length === b.length && a.every((item, i) => item === b[i]);
const outdated = (reason: string): AnswerCheck => ({
  current: false,
  reason,
});

/**
 * Whether a saved answer of Gemini still applies to the piece, comparing what it saw with the
 * current data, row by row. `csvLine` is where the chosen row is now (lines move when rows are
 * inserted above). An answer that no longer applies is shown as outdated, never lost.
 */
export function checkAnswer(
  answer: { deps?: ReviewDeps; csvLine?: number; order?: string },
  problem: DepsProblem,
  freeRows: KeyRow[],
): AnswerCheck {
  const deps = answer.deps;
  if (!deps || deps.version !== REVIEW_INPUT_VERSION)
    return outdated("La IA revisó esta pieza con una versión anterior.");
  const now = reviewDepsOf(problem, freeRows);
  if (deps.piece !== now.piece)
    return outdated("La pieza cambió de estado desde la revisión de la IA.");
  if (!sameList(deps.own, now.own))
    return outdated(
      problem.status === "csv_duplicate"
        ? "Cambiaron las filas con su ID_PIEZA desde la revisión de la IA."
        : `Cambió su fila del CSV (línea ${problem.csvLines?.[0] ?? "?"}) desde la revisión de la IA.`,
    );
  if (!isRowProblem(problem.status)) {
    if (answer.order !== undefined) {
      const was = deps.orders.find((o) => o.row === answer.order);
      const is = now.orders.find((o) => o.row === answer.order);
      if (!was || !is || was.hash !== is.hash)
        return outdated(
          `Cambió el pedido de la fila ${answer.order} de la matriz desde la revisión de la IA.`,
        );
      return { current: true };
    }
    const list = (deps: ReviewDeps) =>
      deps.orders.map((o) => `${o.row}:${o.hash}`);
    return sameList(list(deps), list(now))
      ? { current: true }
      : outdated(
          "Cambiaron los pedidos parecidos de la matriz desde la revisión de la IA.",
        );
  }
  let csvLine: number | undefined;
  if (answer.csvLine !== undefined) {
    const chosen = deps.offered.find((o) => o.line === answer.csvLine);
    csvLine = chosen && locateRow(freeRows, chosen.line, chosen.hash);
    if (csvLine === undefined)
      return outdated(
        `La fila que eligió la IA (línea ${answer.csvLine}) cambió o ya no está libre.`,
      );
  }
  // A free row the model did not see, ranked where it would have been offered: new or changed.
  const seen = new Set(deps.offered.map((o) => o.hash));
  const floor = deps.floor;
  for (const item of ranked(problem, freeRows)) {
    const above =
      !floor ||
      item.score > floor.score ||
      (item.score === floor.score &&
        (Number(item.sized) > Number(floor.sized) ||
          (item.sized === floor.sized && item.row.csvLine < floor.line)));
    if (!above) break;
    if (!seen.has(rowHash(item.row.values)))
      return outdated(
        `La fila de la línea ${item.row.csvLine} es nueva o cambió desde la revisión de la IA.`,
      );
  }
  return { current: true, ...(csvLine !== undefined ? { csvLine } : {}) };
}

/** A choice of the panel, anchored to the content of its row or its order. */
export type AnchoredChoice = {
  csvLine?: number;
  rowHash?: string;
  order?: string;
  orderHash?: string;
};
export type ChoicePlace =
  | { status: "ok"; csvLine?: number }
  | { status: "stale"; reason: string }
  | { status: "gone" };

/**
 * Where a saved choice applies now. The chosen row is found by its content even if its line
 * moved; if it changed, the choice is stale (shown, not applied). A choice that no longer
 * belongs to the problem of the piece (it was solved another way) is gone.
 */
export function placeChoice(
  choice: AnchoredChoice,
  problem: DepsProblem,
  freeRows: KeyRow[],
): ChoicePlace {
  if (choice.csvLine !== undefined) {
    if (!isRowProblem(problem.status)) return { status: "gone" };
    const rows =
      problem.status === "csv_duplicate"
        ? freeRows.filter((row) => problem.csvLines?.includes(row.csvLine))
        : freeRows;
    if (choice.rowHash === undefined)
      return rows.some((row) => row.csvLine === choice.csvLine)
        ? { status: "ok", csvLine: choice.csvLine }
        : { status: "gone" };
    const line = locateRow(rows, choice.csvLine, choice.rowHash);
    return line === undefined
      ? {
          status: "stale",
          reason: `La fila que elegiste (línea ${choice.csvLine}) cambió en el CSV o ya no está libre. Elegila de nuevo.`,
        }
      : { status: "ok", csvLine: line };
  }
  if (choice.order !== undefined) {
    if (isRowProblem(problem.status)) return { status: "gone" };
    const order = problem.candidates?.find((c) => c.row === choice.order);
    if (choice.orderHash === undefined)
      return order ? { status: "ok" } : { status: "gone" };
    return order && orderHash(order) === choice.orderHash
      ? { status: "ok" }
      : {
          status: "stale",
          reason: `El pedido que elegiste (fila ${choice.order} de la matriz) o la fila del CSV cambiaron. Elegilo de nuevo.`,
        };
  }
  return { status: "ok" };
}
