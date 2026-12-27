"use node";

import { getAuthUserId } from "@convex-dev/auth/server";
import { ConvexError, v } from "convex/values";
import { action, internalAction, type ActionCtx } from "../_generated/server";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import {
  analyzePieceCopyWithAi,
  extractCopyBlocksFromDriveDoc,
  writeCopyColumnToDriveCsv,
} from "./driveCopies.node";
import { loadDriveMatrix, readFolderState } from "./driveSource.node";
import {
  evaluateCopyDeterministic,
  extractMatrixCopyColumns,
  formatCopyForCsv,
  matchPieceToCopyBlock,
  parseCopyRulesFromMatrix,
  type CopyBlock,
  type CopyItem,
} from "./model/copies";
import { linkOrders } from "./model/requirements";
import { llmUsageAgentNames } from "../llmUsage/labels";
import { llmUsageSink } from "../llmUsage/track";

const folderUrl = (id: string) =>
  `https://drive.google.com/drive/folders/${id}`;

type SyncCopiesResult = {
  ok: boolean;
  docName: string | null;
  blockCount: number;
  linkedPieces: number;
  totalPieces: number;
  csvColumnName: string;
  csvUpdatedRows: number;
  csvSynced: boolean;
  csvSyncWarning: string | null;
  mismatchWarning: string | null;
};

type SyncCsvColumnResult = {
  ok: boolean;
  columnName?: string;
  updatedRows: number;
  warning: string | null;
};

type AnalyzeCopiesResult = {
  analyzed: number;
  passed: number;
  withIssues: number;
};

