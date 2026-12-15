import assert from "node:assert/strict";
import { createHash, generateKeyPairSync } from "node:crypto";
import { test, type TestContext } from "node:test";
import JSZip from "jszip";
import type { DriveFile } from "../convex/qaVisual/driveClient";
import { folderMime } from "../convex/qaVisual/driveClient";
import {
  decodeCsv,
  encodeCsv,
  inspectDriveFolder,
} from "../convex/qaVisual/driveSource.node";
import {
  applyCsvFix,
  checkCsvFix,
  checkEquivalences,
  reviewMapping,
} from "../convex/qaVisual/csvRepair.node";
import {
  applyCsvEdits,
  csvRows,
  mappingLocked,
  mappingReport,
  pieceMappingStatus,
  verifyCsvEdits,
  valueOf,
  verifyEquivalences,
  type EditRef,
} from "../convex/qaVisual/model/mapping";

/** Convex rejects non-ASCII field names, and the CSV columns are Spanish words («CAMPAÑA»). */
function assertConvexKeys(value: unknown, path = "report") {
  if (Array.isArray(value))
    value.forEach((item, i) => assertConvexKeys(item, `${path}[${i}]`));
  else if (value && typeof value === "object")
    for (const [key, item] of Object.entries(value)) {
      assert.match(
        key,
        /^[\x20-\x7e]+$/,
        `${path}.${key} is not a Convex field name`,
      );
      assertConvexKeys(item, `${path}.${key}`);
    }
}
import type { LinkOverride } from "../convex/qaVisual/model/contracts";
import {
  csvTable,
  productionByPiece,
} from "../convex/qaVisual/model/productionCsv";
import {
  buildRequirements,
  sameIdentity,
} from "../convex/qaVisual/model/requirements";
import { pieceKey } from "../convex/qaVisual/model/normalize";
import {
  checkAnswer,
  orderHash,
  placeChoice,
  reviewDepsOf,
  rowHash,
} from "../convex/qaVisual/model/mappingReview";

// A matrix in the newer template: the date of each order has its own column (FECHA, O) and the
// same order is repeated once per date.
const cells: Record<string, string> = {
  A5: "CAMPAÑA",
  B5: "FASE",
  C5: "CANAL",
  D5: "MEDIO",
  E5: "PIEZA",
  G5: "FORMATO",
  I5: "ANCHO_PX",
  J5: "ALTO_PX",
  K5: "OFERTA DE VALOR",
  L5: "PVP",
  O5: "FECHA",
  P5: "COPY",
};
const order = (row: number, piece: string, h: number, date: string) => {
  Object.assign(cells, {
    [`A${row}`]: "OFFLINE_45",
    [`B${row}`]: "NOTORIEDAD",
    [`C${row}`]: "AUTORAPIDO",
    [`D${row}`]: "META",
    [`E${row}`]: piece,
    [`G${row}`]: "JPG/PNG",
    [`I${row}`]: "1080",
    [`J${row}`]: String(h),
    [`K${row}`]: "1. PARTE Y COMPARTE 5 PRESAS\n2. 8 PRESAS + 1 PAPA",
    [`L${row}`]: "1. $5,99\n2. $9,99",
    [`O${row}`]: date,
  });
};
order(6, "Post Animado", 1080, "Miércoles 25");
order(7, "Post Animado", 1080, "HOY");
order(8, "Stories Animada", 1920, "HOY");
const matrix = {
  name: "MATRIZ.xlsx",
  cells: Object.entries(cells).map(([cell, text]) => ({
    sheet: "PRODUCCION",
    cell,
    text,
  })),
};

const header =
  "CAMPAÑA,ID_PIEZA,FASE,CANAL,MEDIO_PLATAFORMA,FORMATO_TIPO,ANCHO_PX,ALTO_PX,SLOT_FECHA,TXT_PRODUCTO,TXT_PRECIO";
const row = (
  id: string,
  format: string,
  h: number,
  date: string,
  product: string,
  price: string,
) =>
  `OFFLINE_45,${id},NOTORIEDAD,AUTORAPIDO,META,${format},1080,${h},${date},${product},"${price}"`;
// The agency names the rows with words the files do not have (ESTATICO, no OFFLINE_ prefix)
// and writes the format as «POST» while the matrix says «Post Estático».
const POST = "M_AUTORAPIDO_META_POST_ESTATICO_5_PRESAS_1080X1080px";
const STORY = "M_AUTORAPIDO_META_STORIES_ESTATICA_5_PRESAS_1080X1920px";
const EIGHT = "M_AUTORAPIDO_META_POST_ESTATICO_8_PRESAS_1_PAPA_1080X1080px";
const csv =
  "﻿" +
  [
    header,
    row(
      POST,
      "POST",
      1080,
      "FECHAS_MIERCOLES25.ai",
      "PARTE Y COMPARTE 5 PRESAS",
      "5,99",
    ),
    row(
      POST,
      "POST",
      1080,
      "FECHAS_HOY.ai",
      "PARTE Y COMPARTE 5 PRESAS",
      "5,99",
    ),
    row(
      STORY,
      "STORY",
      1920,
      "FECHAS_HOY.ai",
      "PARTE Y COMPARTE 5 PRESAS",
      "5,99",
    ),
    row(EIGHT, "POST", 1080, "FECHAS_HOY.ai", "8 PRESAS + 1 PAPA", "9,99"),
  ].join("\r\n") +
  "\r\n";
const images = [
  {
    name: "OFFLINE_M_AUTORAPIDO_META_POST_5_PRESAS_1080X1080px.png",
    width: 1080,
    height: 1080,
  },
  {
    name: "OFFLINE_M_AUTORAPIDO_META_POST_5_PRESAS_1080X1080px_HOY.png",
    width: 1080,
    height: 1080,
  },
  {
    name: "OFFLINE_M_AUTORAPIDO_META_STORIES_5_PRESAS_1080X1920px.png",
    width: 1080,
    height: 1920,
  },
  {
    name: "OFFLINE_M_AUTORAPIDO_META_POST_8_PRESAS_1080X1080px.png",
    width: 1080,
    height: 1080,
  },
  { name: "logo_96.png", width: 96, height: 96 },
];
const stem = (name: string) => name.replace(/\.[^.]+$/, "");
/** The four ID changes that give each piece its own row. */
const idEdits: EditRef[] = [
  { csvLine: 2, column: "ID_PIEZA", from: POST, to: stem(images[0].name) },
  { csvLine: 3, column: "ID_PIEZA", from: POST, to: stem(images[1].name) },
  { csvLine: 4, column: "ID_PIEZA", from: STORY, to: stem(images[2].name) },
  { csvLine: 5, column: "ID_PIEZA", from: EIGHT, to: stem(images[3].name) },
];
const withIds = () => {
  const applied = applyCsvEdits(csv, idEdits, images, matrix);
  assert.ok(applied.ok);
  return applied.text;
};
const postEquivalence: LinkOverride = {
  kind: "matrixEquivalence",
  column: "FORMATO_TIPO",
  from: "POST",
  to: "Post Animado",
};
const postValues = {
  column: "FORMATO_TIPO" as const,
  csvValue: "POST",
  matrixValue: "Post Animado",
};

