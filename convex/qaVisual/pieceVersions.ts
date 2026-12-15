import { v } from "convex/values";
import { getAuthUserId } from "@convex-dev/auth/server";
import { internalMutation, internalQuery, mutation } from "../_generated/server";
import { requireQaUser, requireQaViewer, visibleCampaign } from "./access";
import { queueOrDeferSync } from "./campaignSnapshots";

/** Generates a short-lived Convex Storage upload URL for uploading a corrected piece image. */
export const generateUploadUrl = mutation({
  args: {},
  handler: async (ctx) => {
    await requireQaUser(ctx);
    return ctx.storage.generateUploadUrl();
  },
});

/**
 * Whether a storage id is a fresh image a QA user just uploaded (less than an hour old and not
 * already used by a stored piece image), so the upload action may delete it after use.
 */
export const freshImageUpload = internalQuery({
  args: { storageId: v.id("_storage") },
  handler: async (ctx, { storageId }) => {
    await requireQaViewer(ctx);
    const meta = await ctx.db.system.get(storageId);
    if (!meta || !(meta.contentType ?? "").startsWith("image/")) return false;
    if (Date.now() - meta._creationTime > 60 * 60 * 1000) return false;
    const used = await ctx.db
      .query("qaVisualAssetVersions")
      .withIndex("by_storage", (q) => q.eq("storageId", storageId))
      .first();
    return !used;
  },
});

/** Reads the active Drive target for a piece so the Node action can upload a new revision. */
export const uploadTarget = internalQuery({
  args: { pieceId: v.id("qaVisualPieces") },
  handler: async (ctx, { pieceId }) => {
    const viewer = await requireQaViewer(ctx);
    const piece = await ctx.db.get(pieceId);
    if (!piece || piece.status === "staged" || !piece.currentVersionId) {
      return null;
    }
    const version = await ctx.db.get(piece.currentVersionId);
    if (!version || version.status === "staged") return null;
    const campaign = visibleCampaign(viewer, await ctx.db.get(piece.campaignId));
    if (!campaign || campaign.status !== "active") return null;
    return {
      campaignId: campaign._id,
      driveFileId: version.driveFileId,
      driveVersion: version.driveVersion,
      fileName: version.fileName,
    };
  },
});

/**
 * Reads a non-current historical version and verifies it belongs to the exact same Drive file
 * as the piece's current version, so restoring can never touch any other file.
 */
export const restoreTarget = internalQuery({
  args: { pieceVersionId: v.id("qaVisualPieceVersions") },
  handler: async (ctx, { pieceVersionId }) => {
    const viewer = await requireQaViewer(ctx);
    const targetVersion = await ctx.db.get(pieceVersionId);
    if (!targetVersion || targetVersion.status === "staged") return null;
    const piece = await ctx.db.get(targetVersion.pieceId);
    if (!piece || piece.status === "staged" || !piece.currentVersionId) {
      return null;
    }
    // A piece of another client's campaign behaves as a missing one.
    if (!visibleCampaign(viewer, await ctx.db.get(piece.campaignId))) return null;
    if (piece.currentVersionId === targetVersion._id) {
      return { alreadyCurrent: true as const };
    }
    const currentVersion = await ctx.db.get(piece.currentVersionId);
    if (!currentVersion || currentVersion.status === "staged") return null;
    if (currentVersion.driveFileId !== targetVersion.driveFileId) {
      return { differentDriveFile: true as const };
    }
    const campaign = visibleCampaign(viewer, await ctx.db.get(piece.campaignId));
    if (!campaign || campaign.status !== "active") return null;
    return {
      alreadyCurrent: false as const,
      differentDriveFile: false as const,
      campaignId: campaign._id,
      driveFileId: currentVersion.driveFileId,
      fileName: currentVersion.fileName,
      targetNumber: targetVersion.number,
      targetContentHash: targetVersion.contentHash,
      currentNumber: currentVersion.number,
      currentContentHash: currentVersion.contentHash,
    };
  },
});

/** Triggers (or defers) a Drive sync right after a new piece revision is uploaded. */
export const triggerSyncAfterUpload = internalMutation({
  args: { campaignId: v.id("qaVisualCampaigns") },
  handler: async (ctx, { campaignId }) => {
    // The uploader is the requester: in an analyzed campaign the new version is analyzed on its
    // own once it is imported, like after «Actualizar desde Drive».
    const user = await getAuthUserId(ctx);
    await queueOrDeferSync(ctx, campaignId, false, user ?? undefined);
  },
});