async function executeCopiesSync(
  ctx: ActionCtx,
  campaignId: Id<"qaVisualCampaigns">,
  options: {
    /** "fill": only empty COPY cells (automatic sync); "overwrite": every row (on request). */
    writeToCsv: false | "fill" | "overwrite";
    skipAuth: boolean;
    forceRefresh: boolean;
  },
): Promise<SyncCopiesResult> {
  // In test environments without Drive credentials, skip background sync silently.
  if (options.skipAuth && !process.env.QA_VISUAL_GOOGLE_SERVICE_ACCOUNT_JSON) {
    await ctx.runMutation(internal.qaVisual.copies.setCopiesSyncStatus, {
      campaignId,
      copiesSync: undefined,
    });
    return {
      ok: true,
      docName: null,
      blockCount: 0,
      linkedPieces: 0,
      totalPieces: 0,
      csvColumnName: "COPY",
      csvUpdatedRows: 0,
      csvSynced: false,
      csvSyncWarning: null,
      mismatchWarning: null,
    };
  }

  const context = await ctx.runQuery(
    internal.qaVisual.copies.campaignSyncContext,
    { campaignId, skipAuth: options.skipAuth },
  );
  if (!context) {
    if (options.skipAuth) {
      return {
        ok: false,
        docName: null,
        blockCount: 0,
        linkedPieces: 0,
        totalPieces: 0,
        csvColumnName: "COPY",
        csvUpdatedRows: 0,
        csvSynced: false,
        csvSyncWarning: null,
        mismatchWarning: null,
      };
    }
    throw new ConvexError("Campaña no disponible.");
  }

  await ctx.runMutation(internal.qaVisual.copies.setCopiesSyncStatus, {
    campaignId,
    copiesSync: {
      status: "syncing",
      message: "Sincronizando copies de la campaña…",
      updatedAt: Date.now(),
    },
  });

  try {
    const state = await readFolderState(
      folderUrl(context.campaign.driveFolderId),
      context.campaign.sourceSelection ?? {},
    );
    if ("error" in state) {
      throw new Error(state.error ?? "No se pudo leer la carpeta de Drive.");
    }

    const copyDoc = state.copyDoc;
    const hasCsvCopies = context.pieces.some((p) =>
      Boolean(p.production?.copy?.trim()),
    );

    // If the campaign has neither a COPIES document nor a COPY column in the CSV, clear status cleanly.
    if (!copyDoc && !hasCsvCopies) {
      await ctx.runMutation(internal.qaVisual.copies.setCopiesSyncStatus, {
        campaignId,
        copiesSync: undefined,
      });
      return {
        ok: true,
        docName: null,
        blockCount: 0,
        linkedPieces: 0,
        totalPieces: context.pieces.length,
        csvColumnName: "COPY",
        csvUpdatedRows: 0,
        csvSynced: false,
        csvSyncWarning: null,
        mismatchWarning: null,
      };
    }

    // 1. Read matrix COPY + COMENTARIOS columns per row (ignoring REGLAS tab)
    const matrixCopyByRow = new Map<
      string,
      { copyRule: string; commentRule: string }
    >();
    let parsedMatrix: Awaited<ReturnType<typeof loadDriveMatrix>> | undefined;
    if (state.matrix) {
      parsedMatrix = await loadDriveMatrix(state.matrix);
      const extracted = extractMatrixCopyColumns(parsedMatrix.cells);
      for (const [row, val] of extracted.byRow) {
        matrixCopyByRow.set(row, val);
      }
    }

    const overrideMap = new Map(
      context.overrides.map((o) => [o.pieceKey, o.row]),
    );
    const rowByPieceKey = new Map<string, string>();
    for (const p of context.pieces) {
      const overrideRow = overrideMap.get(p.key);
      if (overrideRow) {
        rowByPieceKey.set(p.key, overrideRow);
        continue;
      }
      if (p.production && parsedMatrix) {
        const linked = linkOrders(parsedMatrix, p.name, p.production);
        const resolvedRow =
          linked.rows.length === 1 ? linked.rows[0] : linked.byDate?.row;
        if (resolvedRow) {
          rowByPieceKey.set(p.key, resolvedRow);
        }
      }
    }

    // 2. Extract CopyBlocks from Drive COPIES doc (reusing cached blocks only when the previous sync was ready and doc version is unchanged)
    let blocks: CopyBlock[] = [];
    let extractionIncomplete = false;
    let extractionCoverageRatio: number | null = null;
    if (copyDoc) {
      const firstCached = context.cachedBlocks[0];
      const canReuseCache =
        !options.forceRefresh &&
        context.campaign.copiesSyncStatus === "ready" &&
        context.cachedBlocks.length > 0 &&
        firstCached?.sourceFileId === copyDoc.id &&
        Boolean(copyDoc.version) &&
        firstCached?.sourceVersion === copyDoc.version;

      if (canReuseCache) {
        blocks = context.cachedBlocks.map((b) => ({
          blockKey: b.blockKey,
          order: b.order,
          heading: b.heading,
          ...(b.phase ? { phase: b.phase } : {}),
          ...(b.channel ? { channel: b.channel } : {}),
          ...(b.platform ? { platform: b.platform } : {}),
          ...(b.format ? { format: b.format } : {}),
          ...(b.product ? { product: b.product } : {}),
          ...(b.moment ? { moment: b.moment } : {}),
          ...(b.notes ? { notes: b.notes } : {}),
          items: b.items,
        }));
      } else {
        const callerUserId = options.skipAuth ? undefined : ((await getAuthUserId(ctx)) ?? undefined);
        const usageUserId = callerUserId ?? context.campaign.createdBy;
        const extracted = await extractCopyBlocksFromDriveDoc(
          copyDoc,
          llmUsageSink(ctx, {
            agentName: llmUsageAgentNames.qaVisualCopies,
            ...(usageUserId ? { userId: String(usageUserId) } : {}),
          }),
        );
        blocks = extracted.blocks;
        extractionIncomplete = extracted.coverage.isIncomplete;
        extractionCoverageRatio = extracted.coverage.ratio;
      }
    }

    const blockMap = new Map(blocks.map((b) => [b.blockKey, b]));
    const manualMap = new Map(
      context.manualLinks.map((m) => [m.pieceKey, m.blockKey]),
    );

    // 3. Link each piece -> block (manual > auto > CSV COPY fallback > none)
    const copyByPieceKey = new Map<string, string>();
    const pieceCopies = context.pieces.map((p) => {
      const row = rowByPieceKey.get(p.key);
      const matrixCell = row ? matrixCopyByRow.get(row) : undefined;
      const matrixCopyRule = matrixCell?.copyRule || undefined;
      const matrixCommentRule = matrixCell?.commentRule || undefined;
      const rules = parseCopyRulesFromMatrix(matrixCopyRule, matrixCommentRule);

      const manualBlockKey = manualMap.get(p.key);
      const manualBlock = manualBlockKey
        ? blockMap.get(manualBlockKey)
        : undefined;

      let chosenBlock: CopyBlock | undefined = manualBlock;
      let linkSource: "auto" | "manual" | "csv" | "none" = manualBlock
        ? "manual"
        : "none";
      let linkReason: string | undefined = manualBlock
        ? `Vinculado manualmente a «${manualBlock.heading}»`
        : undefined;
      let items: CopyItem[] = manualBlock ? manualBlock.items : [];

      if (!chosenBlock && blocks.length > 0) {
        const matched = matchPieceToCopyBlock(
          {
            pieceName: p.name,
            phase: p.production?.phase,
            channel: p.production?.channel,
            platform: p.production?.platform,
            format: p.production?.format,
            product: p.production?.product || p.product,
            dateAsset: p.production?.dateAsset || p.validity,
          },
          blocks,
        );
        if (matched) {
          chosenBlock = matched.block;
          items = matched.block.items;
          linkSource = "auto";
          linkReason = matched.reason;
        }
      }

      if (!items.length && p.production?.copy?.trim()) {
        items = [
          {
            id: `csv_${p.key}`,
            kind: "Copy",
            text: p.production.copy.trim(),
          },
        ];
        linkSource = "csv";
        linkReason = "Leído desde la columna COPY del CSV";
      }

      const formattedCsvText = formatCopyForCsv(items);
      if (formattedCsvText) {
        copyByPieceKey.set(p.key, formattedCsvText);
      }

      const detFindings = items.length
        ? evaluateCopyDeterministic(items, rules)
        : [];
      const qaStatus: "pending" | "passed" | "issues" | "no_copy" = !items.length
        ? "no_copy"
        : detFindings.length > 0
          ? "issues"
          : "pending";

      return {
        pieceKey: p.key,
        pieceName: p.name,
        ...(chosenBlock ? { blockKey: chosenBlock.blockKey } : {}),
        linkSource,
        ...(linkReason ? { linkReason } : {}),
        items,
        formattedCsvText,
        ...(matrixCopyRule ? { matrixCopyRule } : {}),
        ...(matrixCommentRule ? { matrixCommentRule } : {}),
        qaStatus,
        qaFindings: detFindings,
      };
    });

    const totalPieces = pieceCopies.length;
    const linkedPieces = pieceCopies.filter((p) => p.items.length > 0).length;

    // 4. Incomplete-extraction & mismatch guards: do NOT overwrite Drive CSV or cache as ready.
    const isMismatch =
      Boolean(copyDoc) &&
      totalPieces > 0 &&
      (extractionIncomplete ||
        blocks.length === 0 ||
        linkedPieces === 0 ||
        linkedPieces / totalPieces < 0.2);

    const mismatchWarning = isMismatch
      ? extractionIncomplete
        ? `La lectura de «${copyDoc!.name}» salió incompleta (${blocks.length} ${blocks.length === 1 ? "bloque extraído" : "bloques extraídos"}, ${Math.round((extractionCoverageRatio ?? 0) * 100)}% de cobertura). No se modificó el CSV en Drive; probá con Reintentar.`
        : blocks.length === 0
          ? `No se pudieron extraer copies de «${copyDoc!.name}». Verificá que el documento tenga contenido de copies.`
          : `El documento «${copyDoc!.name}» no parece coincidir con las piezas de esta campaña (${linkedPieces} de ${totalPieces} vinculadas). No se modificó el CSV en Drive; verificá que sea el archivo correcto.`
      : null;

    // 5. Write COPY column into Drive CSV (only when not mismatched and CSV exists)
    let csvSyncedAt: number | undefined;
    let csvSyncWarning: string | undefined;
    let csvUpdatedRows = 0;
    let csvColumnName = "COPY";

    if (
      options.writeToCsv &&
      !isMismatch &&
      state.csv &&
      copyByPieceKey.size > 0
    ) {
      const writeResult = await writeCopyColumnToDriveCsv(
        state.csv,
        copyByPieceKey,
        { onlyEmpty: options.writeToCsv === "fill" },
      );
      csvColumnName = writeResult.columnName;
      csvUpdatedRows = writeResult.updatedRows;
      if (writeResult.ok) {
        csvSyncedAt = Date.now();
      } else {
        csvSyncWarning = writeResult.warning;
      }
    }

    // 6. Persist blocks + piece copies + campaign-level copiesSync status in Convex.
    // Never stamp sourceVersion on incomplete/mismatched parses so they are never reused from cache.
    const cacheableVersion =
      !extractionIncomplete && !isMismatch ? copyDoc?.version : undefined;

    await ctx.runMutation(internal.qaVisual.copies.saveSyncedCopies, {
      campaignId,
      blocks: blocks.map((b) => ({
        ...b,
        ...(copyDoc ? { sourceFileId: copyDoc.id } : {}),
        ...(copyDoc ? { sourceFileName: copyDoc.name } : {}),
        ...(cacheableVersion ? { sourceVersion: cacheableVersion } : {}),
      })),
      pieceCopies,
      ...(csvSyncedAt ? { csvSyncedAt } : {}),
      ...(csvSyncWarning ? { csvSyncWarning } : {}),
    });

    const syncStatus: "ready" | "warning" | "error" = extractionIncomplete
      ? "error"
      : mismatchWarning || csvSyncWarning
        ? "warning"
        : "ready";
    const syncMessage =
      mismatchWarning ??
      csvSyncWarning ??
      `${linkedPieces} de ${totalPieces} piezas vinculadas${csvSyncedAt ? ` · columna ${csvColumnName} actualizada en el CSV` : ""}.`;

    await ctx.runMutation(internal.qaVisual.copies.setCopiesSyncStatus, {
      campaignId,
      copiesSync: {
        status: syncStatus,
        ...(copyDoc ? { docName: copyDoc.name } : {}),
        ...(copyDoc ? { docFileId: copyDoc.id } : {}),
        ...(cacheableVersion ? { docVersion: cacheableVersion } : {}),
        blockCount: blocks.length,
        linkedCount: linkedPieces,
        totalCount: totalPieces,
        csvSynced: Boolean(csvSyncedAt),
        message: syncMessage,
        updatedAt: Date.now(),
      },
    });

    return {
      ok: true,
      docName: copyDoc?.name ?? null,
      blockCount: blocks.length,
      linkedPieces,
      totalPieces,
      csvColumnName,
      csvUpdatedRows,
      csvSynced: Boolean(csvSyncedAt),
      csvSyncWarning: csvSyncWarning ?? null,
      mismatchWarning,
    };
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : "No se pudieron sincronizar los copies de la campaña.";
    await ctx.runMutation(internal.qaVisual.copies.setCopiesSyncStatus, {
      campaignId,
      copiesSync: {
        status: "error",
        message,
        updatedAt: Date.now(),
      },
    });
    if (!options.skipAuth) {
      throw new ConvexError(message);
    }
    return {
      ok: false,
      docName: null,
      blockCount: 0,
      linkedPieces: 0,
      totalPieces: context.pieces.length,
      csvColumnName: "COPY",
      csvUpdatedRows: 0,
      csvSynced: false,
      csvSyncWarning: null,
      mismatchWarning: null,
    };
  }
}