test("the matrix row is chosen by its date and size when an order repeats", () => {
  const production = {
    ...productionByPiece(csv)[pieceKey(POST)],
    // The CSV says what the matrix says.
    format: "POST ANIMADO",
    duplicates: undefined,
  };
  const today = buildRequirements(matrix, `${POST}_HOY.png`, {
    ...production,
    dateAsset: "FECHAS_HOY.ai",
  });
  assert.ok(
    today.issues.some(
      (i) => i.code === "excel_row_by_date" && /fila 7/.test(i.message),
    ),
  );
  assert.ok(
    !today.issues.some((i) => /excel_row_(missing|ambiguous)/.test(i.code)),
  );
  const date = today.requirements.find((r) => r.ruleId === "date")!;
  assert.equal(date.status, "ready");
  assert.equal(date.expected, "HOY");
  assert.equal(date.sources[0].cell, "O7");

  const wednesday = buildRequirements(matrix, `${POST}.png`, production);
  assert.equal(
    wednesday.requirements.find((r) => r.ruleId === "date")!.expected,
    "Miércoles 25",
  );
  // Without a date that tells them apart the order stays ambiguous.
  const unknown = buildRequirements(matrix, `${POST}.png`, {
    ...production,
    dateAsset: "",
  });
  assert.ok(unknown.issues.some((i) => i.code === "excel_row_ambiguous"));
});

test("names are compared exactly: there are no hidden rules for words or prefixes", () => {
  const report = mappingReport({ images, csvText: csv, matrix });
  assert.equal(report.total, 5);
  assert.equal(report.linked, 0);
  assert.deepEqual(
    report.groups.map((g) => [g.code, g.pieces.length]),
    [["csv_missing", 5]],
  );
  assert.ok(report.problems.every((p) => p.status === "csv_missing"));
  assert.deepEqual(
    [report.problems[0].width, report.problems[0].height],
    [1080, 1080],
  );
  // Every row is free to be chosen in the panel.
  assert.deepEqual(
    report.freeRows.map((r) => r.csvLine),
    [2, 3, 4, 5],
  );
  assert.equal(
    valueOf(report.freeRows[0].values, "SLOT_FECHA"),
    "FECHAS_MIERCOLES25.ai",
  );
  assertConvexKeys(report);
  // Before it is any piece's row, each row already says whether it matches the matrix.
  assert.deepEqual(
    report.freeRows.map((r) => [
      r.csvLine,
      r.matrix?.status,
      r.matrix?.differences?.map((d) => `${d.csvValue} / ${d.matrixValue}`),
    ]),
    [
      [2, "missing", ["POST / Post Animado"]],
      [3, "missing", ["POST / Post Animado"]],
      [4, "missing", ["STORY / Stories Animada"]],
      [5, "missing", ["POST / Post Animado"]],
    ],
  );
  // With the equivalence approved, the same rows are already linked.
  const same = mappingReport({
    images,
    csvText: csv,
    matrix,
    overrides: [postEquivalence],
  });
  assert.deepEqual(
    same.freeRows.map((r) => r.matrix?.status),
    ["linked", "linked", "missing", "linked"],
  );
  assert.equal(report.orphanRows.length, 4);
  assert.equal("proposals" in report, false);
  assert.equal("hints" in report, false);

  // Case and surrounding spaces do not matter; any other difference does.
  const upper = csv.replace(EIGHT, ` ${stem(images[3].name).toUpperCase()} `);
  const linked = mappingReport({ images, csvText: upper, matrix });
  assert.equal(
    linked.problems.find((p) => p.piece === images[3].name)?.status,
    "matrix_missing",
  );

  const excluded = mappingReport({
    images,
    csvText: csv,
    matrix,
    excluded: new Set([pieceKey("logo_96.png")]),
  });
  assert.equal(excluded.excluded, 1);
  assert.deepEqual(excluded.excludedPieces, ["logo_96.png"]);
  assert.equal(excluded.unmapped, 4);
});

test("a value written differently in the CSV and the matrix is shown with the closest orders", () => {
  const text = withIds();
  const report = mappingReport({ images, csvText: text, matrix });
  assert.deepEqual(
    report.groups.map((g) => [g.code, g.pieces.length]),
    [
      ["csv_missing", 1],
      ["matrix_missing", 4],
    ],
  );
  const post = report.problems.find((p) => p.piece === images[0].name)!;
  assert.deepEqual(post.csvLines, [2]);
  assert.equal(valueOf(post.csv, "FORMATO_TIPO"), "POST");
  assert.equal(
    valueOf(post.candidates?.[0].values, "CAMPAÑA"),
    valueOf(post.csv, "CAMPAÑA"),
  );
  assertConvexKeys(report);
  assert.equal(post.candidates?.[0].row, "6");
  assert.deepEqual(post.candidates?.[0].differences, [postValues]);
  const story = report.problems.find((p) => p.piece === images[2].name)!;
  assert.equal(story.candidates?.[0].row, "8", "the size breaks the tie");
  assert.equal(story.candidates?.[0].date, "HOY");

  // An approved equivalence links the posts without touching the CSV.
  const approved = mappingReport({
    images,
    csvText: text,
    matrix,
    overrides: [postEquivalence],
  });
  assert.equal(approved.linked, 3);
  assert.deepEqual(
    approved.groups.map((g) => [g.code, g.pieces]),
    [
      ["csv_missing", ["logo_96.png"]],
      ["matrix_missing", [images[2].name]],
    ],
  );
  // Approved only for one piece: the other post keeps its difference.
  const pieces = (r: typeof report) => r.problems.map((p) => p.piece);
  const onlyOne = mappingReport({
    images,
    csvText: text,
    matrix,
    overrides: [{ ...postEquivalence, pieceKey: pieceKey(images[0].name) }],
  });
  assert.ok(pieces(report).length - pieces(approved).length > 1);
  assert.deepEqual(
    pieces(onlyOne),
    pieces(report).filter((p) => p !== images[0].name),
  );
});

test("an equivalence is approved only when the piece links to the chosen order", () => {
  const text = withIds();
  const base = { text, images, matrix };
  assert.deepEqual(
    verifyEquivalences({
      ...base,
      piece: images[0].name,
      order: "6",
      equivalences: [postValues],
    }),
    { ok: true },
  );
  assert.deepEqual(
    verifyEquivalences({
      ...base,
      piece: images[0].name,
      order: "6",
      equivalences: [postValues],
      onlyPiece: true,
    }),
    { ok: true },
  );
  // The row of this piece is for Wednesday 25: it would not link to the order of today.
  const other = verifyEquivalences({
    ...base,
    piece: images[0].name,
    order: "7",
    equivalences: [postValues],
  });
  assert.equal(other.ok, false);
  assert.match(!other.ok ? other.errors[0] : "", /fila 6, no al elegido/);
  // «STORY» = «Post Animado» would link the story to a post of another size.
  const wrong = verifyEquivalences({
    ...base,
    piece: images[2].name,
    order: "7",
    equivalences: [
      {
        column: "FORMATO_TIPO",
        csvValue: "STORY",
        matrixValue: "Post Animado",
      },
    ],
  });
  assert.equal(wrong.ok, false);
  assert.match(!wrong.ok ? wrong.errors[0] : "", /1080 × 1080.*1080 × 1920/);
  // A change must not take a linked piece away from its own row: a new row with its ID
  // makes it repeated.
  const extra = `${text}${row("SOBRA", "POST", 1080, "FECHAS_LUNES.ai", "OTRO", "1,00")}\r\n`;
  const repeated = verifyCsvEdits({
    text: extra,
    edits: [
      {
        csvLine: 6,
        column: "ID_PIEZA",
        from: "SOBRA",
        to: stem(images[0].name),
      },
    ],
    images,
    matrix,
    overrides: [postEquivalence],
  });
  assert.equal(repeated.ok, false);
  assert.match(
    !repeated.ok ? repeated.errors.join(" ") : "",
    /estaba vinculada y quedaría con el ID repetido/,
  );
});

