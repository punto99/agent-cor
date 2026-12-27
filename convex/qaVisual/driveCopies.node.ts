"use node";

import { generateText, Output } from "ai";
import mammoth from "mammoth";
import { z } from "zod";
import {
  copyDocLimit,
  downloadDriveFile,
  DriveRequestError,
  updateDriveFileContent,
  type DriveFile,
} from "./driveClient";
import { decodeCsv, encodeCsv, loadDriveCsv } from "./driveCsv.node";
import {
  applyCopyColumnToCsv,
  type CopyBlock,
  type CopyFinding,
  type CopyItem,
  type CopyRules,
} from "./model/copies";
import {
  measureChunkCoverage,
  measureDocumentCoverage,
  splitCopyDocIntoChunks,
  type CopyDocChunk,
  type DocumentCoverage,
} from "./model/copyChunks";
import { qaCsvFixer } from "./qaModels";
import type { LlmUsageSink } from "../llmUsage/track";

const extractedBlocksSchema = z.object({
  blocks: z.array(
    z.object({
      heading: z
        .string()
        .describe(
          "Encabezado resumido del bloque (ej. 'NOTORIEDAD · OFFLINE BRAND · META · Post Estático · Combo Doom')",
        ),
      phase: z.string().nullish(),
      channel: z.string().nullish(),
      platform: z.string().nullish(),
      format: z.string().nullish(),
      product: z.string().nullish(),
      moment: z
        .string()
        .nullish()
        .describe(
          "Momento o fecha si el bloque diferencia expectativa vs día del evento (ej. 'Este miércoles 25', 'HOY')",
        ),
      notes: z
        .string()
        .nullish()
        .describe("Notas o aclaraciones presentes en el documento para este bloque"),
      items: z.array(
        z.object({
          kind: z
            .string()
            .describe(
              "Tipo de texto: 'Copy', 'Título', 'Título corto', 'Título largo', 'Descripción', 'Slogan', etc.",
            ),
          version: z
            .string()
            .nullish()
            .describe("Versión si aplica (ej. 'Versión 1', 'Versión 2')"),
          declaredLimit: z
            .number()
            .int()
            .nullish()
            .describe(
              "Límite máximo de caracteres declarado en el documento para este ítem, si figura",
            ),
          text: z
            .string()
            .describe(
              "Texto EXACTO del copy tal como aparece en el documento, sin corregir faltas ni recortar",
            ),
        }),
      ),
    }),
  ),
});

const EXTRACT_PROMPT = `Sos un extractor estructurado de documentos de Copies de campañas publicitarias.
Recibís un fragmento de texto plano de un archivo Word (.docx) con los copies de una campaña.
Tu tarea es dividirlo en bloques normalizados (un bloque por combinación de fase, canal, medio/plataforma, formato, producto y momento/fecha si aplica).

Reglas estrictas:
- EXTRAÉ ABSOLUTAMENTE TODOS los bloques de copy presentes en el fragmento, desde el primero hasta el último. No te detengas en el primer bloque ni omitas bloques repetidos o variantes.
- Si el prompt incluye «CONTEXTO PREVIO», usalo SOLO para completar fase, canal, medio/plataforma o formato heredados de encabezados anteriores; NO generes bloques para ese contexto previo.
- Preservá el campo "text" de cada ítem LITERALMENTE igual a como aparece en el documento (NO corrijas errores de ortografía, tildes, puntuación, espacios ni mayúsculas: el validador de QA necesita ver el texto exacto original).
- Si un mismo encabezado agrupa varios productos y reinicia "Versión 1:" / "Versión 2:" para cada producto, creá un bloque separado por producto.
- Si existen dos bloques con el mismo producto/formato pero distinto momento (por ejemplo expectativa "Este miércoles 25" vs lanzamiento "Hoy 45 % off"), creá bloques separados y completá "moment".
- Extraé "declaredLimit" como entero si el documento menciona un límite de caracteres para ese campo (ej. "máximo 150 caracteres" -> 150, "Títulos cortos 30 caracteres" -> 30).
- Ignorá índices, carátulas vacías o líneas puramente decorativas sin copy.`;

type RawExtractedBlock = z.infer<typeof extractedBlocksSchema>["blocks"][number];

export type ExtractCopyBlocksResult = {
  blocks: CopyBlock[];
  coverage: DocumentCoverage;
  retriedChunks: number;
};

const CHUNK_CONCURRENCY = 4;
const SPLIT_RETRY_MIN_CHARS = 2_600;

