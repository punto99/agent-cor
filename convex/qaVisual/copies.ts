import { ConvexError, v } from "convex/values";
import { internalMutation, internalQuery, mutation, query } from "../_generated/server";
import { qaCampaign } from "./access";
import { readPieces } from "./importRead";
import {
  evaluateCopyDeterministic,
  formatCopyForCsv,
  parseCopyRulesFromMatrix,
} from "./model/copies";
import { pieceKey } from "./model/normalize";
import { copyFinding, copyItem } from "./validators";

export const listForCampaign = query({
  args: { campaignId: v.id("qaVisualCampaigns") },
  handler: async (ctx, { campaignId }) => {
    const { campaign } = await qaCampaign(ctx, campaignId);
    if (!campaign) return null;
    const [blocks, pieceCopies] = await Promise.all([
      ctx.db
        .query("qaVisualCopyBlocks")
        .withIndex("by_campaign", (q) => q.eq("campaignId", campaignId))
        .collect(),
      ctx.db
        .query("qaVisualPieceCopies")
        .withIndex("by_campaign", (q) => q.eq("campaignId", campaignId))
        .collect(),
    ]);
    blocks.sort((a, b) => a.order - b.order);
    return {
      hasCopiesSelection: Boolean(
        campaign.sourceSelection?.copiesFolderId ||
          campaign.sourceSelection?.copiesFileId,
      ),
      copiesSync: campaign.copiesSync ?? null,
      blocks,
      pieceCopies,
    };
  },
});

export const forPiece = query({
  args: {
    campaignId: v.id("qaVisualCampaigns"),
    pieceName: v.string(),
  },
  handler: async (ctx, { campaignId, pieceName }) => {
    const { campaign } = await qaCampaign(ctx, campaignId);
    if (!campaign) return null;
    const key = pieceKey(pieceName);
    const [pieceCopy, blocks] = await Promise.all([
      ctx.db
        .query("qaVisualPieceCopies")
        .withIndex("by_campaign_piece", (q) =>
          q.eq("campaignId", campaignId).eq("pieceKey", key),
        )
        .unique(),
      ctx.db
        .query("qaVisualCopyBlocks")
        .withIndex("by_campaign", (q) => q.eq("campaignId", campaignId))
        .collect(),
    ]);
    blocks.sort((a, b) => a.order - b.order);
    return {
      pieceCopy,
      blocks: blocks.map((b) => ({
        blockKey: b.blockKey,
        heading: b.heading,
        product: b.product,
        moment: b.moment,
        platform: b.platform,
        channel: b.channel,
        itemCount: b.items.length,
        sourceFileName: b.sourceFileName,
      })),
      hasCopiesSelection: Boolean(
        campaign.sourceSelection?.copiesFolderId ||
          campaign.sourceSelection?.copiesFileId,
      ),
      copiesSync: campaign.copiesSync ?? null,
    };
  },
});