test("identity cells take exactly the value of the chosen order and nothing else changes", () => {
  const text = withIds();
  const story: EditRef = {
    csvLine: 4,
    column: "FORMATO_TIPO",
    from: "STORY",
    to: "Stories Animada",
    order: "8",
    piece: images[2].name,
  };
  const verified = verifyCsvEdits({ text, edits: [story], images, matrix });
  assert.ok(verified.ok);
  if (!verified.ok) return;
  assert.deepEqual(verified.warnings, []);
  const before = text.split("\r\n"),
    after = verified.text.split("\r\n");
  before.forEach((line, i) =>
    assert.equal(
      after[i],
      i === 3 ? line.replace(",STORY,", ",Stories Animada,") : line,
    ),
  );
  const fixed = mappingReport({ images, csvText: verified.text, matrix });
  assert.equal(
    fixed.problems.some((p) => p.piece === images[2].name),
    false,
  );

  const refused = (edit: EditRef) => {
    const result = verifyCsvEdits({ text, edits: [edit], images, matrix });
    assert.equal(result.ok, false);
    return result.ok ? "" : result.errors.join(" ");
  };
  assert.match(
    refused({ ...story, to: "Stories" }),
    /no es el valor del pedido/,
  );
  assert.match(refused({ ...story, order: undefined }), /no indica un pedido/);
  assert.match(
    refused({ ...story, column: "TXT_PRECIO" as never, from: "5,99" }),
    /no se puede modificar/,
  );
  assert.match(
    refused({ ...story, from: "OTRO" }),
    /cambió desde la propuesta/,
  );
  // Copying a post order into the story: it links, but not to the order chosen.
  assert.match(
    refused({ ...story, to: "Post Animado", order: "6" }),
    /fila 7, no al elegido \(fila 6\)/,
  );
});

test("ID_PIEZA changes keep every other byte and are checked for coherence", () => {
  const applied = applyCsvEdits(csv, idEdits, images, matrix);
  assert.ok(applied.ok);
  if (!applied.ok) return;
  assert.ok(applied.text.startsWith("﻿"));
  const before = csv.split("\r\n"),
    after = applied.text.split("\r\n");
  assert.equal(after.length, before.length);
  before.forEach((line, i) => {
    const a = line.split(","),
      b = after[i].split(",");
    assert.deepEqual(
      [...a.slice(0, 1), ...a.slice(2)],
      [...b.slice(0, 1), ...b.slice(2)],
    );
  });

  // A right row whose order still differs: accepted, the matrix is the next step.
  const eight = verifyCsvEdits({
    text: csv,
    edits: [idEdits[3]],
    images,
    matrix,
  });
  assert.ok(eight.ok);
  assert.deepEqual(eight.ok && eight.warnings, []);
  assert.match(eight.ok ? eight.next[0] : "", /sin pedido en la matriz/);
  // The 5-piece file on the row of 8 pieces: the number tells it is suspicious.
  const swapped = verifyCsvEdits({
    text: csv,
    edits: [{ ...idEdits[3], to: stem(images[0].name) }],
    images,
    matrix,
  });
  assert.ok(swapped.ok);
  assert.match(swapped.ok ? swapped.warnings[0] : "", /«5»/);
  // Numbers that only the row's previous ID repeats (the month and year of the campaign) are
  // not suspicious; the size of the previous ID is not a known number either.
  const dated = {
    name: "OFFLINE_M_11_26_AUTORAPIDO_META_POST_5_PRESAS_1080X1080px_HOY.png",
    width: 1080,
    height: 1080,
  };
  const datedCsv = csv.replace(
    POST,
    "M_11_26_AUTORAPIDO_META_POST_ESTATICO_5_PRESAS_1080X1080px",
  );
  const datedEdit = {
    csvLine: 2,
    column: "ID_PIEZA" as const,
    from: "M_11_26_AUTORAPIDO_META_POST_ESTATICO_5_PRESAS_1080X1080px",
    to: stem(dated.name),
    piece: dated.name,
  };
  const datedCheck = verifyCsvEdits({
    text: datedCsv,
    edits: [datedEdit],
    images: [...images, dated],
    matrix,
  });
  assert.ok(datedCheck.ok);
  assert.deepEqual(datedCheck.ok && datedCheck.warnings, []);
  const undated = verifyCsvEdits({
    text: csv,
    edits: [{ ...datedEdit, from: POST }],
    images: [...images, dated],
    matrix,
  });
  assert.ok(undated.ok);
  assert.match(undated.ok ? undated.warnings.join(" ") : "", /«11», «26»/);

  const refused = (edits: EditRef[], text = csv) => {
    const result = applyCsvEdits(text, edits, images, matrix);
    assert.equal(result.ok, false);
    return result.ok ? "" : result.errors.join(" ");
  };
  assert.match(
    refused([{ ...idEdits[0], to: "no_es_una_pieza" }]),
    /no es el nombre/,
  );
  assert.match(refused([{ ...idEdits[0], from: "otro" }]), /cambió/);
  assert.match(
    refused([idEdits[0], { ...idEdits[1], to: idEdits[0].to }]),
    /más de una fila/,
  );
  assert.match(refused([{ ...idEdits[0], csvLine: 99 }]), /no existe/);
  // A row already linked to a piece cannot be taken away from it.
  const linked = csv.replace(STORY, "logo_96");
  assert.match(
    refused(
      [{ csvLine: 4, column: "ID_PIEZA", from: "logo_96", to: idEdits[2].to }],
      linked,
    ),
    /ya está vinculada/,
  );
  assert.equal(csvRows(csv).length, 4);
});

test("quoted, multiline and semicolon CSVs keep their format", () => {
  const text = 'ID_PIEZA;NOTA\r\n"vieja";"línea 1\nlínea 2"\r\nOTRA;x;y\r\n';
  const [, first] = csvTable(text).records;
  assert.equal(first.fields[1].value, "línea 1\nlínea 2");
  const result = applyCsvEdits(
    text,
    [{ csvLine: 2, column: "ID_PIEZA", from: "vieja", to: "nueva; pieza" }],
    [{ name: "nueva; pieza.png" }],
  );
  assert.ok(result.ok);
  assert.equal(
    result.ok && result.text,
    'ID_PIEZA;NOTA\r\n"nueva; pieza";"línea 1\nlínea 2"\r\nOTRA;x;y\r\n',
  );
});

test("Windows-1252 CSVs are written back in the same encoding", () => {
  const bytes = Buffer.from([
    0x49, 0x44, 0x0d, 0x0a, 0x43, 0x41, 0x4d, 0x50, 0x41, 0xd1, 0x41, 0x80,
  ]);
  const decoded = decodeCsv(bytes);
  assert.equal(decoded.encoding, "windows-1252");
  assert.match(decoded.text, /^ID\r\nCAMPAÑA/);
  assert.deepEqual(encodeCsv(decoded.text, decoded.encoding), bytes);
  assert.throws(() => encodeCsv("日本", "windows-1252"), /Windows-1252/);
  const bom = Buffer.from("﻿ID\r\n", "utf8");
  assert.deepEqual(encodeCsv(decodeCsv(bom).text, "utf-8"), bom);
});

test("the editor locks only new campaigns with unlinked pieces", () => {
  assert.equal(pieceMappingStatus([]), "linked");
  assert.equal(
    pieceMappingStatus([{ code: "csv_row_missing", affects: [] }]),
    "csv_missing",
  );
  assert.equal(
    pieceMappingStatus([{ code: "csv_duplicate_id", affects: [] }]),
    "linked",
    "an identical repeated row is harmless",
  );
  assert.equal(
    pieceMappingStatus([
      { code: "csv_row_missing", affects: [] },
      { code: "piece_excluded", affects: [] },
    ]),
    "excluded",
  );
  assert.equal(mappingLocked({ mappingCheck: { unmapped: 2 } }), true);
  assert.equal(
    mappingLocked({ mappingCheck: { unmapped: 2 }, mappingCompletedAt: 1 }),
    false,
  );
  assert.equal(mappingLocked({}), false);
});

