import assert from "node:assert/strict";
import { test } from "node:test";
import { diffSummary, diffText } from "../app/lib/qa-visual/text-diff";

const marked = (parts: { text: string; kind: string }[]) =>
  parts
    .map((p) =>
      p.kind === "added"
        ? `[+${p.text}]`
        : p.kind === "removed"
          ? `[-${p.text}]`
          : p.text,
    )
    .join("");

test("an ID that gains a prefix and a suffix shows only those parts as added", () => {
  const before = "MATRIZ_45_OFF_PUSH_NOTIFICATION_BANNER_300X250px";
  const after = "OFFLINE_MATRIZ_45_OFF_PUSH_NOTIFICATION_BANNER_300X250px_HOY";
  const diff = diffText(before, after);
  assert.equal(marked(diff.before), before);
  assert.equal(
    marked(diff.after),
    "[+OFFLINE_]MATRIZ_45_OFF_PUSH_NOTIFICATION_BANNER_300X250px[+_HOY]",
  );
  assert.deepEqual(diffSummary(diff), {
    added: ["OFFLINE_", "_HOY"],
    removed: [],
  });
});

test("a replaced word is removed before and added after, and both texts are kept whole", () => {
  const diff = diffText("PIEZA_STORY_1080X1920px", "PIEZA_STORIES_1080X1920px");
  assert.equal(marked(diff.before), "PIEZA_[-STORY]_1080X1920px");
  assert.equal(marked(diff.after), "PIEZA_[+STORIES]_1080X1920px");
  assert.deepEqual(diffSummary(diff), {
    added: ["STORIES"],
    removed: ["STORY"],
  });
});

test("a value that changes completely has no summary, and an empty value is only added", () => {
  const whole = diffText("POST", "Post Estático");
  assert.equal(marked(whole.after), "[+Post Estático]");
  assert.equal(diffSummary(whole), null);
  const empty = diffText("", "PIEZA_1");
  assert.deepEqual(empty.before, []);
  assert.equal(marked(empty.after), "[+PIEZA_1]");
});