/** Manually link (or unlink) a piece to a specific CopyBlock and recalculate deterministic checks. */
export const linkPieceBlock = mutation({
  args: {
    campaignId: v.id("qaVisualCampaigns"),
    pieceName: v.string(),
    blockKey: v.optional(v.string()),
  },
  handler: async (ctx, { campaignId, pieceName, blockKey }) => {
    const { campaign } = await qaCampaign(ctx, campaignId);
    // Archived or trashed campaigns are read-only, as in the rest of the editor.
    if (!campaign || campaign.status !== "active")
      throw new ConvexError("Campaña no disponible.");

    const key = pieceKey(pieceName);
    const existing = await ctx.db
      .query("qaVisualPieceCopies")
      .withIndex("by_campaign_piece", (q) =>
        q.eq("campaignId", campaignId).eq("pieceKey", key),
      )
      .unique();

    const now = Date.now();
    const matrixCopyRule = existing?.matrixCopyRule;
    const matrixCommentRule = existing?.matrixCommentRule;

    if (!blockKey) {
      if (existing) {
        await ctx.db.patch(existing._id, {
          blockKey: undefined,
          linkSource: "none",
          linkReason: "Desvinculado manualmente",
          items: [],
          formattedCsvText: "",
          qaStatus: "no_copy",
          qaFindings: [],
          qaSummary: undefined,
          qaReviewedAt: undefined,
          updatedAt: now,
        });
      }
      return { ok: true };
    }

    const block = await ctx.db
      .query("qaVisualCopyBlocks")
      .withIndex("by_campaign_key", (q) =>
        q.eq("campaignId", campaignId).eq("blockKey", blockKey),
      )
      .unique();
    if (!block) throw new ConvexError("El bloque de copy elegido no existe.");

    const rules = parseCopyRulesFromMatrix(matrixCopyRule, matrixCommentRule);
    const detFindings = evaluateCopyDeterministic(block.items, rules);
    const formattedCsvText = formatCopyForCsv(block.items);
    const qaStatus = detFindings.length > 0 ? "issues" : "pending";

    if (existing) {
      await ctx.db.patch(existing._id, {
        blockKey: block.blockKey,
        linkSource: "manual",
        linkReason: `Vinculado manualmente a «${block.heading}»`,
        items: block.items,
        formattedCsvText,
        qaStatus,
        qaFindings: detFindings,
        qaSummary: undefined,
        qaReviewedAt: undefined,
        updatedAt: now,
      });
    } else {
      await ctx.db.insert("qaVisualPieceCopies", {
        campaignId,
        pieceKey: key,
        pieceName,
        blockKey: block.blockKey,
        linkSource: "manual",
        linkReason: `Vinculado manualmente a «${block.heading}»`,
        items: block.items,
        formattedCsvText,
        ...(matrixCopyRule ? { matrixCopyRule } : {}),
        ...(matrixCommentRule ? { matrixCommentRule } : {}),
        qaStatus,
        qaFindings: detFindings,
        updatedAt: now,
      });
    }

    // The CSV in Drive is not rewritten here: «Escribir copies en el CSV» (Recursos) does it on request.
    return { ok: true };
  },
});

export const campaignSyncContext = internalQuery({
  args: {
    campaignId: v.id("qaVisualCampaigns"),
    skipAuth: v.optional(v.boolean()),
  },
  handler: async (ctx, { campaignId, skipAuth }) => {
    const campaign = skipAuth
      ? await ctx.db.get(campaignId)
      : (await qaCampaign(ctx, campaignId)).campaign;
    if (!campaign || campaign.status !== "active") return null;
    const pieces = campaign.currentImportId
      ? await readPieces(ctx, campaign.currentImportId, false)
      : [];
    const [existingCopies, existingBlocks, overrides] = await Promise.all([
      ctx.db
        .query("qaVisualPieceCopies")
        .withIndex("by_campaign", (q) => q.eq("campaignId", campaignId))
        .collect(),
      ctx.db
        .query("qaVisualCopyBlocks")
        .withIndex("by_campaign", (q) => q.eq("campaignId", campaignId))
        .collect(),
      ctx.db
        .query("qaVisualLinkOverrides")
        .withIndex("by_campaign", (q) => q.eq("campaignId", campaignId))
        .collect(),
    ]);
    existingBlocks.sort((a, b) => a.order - b.order);
    return {
      campaign: {
        _id: campaign._id,
        name: campaign.name,
        driveFolderId: campaign.driveFolderId,
        sourceSelection: campaign.sourceSelection,
        copiesSyncStatus: campaign.copiesSync?.status,
        createdBy: campaign.createdBy,
      },
      pieces: pieces.map((p) => ({
        name: p.input.name,
        key: pieceKey(p.input.name),
        production: p.input.production,
        product: p.input.production?.product ?? "",
        price: p.input.production?.price ?? "",
        cta: p.input.production?.ctaAsset ?? "",
        validity: p.input.production?.dateAsset ?? "",
      })),
      cachedBlocks: existingBlocks.map((b) => ({
        sourceFileId: b.sourceFileId,
        sourceFileName: b.sourceFileName,
        sourceVersion: b.sourceVersion,
        blockKey: b.blockKey,
        order: b.order,
        heading: b.heading,
        phase: b.phase,
        channel: b.channel,
        platform: b.platform,
        format: b.format,
        product: b.product,
        moment: b.moment,
        notes: b.notes,
        items: b.items,
      })),
      manualLinks: existingCopies
        .filter((pc) => pc.linkSource === "manual" && pc.blockKey)
        .map((pc) => ({ pieceKey: pc.pieceKey, blockKey: pc.blockKey! })),
      overrides: overrides
        .filter((o) => !o.revokedAt && o.pieceKey && o.row)
        .map((o) => ({
          pieceKey: o.pieceKey!,
          row: o.row!,
        })),
    };
  },
});