const privateKey = generateKeyPairSync("rsa", {
  modulusLength: 2048,
}).privateKey.export({ type: "pkcs8", format: "pem" });
const folder = (id: string, name: string): DriveFile => ({
  id,
  name,
  mimeType: folderMime,
  capabilities: { canListChildren: true, canAddChildren: true },
});
const url = "https://drive.google.com/drive/folders/root";
const context = (overrides: LinkOverride[] = []) => ({
  url,
  selection: {},
  excluded: new Set<string>(),
  overrides,
});

async function workbook() {
  const zip = new JSZip();
  zip.file(
    "xl/workbook.xml",
    '<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="PRODUCCION" r:id="r1"/></sheets></workbook>',
  );
  zip.file(
    "xl/_rels/workbook.xml.rels",
    '<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>',
  );
  zip.file(
    "xl/worksheets/sheet1.xml",
    `<worksheet><sheetData>${Object.entries(cells)
      .map(
        ([r, value]) =>
          `<c r="${r}" t="inlineStr"><is><t xml:space="preserve">${value}</t></is></c>`,
      )
      .join("")}</sheetData></worksheet>`,
  );
  return zip.generateAsync({ type: "nodebuffer" });
}

/** A campaign folder with RECURSOS, EDITABLES and DESPLIEGUE, and a mocked Gemini. */
async function drive(t: TestContext, answers: unknown[] = []) {
  const previous = {
    account: process.env.QA_VISUAL_GOOGLE_SERVICE_ACCOUNT_JSON,
    key: process.env.GOOGLE_GENERATIVE_AI_API_KEY,
  };
  process.env.QA_VISUAL_GOOGLE_SERVICE_ACCOUNT_JSON = JSON.stringify({
    client_email: "qa@example.test",
    private_key: privateKey,
  });
  process.env.GOOGLE_GENERATIVE_AI_API_KEY = "test-only";
  t.after(() => {
    for (const [key, value] of [
      ["QA_VISUAL_GOOGLE_SERVICE_ACCOUNT_JSON", previous.account],
      ["GOOGLE_GENERATIVE_AI_API_KEY", previous.key],
    ] as const)
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
  });
  const excelBytes = await workbook();
  const state = { csv: Buffer.from(csv, "utf8"), version: 1 };
  const csvFile = (): DriveFile => ({
    id: "csv",
    name: "PEDIDO_CONVERTED.csv",
    mimeType: "text/csv",
    version: String(state.version),
    size: String(state.csv.length),
    capabilities: { canEdit: true },
  });
  const excel: DriveFile = {
    id: "excel",
    name: "MATRIZ.xlsx",
    mimeType:
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    version: "1",
    size: String(excelBytes.length),
  };
  const listings = (): Record<string, DriveFile[]> => ({
    root: [
      folder("r", "RECURSOS"),
      folder("e", "EDITABLES"),
      folder("d", "DESPLIEGUE"),
    ],
    r: [excel],
    e: [csvFile()],
    d: images.map((image, i) => ({
      id: `image-${i}`,
      name: image.name,
      mimeType: "image/png",
      version: "1",
      md5Checksum: `hash-${i}`,
      size: "10",
      imageMediaMetadata: { width: image.width, height: image.height },
    })),
  });
  const calls = {
    model: [] as { url: string; body: string }[],
    writes: [] as Buffer[],
  };
  t.mock.method(
    globalThis,
    "fetch",
    async (input: string | URL, init?: RequestInit) => {
      const request = new URL(String(input));
      if (request.hostname === "oauth2.googleapis.com")
        return Response.json({ access_token: "test-only", expires_in: 3600 });
      if (request.hostname === "generativelanguage.googleapis.com") {
        calls.model.push({ url: request.href, body: String(init?.body) });
        return Response.json({
          candidates: [
            {
              content: {
                role: "model",
                parts: [{ text: JSON.stringify(answers.shift()) }],
              },
              finishReason: "STOP",
            },
          ],
          usageMetadata: {
            promptTokenCount: 1,
            candidatesTokenCount: 1,
            totalTokenCount: 2,
          },
        });
      }
      if (init?.method === "PATCH") {
        assert.equal(request.pathname, "/upload/drive/v3/files/csv");
        state.csv = Buffer.from(init.body as Uint8Array);
        calls.writes.push(state.csv);
        state.version++;
        return Response.json(csvFile());
      }
      assert.ok(
        !init?.method || init.method === "GET",
        "only the CSV is written",
      );
      const id = decodeURIComponent(request.pathname.split("/").at(-1)!);
      if (request.searchParams.get("alt") === "media")
        return new Response(
          Uint8Array.from(id === "csv" ? state.csv : excelBytes),
        );
      if (id === "root") return Response.json(folder("root", "45 OFF"));
      if (id === "csv") return Response.json(csvFile());
      const parent = request.searchParams.get("q")?.match(/^'([^']+)'/)?.[1];
      if (!parent) return Response.json({ error: {} }, { status: 404 });
      return Response.json({ files: listings()[parent] ?? [] });
    },
  );
  return { state, calls };
}

test("the folder check reports the mapping before the campaign is registered", async (t) => {
  await drive(t);
  const inspection = await inspectDriveFolder(url);
  assert.ok("folder" in inspection);
  // Mapping problems never block registering; they block the analysis.
  assert.equal(inspection.ok, true);
  assert.equal(inspection.mapping?.status, "ready");
  if (inspection.mapping?.status !== "ready") return;
  assert.equal(inspection.mapping.unmapped, 5);
  assert.equal(inspection.mapping.freeRows.length, 4);
  assert.deepEqual(inspection.mapping.csv, {
    name: "PEDIDO_CONVERTED.csv",
    canEdit: true,
    version: "1",
    contentHash: createHash("sha256").update(csv).digest("hex"),
  });
});

