/**
 * Word diff of two cell values of the CSV («MATRIZ_45_…_300X250px» → «OFFLINE_MATRIZ_45_…
 * _300X250px_HOY»), so the mapping panel can show what is added and what is removed.
 */
export type DiffPart = { text: string; kind: "same" | "added" | "removed" };
export type TextDiff = { before: DiffPart[]; after: DiffPart[] };

/** Words and the separators between them («_», spaces, dots) as separate tokens. */
const tokens = (value: string) =>
  value.split(/([^\p{L}\p{N}]+)/u).filter(Boolean);
const MAX_TOKENS = 300;

function push(parts: DiffPart[], text: string, kind: DiffPart["kind"]) {
  const last = parts.at(-1);
  if (last?.kind === kind) last.text += text;
  else parts.push({ text, kind });
}

export function diffText(before: string, after: string): TextDiff {
  const a = tokens(before);
  const b = tokens(after);
  if (a.length > MAX_TOKENS || b.length > MAX_TOKENS)
    return {
      before: before ? [{ text: before, kind: "removed" }] : [],
      after: after ? [{ text: after, kind: "added" }] : [],
    };
  // Longest common subsequence of tokens, filled from the end.
  const common = Array.from({ length: a.length + 1 }, () =>
    new Array<number>(b.length + 1).fill(0),
  );
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      common[i][j] =
        a[i] === b[j]
          ? common[i + 1][j + 1] + 1
          : Math.max(common[i + 1][j], common[i][j + 1]);
  const result: TextDiff = { before: [], after: [] };
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      push(result.before, a[i++], "same");
      push(result.after, b[j++], "same");
    } else if (
      j >= b.length ||
      (i < a.length && common[i + 1][j] >= common[i][j + 1])
    )
      push(result.before, a[i++], "removed");
    else push(result.after, b[j++], "added");
  }
  return result;
}

/**
 * The added and removed pieces of text, for a one-line summary («+ OFFLINE_», «+ _HOY»).
 * Empty when the whole value changes: then the summary would only repeat it.
 */
export function diffSummary(diff: TextDiff, max = 4) {
  const added = diff.after.filter((p) => p.kind === "added").map((p) => p.text);
  const removed = diff.before
    .filter((p) => p.kind === "removed")
    .map((p) => p.text);
  const kept = diff.after.some(
    (p) => p.kind === "same" && /[\p{L}\p{N}]/u.test(p.text),
  );
  if (!kept || added.length + removed.length > max) return null;
  return { added, removed };
}