export const pieceQaContext = internalQuery({
  args: {
    campaignId: v.id("qaVisualCampaigns"),
    pieceName: v.optional(v.string()),
    skipAuth: v.optional(v.boolean()),
  },
  handler: async (ctx, { campaignId, pieceName, skipAuth }) => {
    const campaign = skipAuth
      ? await ctx.db.get(campaignId)
      : (await qaCampaign(ctx, campaignId)).campaign;
    if (!campaign || campaign.status !== "active") return null;
    const pieces = campaign.currentImportId
      ? await readPieces(ctx, campaign.currentImportId, false)
      : [];
    const pieceMap = new Map(pieces.map((p) => [pieceKey(p.input.name), p]));

    const blocks = await ctx.db
      .query("qaVisualCopyBlocks")
      .withIndex("by_campaign", (q) => q.eq("campaignId", campaignId))
      .collect();
    const blockMap = new Map(blocks.map((b) => [b.blockKey, b]));

    let copies;
    if (pieceName) {
      const one = await ctx.db
        .query("qaVisualPieceCopies")
        .withIndex("by_campaign_piece", (q) =>
          q.eq("campaignId", campaignId).eq("pieceKey", pieceKey(pieceName)),
        )
        .unique();
      copies = one ? [one] : [];
    } else {
      copies = await ctx.db
        .query("qaVisualPieceCopies")
        .withIndex("by_campaign", (q) => q.eq("campaignId", campaignId))
        .collect();
    }

    return copies
      .filter((pc) => pc.items.length > 0)
      .map((pc) => {
        const imported = pieceMap.get(pc.pieceKey);
        const block = pc.blockKey ? blockMap.get(pc.blockKey) : undefined;
        return {
          copyDocId: pc._id,
          pieceKey: pc.pieceKey,
          pieceName: pc.pieceName,
          items: pc.items,
          matrixCopyRule: pc.matrixCopyRule,
          matrixCommentRule: pc.matrixCommentRule,
          blockNotes: block?.notes,
          expected: {
            product: imported?.input.production?.product,
            price: imported?.input.production?.price,
            cta: imported?.input.production?.ctaAsset,
            date: imported?.input.production?.dateAsset,
            channel: imported?.input.production?.channel,
            platform: imported?.input.production?.platform,
            format: imported?.input.production?.format,
          },
        };
      });
  },
});