test("Gemini explains and proposes, code verifies and only the CSV is written", async (t) => {
  const d = await drive(t, [
    {
      rows: [
        ...images.slice(0, 4).map((image, i) => ({
          piece: image.name,
          csvLine: i + 2,
          explanation:
            "El ID del CSV no tiene el prefijo OFFLINE_ del archivo.",
        })),
        // Not a free row: refused by code.
        { piece: "logo_96.png", csvLine: 99, explanation: "Inventada." },
      ],
      orders: [],
    },
    {
      rows: [
        {
          piece: "logo_96.png",
          csvLine: null,
          explanation: "No hay ninguna fila para el logo: agregala o excluilo.",
        },
      ],
      orders: (
        [
          [0, "6"],
          [1, "7"],
          [2, "8"],
          [3, "7"],
        ] as const
      ).map(([i, row]) => ({
        piece: images[i].name,
        order: row,
        explanation:
          "El CSV dice el formato con otras palabras que la matriz. Corregí el CSV o aprobá que dicen lo mismo.",
      })),
    },
  ]);

  // Step 1: pieces without a row.
  const first = await reviewMapping(context());
  assert.equal(first.error, undefined);
  assert.equal(first.model, "gemini-3.8-flash");
  assert.equal(d.calls.model.length, 1);
  assert.match(d.calls.model[0].url, /gemini-3.8-flash/);
  assert.match(d.calls.model[0].body, /8_PRESAS_1_PAPA/);
  // Nothing of the matrix is needed yet: it is not sent.
  assert.doesNotMatch(
    d.calls.model[0].body,
    /\$5,99|OFERTA DE VALOR|MATRIZ\.xlsx|Miércoles 25/,
  );
  const logo = first.suggestions.find((s) => s.piece === "logo_96.png")!;
  assert.match(logo.rejected!, /no está libre/);
  assert.deepEqual(logo.edits, []);
  const rowEdits = first.suggestions.flatMap((s) => s.edits);
  assert.deepEqual(
    rowEdits
      .map((e) => [e.csvLine, e.column, e.origin])
      .sort((a, b) => Number(a[0]) - Number(b[0])),
    [
      [2, "ID_PIEZA", "ai"],
      [3, "ID_PIEZA", "ai"],
      [4, "ID_PIEZA", "ai"],
      [5, "ID_PIEZA", "ai"],
    ],
  );
  assert.equal(d.calls.writes.length, 0, "a review never writes");
  const checked = await checkCsvFix(
    context(),
    first.csv!.contentHash,
    rowEdits,
  );
  assert.equal(checked.errors, undefined);
  assert.equal(checked.next?.length, 4, "the matrix is the next step");
  assertConvexKeys(first, "review");
  assertConvexKeys(checked, "check");
  // Drive changes the version without changing the content (permissions, a rename): the
  // changes still apply, because what is compared is the content.
  d.state.version++;
  const applied = await applyCsvFix(
    context(),
    first.csv!.contentHash,
    rowEdits,
  );
  assert.equal(applied.error, undefined);
  assert.equal(applied.applied, 4);
  assert.equal(applied.previousVersion, "2");
  assert.equal(d.state.version, 3);

  // Step 2: the rows do not say what the matrix says.
  const second = await reviewMapping(context());
  const body = d.calls.model[1].body;
  assert.match(body, /Post Animado/);
  assert.match(
    body,
    /Miércoles 25/,
    "the date of the candidates is read-only data",
  );
  assert.doesNotMatch(body, /\$5,99|\$9,99|OFERTA DE VALOR|MATRIZ\.xlsx/);
  // The model still reads the row and the orders by column name.
  assert.match(body, /FORMATO_TIPO\\?":\\?"POST/);
  assert.match(body, /FORMATO_TIPO\\?":\\?"Post Animado/);
  assertConvexKeys(second, "review");
  const formatEdits = second.suggestions.flatMap((s) => s.edits);
  assert.deepEqual(
    formatEdits
      .map((e) => [e.csvLine, e.column, e.to, e.order])
      .sort((a, b) => Number(a[0]) - Number(b[0])),
    [
      [2, "FORMATO_TIPO", "Post Animado", "6"],
      [3, "FORMATO_TIPO", "Post Animado", "7"],
      [4, "FORMATO_TIPO", "Stories Animada", "8"],
      [5, "FORMATO_TIPO", "Post Animado", "7"],
    ],
  );
  assert.deepEqual(
    second.suggestions.find((s) => s.piece === images[0].name)?.equivalences,
    [postValues],
  );
  // «Dicen lo mismo» is verified against the files too.
  assert.deepEqual(
    await checkEquivalences(context(), images[0].name, "6", [postValues]),
    {},
  );
  assert.ok(
    (
      await checkEquivalences(context(), images[0].name, "8", [
        { ...postValues, matrixValue: "Stories Animada" },
      ])
    ).error,
  );

  // A tampered change is refused before writing.
  const tampered = await applyCsvFix(context(), second.csv!.contentHash, [
    { ...formatEdits[0], to: "Inventado" },
  ]);
  assert.match(tampered.error!, /no pasaron la verificación/);
  assert.equal(d.state.version, 3);

  const done = await applyCsvFix(
    context(),
    second.csv!.contentHash,
    formatEdits,
  );
  assert.equal(done.error, undefined);
  assert.equal(d.calls.writes.length, 2);
  const written = d.state.csv.toString("utf8");
  assert.ok(written.startsWith("﻿"));
  assert.equal(
    written.split("\r\n")[3],
    `OFFLINE_45,${stem(images[2].name)},NOTORIEDAD,AUTORAPIDO,META,Stories Animada,1080,1920,FECHAS_HOY.ai,PARTE Y COMPARTE 5 PRESAS,"5,99"`,
  );
  const after = await inspectDriveFolder(url);
  assert.ok("folder" in after && after.mapping?.status === "ready");
  if (!("folder" in after) || after.mapping?.status !== "ready") return;
  assert.equal(after.mapping.linked, 4);
  assert.deepEqual(
    after.mapping.groups.map((g) => g.pieces),
    [["logo_96.png"]],
  );

  // The proposal was made for a previous content of the CSV.
  const stale = await applyCsvFix(context(), first.csv!.contentHash, rowEdits);
  assert.match(stale.error!, /cambió en Drive/);
});

test("an approved equivalence links the pieces in the folder check without writing", async (t) => {
  const d = await drive(t);
  d.state.csv = Buffer.from(withIds(), "utf8");
  const inspection = await inspectDriveFolder(url, {}, new Set(), [
    postEquivalence,
  ]);
  assert.ok("folder" in inspection && inspection.mapping?.status === "ready");
  if (!("folder" in inspection) || inspection.mapping?.status !== "ready")
    return;
  assert.equal(inspection.mapping.linked, 3);
  assert.equal(d.calls.writes.length, 0);
});

test("Gemini reviews one batch of pieces with their most similar rows and marks the pieces it could not review", async (t) => {
  const d = await drive(t, [
    {
      rows: [
        {
          piece: images[1].name,
          csvLine: 3,
          explanation: "El ID del CSV no tiene el prefijo OFFLINE_.",
        },
      ],
      orders: [],
    },
  ]);
  // Only the pieces of the batch are sent and answered, each with its own rows.
  const batch = await reviewMapping(context(), [images[1].name]);
  assert.equal(batch.error, undefined);
  assert.deepEqual(
    batch.suggestions.map((s) => [s.piece, s.csvLine, s.failed]),
    [[images[1].name, 3, undefined]],
  );
  const body = d.calls.model[0].body;
  assert.match(body, /filasPosibles/);
  assert.doesNotMatch(body, /filasLibres/);
  assert.equal(
    body.match(/\\"archivo\\"/g)?.length,
    1,
    "one piece in the batch",
  );
  // Its rows come most similar first; the story row (another size) goes last.
  assert.ok(
    body.indexOf("_8_PRESAS_1_PAPA_") < body.indexOf("STORIES_ESTATICA"),
  );

  // No answer (timeout or error): the pieces say Gemini could not review them; nothing chosen.
  const failed = await reviewMapping(context(), [
    images[0].name,
    "logo_96.png",
  ]);
  assert.equal(failed.error, undefined);
  assert.equal(failed.model, undefined);
  assert.deepEqual(
    failed.suggestions
      .map((s) => [s.piece, s.failed, s.edits.length])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
    [
      [images[0].name, true, 0],
      ["logo_96.png", true, 0],
    ].sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
  );
  assert.match(failed.suggestions[0].explanation, /no pudo revisar/);
  assert.equal(d.calls.writes.length, 0);
});

