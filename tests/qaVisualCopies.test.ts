import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  applyCopyColumnToCsv,
  evaluateCopyDeterministic,
  extractMatrixCopyColumns,
  formatCopyForCsv,
  matchPieceToCopyBlock,
  parseCopyRulesFromMatrix,
  type CopyBlock,
  type CopyItem,
} from "../convex/qaVisual/model/copies";
import {
  measureChunkCoverage,
  measureDocumentCoverage,
  splitCopyDocIntoChunks,
} from "../convex/qaVisual/model/copyChunks";
import { productionByPiece } from "../convex/qaVisual/model/productionCsv";

describe("qaVisual/model/copies", () => {
  it("parses character limits and style rules from Excel COPY + COMENTARIOS while ignoring non-copy graphic/video specs", () => {
    const rules = parseCopyRulesFromMatrix(
      [
        "15 Títulos maximo 30 caracteres",
        "5 Títulos largos maximo 90 caracteres",
        "5 Descripciones maximo 90 caracteres",
        "Duración: De 15 o 30 segundos.",
        "Tamaño del archivo: Hasta 300MB",
        "Los textos no deben tener signos de exclamación ni de interrogación.",
      ].join("\n"),
      [
        "Las imágenes deben ser sin Fondo y sin precio",
        "Enviar links de YouTube.",
        "*Hacer uso de todos los caracteres solicitados, los textos no deben contener palabras completamente en mayúsculas ni emojis",
        "CTA: Descarga KFC APP",
      ].join("\n"),
    );

    assert.equal(rules.limits.title, 30);
    assert.equal(rules.limits.long_title, 90);
    assert.equal(rules.limits.description, 90);
    assert.equal(rules.noExclamation, true);
    assert.equal(rules.noQuestion, true);
    assert.equal(rules.noAllCaps, true);
    assert.equal(rules.noEmojis, true);
    assert.doesNotMatch(rules.copyRuleLines.join("\n"), /300MB|Duración/i);
    assert.doesNotMatch(rules.commentRuleLines.join("\n"), /sin Fondo|YouTube/i);
    assert.ok(rules.commentRuleLines.join("\n").includes("Descarga KFC APP"));
  });

  it("handles real 45% OFF typo 'Titutlo: 25 Caracteres'", () => {
    const rules = parseCopyRulesFromMatrix(
      "Máximo 40 Caracteres incluido espacios\nTitutlo: 25 Caracteres incluidos espacios",
    );
    assert.equal(rules.limits.body, 40);
    assert.equal(rules.limits.title, 25);
  });

  it("detects exact character limit overages and forbidden punctuation/caps/emojis deterministically", () => {
    const rules = parseCopyRulesFromMatrix(
      "Máximo 150 caracteres\nTitulo Máximo 40 caracteres\nLos textos no deben tener signos de exclamación ni de interrogación.",
      "Los textos no deben contener palabras completamente en mayúsculas ni emojis",
    );

    const items: CopyItem[] = [
      {
        id: "t1",
        kind: "Título",
        version: "Versión 1",
        text: "El mejor pollo del mundo, la mejor promo.", // 41 chars (> 40)
      },
      {
        id: "c1",
        kind: "Copy",
        version: "Versión 1",
        text: "¡Pide en KFC APP ahora INCREIBLE! 🍗",
      },
    ];

    const findings = evaluateCopyDeterministic(items, rules);
    assert.ok(findings.some((f) => f.kind === "char_limit" && f.itemId === "t1"));
    assert.ok(findings.some((f) => f.id === "no_exclamation:c1"));
    assert.ok(findings.some((f) => f.id === "no_emojis:c1"));
    assert.ok(findings.some((f) => f.id === "no_all_caps:c1"));

    const cleanItems: CopyItem[] = [
      { id: "ok", kind: "Copy", text: "Pide en KFC APP tu combo hoy." },
    ];
    assert.equal(evaluateCopyDeterministic(cleanItems, rules).length, 0);
  });

  it("formats multiline copies and appends/updates the COPY column in CSV preserving BOM, separator and round-trip", () => {
    const originalCsv =
      "\uFEFFID_PIEZA;TXT_PRODUCTO;TXT_PRECIO\r\n" +
      "PIEZA_A;Combo Doom;$16,50\r\n" +
      "PIEZA_B;Festin Doom;$24,99\r\n";

    const formattedA = formatCopyForCsv([
      { id: "1", kind: "Título", version: "Versión 1", text: "Combo Doom" },
      { id: "2", kind: "Copy", version: "Versión 1", text: "Pide en KFC APP a $16,50." },
    ]);
    assert.ok(formattedA.includes("\n"));

    const map = new Map<string, string>([["pieza_a", formattedA]]);
    const first = applyCopyColumnToCsv(originalCsv, map);

    assert.equal(first.changed, true);
    assert.equal(first.columnName, "COPY");
    assert.equal(first.updatedRows, 1);
    assert.equal(first.updatedCsv.startsWith("\uFEFF"), true);
    assert.equal(
      first.updatedCsv.slice(1).split("\r\n")[0],
      "ID_PIEZA;TXT_PRODUCTO;TXT_PRECIO;COPY",
    );

    const parsed = productionByPiece(first.updatedCsv);
    assert.equal(parsed.pieza_a.copy, formattedA);
    assert.equal(parsed.pieza_b.copy, undefined);

    const second = applyCopyColumnToCsv(first.updatedCsv, map);
    assert.equal(second.changed, false);
    assert.equal(second.updatedCsv, first.updatedCsv);

    const withCopiesHeader = "ID_PIEZA,COPIES\nPIEZA_A,viejo\n";
    const third = applyCopyColumnToCsv(withCopiesHeader, map);
    assert.equal(third.columnName, "COPIES");
    assert.equal(third.updatedCsv.split("\n")[0], "ID_PIEZA,COPIES");
    assert.equal(productionByPiece(third.updatedCsv).pieza_a.copy, formattedA);

    // Automatic syncs only fill empty cells: a cell with text is never rewritten, even when the
    // copy extracted this time is written differently («CUERPO DE TEXTO» vs «Cuerpo de texto»).
    const rewritten = new Map(map);
    rewritten.set("pieza_a", formattedA.toUpperCase());
    rewritten.set("pieza_b", "Festín Doom");
    const fill = applyCopyColumnToCsv(first.updatedCsv, rewritten, { onlyEmpty: true });
    assert.equal(fill.updatedRows, 1);
    const filled = productionByPiece(fill.updatedCsv);
    assert.equal(filled.pieza_a.copy, formattedA);
    assert.equal(filled.pieza_b.copy, "Festín Doom");
    const again = applyCopyColumnToCsv(fill.updatedCsv, rewritten, { onlyEmpty: true });
    assert.equal(again.changed, false);
    // A new column is still created and filled.
    const created = applyCopyColumnToCsv(originalCsv, map, { onlyEmpty: true });
    assert.equal(created.columnName, "COPY");
    assert.equal(productionByPiece(created.updatedCsv).pieza_a.copy, formattedA);
  });

  it("matches pieces to CopyBlocks and breaks ties using date/moment (HOY vs Expectativa)", () => {
    const blocks: CopyBlock[] = [
      {
        blockKey: "b0",
        order: 0,
        heading: "META · OFFLINE BRAND · Post Estático · Combo 45% OFF",
        platform: "META",
        channel: "OFFLINE BRAND",
        format: "Post Estático",
        product: "Combo 45% OFF",
        moment: "Este miércoles 25",
        items: [{ id: "b0_i0", kind: "Copy", text: "Este miércoles 25 llega 45% OFF" }],
      },
      {
        blockKey: "b1",
        order: 1,
        heading: "META · OFFLINE BRAND · Post Estático · Combo 45% OFF",
        platform: "META",
        channel: "OFFLINE BRAND",
        format: "Post Estático",
        product: "Combo 45% OFF",
        moment: "HOY",
        items: [{ id: "b1_i0", kind: "Copy", text: "Hoy 45% OFF en KFC" }],
      },
    ];

    const m1 = matchPieceToCopyBlock(
      {
        pieceName: "MATRIZ_45_OFF_META_POST_COMBO_25.png",
        platform: "META",
        channel: "OFFLINE BRAND",
        format: "Post Estático",
        product: "Combo 45% OFF",
        dateAsset: "NOVIEMBRE_25.ai",
      },
      blocks,
    );
    assert.equal(m1?.block.blockKey, "b0");

    const m2 = matchPieceToCopyBlock(
      {
        pieceName: "MATRIZ_45_OFF_META_POST_COMBO_HOY.png",
        platform: "META",
        channel: "OFFLINE BRAND",
        format: "Post Estático",
        product: "Combo 45% OFF",
        dateAsset: "HOY.ai",
      },
      blocks,
    );
    assert.equal(m2?.block.blockKey, "b1");
  });

  it("extracts COPY/COPIES and COMENTARIOS columns dynamically from PRODUCCION sheet", () => {
    const res = extractMatrixCopyColumns([
      { sheet: "PRODUCCION", cell: "A5", text: "CAMPAÑA" },
      { sheet: "PRODUCCION", cell: "P5", text: "COPY" },
      { sheet: "PRODUCCION", cell: "Q5", text: "COMENTARIOS" },
      { sheet: "PRODUCCION", cell: "A6", text: "AVENGERS" },
      { sheet: "PRODUCCION", cell: "P6", text: "Máximo 150 caracteres" },
      { sheet: "PRODUCCION", cell: "Q6", text: "CTA: Descarga KFC APP" },
    ]);
    assert.equal(res.copyColumn, "P");
    assert.equal(res.commentColumn, "Q");
    assert.deepEqual(res.byRow.get("6"), {
      copyRule: "Máximo 150 caracteres",
      commentRule: "CTA: Descarga KFC APP",
    });
  });

  it("splits long copy docs into clean chunks with inherited section context and no lost lines", () => {
    const sections: string[] = [
      "MATRIZ_AVENGERS_NOVIEMBRE_2026",
      "## ACCIONES DE VALOR NOTORIEDAD",
      "",
      "META- OFFLINE BRAND",
      "Post Estático",
    ];
    for (let i = 1; i <= 35; i++) {
      sections.push(
        "",
        `${i}. DOOM BURGER VARIANTE ${i}`,
        "Máximo 150 caracteres",
        `TÍTULO: ¡TANTO CAOS DA ANTOJO ${i}!`,
        `CUERPO DE TEXTO: Doom Burger ${i} llegó a KFC. Avengers: Doomsday, solo en cines desde el 16 de diciembre. © 2026 Marvel`,
      );
    }
    sections.push(
      "",
      "## CONSIDERACIÓN",
      "",
      "PMAX",
      "Banner",
    );
    for (let i = 1; i <= 25; i++) {
      sections.push(
        "",
        `${i}. FESTÍN DOOM ${i}`,
        "Máximo 150 caracteres",
        `TÍTULO: ¡EL CAOS HA LLEGADO ${i}!`,
        `CUERPO DE TEXTO: Pide el Festín Doom ${i} en KFC App por $24,99 hoy mismo.`,
      );
    }

    const fullDoc = sections.join("\n");
    const chunks = splitCopyDocIntoChunks(fullDoc, { maxChunkChars: 3_000 });

    assert.ok(chunks.length >= 4, `expected >= 4 chunks, got ${chunks.length}`);
    assert.equal(chunks[0].contextHeader, "");
    assert.ok(
      chunks[1].contextHeader.includes("ACCIONES DE VALOR NOTORIEDAD"),
      `expected inherited phase in chunk 1 contextHeader, got: ${chunks[1].contextHeader}`,
    );
    const lastChunk = chunks[chunks.length - 1];
    assert.ok(
      lastChunk.contextHeader.includes("CONSIDERACIÓN"),
      `expected reset phase in last chunk contextHeader, got: ${lastChunk.contextHeader}`,
    );
    assert.ok(
      !lastChunk.contextHeader.includes("NOTORIEDAD"),
      `expected old phase NOTORIEDAD cleared after CONSIDERACIÓN, got: ${lastChunk.contextHeader}`,
    );

    // Every copy item text from the original doc must appear in at least one chunk
    const joined = chunks.map((c) => c.text).join("\n");
    assert.ok(joined.includes("¡TANTO CAOS DA ANTOJO 1!"));
    assert.ok(joined.includes("¡TANTO CAOS DA ANTOJO 35!"));
    assert.ok(joined.includes("Pide el Festín Doom 25 en KFC App por $24,99 hoy mismo."));
  });

  it("detects low chunk coverage and incomplete document extraction (e.g. 1 block from a 30KB doc)", () => {
    const bigChunk = Array.from(
      { length: 25 },
      (_, i) =>
        `META- OFFLINE BRAND\n${i + 1}. PRODUCTO ${i + 1}\nTÍTULO: Título de prueba ${i + 1}\nCUERPO DE TEXTO: Texto completo de copy para el producto ${i + 1} en KFC Ecuador.`,
    ).join("\n\n");

    const singleBlockCov = measureChunkCoverage(bigChunk, [
      { items: [{ text: "Título de prueba 1" }, { text: "Texto completo de copy para el producto 1 en KFC Ecuador." }] },
    ]);
    assert.equal(singleBlockCov.isLowCoverage, true);
    assert.ok(singleBlockCov.ratio < 0.1);

    const healthyBlocks = Array.from({ length: 25 }, (_, i) => ({
      items: [
        { text: `Título de prueba ${i + 1}` },
        { text: `Texto completo de copy para el producto ${i + 1} en KFC Ecuador.` },
      ],
    }));
    const healthyCov = measureChunkCoverage(bigChunk, healthyBlocks);
    assert.equal(healthyCov.isLowCoverage, false);
    assert.ok(healthyCov.ratio > 0.5);

    const incompleteDoc = measureDocumentCoverage(bigChunk, [healthyBlocks[0]], 1, 1);
    assert.equal(incompleteDoc.isIncomplete, true);

    const completeDoc = measureDocumentCoverage(bigChunk, healthyBlocks, 0, 1);
    assert.equal(completeDoc.isIncomplete, false);
  });
});