/**
 * Scheduled automatically when a campaign import publishes (registration or Drive refresh).
 * It creates the COPY column and fills empty cells, but never rewrites a cell that already has
 * text: a later sync leaves the CSV as it is (rewriting it on every refresh changed the file
 * the next import reads). Replacing every cell is the explicit «Escribir copies en el CSV».
 */
export const runBackgroundSync = internalAction({
  args: { campaignId: v.id("qaVisualCampaigns") },
  handler: async (ctx, { campaignId }): Promise<SyncCopiesResult> => {
    return executeCopiesSync(ctx, campaignId, {
      writeToCsv: "fill",
      skipAuth: true,
      forceRefresh: false,
    });
  },
});

/** Campaign-level manual retry (used from the Recursos tab if a previous sync warned or failed). */
export const syncFromDrive = action({
  args: {
    campaignId: v.id("qaVisualCampaigns"),
    writeToCsv: v.optional(v.boolean()),
  },
  handler: async (
    ctx,
    { campaignId, writeToCsv = false },
  ): Promise<SyncCopiesResult> => {
    return executeCopiesSync(ctx, campaignId, {
      writeToCsv: writeToCsv ? "overwrite" : false,
      skipAuth: false,
      forceRefresh: true,
    });
  },
});

async function executeCsvColumnSync(
  ctx: ActionCtx,
  campaignId: Id<"qaVisualCampaigns">,
  skipAuth: boolean,
): Promise<SyncCsvColumnResult> {
  if (skipAuth && !process.env.QA_VISUAL_GOOGLE_SERVICE_ACCOUNT_JSON) {
    return { ok: true, updatedRows: 0, warning: null };
  }
  const context = await ctx.runQuery(
    internal.qaVisual.copies.campaignSyncContext,
    { campaignId, skipAuth },
  );
  if (!context) {
    if (skipAuth) return { ok: false, updatedRows: 0, warning: null };
    throw new ConvexError("Campaña no disponible.");
  }

  const copies = await ctx.runQuery(internal.qaVisual.copies.pieceQaContext, {
    campaignId,
    skipAuth,
  });
  if (!copies?.length) {
    return {
      ok: true,
      updatedRows: 0,
      warning: "No hay copies vinculados para escribir en el CSV.",
    };
  }

  const state = await readFolderState(
    folderUrl(context.campaign.driveFolderId),
    context.campaign.sourceSelection ?? {},
  );
  if ("error" in state || !state.csv) {
    if (skipAuth) return { ok: false, updatedRows: 0, warning: null };
    throw new ConvexError("No se encontró el CSV de producción en Drive.");
  }

  const copyByPieceKey = new Map<string, string>();
  for (const c of copies) {
    const formatted = formatCopyForCsv(c.items);
    if (formatted) copyByPieceKey.set(c.pieceKey, formatted);
  }

  const writeResult = await writeCopyColumnToDriveCsv(
    state.csv,
    copyByPieceKey,
  );
  await ctx.runMutation(internal.qaVisual.copies.markCsvSyncStatus, {
    campaignId,
    ...(writeResult.ok ? { csvSyncedAt: Date.now() } : {}),
    csvSyncWarning: writeResult.warning,
  });

  return {
    ok: writeResult.ok,
    columnName: writeResult.columnName,
    updatedRows: writeResult.updatedRows,
    warning: writeResult.warning ?? null,
  };
}