test("a scheduled mapping review reaches Gemini and saves its proposal without an open modal", async (t) => {
  const { readdir } = await import("node:fs/promises");
  const { convexTest } = await import("convex-test");
  const { default: schema } = await import("../convex/schema");
  const { api, internal } = await import("../convex/_generated/api");
  const d = await drive(t, [
    {
      rows: [
        { piece: images[1].name, csvLine: 3, explanation: "Coincide la fila." },
      ],
      orders: [],
    },
  ]);
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  const db = convexTest(schema, {
    "../convex/_generated/server.ts": () =>
      import("../convex/_generated/server"),
    "../convex/qaVisual/mappingReviews.ts": () =>
      import("../convex/qaVisual/mappingReviews"),
    "../convex/qaVisual/campaignRegistration.ts": () =>
      import("../convex/qaVisual/campaignRegistration"),
    "../convex/qaVisual/equivalences.ts": () =>
      import("../convex/qaVisual/equivalences"),
    "../convex/qaVisual/overrides.ts": () =>
      import("../convex/qaVisual/overrides"),
    "../convex/qaVisual/sourceFiles.ts": () =>
      import("../convex/qaVisual/sourceFiles"),
  });
  const component = new URL(
    "../node_modules/@convex-dev/workpool/dist/component/",
    import.meta.url,
  );
  db.registerComponent(
    "qaVisualAnalysisPool",
    (await import(new URL("schema.js", component).href)).default,
    Object.fromEntries(
      (await readdir(component, { recursive: true }))
        .filter((name) => name.endsWith(".js"))
        .map((name) => [
          `./component/${name}`,
          () => import(new URL(name, component).href),
        ]),
    ),
  );
  // Drive the registered action and completion separately: convex-test shares a
  // component stack between simultaneous timer callbacks, unlike a deployment.
  async function finishBatch() {
    const batch = await db.run(
      async (ctx) =>
        (await ctx.db.query("qaVisualMappingBatches").collect()).find(
          (b) => b.status === "scheduled",
        )!,
    );
    const result = await db.action(
      internal.qaVisual.campaignRegistration.reviewBatch,
      { batchId: batch._id, attempt: batch.attempt! },
    );
    await db.mutation(internal.qaVisual.mappingReviews.completed, {
      workId: batch.workId!,
      context: { batchId: batch._id },
      result: { kind: "success", returnValue: result },
    });
  }
  const { userId, campaignId } = await db.run(async (ctx) => {
    const userId = await ctx.db.insert("users", { name: "QA" });
    await ctx.db.insert("userAccessProfiles", {
      userId,
      platformRole: "super_admin",
      updatedBy: userId,
      updatedAt: 1,
    });
    const campaignId = await ctx.db.insert("qaVisualCampaigns", {
      name: "QA",
      status: "draft",
      driveFolderId: "root",
      reviewKey: "qa",
      createdBy: userId,
    });
    return { userId, campaignId };
  });
  const user = db.withIdentity({ subject: userId });
  const scope = {
    campaignId,
    selection: { csvFileId: "csv" },
  };
  await user.mutation(api.qaVisual.mappingReviews.start, {
    ...scope,
    pieces: [images[1].name],
  });
  // Only the server runs until the user opens the modal again.
  await finishBatch();
  const current = await user.query(api.qaVisual.mappingReviews.current, scope);
  assert.equal(current?.status, "finished");
  assert.equal(current.done, 1, JSON.stringify(current.failed));
  const answers = await user.query(api.qaVisual.mappingReviews.proposals, {
    campaignId,
  });
  assert.equal(answers[0].csvLine, 3);
  assert.ok(answers[0].inputKey && answers[0].deps);
  assert.equal(d.calls.model.length, 1);
  assert.equal(d.calls.writes.length, 0);
  // Drive changes the version of the CSV without changing its content: the run and the
  // answer still apply, with nothing to review again.
  d.state.version += 5;
  assert.equal(
    (await user.query(api.qaVisual.mappingReviews.current, scope))?.done,
    1,
  );
  const report = mappingReport({
    images,
    csvText: d.state.csv.toString("utf8"),
    matrix,
  });
  const problem = report.problems.find((p) => p.piece === images[1].name)!;
  assert.deepEqual(checkAnswer(answers[0], problem, report.freeRows), {
    current: true,
    csvLine: 3,
  });
});

test("the team chooses the row of a repeated ID: the other rows lose the ID and keep their data", () => {
  const id = stem(images[1].name);
  // Two rows with the piece's name and different dates: nobody can tell which one it is.
  const repeated = csv
    .replace(`,${POST},`, `,${id},`)
    .replace(`,${POST},`, `,${id},`);
  const report = mappingReport({ images, csvText: repeated, matrix });
  const problem = report.problems.find((p) => p.piece === images[1].name)!;
  assert.equal(problem.status, "csv_duplicate");
  assert.deepEqual(problem.csvLines, [2, 3]);
  const clear = (csvLine: number, piece = images[1].name): EditRef => ({
    csvLine,
    column: "ID_PIEZA",
    from: id,
    to: "",
    piece,
  });
  // Line 3 stays for the piece; line 2 keeps every other value, without ID.
  const kept = verifyCsvEdits({
    text: repeated,
    edits: [clear(2)],
    images,
    matrix,
  });
  assert.ok(kept.ok, JSON.stringify(!kept.ok && kept.errors));
  if (!kept.ok) return;
  const lines = kept.text.split("\r\n");
  assert.equal(lines[1], repeated.split("\r\n")[1].replace(`,${id},`, ",,"));
  assert.equal(lines[2], repeated.split("\r\n")[2]);
  const after = mappingReport({ images, csvText: kept.text, matrix });
  assert.notEqual(
    after.problems.find((p) => p.piece === images[1].name)?.status,
    "csv_duplicate",
  );
  assert.ok(after.freeRows.some((row) => row.csvLine === 2 && !row.id));
  // The piece never loses every row, and only a repeated ID of that piece can be removed.
  const both = verifyCsvEdits({
    text: repeated,
    edits: [clear(2), clear(3)],
    images,
    matrix,
  });
  assert.ok(!both.ok && both.errors.some((e) => /sin ninguna fila/.test(e)));
  const single = verifyCsvEdits({
    text: repeated,
    edits: [
      {
        csvLine: 4,
        column: "ID_PIEZA",
        from: STORY,
        to: "",
        piece: images[2].name,
      },
    ],
    images,
    matrix,
  });
  assert.ok(!single.ok && /repetido/.test(single.errors[0]));
  const other = verifyCsvEdits({
    text: repeated,
    edits: [clear(2, images[0].name)],
    images,
    matrix,
  });
  assert.ok(!other.ok && /no es una fila/.test(other.errors[0]));
});

/** A CSV of 70 free rows and one piece without a row for each, as in a real campaign. */
function campaignRows(count = 70) {
  const rows = Array.from({ length: count }, (_, i) => {
    const id = `OFFLINE_45_PIEZA_${i + 1}_1080X1080`;
    return {
      csvLine: i + 2,
      id,
      values: [
        { column: "ID_PIEZA", value: id },
        { column: "FORMATO_TIPO", value: "Post" },
        { column: "ANCHO_PX", value: "1080" },
        { column: "ALTO_PX", value: "1080" },
        { column: "OFERTA", value: `${i + 1},99` },
      ],
    };
  });
  const problems = rows.map((row) => ({
    piece: `${row.id}_HOY.png`,
    status: "csv_missing" as const,
    width: 1080,
    height: 1080,
  }));
  return { rows, problems };
}
type FreeRows = ReturnType<typeof campaignRows>["rows"];
/** The answers Gemini gave: each piece took its own row, what the server saves. */
type Saved = {
  problem: ReturnType<typeof campaignRows>["problems"][number];
  answer: { csvLine?: number; deps: ReturnType<typeof reviewDepsOf> };
};
function answered(
  rows: FreeRows,
  problems: ReturnType<typeof campaignRows>["problems"],
): Saved[] {
  return problems.map((problem, i) => ({
    problem,
    answer: { csvLine: rows[i].csvLine, deps: reviewDepsOf(problem, rows) },
  }));
}
const states = (saved: Saved[], rows: FreeRows) =>
  saved.map(({ problem, answer }) => checkAnswer(answer, problem, rows));
