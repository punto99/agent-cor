export type CopyDocChunk = {
  index: number;
  text: string;
  contextHeader: string;
};

export type ChunkCoverage = {
  chunkChars: number;
  extractedChars: number;
  blockCount: number;
  ratio: number;
  isLowCoverage: boolean;
};

export type DocumentCoverage = {
  docChars: number;
  extractedChars: number;
  blockCount: number;
  ratio: number;
  lowCoverageChunks: number;
  totalChunks: number;
  isIncomplete: boolean;
};

export const DEFAULT_MAX_CHUNK_CHARS = 5_500;
export const DEFAULT_MIN_CHUNK_CHARS = 2_200;
export const LOW_COVERAGE_CHUNK_MIN_CHARS = 600;
export const LOW_COVERAGE_CHUNK_RATIO = 0.18;
export const INCOMPLETE_DOC_MIN_CHARS = 1_000;
export const INCOMPLETE_DOC_RATIO = 0.15;

const COPY_ITEM_LINE_RE =
  /^(versi[oó]n\s*\d*|t[ií]tulo|cuerpo\s+de\s+texto|copy\b|m[aá]ximo\b|descripci[oó]n\b|slogan\b|links?\b|https?:\/\/|\d+\.\s+)/i;

const PHASE_RESET_RE =
  /^(#{1,2}\s+\S|(?:acciones\s+de\s+valor\s+)?(?:notoriedad|consideraci[oó]n|adquisici[oó]n|retenci[oó]n)\b)/i;

const MAJOR_SECTION_RE =
  /^(#{2,3}\s+\S|(?:acciones\s+de\s+valor|notoriedad|consideraci[oó]n|adquisici[oó]n|retenci[oó]n|offline|online|web\s+|meta\b|pmax\b|spotify\b|blastday\b|connectedtv\b|el\s+universo\b|push\s+notification))/i;

const FORMAT_HEADER_RE =
  /^(post\s+est[aá]tic|post\s+carrousel|video\s+ad|carrousel|carousel|stories|canvas|banner|animaci[oó]n|push\s+notification)/i;

function isMostlyUppercase(line: string): boolean {
  const letters = line.replace(/[^a-zA-ZÁÉÍÓÚÜÑáéíóúüñ]/g, "");
  if (letters.length < 3) return false;
  const upper = letters.replace(/[^A-ZÁÉÍÓÚÜÑ]/g, "");
  return upper.length / letters.length >= 0.75;
}

function stripHeadingHashes(line: string): string {
  return line.replace(/^#{1,6}\s*/, "").trim();
}

export function isHeadingLikeLine(rawLine: string): boolean {
  const trimmed = rawLine.trim();
  if (!trimmed) return false;
  const stripped = stripHeadingHashes(trimmed);
  if (!stripped || stripped.length > 90) return false;
  if (COPY_ITEM_LINE_RE.test(stripped)) return false;
  if (/^#{1,4}\s+\S/.test(trimmed)) return true;
  if (trimmed.startsWith("#")) return false;
  if (/[.!?]$/.test(stripped)) return false;
  return isMostlyUppercase(stripped) || FORMAT_HEADER_RE.test(stripped);
}

type HeadingState = {
  phase: string | null;
  sections: string[];
};

function formatHeadingState(state: HeadingState): string {
  const parts = [
    ...(state.phase ? [state.phase] : []),
    ...state.sections.filter((s) => s !== state.phase),
  ];
  return parts.join(" · ");
}

function updateHeadingState(state: HeadingState, lines: string[]): HeadingState {
  let phase = state.phase;
  let sections = [...state.sections];
  for (const raw of lines) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    if (PHASE_RESET_RE.test(trimmed)) {
      const cleaned = stripHeadingHashes(trimmed);
      if (cleaned) {
        phase = cleaned;
        sections = [];
      }
      continue;
    }
    if (!isHeadingLikeLine(trimmed)) continue;
    const cleaned = stripHeadingHashes(trimmed);
    if (!cleaned || cleaned === phase) continue;
    sections = sections.filter((h) => h !== cleaned);
    sections.push(cleaned);
    if (sections.length > 4) sections = sections.slice(-4);
  }
  return { phase, sections };
}

function findBestSplitIndex(lines: string[], minChunkChars: number): number {
  const cumulative: number[] = [];
  let sum = 0;
  for (const line of lines) {
    sum += line.length + 1;
    cumulative.push(sum);
  }

  let majorIdx = -1;
  let cleanBlankIdx = -1;
  let anyBlankIdx = -1;

  for (let i = lines.length - 1; i >= 1; i--) {
    const charsBefore = cumulative[i - 1];
    if (charsBefore < minChunkChars) break;

    const line = lines[i].trim();
    if (majorIdx === -1 && line && MAJOR_SECTION_RE.test(line)) {
      majorIdx = i;
    }

    if (lines[i - 1].trim() === "") {
      if (anyBlankIdx === -1) anyBlankIdx = i;
      if (
        cleanBlankIdx === -1 &&
        line &&
        !COPY_ITEM_LINE_RE.test(stripHeadingHashes(line))
      ) {
        cleanBlankIdx = i;
      }
    }
  }

  if (majorIdx > 0) return majorIdx;
  if (cleanBlankIdx > 0) return cleanBlankIdx;
  if (anyBlankIdx > 0) return anyBlankIdx;
  return lines.length;
}

/**
 * Splits a Copies document into smaller chunks (~5.5k chars by default) on clean section
 * or paragraph boundaries, carrying forward recent section headings as context.
 */
export function splitCopyDocIntoChunks(
  rawText: string,
  options?: { maxChunkChars?: number; minChunkChars?: number },
): CopyDocChunk[] {
  const cleaned = rawText.replace(/\r\n/g, "\n").trim();
  if (!cleaned) return [];

  const maxChunkChars = options?.maxChunkChars ?? DEFAULT_MAX_CHUNK_CHARS;
  const minChunkChars =
    options?.minChunkChars ?? Math.min(DEFAULT_MIN_CHUNK_CHARS, Math.floor(maxChunkChars * 0.4));

  if (cleaned.length <= maxChunkChars) {
    return [{ index: 0, text: cleaned, contextHeader: "" }];
  }

  const allLines = cleaned.split("\n");
  const chunks: CopyDocChunk[] = [];
  let headingState: HeadingState = { phase: null, sections: [] };
  let buffer: string[] = [];
  let bufferChars = 0;

  const flush = (splitAt: number) => {
    const head = buffer.slice(0, splitAt);
    const tail = buffer.slice(splitAt);
    const text = head.join("\n").trim();
    if (text) {
      chunks.push({
        index: chunks.length,
        text,
        contextHeader: chunks.length > 0 ? formatHeadingState(headingState) : "",
      });
    }
    headingState = updateHeadingState(headingState, head);
    buffer = tail;
    bufferChars = tail.reduce((acc, l) => acc + l.length + 1, 0);
  };

  for (const line of allLines) {
    const lineCost = line.length + 1;
    if (buffer.length > 0 && bufferChars + lineCost > maxChunkChars) {
      const splitAt = findBestSplitIndex(buffer, minChunkChars);
      flush(Math.max(1, splitAt));
    }
    buffer.push(line);
    bufferChars += lineCost;
  }

  if (buffer.length > 0) {
    flush(buffer.length);
  }

  return chunks;
}

function meaningfulCharCount(text: string): number {
  return text
    .replace(/^#{1,6}\s*/gm, "")
    .replace(/\s+/g, " ")
    .trim().length;
}

function extractedItemCharCount(
  blocks: Array<{ items: Array<{ text: string }> }>,
): number {
  let total = 0;
  for (const block of blocks) {
    for (const item of block.items) {
      total += item.text.trim().length;
    }
  }
  return total;
}

export function measureChunkCoverage(
  chunkText: string,
  blocks: Array<{ items: Array<{ text: string }> }>,
): ChunkCoverage {
  const chunkChars = meaningfulCharCount(chunkText);
  const extractedChars = extractedItemCharCount(blocks);
  const ratio = chunkChars > 0 ? extractedChars / chunkChars : 1;
  const isLowCoverage =
    chunkChars >= LOW_COVERAGE_CHUNK_MIN_CHARS &&
    (blocks.length === 0 || ratio < LOW_COVERAGE_CHUNK_RATIO);

  return {
    chunkChars,
    extractedChars,
    blockCount: blocks.length,
    ratio,
    isLowCoverage,
  };
}

export function measureDocumentCoverage(
  docText: string,
  blocks: Array<{ items: Array<{ text: string }> }>,
  lowCoverageChunks: number,
  totalChunks: number,
): DocumentCoverage {
  const docChars = meaningfulCharCount(docText);
  const extractedChars = extractedItemCharCount(blocks);
  const ratio = docChars > 0 ? extractedChars / docChars : 1;
  const isIncomplete =
    docChars >= INCOMPLETE_DOC_MIN_CHARS &&
    (blocks.length === 0 ||
      ratio < INCOMPLETE_DOC_RATIO ||
      (totalChunks > 1 && lowCoverageChunks > totalChunks / 2));

  return {
    docChars,
    extractedChars,
    blockCount: blocks.length,
    ratio,
    lowCoverageChunks,
    totalChunks,
    isIncomplete,
  };
}
