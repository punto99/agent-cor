import { normalize, pieceKey } from "./normalize";
import { csvTable } from "./productionCsv";

export type CopyItem = {
  id: string;
  kind: string;
  version?: string;
  declaredLimit?: number;
  text: string;
};

export type CopyBlock = {
  blockKey: string;
  order: number;
  heading: string;
  phase?: string;
  channel?: string;
  platform?: string;
  format?: string;
  product?: string;
  moment?: string;
  notes?: string;
  items: CopyItem[];
};

export type CopyFinding = {
  id: string;
  kind:
    | "char_limit"
    | "punctuation_rule"
    | "spelling"
    | "matrix_rule"
    | "coherence";
  severity: "error" | "warning";
  method: "deterministic" | "model";
  itemId?: string;
  message: string;
  suggestion?: string;
  source?: string;
};

export type CopyLimitKind =
  | "body"
  | "title"
  | "short_title"
  | "long_title"
  | "description"
  | "slogan";

export type CopyRules = {
  limits: Partial<Record<CopyLimitKind, number>>;
  noExclamation: boolean;
  noQuestion: boolean;
  noAllCaps: boolean;
  noEmojis: boolean;
  /** Copy-relevant lines kept from Excel COPY/COPIES column (excluding video/graphic specs). */
  copyRuleLines: string[];
  /** Copy-relevant lines kept from Excel COMENTARIOS column (excluding visual/graphic/video specs). */
  commentRuleLines: string[];
};

const NON_COPY_LINE_PATTERNS: RegExp[] = [
  /\bduraci[oó]n\b.*\bseg/i,
  /\b(?:bumper|video)\b.*\b\d+\s*seg/i,
  /\btama[ñn]o\s+del\s+archivo\b/i,
  /\b\d+\s*(?:mb|gb|kb)\b/i,
  /\bsin\s+fondo\b/i,
  /\bfondo\s+(?:de\s+color\s+)?blanco\b/i,
  /\bsin\s+texto\b/i,
  /\benviar\s+links?\s+de\s+youtube\b/i,
  /\blinks?\s+de\s+youtube\b/i,
  /\bdos\s+d[ií]as\s+de\s+anticipaci[oó]n\b/i,
  /\bfecha\s+del\s+blast\b/i,
  /\bdeben\s+ser\s+\d+\s+slide/i,
  /\brelaci[oó]n\s+de\s+aspecto\b/i,
  /\bm[aá]ximo\s+de\s+im[aá]genes\b/i,
  /\bgeneraci[oó]n\s+de\s+im[aá]genes\b/i,
  /\bformatos?\s+de\s+duraci[oó]n\b/i,
  /\bm[aá]ximo\s+\d+\s*segundos\b/i,
  /\b\d+\s*segundos\s+m[ií]nimo\b/i,
];

function isNonCopyTechnicalLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return true;
  // If the line explicitly mentions caracteres / copy / titulo / descripcion / slogan / cta / tagline / signos / emojis, keep it!
  if (
    /\b(?:caracteres?|copy|copies|t[ií]tulo|titutlo|descripci[oó]n|slogan|tagline|cta|call\s+to\s+action|signos|exclamaci[oó]n|interrogaci[oó]n|may[uú]sculas|emojis|texto|mencionar|comunicaci[oó]n)\b/i.test(
      trimmed,
    )
  ) {
    return false;
  }
  return NON_COPY_LINE_PATTERNS.some((pattern) => pattern.test(trimmed));
}

function classifyLimitKind(raw: string): CopyLimitKind {
  const n = normalize(raw);
  if (/TITUL.*LARG|TITUTL.*LARG/.test(n)) return "long_title";
  if (/TITUL.*CORT|TITUTL.*CORT/.test(n)) return "short_title";
  if (/TITUL|TITUTL|HEADLINE/.test(n)) return "title";
  if (/DESCRIP/.test(n)) return "description";
  if (/SLOGAN/.test(n)) return "slogan";
  return "body";
}