const outdatedPieces = (saved: Saved[], rows: FreeRows) =>
  states(saved, rows).flatMap((state, i) =>
    state.current ? [] : [saved[i].problem.piece],
  );
const withValue = (row: FreeRows[number], column: string, value: string) => ({
  ...row,
  values: row.values.map((v) => (v.column === column ? { ...v, value } : v)),
});

test("each answer of Gemini depends only on its rows: the other 69 survive any change", () => {
  const { rows, problems } = campaignRows();
  const saved = answered(rows, problems);
  // 1. Drive changes the version, the content is the same: the 70 answers apply.
  assert.deepEqual(outdatedPieces(saved, rows), []);
  assert.ok(saved[69].answer.deps.floor, "more free rows than offered");

  // 2. A row that does not look like any piece changes or appears: nothing expires.
  const logo = {
    csvLine: 72,
    id: "LOGO_96",
    values: [{ column: "ID_PIEZA", value: "LOGO_96" }],
  };
  assert.deepEqual(outdatedPieces(saved, [...rows, logo]), []);
  assert.deepEqual(
    outdatedPieces(saved, [...rows, withValue(logo, "ID_PIEZA", "LOGO_96_V2")]),
    [],
  );

  // 3. The row chosen for one piece changes: only that answer is outdated.
  const edited = rows.map((row, i) =>
    i === 49 ? withValue(row, "OFERTA", "0,99") : row,
  );
  assert.deepEqual(outdatedPieces(saved, edited), [problems[49].piece]);
  const reason = states(saved, edited)[49];
  assert.ok(!reason.current && /línea 51/.test(reason.reason));

  // A new row that looks like one piece more than what it was offered: only that piece.
  const closer = {
    csvLine: 72,
    id: "OFFLINE_45_PIEZA_5_1080X1080_V2",
    values: [{ column: "ID_PIEZA", value: "OFFLINE_45_PIEZA_5_1080X1080_V2" }],
  };
  assert.deepEqual(outdatedPieces(saved, [...rows, closer]), [
    problems[4].piece,
  ]);

  // 4. A row is inserted at the top: every chosen row is found on its new line.
  const shifted = [
    { ...logo, csvLine: 2 },
    ...rows.map((row) => ({ ...row, csvLine: row.csvLine + 1 })),
  ];
  const moved = states(saved, shifted);
  assert.ok(moved.every((state) => state.current));
  assert.deepEqual(
    moved.map((state) => (state.current ? state.csvLine : 0)),
    rows.map((row) => row.csvLine + 1),
  );

  // 5. A new image in the folder: one more piece to review, the others stay.
  assert.deepEqual(outdatedPieces(saved, rows), []);

  // 6. Changes applied from the panel: three pieces take their rows (no longer free).
  const left = rows.filter((_, i) => i > 2);
  assert.deepEqual(outdatedPieces(saved.slice(3), left), []);

  // «None of these rows»: kept while no unseen row would have been offered.
  const none = {
    problem: problems[0],
    answer: { deps: reviewDepsOf(problems[0], rows) },
  };
  assert.deepEqual(outdatedPieces([none], edited), []);
  assert.deepEqual(outdatedPieces([none], left), []);
  assert.deepEqual(
    outdatedPieces(
      [none],
      [
        ...rows,
        {
          ...closer,
          id: "OFFLINE_45_PIEZA_1_1080X1080_V2",
          values: [
            {
              column: "ID_PIEZA",
              value: "OFFLINE_45_PIEZA_1_1080X1080_V2",
            },
          ],
        },
      ],
    ),
    [problems[0].piece],
  );
  // An answer saved before the answers recorded their rows is shown as outdated.
  assert.equal(checkAnswer({ csvLine: 2 }, problems[0], rows).current, false);
});

test("a choice follows its row when lines move and is stale when the row changes", () => {
  const { rows, problems } = campaignRows(10);
  const choice = { csvLine: 5, rowHash: rowHash(rows[3].values) };
  assert.deepEqual(placeChoice(choice, problems[3], rows), {
    status: "ok",
    csvLine: 5,
  });
  const shifted = rows.map((row) => ({ ...row, csvLine: row.csvLine + 1 }));
  assert.deepEqual(placeChoice(choice, problems[3], shifted), {
    status: "ok",
    csvLine: 6,
  });
  const edited = rows.map((row, i) =>
    i === 3 ? withValue(row, "OFERTA", "0,99") : row,
  );
  const stale = placeChoice(choice, problems[3], edited);
  assert.equal(stale.status, "stale");
  // Two rows with the same content: the line decides; if it changed, nobody guesses.
  const twin = { ...rows[3], csvLine: 20 };
  assert.deepEqual(placeChoice(choice, problems[3], [...rows, twin]), {
    status: "ok",
    csvLine: 5,
  });
  assert.equal(
    placeChoice(choice, problems[3], [...shifted, { ...twin, csvLine: 30 }])
      .status,
    "stale",
  );
  // The piece was solved another way (it found its order): the choice is gone.
  assert.equal(
    placeChoice(choice, { ...problems[3], status: "matrix_missing" }, rows)
      .status,
    "gone",
  );
});

test("an answer about orders depends on the piece's CSV row and on its candidate orders", () => {
  const report = mappingReport({ images, csvText: withIds(), matrix });
  const problem = report.problems.find((p) => p.status === "matrix_missing")!;
  assert.ok(problem.candidates?.length);
  const order = problem.candidates![0];
  const answer = {
    order: order.row,
    deps: reviewDepsOf(problem, report.freeRows),
  };
  assert.deepEqual(checkAnswer(answer, problem, report.freeRows), {
    current: true,
  });
  // Another CSV row changes: the answer stays.
  assert.ok(
    checkAnswer(answer, problem, [
      ...report.freeRows,
      {
        csvLine: 99,
        id: "OTRA",
        values: [{ column: "ID_PIEZA", value: "OTRA" }],
      },
    ]).current,
  );
  // Its own row changes: outdated.
  const changed = {
    ...problem,
    csv: problem.csv!.map((v, i) =>
      i === problem.csv!.length - 1 ? { ...v, value: `${v.value} (2)` } : v,
    ),
  };
  assert.equal(checkAnswer(answer, changed, report.freeRows).current, false);
  // A choice of that order follows the hash of the order and its differences.
  const chosen = { order: order.row, orderHash: orderHash(order) };
  assert.equal(placeChoice(chosen, problem, report.freeRows).status, "ok");
  const differs = {
    ...problem,
    candidates: [{ ...order, differences: [] }],
  };
  assert.equal(placeChoice(chosen, differs, report.freeRows).status, "stale");
});

test("csvTable parses unquoted fields with embedded quotes like inch symbols", () => {
  const table = csvTable(
    'ID_PIEZA,TXT_PRODUCTO,TXT_PRECIO\nP1,Combo TV 55" UHD,$599\nP2,"Texto ""entre"" comillas",$10\n',
  );
  assert.equal(table.records.length, 3);
  assert.equal(table.records[1].fields[1].value, 'Combo TV 55" UHD');
  assert.equal(table.records[1].fields[2].value, "$599");
  assert.equal(table.records[2].fields[1].value, 'Texto "entre" comillas');
});