/** Background CSV sync triggered after manually re-linking a piece's copy block. */
export const syncCsvColumnBackground = internalAction({
  args: { campaignId: v.id("qaVisualCampaigns") },
  handler: async (ctx, { campaignId }): Promise<SyncCsvColumnResult> => {
    return executeCsvColumnSync(ctx, campaignId, true);
  },
});

/** Writes the currently stored piece copies from Convex into Drive's CSV `COPY` column. */
export const syncCsvColumn = action({
  args: { campaignId: v.id("qaVisualCampaigns") },
  handler: async (ctx, { campaignId }): Promise<SyncCsvColumnResult> => {
    return executeCsvColumnSync(ctx, campaignId, false);
  },
});

/** Runs deterministic + AI Copy QA on a single piece or all linked pieces of a campaign. */
export const analyzeCopies = action({
  args: {
    campaignId: v.id("qaVisualCampaigns"),
    pieceName: v.optional(v.string()),
  },
  handler: async (
    ctx,
    { campaignId, pieceName },
  ): Promise<AnalyzeCopiesResult> => {
    const targets = await ctx.runQuery(internal.qaVisual.copies.pieceQaContext, {
      campaignId,
      ...(pieceName ? { pieceName } : {}),
    });
    if (!targets) throw new ConvexError("Campaña no disponible.");
    if (!targets.length) {
      return { analyzed: 0, passed: 0, withIssues: 0 };
    }
    const callerUserId = (await getAuthUserId(ctx)) ?? undefined;

    let passed = 0;
    let withIssues = 0;

    for (let i = 0; i < targets.length; i += 4) {
      const batch = targets.slice(i, i + 4);
      await Promise.all(
        batch.map(async (target) => {
          const rules = parseCopyRulesFromMatrix(
            target.matrixCopyRule,
            target.matrixCommentRule,
          );
          const detFindings = evaluateCopyDeterministic(target.items, rules);
          const aiResult = await analyzePieceCopyWithAi({
            pieceName: target.pieceName,
            items: target.items,
            rules,
            expected: target.expected,
            blockNotes: target.blockNotes,
            onUsage: llmUsageSink(ctx, {
              agentName: llmUsageAgentNames.qaVisualCopies,
              ...(callerUserId ? { userId: String(callerUserId) } : {}),
            }),
          });
          const allFindings = [...detFindings, ...aiResult.findings];
          const qaStatus: "passed" | "issues" =
            allFindings.length > 0 ? "issues" : "passed";
          if (qaStatus === "passed") passed++;
          else withIssues++;

          await ctx.runMutation(internal.qaVisual.copies.savePieceQaResult, {
            copyDocId: target.copyDocId,
            qaStatus,
            qaFindings: allFindings,
            qaSummary:
              aiResult.summary ||
              (qaStatus === "passed"
                ? "El copy cumple con los límites y reglas de la matriz."
                : `Se encontraron ${allFindings.length} observaciones en el copy.`),
          });
        }),
      );
    }

    return {
      analyzed: targets.length,
      passed,
      withIssues,
    };
  },
});
