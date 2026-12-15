import assert from "node:assert/strict";
import { test } from "node:test";
import {
  codeRowFor,
  identityWords,
  nameDate,
  rankRows,
} from "../convex/qaVisual/model/similarity";
import { answerFits } from "../convex/qaVisual/model/mappingReview";

type R = { csvLine: number; id: string; date: string; w: number; h: number };
const P = "MATRIZ_45_OFF_11_26_NOTORIEDAD_";
const rows: R[] = [
  {
    csvLine: 13,
    id: `${P}DOMICILIO_META_POST_ESTATICO_10_PRESAS_1080X1080px`,
    date: "",
    w: 1080,
    h: 1080,
  },
  {
    csvLine: 15,
    id: `${P}DOMICILIO_META_POST_ESTATICO_10_PRESAS_1080X1080px`,
    date: "",
    w: 1080,
    h: 1080,
  },
  {
    csvLine: 21,
    id: `${P}EXPRESS_META_POST_ESTATICO_PARTE_Y_COMPARTE_5_PRESAS_1080X1080px`,
    date: "FECHAS_MIERCOLES18.ai",
    w: 1080,
    h: 1080,
  },
  {
    csvLine: 22,
    id: `${P}EXPRESS_META_POST_ESTATICO_8_PRESAS_1_PAPA_FRITA_GDE_1_BEBIDA_1_LT_1080X1080px`,
    date: "FECHAS_MIERCOLES18.ai",
    w: 1080,
    h: 1080,
  },
  {
    csvLine: 23,
    id: `${P}EXPRESS_META_POST_ESTATICO_COMBO_COMPLETO_1080X1080px`,
    date: "FECHAS_MIERCOLES18.ai",
    w: 1080,
    h: 1080,
  },
  {
    csvLine: 25,
    id: `${P}EXPRESS_META_POST_ESTATICO_8_PRESAS_1_PAPA_FRITA_GDE_1_BEBIDA_1_LT_1080X1080px`,
    date: "FECHAS_HOY.ai",
    w: 1080,
    h: 1080,
  },
  {
    csvLine: 71,
    id: "MATRIZ_45_OFF_11_26_CONSIDERACION_AUTORAPIDO_PUSH_NOTIFICATION_LOGO_96X96px",
    date: "",
    w: 96,
    h: 96,
  },
];
const size = (r: R) => ({ width: r.w, height: r.h });
const date = (r: R) => r.date;
const piece = (name: string, width = 1080, height = 1080) => ({
  name,
  width,
  height,
});

test("the channel prefix and the date of the file do not count as words of the order", () => {
  assert.deepEqual(identityWords("OFFLINE_A_B_HOY.png"), ["A", "B"]);
  assert.deepEqual(identityWords("ONLINE_A_MIERCOLES25.png"), ["A"]);
  assert.equal(nameDate("OFFLINE_A_MIERCOLES25.png"), "MIERCOLES25");
  assert.equal(nameDate("OFFLINE_A_1080X1080px.png"), undefined);
});

test("a longer ID of the same order ranks above a shorter ID of another order", () => {
  const ranked = rankRows(
    piece(`OFFLINE_${P}EXPRESS_META_POST_8_PRESAS_1080X1080px_HOY.png`),
    rows,
    size,
  );
  assert.deepEqual(
    ranked.slice(0, 2).map((r) => r.row.csvLine),
    [22, 25],
  );
});

test("the code proposes the row whose ID has the whole name, chosen by the date when it repeats", () => {
  const today = codeRowFor(
    piece(`OFFLINE_${P}EXPRESS_META_POST_8_PRESAS_1080X1080px_HOY.png`),
    rows,
    size,
    date,
  );
  assert.equal(today?.csvLine, 25);
  const wednesday = codeRowFor(
    piece(`OFFLINE_${P}EXPRESS_META_POST_8_PRESAS_1080X1080px_MIERCOLES18.png`),
    rows,
    size,
    date,
  );
  assert.equal(wednesday?.csvLine, 22);
  const logo = codeRowFor(
    piece(
      "OFFLINE_MATRIZ_45_OFF_11_26_CONSIDERACION_AUTORAPIDO_PUSH_NOTIFICATION_LOGO_96X96px.png",
      96,
      96,
    ),
    rows,
    size,
    date,
  );
  assert.equal(logo?.csvLine, 71);
});

test("rows that nothing tells apart, or another size, are left to the team", () => {
  assert.equal(
    codeRowFor(
      piece(`OFFLINE_${P}DOMICILIO_META_POST_10_PRESAS_1080X1080px_HOY.png`),
      rows,
      size,
      date,
    ),
    undefined,
  );
  assert.equal(
    codeRowFor(
      piece(
        `OFFLINE_${P}EXPRESS_META_POST_COMBO_COMPLETO_1080X1920px_HOY.png`,
        1080,
        1920,
      ),
      rows,
      size,
      date,
    ),
    undefined,
  );
});

test("an answer about the row of a piece does not apply once the piece has its row", () => {
  const deps = {
    version: 3,
    piece: "x",
    own: [],
    orders: [],
    offered: [{ line: 1, hash: "h" }],
  };
  assert.equal(answerFits(deps, "csv_missing"), true);
  assert.equal(answerFits(deps, "matrix_missing"), false);
  assert.equal(answerFits({ ...deps, offered: [] }, "matrix_missing"), true);
  assert.equal(answerFits(undefined, "matrix_missing"), true);
});
