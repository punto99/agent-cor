/**
 * How much two piece names look alike, by their words. Used to order the free CSV rows offered
 * to a piece without a row: in the panel (most similar first) and in the review with the AI
 * (only the most similar rows are sent), and to propose a row when the name leaves no doubt
 * ({@link codeRowFor}). Proposals are never applied without the team.
 */
export const foldName = (text: string) =>
  text.normalize("NFD").replace(/\p{M}/gu, "").toUpperCase();

/** Words of a name, without accents and in upper case («Estático_5» → ESTATICO, 5). */
export const nameWords = (text: string) =>
  foldName(text)
    .split(/[^A-Z0-9]+/)
    .filter(Boolean);

const CHANNEL = /^(OFFLINE|ONLINE)$/;
const DATE =
  /^(HOY|(LUNES|MARTES|MIERCOLES|JUEVES|VIERNES|SABADO|DOMINGO)\d{1,2})$/;

/** The date at the end of a piece name («…_MIERCOLES25.png» → MIERCOLES25), if any. */
export function nameDate(name: string) {
  const last = nameWords(name.replace(/\.[^.]+$/, "")).at(-1);
  return last && DATE.test(last) ? last : undefined;
}

/**
 * Words that identify the order of a piece or a row: without the channel prefix (OFFLINE_,
 * ONLINE_) and the date at the end, which the files carry and the CSV IDs often do not.
 */
export function identityWords(name: string) {
  const words = nameWords(name.replace(/\.[^.]+$/, ""));
  if (words.length > 1 && CHANNEL.test(words[0])) words.shift();
  if (words.length > 1 && DATE.test(words.at(-1)!)) words.pop();
  return words;
}

/** Shared words over all words (0 to 1). */
export function nameSimilarity(a: string[], b: string[]) {
  const left = new Set(a);
  const right = new Set(b);
  if (!left.size || !right.size) return 0;
  let shared = 0;
  for (const word of left) if (right.has(word)) shared++;
  return shared / (left.size + right.size - shared);
}

/** Part of the words of the piece that the row has (0 to 1). */
export function nameCoverage(piece: string[], row: string[]) {
  const left = new Set(piece);
  const right = new Set(row);
  if (!left.size || !right.size) return 0;
  let shared = 0;
  for (const word of left) if (right.has(word)) shared++;
  return shared / left.size;
}

/**
 * Similarity of a row to a piece: mostly how many words of the piece the row has, so a longer
 * ID that describes the same order («…_8_PRESAS_1_PAPA_FRITA…») is not ranked below a shorter
 * one of another order («…_10_PRESAS»); the shared words over all words break ties.
 */
export function rowScore(piece: string[], row: string[]) {
  return (3 * nameCoverage(piece, row) + nameSimilarity(piece, row)) / 4;
}

/**
 * Rows ordered for a piece: most similar ID first, then the rows of its size, then by line.
 * `size` reads the width and height of a row when it has them.
 */
export function rankRows<T extends { csvLine: number; id: string }>(
  piece: { name: string; width?: number; height?: number },
  rows: T[],
  size: (row: T) => { width: number; height: number } | undefined,
) {
  const words = identityWords(piece.name);
  return rows
    .map((row) => {
      const measured = size(row);
      return {
        row,
        size: measured,
        score: rowScore(words, identityWords(row.id)),
        sized:
          !!measured &&
          measured.width === piece.width &&
          measured.height === piece.height,
      };
    })
    .sort(
      (a, b) =>
        b.score - a.score ||
        Number(b.sized) - Number(a.sized) ||
        a.row.csvLine - b.row.csvLine,
    );
}

/**
 * The row a piece clearly takes, found by code without the AI: the only ID of the free rows
 * that has every word of the piece (without its channel and date), of the same size. When that
 * ID repeats, the date of the piece name chooses the row by its `date` (SLOT_FECHA); rows that
 * nothing tells apart are left to the team.
 */
export function codeRowFor<T extends { csvLine: number; id: string }>(
  piece: { name: string; width?: number; height?: number },
  rows: T[],
  size: (row: T) => { width: number; height: number } | undefined,
  date: (row: T) => string,
): T | undefined {
  const words = identityWords(piece.name);
  const full = rows.filter((row) => {
    if (nameCoverage(words, identityWords(row.id)) < 1) return false;
    const measured = size(row);
    return (
      !piece.width ||
      !measured ||
      (measured.width === piece.width && measured.height === piece.height)
    );
  });
  const ids = new Set(full.map((row) => foldName(row.id)));
  if (ids.size !== 1) return undefined;
  if (full.length === 1) return full[0];
  const day = nameDate(piece.name);
  if (!day) return undefined;
  const dated = full.filter((row) => nameWords(date(row)).includes(day));
  return dated.length === 1 ? dated[0] : undefined;
}
