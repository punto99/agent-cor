import type { FunctionArgs } from "convex/server";
import type { api } from "@/convex/_generated/api";
import type { Proposal } from "@/convex/qaVisual/model/mappingReview";
import type { FolderInspection } from "@/app/components/qa-visual/campaigns/FolderChecklist";

export type Mapping = NonNullable<
  Extract<FolderInspection, { folder: unknown }>["mapping"]
>;
export type Ready = Extract<Mapping, { status: "ready" }>;
export type Problem = Ready["problems"][number];
export type Candidate = NonNullable<Problem["candidates"]>[number];
export type Row = Ready["freeRows"][number];
export type Suggestion = Omit<Proposal, "deps"> & {
  failed?: boolean;
  /** The answer no longer matches the rows it saw: shown, never chosen automatically. */
  outdated?: string;
  /** Why its row cannot be accepted: taken by another piece, or rows with the same data. */
  rejectedKind?: "taken" | "repeated";
  rejectedLines?: number[];
};
export type Edit = FunctionArgs<
  typeof api.qaVisual.campaignRegistration.applyCsvFix
>["edits"][number];
export type Choice = {
  csvLine?: number;
  order?: string;
  mode?: "csv" | "same";
  /** «Son lo mismo» for every piece of the campaign or only for this piece. */
  scope?: "campaign" | "piece";
};
export type PieceState = "pending" | "chosen" | "approve" | "exclude";
/** «Hallazgos» first, then the table, then the changes to apply; and the side lists. */
export type Screen =
  | "summary"
  | "table"
  | "changes"
  | "orphans"
  | "equivalences"
  | "exclusions";
/**
 * The problems of a piece, as «Hallazgos» and the filters of the table count them. `kindOf`
 * is what is known about the piece now; `kindsOf`, every problem it has: a piece without a
 * row is `nomatch` and, besides, `rename`, `repeated`, `taken` or `norow`, and `matrix` when
 * the row it takes will differ from the matrix. Each finding counts all its pieces.
 */
export type Kind =
  | "rename"
  | "repeated"
  | "taken"
  | "norow"
  | "nomatch"
  | "matrix"
  | "ambiguous";
export type Filter = Kind | "all";

/** Names of the identity columns for people. */
export const columnName: Record<string, string> = {
  ID_PIEZA: "ID_PIEZA",
  CAMPAÑA: "Campaña",
  FASE: "Fase",
  CANAL: "Canal",
  MEDIO_PLATAFORMA: "Plataforma",
  FORMATO_TIPO: "Formato",
};

/** «FECHAS_HOY.ai» → «HOY»: the date slot as the team says it. */
export const shortDate = (slot: string) =>
  slot.replace(/^FECHAS?_/i, "").replace(/\.ai$/i, "");

export const stem = (name: string) => name.replace(/\.[^.]+$/, "");

/** Row and order values arrive as a list: Convex field names cannot be «CAMPAÑA». */
export const valueOf = (
  values: { column: string; value: string }[] | undefined,
  column: string,
) => values?.find((item) => item.column === column)?.value ?? "";

export const rowSize = (row: Row) => {
  const width = Number(valueOf(row.values, "ANCHO_PX"));
  const height = Number(valueOf(row.values, "ALTO_PX"));
  return width && height ? { width, height } : undefined;
};

export function downloadCsvFile(name: string, content: string) {
  const withBom = content.startsWith("\uFEFF") ? content : `\uFEFF${content}`;
  const url = URL.createObjectURL(
    new Blob([withBom], { type: "text/csv;charset=utf-8" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * What the verification says is left for after applying, one message per state: «Después de
 * este cambio «X» todavía queda sin pedido en la matriz» for 66 pieces is one message with the
 * list of the pieces, not 66.
 */
export function nextSteps(messages: string[]) {
  const groups = new Map<string, string[]>();
  const other: string[] = [];
  for (const message of messages) {
    const match = /^Después de este cambio «(.+)» todavía queda (.+)\.$/.exec(
      message,
    );
    if (!match) other.push(message);
    else groups.set(match[2], [...(groups.get(match[2]) ?? []), match[1]]);
  }
  return [
    ...[...groups].map(([state, pieces]) =>
      pieces.length === 1
        ? {
            key: state,
            text: `Después de este cambio «${pieces[0]}» todavía queda ${state}.`,
            items: [],
          }
        : {
            key: state,
            text: `Después de estos cambios ${pieces.length} piezas todavía quedan ${state}.`,
            items: pieces,
          },
    ),
    ...other.map((text) => ({ key: text, text, items: [] as string[] })),
  ];
}

/** Same data in every column shown: two rows that nothing tells apart. */
export const rowData = (row: Row) =>
  JSON.stringify(row.values.map((v) => [v.column, v.value]));

/** Changes of the CSV that the choices of the panel produce. */
export function choiceEdits(
  problems: Problem[],
  choices: Record<string, Choice>,
  rows: Ready["freeRows"],
  suggestions: Map<string, Suggestion>,
  excluding: Set<string> = new Set(),
): Edit[] {
  const lineOwner = new Map(
    Object.entries(choices).flatMap(([piece, c]) =>
      !excluding.has(piece) && c.csvLine !== undefined
        ? [[c.csvLine, piece] as const]
        : [],
    ),
  );
  return problems.flatMap((problem): Edit[] => {
    if (excluding.has(problem.piece)) return [];
    const choice = choices[problem.piece];
    const suggestion = suggestions.get(problem.piece);
    if (!choice) return [];
    if (problem.status === "csv_duplicate") {
      // The chosen row keeps the ID; the other rows lose it, unless another piece takes them.
      if (choice.csvLine === undefined) return [];
      return (problem.csvLines ?? []).flatMap((line): Edit[] => {
        const row = rows.find((r) => r.csvLine === line);
        if (line === choice.csvLine || !row || lineOwner.has(line)) return [];
        return [
          {
            csvLine: line,
            column: "ID_PIEZA",
            from: row.id,
            to: "",
            piece: problem.piece,
            reason: `El ID está repetido: queda solo en la línea ${choice.csvLine}, la fila elegida para la pieza.`,
            origin: "manual",
          },
        ];
      });
    }
    if (choice.csvLine !== undefined) {
      const row = rows.find((r) => r.csvLine === choice.csvLine);
      if (!row) return [];
      const proposed =
        suggestion?.csvLine === row.csvLine && suggestion.hasEdits;
      const fromAi = proposed && suggestion.source === "ai";
      return [
        {
          csvLine: row.csvLine,
          column: "ID_PIEZA",
          from: row.id,
          to: stem(problem.piece),
          piece: problem.piece,
          reason: proposed
            ? suggestion.explanation
            : "Fila elegida a mano en el panel.",
          origin: fromAi ? "ai" : "manual",
        },
      ];
    }
    if (choice.order && choice.mode === "csv") {
      const order = problem.candidates?.find((c) => c.row === choice.order);
      const csvLine = problem.csvLines?.[0];
      if (!order || !csvLine) return [];
      const fromAi = suggestion?.order === order.row && suggestion.hasEdits;
      return order.differences.map((d) => ({
        csvLine,
        column: d.column,
        from: d.csvValue,
        to: d.matrixValue,
        piece: problem.piece,
        reason: fromAi
          ? suggestion.explanation
          : `Se copia el valor del pedido de la fila ${order.row} de la matriz.`,
        origin: fromAi ? ("ai" as const) : ("manual" as const),
        order: order.row,
      }));
    }
    return [];
  });
}