async function extractRawBlocksForFragment(args: {
  onUsage?: LlmUsageSink;
  fileName: string;
  fragmentText: string;
  contextHeader: string;
  chunkLabel: string;
  strictReminder?: boolean;
}): Promise<RawExtractedBlock[]> {
  const headerLines = [`Documento: ${args.fileName} (${args.chunkLabel})`];
  if (args.contextHeader) {
    headerLines.push(
      `CONTEXTO PREVIO (solo referencia de encabezados heredados, NO extraer bloques de acá): ${args.contextHeader}`,
    );
  }
  if (args.strictReminder) {
    headerLines.push(
      "RECORDATORIO CRÍTICO: devolvé TODOS los bloques de copy del fragmento completo, sin omitir ni truncar ninguno.",
    );
  }

  const extraction = await generateText({
    model: qaCsvFixer.model,
    output: Output.object({ schema: extractedBlocksSchema }),
    system: EXTRACT_PROMPT,
    prompt: `${headerLines.join("\n")}\n\n---\n${args.fragmentText}`,
    temperature: 0.1,
    maxOutputTokens: 16_384,
  });
  await args.onUsage?.(qaCsvFixer.model, extraction);
  const { output } = extraction;

  return output.blocks.filter((b) =>
    b.items.some((it) => it.text.trim().length > 0),
  );
}

async function extractChunkWithCoverageGuard(
  fileName: string,
  chunk: CopyDocChunk,
  totalChunks: number,
  onUsage?: LlmUsageSink,
): Promise<{
  rawBlocks: RawExtractedBlock[];
  retried: boolean;
  lowCoverage: boolean;
}> {
  const chunkLabel = `parte ${chunk.index + 1}/${totalChunks}`;
  const firstBlocks = await extractRawBlocksForFragment({
    onUsage,
    fileName,
    fragmentText: chunk.text,
    contextHeader: chunk.contextHeader,
    chunkLabel,
  });
  const firstCoverage = measureChunkCoverage(chunk.text, firstBlocks);
  if (!firstCoverage.isLowCoverage) {
    return { rawBlocks: firstBlocks, retried: false, lowCoverage: false };
  }

  // Coverage was suspiciously low: split chunk in half when large, else retry with strict reminder.
  let retryBlocks: RawExtractedBlock[] = [];
  if (chunk.text.length > SPLIT_RETRY_MIN_CHARS) {
    const halfMax = Math.ceil(chunk.text.length / 2) + 200;
    const subChunks = splitCopyDocIntoChunks(chunk.text, {
      maxChunkChars: halfMax,
      minChunkChars: Math.floor(chunk.text.length / 3),
    });
    if (subChunks.length > 1) {
      const subResults = await Promise.all(
        subChunks.map((sub, subIdx) => {
          const combinedContext = [chunk.contextHeader, sub.contextHeader]
            .filter(Boolean)
            .join(" · ");
          return extractRawBlocksForFragment({
            onUsage,
            fileName,
            fragmentText: sub.text,
            contextHeader: combinedContext,
            chunkLabel: `${chunkLabel}.${subIdx + 1}`,
            strictReminder: true,
          });
        }),
      );
      retryBlocks = subResults.flat();
    }
  }

  if (retryBlocks.length === 0) {
    retryBlocks = await extractRawBlocksForFragment({
      onUsage,
      fileName,
      fragmentText: chunk.text,
      contextHeader: chunk.contextHeader,
      chunkLabel: `${chunkLabel} (reintento)`,
      strictReminder: true,
    });
  }

  const retryCoverage = measureChunkCoverage(chunk.text, retryBlocks);
  if (retryCoverage.extractedChars >= firstCoverage.extractedChars) {
    return {
      rawBlocks: retryBlocks,
      retried: true,
      lowCoverage: retryCoverage.isLowCoverage,
    };
  }

  return {
    rawBlocks: firstBlocks,
    retried: true,
    lowCoverage: firstCoverage.isLowCoverage,
  };
}

/**
 * Downloads a .docx (or exports a Google Doc) from Drive, extracts text via mammoth,
 * splits it into safe section/paragraph chunks (~5.5k chars), and extracts structured
 * CopyBlocks in parallel with coverage checks and automatic retries.
 */