export function classifyCopyItemKind(kind: string): CopyLimitKind {
  return classifyLimitKind(kind);
}

/**
 * Extracts copy-only rules from Excel `COPY`/`COPIES` (primary) and `COMENTARIOS` (secondary).
 * Explicitly ignores graphic/video/delivery logistics instructions meant for visual pieces.
 */
export function parseCopyRulesFromMatrix(
  copyCell?: string,
  commentCell?: string,
): CopyRules {
  const limits: Partial<Record<CopyLimitKind, number>> = {};
  const copyLines = (copyCell ?? "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !isNonCopyTechnicalLine(l));

  const commentLines = (commentCell ?? "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !isNonCopyTechnicalLine(l));

  for (const line of copyLines) {
    // Match patterns like:
    // "Máximo 150 caracteres"
    // "Titulo Máximo 40 caracteres" / "Titutlo: 25 Caracteres incluidos espacios"
    // "15 Títulos maximo 30 caracteres" / "5 Títulos largos maximo 90 caracteres"
    // "Títulos (hasta 15): 30 Caracteres"
    // "Descripciones (Hasta 5): 90 Caracteres (INCLUYENDO LOS ESPACIOS)"
    // "Slogan: 40 caracteres incluyendo espacios."
    const match =
      /(?:^|[\s:;.-])(\d{2,4})\s*caracteres\b/i.exec(line) ??
      /(?:m[aá]ximo|max\.?)\s*:?\s*(\d{2,4})\b/i.exec(line);
    if (match) {
      const limit = Number(match[1]);
      if (Number.isFinite(limit) && limit >= 10 && limit <= 2000) {
        const kind = classifyLimitKind(line);
        // Keep the strictest limit if the same kind appears twice (e.g. "5 Descripciones 90" + "1 Descripción 60")
        const existing = limits[kind];
        if (!existing || limit > existing) {
          limits[kind] = limit;
        }
      }
    }
  }

  const combined = [...copyLines, ...commentLines].join("\n");
  const normCombined = normalize(combined);

  const noExclamation =
    /NO\s+DEBEN?\s+(?:TENER|CONTENER|INCLUIR|USAR|LLEVAR)[^.\n]*EXCLAMACION/.test(
      normCombined,
    ) || /SIN\s+SIGNOS\s+DE\s+EXCLAMACION/.test(normCombined);

  const noQuestion =
    /NO\s+DEBEN?\s+(?:TENER|CONTENER|INCLUIR|USAR|LLEVAR)[^.\n]*INTERROGACION/.test(
      normCombined,
    ) || /SIN\s+SIGNOS\s+DE\s+INTERROGACION/.test(normCombined);

  const noAllCaps =
    /NO\s+DEBEN?\s+(?:TENER|CONTENER|INCLUIR|USAR|LLEVAR)[^.\n]*MAYUSCULAS/.test(
      normCombined,
    ) || /SIN\s+PALABRAS[^.\n]*MAYUSCULAS/.test(normCombined);

  const noEmojis =
    /NO\s+DEBEN?\s+(?:TENER|CONTENER|INCLUIR|USAR|LLEVAR)[^.\n]*EMOJI/.test(
      normCombined,
    ) || /SIN\s+EMOJIS?/.test(normCombined);

  return {
    limits,
    noExclamation,
    noQuestion,
    noAllCaps,
    noEmojis,
    copyRuleLines: copyLines,
    commentRuleLines: commentLines,
  };
}

/** Resolves the effective character limit for a copy item (matrix COPY rule wins; falls back to doc declaredLimit). */
export function resolveItemLimit(
  item: CopyItem,
  rules: CopyRules,
): { limit?: number; source?: string } {
  const kind = classifyCopyItemKind(item.kind);
  const matrixLimit =
    rules.limits[kind] ??
    (kind === "short_title" ? rules.limits.title : undefined) ??
    (kind === "title" ? rules.limits.short_title : undefined);

  if (matrixLimit !== undefined) {
    return { limit: matrixLimit, source: "Matriz Excel (columna COPY)" };
  }
  if (item.declaredLimit && item.declaredLimit > 0) {
    return { limit: item.declaredLimit, source: "Documento de Copies" };
  }
  return {};
}

const ALLOWED_ACRONYMS = new Set([
  "KFC",
  "APP",
  "OFF",
  "PVP",
  "PYC",
  "BBQ",
  "USA",
  "ECU",
  "WEB",
  "COM",
  "CTA",
  "PMAX",
  "META",
  "DOOM",
  "HOT",
  "VIP",
  "NEW",
  "HOY",
  "SOLO",
]);

const EMOJI_RE = /\p{Extended_Pictographic}/u;

/**
 * Deterministic copy verification: exact character counts (including spaces) + explicit punctuation/caps/emoji rules.
 */
export function evaluateCopyDeterministic(
  items: CopyItem[],
  rules: CopyRules,
): CopyFinding[] {
  const findings: CopyFinding[] = [];

  for (const item of items) {
    const text = item.text.trim();
    if (!text) continue;
    const len = text.length;
    const { limit, source } = resolveItemLimit(item, rules);

    if (limit !== undefined && len > limit) {
      findings.push({
        id: `char_limit:${item.id}`,
        kind: "char_limit",
        severity: "error",
        method: "deterministic",
        itemId: item.id,
        message: `${item.kind}${item.version ? ` (${item.version})` : ""} excede el límite: tiene ${len} caracteres y el máximo permitido es ${limit} (+${len - limit}).`,
        suggestion: `Recortar al menos ${len - limit} caracteres para cumplir con el máximo de ${limit}.`,
        source,
      });
    }

    if (rules.noExclamation && /[¡!]/.test(text)) {
      findings.push({
        id: `no_exclamation:${item.id}`,
        kind: "punctuation_rule",
        severity: "error",
        method: "deterministic",
        itemId: item.id,
        message: `${item.kind}${item.version ? ` (${item.version})` : ""} contiene signos de exclamación (¡!), pero la matriz indica no usarlos.`,
        suggestion: "Eliminar los signos de exclamación del copy.",
        source: "Matriz Excel (COPY / COMENTARIOS)",
      });
    }

    if (rules.noQuestion && /[¿?]/.test(text)) {
      findings.push({
        id: `no_question:${item.id}`,
        kind: "punctuation_rule",
        severity: "error",
        method: "deterministic",
        itemId: item.id,
        message: `${item.kind}${item.version ? ` (${item.version})` : ""} contiene signos de interrogación (¿?), pero la matriz indica no usarlos.`,
        suggestion: "Eliminar los signos de interrogación del copy.",
        source: "Matriz Excel (COPY / COMENTARIOS)",
      });
    }

    if (rules.noEmojis && EMOJI_RE.test(text)) {
      findings.push({
        id: `no_emojis:${item.id}`,
        kind: "punctuation_rule",
        severity: "error",
        method: "deterministic",
        itemId: item.id,
        message: `${item.kind}${item.version ? ` (${item.version})` : ""} contiene emojis, pero la matriz indica no usarlos.`,
        suggestion: "Quitar los emojis del copy.",
        source: "Matriz Excel (COMENTARIOS)",
      });
    }

    if (rules.noAllCaps) {
      const capsWords = text
        .split(/[\s.,;:¡!¿?()"'«»/\\|+-]+/)
        .filter(
          (w) =>
            w.length >= 4 &&
            /^[A-ZÁÉÍÓÚÜÑ]+$/.test(w) &&
            !ALLOWED_ACRONYMS.has(w),
        );
      if (capsWords.length > 0) {
        findings.push({
          id: `no_all_caps:${item.id}`,
          kind: "punctuation_rule",
          severity: "warning",
          method: "deterministic",
          itemId: item.id,
          message: `${item.kind}${item.version ? ` (${item.version})` : ""} usa palabras en mayúsculas sostenidas (${capsWords.slice(0, 4).join(", ")}), y la matriz pide evitarlas.`,
          suggestion: "Escribir esas palabras en formato oración o capitalización normal.",
          source: "Matriz Excel (COMENTARIOS)",
        });
      }
    }
  }

  return findings;
}

/**
 * Formats a piece's copy items into a clean, readable multiline string for the CSV `COPY` column.
 */
export function formatCopyForCsv(items: CopyItem[]): string {
  const valid = items.filter((item) => item.text.trim().length > 0);
  if (!valid.length) return "";
  if (valid.length === 1 && !valid[0].version && /^copy$/i.test(valid[0].kind.trim())) {
    return valid[0].text.trim();
  }

  const lines: string[] = [];
  let lastVersion: string | undefined;
  for (const item of valid) {
    const version = item.version?.trim();
    if (version && version !== lastVersion) {
      if (lines.length > 0) lines.push("");
      lines.push(`${version}:`);
      lastVersion = version;
    }
    const kind = item.kind.trim();
    const prefix = kind ? `${kind}: ` : "";
    lines.push(`${prefix}${item.text.trim()}`);
  }
  return lines.join("\n");
}

function tokenSet(value?: string): Set<string> {
  if (!value) return new Set();
  return new Set(
    normalize(value)
      .split(/\s+/)
      .filter((t) => t.length >= 2 && !["DE", "EL", "LA", "EN", "CON", "POR", "DEL", "LOS", "LAS"].includes(t)),
  );
}

function overlapRatio(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let hits = 0;
  for (const t of a) if (b.has(t)) hits++;
  return hits / Math.min(a.size, b.size);
}

export type PieceMatchInput = {
  pieceName: string;
  phase?: string;
  channel?: string;
  platform?: string;
  format?: string;
  product?: string;
  dateAsset?: string;
};

/**
 * Matches a piece (using its CSV/Matrix metadata) to the best CopyBlock from the campaign's Copies doc.
 */
export function matchPieceToCopyBlock(
  piece: PieceMatchInput,
  blocks: CopyBlock[],
): { block: CopyBlock; score: number; reason: string } | null {
  if (!blocks.length) return null;

  const pPhase = normalize(piece.phase ?? "");
  const pChannel = normalize(piece.channel ?? "");
  const pPlatform = normalize(piece.platform ?? "");
  const pFormat = normalize(piece.format ?? "");
  const pProductTokens = tokenSet(piece.product || piece.pieceName);
  const pNameTokens = tokenSet(piece.pieceName);
  const pDate = normalize(piece.dateAsset ?? "");

  let best: { block: CopyBlock; score: number; reasons: string[] } | null = null;

  for (const block of blocks) {
    if (!block.items.length) continue;
    let score = 0;
    const reasons: string[] = [];

    const bPhase = normalize(block.phase ?? "");
    const bChannel = normalize(block.channel ?? "");
    const bPlatform = normalize(block.platform ?? "");
    const bFormat = normalize(block.format ?? "");
    const bProductTokens = tokenSet(block.product || block.heading);
    const bMoment = normalize(block.moment ?? "");
    const bHeading = normalize(block.heading);

    // Platform match (strong signal)
    if (pPlatform && bPlatform) {
      if (bPlatform.includes(pPlatform) || pPlatform.includes(bPlatform)) {
        score += 22;
        reasons.push(`medio ${block.platform}`);
      } else {
        score -= 12;
      }
    }

    // Channel match (e.g., DOMICILIO, EXPRESS, AUTORAPIDO, BRAND, WEB, PARAGUAS)
    if (pChannel && bChannel) {
      const chOverlap = overlapRatio(tokenSet(pChannel), tokenSet(bChannel));
      if (chOverlap >= 0.5) {
        score += 20 * chOverlap;
        reasons.push(`canal ${block.channel}`);
      } else if (chOverlap === 0) {
        score -= 8;
      }
    }

    // Phase match
    if (pPhase && bPhase) {
      const phOverlap = overlapRatio(tokenSet(pPhase), tokenSet(bPhase));
      if (phOverlap >= 0.5) {
        score += 14 * phOverlap;
        reasons.push(`fase ${block.phase}`);
      }
    }

    // Format match (Post / Stories / Banner / Carousel)
    if (pFormat && bFormat) {
      const fOverlap = overlapRatio(tokenSet(pFormat), tokenSet(bFormat));
      if (fOverlap > 0) {
        score += 12 * fOverlap;
        reasons.push(`formato ${block.format}`);
      }
    }

    // Product match (very strong signal)
    const prodOverlap = overlapRatio(pProductTokens, bProductTokens);
    const nameOverlap = overlapRatio(pNameTokens, bProductTokens);
    const bestProd = Math.max(prodOverlap, nameOverlap);
    if (bestProd > 0) {
      score += 30 * bestProd;
      if (block.product) reasons.push(`producto ${block.product}`);
    }

    // Date / Moment tie-breaker ("HOY" vs "EXPECTATIVA" / specific day number)
    if (pDate && (bMoment || bHeading)) {
      const target = `${bMoment} ${bHeading}`;
      const isHoy = /\bHOY\b/.test(pDate);
      const blockIsHoy = /\bHOY\b/.test(target);
      const dayMatch = pDate.match(/\b(\d{1,2})\b/);
      if (isHoy && blockIsHoy) {
        score += 12;
        reasons.push("momento HOY");
      } else if (isHoy && !blockIsHoy && /\b(?:EXPECTATIVA|ESTE\s+\w+\s+\d{1,2})\b/.test(target)) {
        score -= 10;
      } else if (dayMatch && new RegExp(`\\b${dayMatch[1]}\\b`).test(target)) {
        score += 12;
        reasons.push(`fecha ${dayMatch[1]}`);
      }
    }

    if (!best || score > best.score) {
      best = { block, score, reasons };
    }
  }

  if (!best || best.score < 22) return null;
  return {
    block: best.block,
    score: best.score,
    reason: best.reasons.length
      ? `Coincidencia por ${best.reasons.join(", ")}`
      : "Coincidencia automática",
  };
}

function escapeCsvCell(value: string, separator: string): string {
  const needsQuotes =
    value.includes('"') ||
    value.includes(separator) ||
    value.includes("\n") ||
    value.includes("\r");
  if (!needsQuotes) return value;
  return `"${value.replace(/"/g, '""')}"`;
}

/**
 * Adds (at the end) or updates in place the `COPY` column in a production CSV.
 * - If a `COPY` column already exists, updates it in place.
 * - Else if a `COPIES` column exists, updates it in place (avoiding duplicates).
 * - Else appends a new `COPY` column at the end of the header and every row.
 * With `onlyEmpty`, cells that already have text are kept, so syncing again does not rewrite them.
 * Preserves BOM, original separator (`,` or `;`), line endings, and every other cell verbatim.
 */
export function applyCopyColumnToCsv(
  csvText: string,
  copyByPieceKey: Map<string, string>,
  /** Only fill empty COPY cells (creating the column if needed); never replace a written one. */
  { onlyEmpty = false }: { onlyEmpty?: boolean } = {},
): {
  updatedCsv: string;
  changed: boolean;
  columnName: string;
  updatedRows: number;
} {
  const hasBom = csvText.startsWith("\uFEFF");
  const lineEnding = csvText.includes("\r\n") ? "\r\n" : "\n";
  const trailingNewline = /\r?\n$/.test(csvText);

  const { separator, records } = csvTable(csvText);
  if (!records.length) {
    return { updatedCsv: csvText, changed: false, columnName: "COPY", updatedRows: 0 };
  }

  const headerFields = records[0].fields.map((f) => f.value.trim());
  const idIndex = headerFields.findIndex((h) => h === "ID_PIEZA");
  if (idIndex === -1) {
    throw new Error("Falta la columna ID_PIEZA en el CSV.");
  }

  let copyIndex = headerFields.findIndex((h) => h.toUpperCase() === "COPY");
  let columnName = "COPY";
  if (copyIndex === -1) {
    const aliasesIdx = headerFields.findIndex((h) => h.toUpperCase() === "COPIES");
    if (aliasesIdx !== -1) {
      copyIndex = aliasesIdx;
      columnName = headerFields[aliasesIdx];
    }
  }

  const addingColumn = copyIndex === -1;
  const targetColCount = addingColumn ? headerFields.length + 1 : headerFields.length;
  if (addingColumn) copyIndex = headerFields.length;

  let changed = addingColumn;
  let updatedRows = 0;

  const outLines: string[] = [];

  for (let r = 0; r < records.length; r++) {
    const rec = records[r];
    const cells = rec.fields.map((f) => csvText.slice(f.start, f.end));
    while (cells.length < targetColCount) {
      cells.push("");
    }

    if (r === 0) {
      if (addingColumn) {
        cells[copyIndex] = escapeCsvCell("COPY", separator);
      }
      outLines.push(cells.join(separator));
      continue;
    }

    const rawId = rec.fields[idIndex]?.value.trim() ?? "";
    const key = rawId ? pieceKey(rawId) : "";
    if (key && copyByPieceKey.has(key)) {
      const nextValue = copyByPieceKey.get(key) ?? "";
      const prevValue = rec.fields[copyIndex]?.value ?? "";
      if (onlyEmpty && prevValue.trim()) {
        // Already written (by a person or an earlier sync): leave it exactly as it is.
      } else if (prevValue !== nextValue) {
        cells[copyIndex] = escapeCsvCell(nextValue, separator);
        changed = true;
        updatedRows++;
      } else if (addingColumn) {
        cells[copyIndex] = escapeCsvCell(nextValue, separator);
        if (nextValue) updatedRows++;
      }
    }

    outLines.push(cells.join(separator));
  }

  const body = outLines.join(lineEnding) + (trailingNewline ? lineEnding : "");
  const updatedCsv = (hasBom ? "\uFEFF" : "") + body;
  return { updatedCsv, changed, columnName, updatedRows };
}

/**
 * Reads the `COPY`/`COPIES` and `COMENTARIOS` cells for every row of `PRODUCCION` in a parsed matrix.
 */
export function extractMatrixCopyColumns(
  cells: { sheet: string; cell: string; text: string }[] | undefined,
): {
  byRow: Map<string, { copyRule: string; commentRule: string }>;
  copyColumn?: string;
  commentColumn?: string;
} {
  const byRow = new Map<string, { copyRule: string; commentRule: string }>();
  if (!cells?.length) return { byRow };

  const header = cells.find(
    (c) =>
      c.sheet === "PRODUCCION" &&
      /^A\d+$/.test(c.cell) &&
      normalize(c.text) === "CAMPANA",
  );
  if (!header) return { byRow };
  const headerRow = header.cell.slice(1);

  const findCol = (pattern: RegExp) =>
    cells
      .find(
        (c) =>
          c.sheet === "PRODUCCION" &&
          c.cell.replace(/^[A-Z]+/, "") === headerRow &&
          pattern.test(normalize(c.text)),
      )
      ?.cell.replace(/\d+$/, "");

  const copyColumn = findCol(/^COP(?:Y|IES)$/);
  const commentColumn = findCol(/^COMENTARIOS?$/);

  const cellMap = new Map(
    cells
      .filter((c) => c.sheet === "PRODUCCION")
      .map((c) => [c.cell, c.text]),
  );

  for (const c of cells) {
    if (c.sheet !== "PRODUCCION" || !/^A\d+$/.test(c.cell)) continue;
    const row = c.cell.slice(1);
    if (Number(row) <= Number(headerRow)) continue;
    const copyRule = copyColumn ? (cellMap.get(`${copyColumn}${row}`) ?? "").trim() : "";
    const commentRule = commentColumn
      ? (cellMap.get(`${commentColumn}${row}`) ?? "").trim()
      : "";
    if (copyRule || commentRule) {
      byRow.set(row, { copyRule, commentRule });
    }
  }

  return { byRow, copyColumn, commentColumn };
}