test("mappingReport keeps TXT_PRECIO and SLOT_CTA in CSV row snapshots", () => {
  const pricedCsv = [
    "ID_PIEZA,FORMATO_TIPO,ANCHO_PX,ALTO_PX,SLOT_FECHA,TXT_PRODUCTO,TXT_PRECIO,SLOT_CTA",
    "P1,Post Estático,1080,1080,HOY,COMBO,$5.99,PEDI YA",
    "P1,Post Estático,1080,1080,HOY,COMBO,$9.99,DESCARGA LA APP",
  ].join("\n");
  const report = mappingReport({
    images: [{ name: "P1.png", width: 1080, height: 1080 }],
    csvText: pricedCsv,
    matrix,
  });
  const dup = report.problems.find((p) => p.status === "csv_duplicate");
  assert.ok(dup);
  const rowsForDup = report.freeRows.filter((r) =>
    dup.csvLines?.includes(r.csvLine),
  );
  assert.equal(rowsForDup.length, 2);
  assert.equal(valueOf(rowsForDup[0].values, "TXT_PRECIO"), "$5.99");
  assert.equal(valueOf(rowsForDup[1].values, "TXT_PRECIO"), "$9.99");
  assert.equal(valueOf(rowsForDup[0].values, "SLOT_CTA"), "PEDI YA");
  assert.equal(valueOf(rowsForDup[1].values, "SLOT_CTA"), "DESCARGA LA APP");
});

test("csv_missing answer deps stay valid even when there are zero freeRows", () => {
  const emptyCsv = `${header}\n`;
  const report = mappingReport({
    images: [{ name: "SIN_FILA.png", width: 1080, height: 1080 }],
    csvText: emptyCsv,
    matrix,
  });
  const missing = report.problems.find((p) => p.status === "csv_missing")!;
  assert.equal(report.freeRows.length, 0);
  const deps = reviewDepsOf(missing, report.freeRows);
  assert.equal(deps.kind, "row");
  assert.equal(checkAnswer({ deps }, missing, report.freeRows).current, true);
  assert.equal(
    checkAnswer(
      { deps },
      { ...missing, status: "matrix_missing" },
      report.freeRows,
    ).current,
    false,
  );
});

test("POST/Post Estático and STORY/Story Estática are built-in equivalences; other formats still mismatch", () => {
  // Built-in static format equivalences (both directions, accents/casing/plural ignored)
  assert.equal(sameIdentity("FORMATO_TIPO", "POST", "Post Estático"), true);
  assert.equal(sameIdentity("FORMATO_TIPO", "Post Estático", "POST"), true);
  assert.equal(sameIdentity("FORMATO_TIPO", "post", "POST ESTATICO"), true);
  assert.equal(sameIdentity("FORMATO_TIPO", "STORY", "Story Estática"), true);
  assert.equal(sameIdentity("FORMATO_TIPO", "STORY", "Stories Estática"), true);
  assert.equal(
    sameIdentity("FORMATO_TIPO", "STORY", "Stories Estáticas"),
    true,
  );
  assert.equal(sameIdentity("FORMATO_TIPO", "STORIES", "Story Estática"), true);
  assert.equal(sameIdentity("FORMATO_TIPO", "Stories Estática", "STORY"), true);

  // Non-static formats and cross-format pairs must still be flagged as mismatches
  assert.equal(sameIdentity("FORMATO_TIPO", "POST", "Video Ad"), false);
  assert.equal(sameIdentity("FORMATO_TIPO", "STORY", "Stories Animada"), false);
  assert.equal(sameIdentity("FORMATO_TIPO", "POST", "Post Carrusel"), false);
  assert.equal(sameIdentity("FORMATO_TIPO", "POST", "Post Animado"), false);
  assert.equal(sameIdentity("FORMATO_TIPO", "POST", "Stories Estática"), false);
  assert.equal(sameIdentity("FORMATO_TIPO", "STORY", "Post Estático"), false);
  assert.equal(
    sameIdentity("FORMATO_TIPO", "CARRUSEL", "Post Carrousel"),
    false,
  );
  // Only applies to FORMATO_TIPO, never other identity columns
  assert.equal(sameIdentity("CANAL", "POST", "Post Estático"), false);

  // End-to-end mappingReport check with static + animated/video orders
  const staticMatrix = {
    name: "MATRIZ.xlsx",
    cells: [
      { sheet: "PRODUCCION", cell: "A5", text: "CAMPAÑA" },
      { sheet: "PRODUCCION", cell: "B5", text: "FASE" },
      { sheet: "PRODUCCION", cell: "C5", text: "CANAL" },
      { sheet: "PRODUCCION", cell: "D5", text: "MEDIO" },
      { sheet: "PRODUCCION", cell: "E5", text: "FORMATO" },
      { sheet: "PRODUCCION", cell: "I5", text: "ANCHO" },
      { sheet: "PRODUCCION", cell: "J5", text: "ALTO" },
      { sheet: "PRODUCCION", cell: "A6", text: "CAMP" },
      { sheet: "PRODUCCION", cell: "B6", text: "F1" },
      { sheet: "PRODUCCION", cell: "C6", text: "DOM" },
      { sheet: "PRODUCCION", cell: "D6", text: "META" },
      { sheet: "PRODUCCION", cell: "E6", text: "Post Estático" },
      { sheet: "PRODUCCION", cell: "I6", text: "1080" },
      { sheet: "PRODUCCION", cell: "J6", text: "1080" },
      { sheet: "PRODUCCION", cell: "A7", text: "CAMP" },
      { sheet: "PRODUCCION", cell: "B7", text: "F1" },
      { sheet: "PRODUCCION", cell: "C7", text: "DOM" },
      { sheet: "PRODUCCION", cell: "D7", text: "META" },
      { sheet: "PRODUCCION", cell: "E7", text: "Stories Estática" },
      { sheet: "PRODUCCION", cell: "I7", text: "1080" },
      { sheet: "PRODUCCION", cell: "J7", text: "1920" },
      { sheet: "PRODUCCION", cell: "A8", text: "CAMP" },
      { sheet: "PRODUCCION", cell: "B8", text: "F2" },
      { sheet: "PRODUCCION", cell: "C8", text: "DOM" },
      { sheet: "PRODUCCION", cell: "D8", text: "META" },
      { sheet: "PRODUCCION", cell: "E8", text: "Video Ad" },
      { sheet: "PRODUCCION", cell: "I8", text: "1080" },
      { sheet: "PRODUCCION", cell: "J8", text: "1080" },
      { sheet: "PRODUCCION", cell: "A9", text: "CAMP" },
      { sheet: "PRODUCCION", cell: "B9", text: "F2" },
      { sheet: "PRODUCCION", cell: "C9", text: "DOM" },
      { sheet: "PRODUCCION", cell: "D9", text: "META" },
      { sheet: "PRODUCCION", cell: "E9", text: "Stories Animada" },
      { sheet: "PRODUCCION", cell: "I9", text: "1080" },
      { sheet: "PRODUCCION", cell: "J9", text: "1920" },
    ],
  };
  const staticCsv = [
    header,
    "CAMP,p_post,F1,DOM,META,POST,1080,1080,HOY,PROD,5",
    "CAMP,p_story,F1,DOM,META,STORY,1080,1920,HOY,PROD,5",
    "CAMP,p_video,F2,DOM,META,POST,1080,1080,HOY,PROD,5",
    "CAMP,p_anim,F2,DOM,META,STORY,1080,1920,HOY,PROD,5",
  ].join("\n");
  const report = mappingReport({
    images: [
      { name: "p_post.png", width: 1080, height: 1080 },
      { name: "p_story.png", width: 1080, height: 1920 },
      { name: "p_video.mp4", width: 1080, height: 1080 },
      { name: "p_anim.mp4", width: 1080, height: 1920 },
    ],
    csvText: staticCsv,
    matrix: staticMatrix,
  });
  assert.equal(report.linked, 2);
  assert.deepEqual(
    report.problems.map((p) => [p.piece, p.status]),
    [
      ["p_video.mp4", "matrix_missing"],
      ["p_anim.mp4", "matrix_missing"],
    ],
  );
});