export const saveSyncedCopies = internalMutation({
  args: {
    campaignId: v.id("qaVisualCampaigns"),
    blocks: v.array(
      v.object({
        sourceFileId: v.optional(v.string()),
        sourceFileName: v.optional(v.string()),
        sourceVersion: v.optional(v.string()),
        blockKey: v.string(),
        order: v.number(),
        heading: v.string(),
        phase: v.optional(v.string()),
        channel: v.optional(v.string()),
        platform: v.optional(v.string()),
        format: v.optional(v.string()),
        product: v.optional(v.string()),
        moment: v.optional(v.string()),
        notes: v.optional(v.string()),
        items: v.array(copyItem),
      }),
    ),
    pieceCopies: v.array(
      v.object({
        pieceKey: v.string(),
        pieceName: v.string(),
        blockKey: v.optional(v.string()),
        linkSource: v.union(
          v.literal("auto"),
          v.literal("manual"),
          v.literal("csv"),
          v.literal("none"),
        ),
        linkReason: v.optional(v.string()),
        items: v.array(copyItem),
        formattedCsvText: v.string(),
        matrixCopyRule: v.optional(v.string()),
        matrixCommentRule: v.optional(v.string()),
        qaStatus: v.union(
          v.literal("pending"),
          v.literal("passed"),
          v.literal("issues"),
          v.literal("no_copy"),
        ),
        qaFindings: v.array(copyFinding),
      }),
    ),
    csvSyncedAt: v.optional(v.number()),
    csvSyncWarning: v.optional(v.string()),
  },
  handler: async (
    ctx,
    { campaignId, blocks, pieceCopies, csvSyncedAt, csvSyncWarning },
  ) => {
    const now = Date.now();
    // Replace campaign blocks
    const oldBlocks = await ctx.db
      .query("qaVisualCopyBlocks")
      .withIndex("by_campaign", (q) => q.eq("campaignId", campaignId))
      .collect();
    for (const old of oldBlocks) await ctx.db.delete(old._id);
    for (const block of blocks) {
      await ctx.db.insert("qaVisualCopyBlocks", {
        campaignId,
        ...block,
        updatedAt: now,
      });
    }

    // Replace piece copies
    const oldPieces = await ctx.db
      .query("qaVisualPieceCopies")
      .withIndex("by_campaign", (q) => q.eq("campaignId", campaignId))
      .collect();
    for (const old of oldPieces) await ctx.db.delete(old._id);
    for (const pc of pieceCopies) {
      await ctx.db.insert("qaVisualPieceCopies", {
        campaignId,
        ...pc,
        ...(csvSyncedAt ? { csvSyncedAt } : {}),
        ...(csvSyncWarning ? { csvSyncWarning } : {}),
        updatedAt: now,
      });
    }
  },
});

export const savePieceQaResult = internalMutation({
  args: {
    copyDocId: v.id("qaVisualPieceCopies"),
    qaStatus: v.union(
      v.literal("pending"),
      v.literal("passed"),
      v.literal("issues"),
      v.literal("no_copy"),
    ),
    qaFindings: v.array(copyFinding),
    qaSummary: v.string(),
  },
  handler: async (ctx, { copyDocId, qaStatus, qaFindings, qaSummary }) => {
    const now = Date.now();
    await ctx.db.patch(copyDocId, {
      qaStatus,
      qaFindings,
      qaSummary,
      qaReviewedAt: now,
      updatedAt: now,
    });
  },
});

export const markCsvSyncStatus = internalMutation({
  args: {
    campaignId: v.id("qaVisualCampaigns"),
    csvSyncedAt: v.optional(v.number()),
    csvSyncWarning: v.optional(v.string()),
  },
  handler: async (ctx, { campaignId, csvSyncedAt, csvSyncWarning }) => {
    const rows = await ctx.db
      .query("qaVisualPieceCopies")
      .withIndex("by_campaign", (q) => q.eq("campaignId", campaignId))
      .collect();
    const now = Date.now();
    for (const row of rows) {
      await ctx.db.patch(row._id, {
        ...(csvSyncedAt ? { csvSyncedAt } : {}),
        csvSyncWarning,
        updatedAt: now,
      });
    }
  },
});

export const setCopiesSyncStatus = internalMutation({
  args: {
    campaignId: v.id("qaVisualCampaigns"),
    copiesSync: v.optional(
      v.object({
        status: v.union(
          v.literal("syncing"),
          v.literal("ready"),
          v.literal("warning"),
          v.literal("error"),
        ),
        docName: v.optional(v.string()),
        docFileId: v.optional(v.string()),
        docVersion: v.optional(v.string()),
        blockCount: v.optional(v.number()),
        linkedCount: v.optional(v.number()),
        totalCount: v.optional(v.number()),
        csvSynced: v.optional(v.boolean()),
        message: v.optional(v.string()),
        updatedAt: v.number(),
      }),
    ),
  },
  handler: async (ctx, { campaignId, copiesSync }) => {
    const campaign = await ctx.db.get(campaignId);
    if (!campaign) return;
    await ctx.db.patch(campaignId, { copiesSync });
  },
});