export async function extractCopyBlocksFromDriveDoc(
  file: DriveFile,
  onUsage?: LlmUsageSink,
): Promise<ExtractCopyBlocksResult> {
  const bytes = await downloadDriveFile(file, copyDocLimit);
  const { value: rawText } = await mammoth.extractRawText({ buffer: bytes });
  const cleaned = rawText.replace(/\r\n/g, "\n").trim();
  if (!cleaned) {
    return {
      blocks: [],
      coverage: measureDocumentCoverage("", [], 0, 0),
      retriedChunks: 0,
    };
  }

  const chunks = splitCopyDocIntoChunks(cleaned);
  const chunkResults: Array<{
    rawBlocks: RawExtractedBlock[];
    retried: boolean;
    lowCoverage: boolean;
  }> = new Array(chunks.length);

  for (let i = 0; i < chunks.length; i += CHUNK_CONCURRENCY) {
    const batch = chunks.slice(i, i + CHUNK_CONCURRENCY);
    const settled = await Promise.all(
      batch.map((chunk) =>
        extractChunkWithCoverageGuard(file.name, chunk, chunks.length, onUsage),
      ),
    );
    for (let j = 0; j < settled.length; j++) {
      chunkResults[i + j] = settled[j];
    }
  }

  const allBlocks: CopyBlock[] = [];
  let order = 0;
  let lowCoverageChunks = 0;
  let retriedChunks = 0;

  for (const res of chunkResults) {
    if (res.retried) retriedChunks++;
    if (res.lowCoverage) lowCoverageChunks++;

    for (const rawBlock of res.rawBlocks) {
      const items: CopyItem[] = rawBlock.items
        .filter((it) => it.text.trim().length > 0)
        .map((it, idx) => ({
          id: `b${order}_i${idx}`,
          kind: it.kind.trim() || "Copy",
          ...(it.version?.trim() ? { version: it.version.trim() } : {}),
          ...(it.declaredLimit && it.declaredLimit > 0
            ? { declaredLimit: it.declaredLimit }
            : {}),
          text: it.text.trim(),
        }));
      if (!items.length) continue;
      allBlocks.push({
        blockKey: `b${order}`,
        order,
        heading: rawBlock.heading.trim() || `Bloque ${order + 1}`,
        ...(rawBlock.phase?.trim() ? { phase: rawBlock.phase.trim() } : {}),
        ...(rawBlock.channel?.trim() ? { channel: rawBlock.channel.trim() } : {}),
        ...(rawBlock.platform?.trim()
          ? { platform: rawBlock.platform.trim() }
          : {}),
        ...(rawBlock.format?.trim() ? { format: rawBlock.format.trim() } : {}),
        ...(rawBlock.product?.trim() ? { product: rawBlock.product.trim() } : {}),
        ...(rawBlock.moment?.trim() ? { moment: rawBlock.moment.trim() } : {}),
        ...(rawBlock.notes?.trim() ? { notes: rawBlock.notes.trim() } : {}),
        items,
      });
      order++;
    }
  }

  const coverage = measureDocumentCoverage(
    cleaned,
    allBlocks,
    lowCoverageChunks,
    chunks.length,
  );

  return {
    blocks: allBlocks,
    coverage,
    retriedChunks,
  };
}

const aiCopyQaSchema = z.object({
  summary: z
    .string()
    .describe("Resumen breve en español (1 oración) del estado del copy."),
  findings: z.array(
    z.object({
      kind: z.enum(["spelling", "matrix_rule", "coherence"]),
      severity: z.enum(["error", "warning"]),
      itemId: z.string().nullish(),
      message: z.string().describe("Descripción clara y concreta en español."),
      suggestion: z.string().nullish(),
      source: z.string().nullish(),
    }),
  ),
});

const COPY_QA_PROMPT = `Sos el revisor de QA de Copies publicitarios (texto de anuncios, títulos y descripciones).
Revisá ÚNICAMENTE el texto del copy (NO evalúes reglas gráficas, visuales ni técnicas de video).

Reglas estrictas:
1. Ortografía, gramática y puntuación ("spelling"):
   - Marcá errores reales de ortografía, concordancia, puntuación faltante, palabras omitidas o espacios pegados.
   - NO inventes problemas estilísticos menores ni cuestiones marcas registradas, hashtags o nombres de combos/productos propios.
2. Reglas de la matriz aplicables al copy ("matrix_rule"):
   - Evaluá únicamente las indicaciones de la columna COPY (principal) y COMENTARIOS (secundaria) que aplican al TEXTO del copy (ej. tono, CTA/tagline obligatorio, menciones obligatorias, restricciones de redacción).
   - IGNORÁ por completo cualquier indicación que sea solo para la pieza gráfica o el video (ej. fondo blanco, sin fondo, sin precio en imagen, duración en segundos, peso en MB, links de YouTube, cantidad de slides/imágenes, fechas de entrega).
   - NO reportes límites de caracteres ni signos prohibidos (¡!¿?) salvo que veas algo contextual que el código no cubre: los límites exactos de caracteres ya se verifican por código aparte.
3. Coherencia con el pedido de la matriz ("coherence"):
   - Si el copy menciona un precio, producto, fecha o canal/CTA que contradice el pedido de la pieza (ej. el copy dice $14,99 pero la matriz pide $16,50, o pide descargar la App cuando el pedido es compra web), marcalo como error.
   - Si el copy simplemente omite un dato que no es obligatorio mencionar en ese formato, no lo marques como error.
4. Si todo está correcto, devolvé findings vacío.`;

export async function analyzePieceCopyWithAi(args: {
  pieceName: string;
  items: CopyItem[];
  rules: CopyRules;
  expected: {
    product?: string;
    price?: string;
    cta?: string;
    date?: string;
    channel?: string;
    platform?: string;
    format?: string;
  };
  blockNotes?: string;
  onUsage?: LlmUsageSink;
}): Promise<{ summary: string; findings: CopyFinding[] }> {
  const payload = {
    pieza: args.pieceName,
    pedidoMatriz: args.expected,
    reglasCopyMatriz: args.rules.copyRuleLines,
    comentariosMatrizSecundarios: args.rules.commentRuleLines,
    notasDelDocumentoCopies: args.blockNotes ?? null,
    itemsCopy: args.items.map((it) => ({
      itemId: it.id,
      tipo: it.kind,
      version: it.version ?? null,
      texto: it.text,
    })),
  };

  const analysis = await generateText({
    model: qaCsvFixer.model,
    output: Output.object({ schema: aiCopyQaSchema }),
    system: COPY_QA_PROMPT,
    prompt: JSON.stringify(payload, null, 2),
    temperature: 0.15,
  });
  await args.onUsage?.(qaCsvFixer.model, analysis);
  const { output } = analysis;

  const findings: CopyFinding[] = output.findings.map((f, idx) => ({
    id: `ai:${f.kind}:${f.itemId ?? "all"}:${idx}`,
    kind: f.kind,
    severity: f.severity,
    method: "model",
    ...(f.itemId ? { itemId: f.itemId } : {}),
    message: f.message.trim(),
    ...(f.suggestion?.trim() ? { suggestion: f.suggestion.trim() } : {}),
    ...(f.source?.trim() ? { source: f.source.trim() } : {}),
  }));

  return {
    summary: output.summary.trim(),
    findings,
  };
}

/**
 * Updates (or appends at the end) the `COPY` column in Drive's production CSV,
 * preserving BOM, separator, line endings and all other columns.
 * Fails gracefully with a human-readable warning when Drive permissions are read-only.
 */
export async function writeCopyColumnToDriveCsv(
  csvFile: DriveFile,
  copyByPieceKey: Map<string, string>,
  options: { onlyEmpty?: boolean } = {},
): Promise<{
  ok: boolean;
  changed: boolean;
  columnName: string;
  updatedRows: number;
  newVersion?: string;
  warning?: string;
}> {
  const loaded = await loadDriveCsv(csvFile);
  const decoded = decodeCsv(loaded.bytes);
  const { updatedCsv, changed, columnName, updatedRows } = applyCopyColumnToCsv(
    decoded.text,
    copyByPieceKey,
    options,
  );
  if (!changed) {
    return { ok: true, changed: false, columnName, updatedRows: 0 };
  }

  try {
    const encoded = encodeCsv(updatedCsv, decoded.encoding);
    const updated = await updateDriveFileContent(
      csvFile,
      encoded,
      csvFile.version,
    );
    return {
      ok: true,
      changed: true,
      columnName,
      updatedRows,
      newVersion: updated.version,
    };
  } catch (error) {
    if (error instanceof DriveRequestError && error.status === 403) {
      return {
        ok: false,
        changed: false,
        columnName,
        updatedRows: 0,
        warning:
          "Los copies se guardaron en QA Visual, pero la cuenta de servicio no tiene permiso de Editor en Drive para escribir la columna COPY en el CSV.",
      };
    }
    if (error instanceof DriveRequestError && error.status === 409) {
      return {
        ok: false,
        changed: false,
        columnName,
        updatedRows: 0,
        warning:
          "El CSV cambió en Drive mientras se sincronizaban los copies. Volvé a sincronizar para escribir la columna COPY.",
      };
    }
    return {
      ok: false,
      changed: false,
      columnName,
      updatedRows: 0,
      warning:
        error instanceof Error
          ? `Los copies se guardaron en QA Visual, pero no se pudo actualizar el CSV en Drive: ${error.message}`
          : "Los copies se guardaron en QA Visual, pero no se pudo actualizar el CSV en Drive.",
    };
  }
}
