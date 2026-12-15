import { ConvexError, v } from "convex/values";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import {
  internalMutation,
  mutation,
  type MutationCtx,
} from "../_generated/server";
import { qaCampaign } from "./access";
import { clearCampaignReviews } from "./mappingReviews";

export const TRASH_RETENTION_DAYS = 30;
export const TRASH_RETENTION_MS = TRASH_RETENTION_DAYS * 24 * 60 * 60 * 1000;
const PURGE_BATCH_LIMIT = 80;

async function deleteStorageSafe(
  ctx: MutationCtx,
  storageId: Id<"_storage"> | undefined,
) {
  if (!storageId) return;
  await ctx.storage.delete(storageId).catch(() => {});
}

async function stopCampaignActivity(
  ctx: MutationCtx,
  campaignId: Id<"qaVisualCampaigns">,
  reviewKey: string,
) {
  const campaign = await ctx.db.get(campaignId);
  if (campaign?.sync?.jobId) {
    await ctx.scheduler.cancel(campaign.sync.jobId).catch(() => {});
  }
  await clearCampaignReviews(ctx, campaignId).catch(() => {});
  const now = Date.now();
  for (const state of ["preparing", "running"] as const) {
    const runs = await ctx.db
      .query("qaVisualRuns")
      .withIndex("by_campaign_state", (q) =>
        q.eq("campaign", reviewKey).eq("state", state),
      )
      .take(50);
    for (const run of runs) {
      await ctx.db.patch(run._id, {
        state: "finished",
        cancelledAt: now,
        finishedAt: now,
      });
    }
  }
}

/**
 * Transitions a campaign into `"deleting"`, detaches its `driveFolderId` so a new campaign
 * can immediately be registered for the same Drive folder if needed, and schedules the
 * batched hard-delete worker. Never touches Google Drive.
 */
export async function beginCampaignPurge(
  ctx: MutationCtx,
  campaignId: Id<"qaVisualCampaigns">,
) {
  const campaign = await ctx.db.get(campaignId);
  if (!campaign || campaign.status === "deleting") return;
  await stopCampaignActivity(ctx, campaignId, campaign.reviewKey);
  await ctx.db.patch(campaignId, {
    status: "deleting",
    driveFolderId: `deleted:${campaignId}:${campaign.driveFolderId}`,
    sync: undefined,
    pendingSync: undefined,
    activeImportId: undefined,
  });
  await ctx.scheduler.runAfter(0, internal.qaVisual.campaignLifecycle.purgeBatch, {
    campaignId,
  });
}

/** Archives an active campaign without deleting any data. */
export const archive = mutation({
  args: { campaignId: v.id("qaVisualCampaigns") },
  handler: async (ctx, { campaignId }) => {
    const { campaign } = await qaCampaign(ctx, campaignId);
    if (!campaign || campaign.status !== "active") {
      throw new ConvexError({
        code: "campaign_unavailable",
        message: "Solo se pueden archivar campañas activas.",
      });
    }
    await stopCampaignActivity(ctx, campaignId, campaign.reviewKey);
    await ctx.db.patch(campaignId, {
      status: "archived",
      sync: undefined,
      pendingSync: undefined,
    });
    return { name: campaign.name };
  },
});

/** Restores an archived campaign back to active. */
export const unarchive = mutation({
  args: { campaignId: v.id("qaVisualCampaigns") },
  handler: async (ctx, { campaignId }) => {
    const { campaign } = await qaCampaign(ctx, campaignId);
    if (!campaign || campaign.status !== "archived") {
      throw new ConvexError({
        code: "campaign_unavailable",
        message: "Solo se pueden restaurar campañas archivadas.",
      });
    }
    await ctx.db.patch(campaignId, { status: "active" });
    return { name: campaign.name };
  },
});

/** Moves an active or archived campaign to Trash (30-day soft delete). Never touches Drive. */
export const trash = mutation({
  args: { campaignId: v.id("qaVisualCampaigns") },
  handler: async (ctx, { campaignId }) => {
    const { user: userId, campaign } = await qaCampaign(ctx, campaignId);
    if (
      !campaign ||
      (campaign.status !== "active" && campaign.status !== "archived")
    ) {
      throw new ConvexError({
        code: "campaign_unavailable",
        message: "La campaña ya no está disponible.",
      });
    }
    await stopCampaignActivity(ctx, campaignId, campaign.reviewKey);
    await ctx.db.patch(campaignId, {
      status: "trashed",
      previousStatus: campaign.status,
      trashedAt: Date.now(),
      trashedBy: userId,
      sync: undefined,
      pendingSync: undefined,
    });
    return { name: campaign.name };
  },
});

/** Restores a trashed campaign back to its previous status (or active). */
export const restore = mutation({
  args: { campaignId: v.id("qaVisualCampaigns") },
  handler: async (ctx, { campaignId }) => {
    const { campaign } = await qaCampaign(ctx, campaignId);
    if (!campaign || campaign.status !== "trashed") {
      throw new ConvexError({
        code: "campaign_unavailable",
        message: "La campaña ya no está en la papelera.",
      });
    }
    const targetStatus = campaign.previousStatus ?? "active";
    await ctx.db.patch(campaignId, {
      status: targetStatus,
      trashedAt: undefined,
      trashedBy: undefined,
      previousStatus: undefined,
    });
    return { name: campaign.name, status: targetStatus };
  },
});

/** Permanently deletes a trashed campaign immediately (all Convex rows + Storage blobs). */
export const purgeNow = mutation({
  args: { campaignId: v.id("qaVisualCampaigns") },
  handler: async (ctx, { campaignId }) => {
    const { campaign } = await qaCampaign(ctx, campaignId);
    if (!campaign || campaign.status !== "trashed") {
      throw new ConvexError({
        code: "campaign_unavailable",
        message: "Solo se pueden eliminar definitivamente campañas en la papelera.",
      });
    }
    const name = campaign.name;
    await beginCampaignPurge(ctx, campaignId);
    return { name };
  },
});

/** Daily cron: starts permanent deletion for trashed campaigns older than 30 days. */
export const purgeExpired = internalMutation({
  args: {},
  handler: async (ctx) => {
    const cutoff = Date.now() - TRASH_RETENTION_MS;
    const trashed = await ctx.db
      .query("qaVisualCampaigns")
      .withIndex("by_status", (q) => q.eq("status", "trashed"))
      .take(100);
    let scheduled = 0;
    for (const campaign of trashed) {
      const trashedAt = campaign.trashedAt ?? campaign._creationTime;
      if (trashedAt <= cutoff) {
        await beginCampaignPurge(ctx, campaign._id);
        scheduled++;
      }
    }
    return { scheduled };
  },
});

/**
 * Deletes every database record and Convex Storage file associated with a `"deleting"` campaign
 * in bounded batches, re-scheduling itself until the campaign is completely removed.
 * Never touches Google Drive.
 */
export const purgeBatch = internalMutation({
  args: { campaignId: v.id("qaVisualCampaigns") },
  handler: async (ctx, { campaignId }) => {
    const campaign = await ctx.db.get(campaignId);
    if (!campaign || campaign.status !== "deleting") return { done: true };
    const reviewKey = campaign.reviewKey;
    let remaining = PURGE_BATCH_LIMIT;

    const reschedule = async () => {
      await ctx.scheduler.runAfter(
        0,
        internal.qaVisual.campaignLifecycle.purgeBatch,
        { campaignId },
      );
      return { done: false };
    };

    // 1. Client deliveries, delivery items, client decisions & item threads
    const deliveryItems = await ctx.db
      .query("qaVisualDeliveryItems")
      .withIndex("by_campaign_status_order", (q) =>
        q.eq("campaignId", campaignId),
      )
      .take(remaining);
    if (deliveryItems.length > 0) {
      for (const item of deliveryItems) {
        if (remaining <= 0) return reschedule();
        const clientDecisions = await ctx.db
          .query("qaVisualClientDecisions")
          .withIndex("by_item", (q) => q.eq("deliveryItemId", item._id))
          .take(remaining);
        for (const d of clientDecisions) {
          await ctx.db.delete(d._id);
          remaining--;
        }
        if (remaining <= 0) return reschedule();
        const itemThreads = await ctx.db
          .query("qaVisualThreads")
          .withIndex("by_item", (q) => q.eq("deliveryItemId", item._id))
          .take(remaining);
        for (const t of itemThreads) {
          const comments = await ctx.db
            .query("qaVisualComments")
            .withIndex("by_thread", (q) => q.eq("threadId", t._id))
            .take(remaining);
          for (const c of comments) {
            await ctx.db.delete(c._id);
            remaining--;
          }
          if (remaining <= 0) return reschedule();
          await ctx.db.delete(t._id);
          remaining--;
        }
        if (remaining <= 0) return reschedule();
        await ctx.db.delete(item._id);
        remaining--;
      }
      return reschedule();
    }

    const deliveries = await ctx.db
      .query("qaVisualDeliveries")
      .withIndex("by_campaign_number", (q) => q.eq("campaignId", campaignId))
      .take(remaining);
    if (deliveries.length > 0) {
      for (const d of deliveries) {
        await ctx.db.delete(d._id);
      }
      return reschedule();
    }

    // 2. Piece versions + their comments, threads, decisions & reviews
    const versions = await ctx.db
      .query("qaVisualPieceVersions")
      .withIndex("by_campaign", (q) => q.eq("campaignId", campaignId))
      .take(25);
    if (versions.length > 0) {
      for (const ver of versions) {
        if (remaining <= 0) return reschedule();
        const comments = await ctx.db
          .query("qaVisualComments")
          .withIndex("by_version", (q) => q.eq("pieceVersionId", ver._id))
          .take(remaining);
        for (const c of comments) {
          await ctx.db.delete(c._id);
          remaining--;
        }
        if (remaining <= 0) return reschedule();
        const threads = await ctx.db
          .query("qaVisualThreads")
          .withIndex("by_version", (q) => q.eq("pieceVersionId", ver._id))
          .take(remaining);
        for (const t of threads) {
          await ctx.db.delete(t._id);
          remaining--;
        }
        if (remaining <= 0) return reschedule();
        const decisions = await ctx.db
          .query("qaVisualDecisions")
          .withIndex("by_version", (q) => q.eq("pieceVersionId", ver._id))
          .take(remaining);
        for (const d of decisions) {
          await ctx.db.delete(d._id);
          remaining--;
        }
        if (remaining <= 0) return reschedule();
        const reviews = await ctx.db
          .query("qaVisualReviews")
          .withIndex("by_version", (q) => q.eq("pieceVersionId", ver._id))
          .take(remaining);
        for (const r of reviews) {
          await ctx.db.delete(r._id);
          remaining--;
        }
        if (remaining <= 0) return reschedule();
        await ctx.db.delete(ver._id);
        remaining--;
      }
      return reschedule();
    }

    // 3. Pieces
    const pieces = await ctx.db
      .query("qaVisualPieces")
      .withIndex("by_campaign", (q) => q.eq("campaignId", campaignId))
      .take(remaining);
    if (pieces.length > 0) {
      for (const p of pieces) await ctx.db.delete(p._id);
      return reschedule();
    }

    // 4. Imports + import pieces + planStorageId
    const imports = await ctx.db
      .query("qaVisualImports")
      .withIndex("by_campaign", (q) => q.eq("campaignId", campaignId))
      .take(10);
    if (imports.length > 0) {
      for (const imp of imports) {
        const impPieces = await ctx.db
          .query("qaVisualImportPieces")
          .withIndex("by_import_order", (q) => q.eq("importId", imp._id))
          .take(remaining);
        if (impPieces.length > 0) {
          for (const ip of impPieces) await ctx.db.delete(ip._id);
          return reschedule();
        }
        if (imp.imageWarmupJobId) {
          await ctx.scheduler.cancel(imp.imageWarmupJobId).catch(() => {});
        }
        await deleteStorageSafe(ctx, imp.planStorageId);
        await ctx.db.delete(imp._id);
      }
      return reschedule();
    }

    // 5. Analysis runs + remaining reviews
    const runs = await ctx.db
      .query("qaVisualRuns")
      .withIndex("by_campaign", (q) => q.eq("campaign", reviewKey))
      .take(15);
    if (runs.length > 0) {
      for (const run of runs) {
        const runReviews = await ctx.db
          .query("qaVisualReviews")
          .withIndex("by_run", (q) => q.eq("runId", run._id))
          .take(remaining);
        if (runReviews.length > 0) {
          for (const r of runReviews) await ctx.db.delete(r._id);
          return reschedule();
        }
        await ctx.db.delete(run._id);
      }
      return reschedule();
    }

    const orphanReviews = await ctx.db
      .query("qaVisualReviews")
      .withIndex("by_piece", (q) => q.eq("campaign", reviewKey))
      .take(remaining);
    if (orphanReviews.length > 0) {
      for (const r of orphanReviews) await ctx.db.delete(r._id);
      return reschedule();
    }

    // 7. Image copies + their Convex Storage blobs (thumbnail, preview, analysis)
    const imageCopies = await ctx.db
      .query("qaVisualImageCopies")
      .withIndex("by_version", (q) => q.eq("campaign", reviewKey))
      .take(25);
    if (imageCopies.length > 0) {
      for (const copy of imageCopies) {
        if (copy.files) {
          await deleteStorageSafe(ctx, copy.files.thumbnailId);
          await deleteStorageSafe(ctx, copy.files.analysisId);
          await deleteStorageSafe(ctx, copy.files.previewId);
        }
        await ctx.db.delete(copy._id);
      }
      return reschedule();
    }

    // 8. Source files + storage blobs (original Excel/CSV + parsed JSON)
    const sourceFiles = await ctx.db
      .query("qaVisualSourceFiles")
      .withIndex("by_campaign_drive", (q) => q.eq("campaignId", campaignId))
      .take(25);
    if (sourceFiles.length > 0) {
      for (const sf of sourceFiles) {
        await deleteStorageSafe(ctx, sf.storageId);
        await deleteStorageSafe(ctx, sf.parsedId);
        await ctx.db.delete(sf._id);
      }
      return reschedule();
    }

    // 8b. Copies (blocks + piece copy links/reviews)
    const copyBlocks = await ctx.db
      .query("qaVisualCopyBlocks")
      .withIndex("by_campaign", (q) => q.eq("campaignId", campaignId))
      .take(remaining);
    if (copyBlocks.length > 0) {
      for (const block of copyBlocks) await ctx.db.delete(block._id);
      return reschedule();
    }
    const pieceCopies = await ctx.db
      .query("qaVisualPieceCopies")
      .withIndex("by_campaign", (q) => q.eq("campaignId", campaignId))
      .take(remaining);
    if (pieceCopies.length > 0) {
      for (const pc of pieceCopies) await ctx.db.delete(pc._id);
      return reschedule();
    }
    const deliveryNotifications = await ctx.db
      .query("qaVisualDeliveryNotifications")
      .withIndex("by_campaign", (q) => q.eq("campaignId", campaignId))
      .take(remaining);
    if (deliveryNotifications.length > 0) {
      for (const dn of deliveryNotifications) await ctx.db.delete(dn._id);
      return reschedule();
    }

    // 8. Rule sets & legacy asset versions
    const ruleSets = await ctx.db
      .query("qaVisualRuleSets")
      .withIndex("by_campaign_version", (q) => q.eq("campaign", reviewKey))
      .take(remaining);
    if (ruleSets.length > 0) {
      for (const rs of ruleSets) await ctx.db.delete(rs._id);
      return reschedule();
    }

    const assetVersions = await ctx.db
      .query("qaVisualAssetVersions")
      .withIndex("by_input", (q) => q.eq("campaign", reviewKey))
      .take(25);
    if (assetVersions.length > 0) {
      for (const av of assetVersions) {
        await deleteStorageSafe(ctx, av.storageId);
        await ctx.db.delete(av._id);
      }
      return reschedule();
    }

    // 11. Mapping reviews, batches, proposals, choices, folder checks, equivalences, overrides, CSV edits
    const mappingReviews = await ctx.db
      .query("qaVisualMappingReviews")
      .withIndex("by_source", (q) => q.eq("campaignId", campaignId))
      .take(15);
    if (mappingReviews.length > 0) {
      for (const mr of mappingReviews) {
        const batches = await ctx.db
          .query("qaVisualMappingBatches")
          .withIndex("by_run_status", (q) => q.eq("runId", mr._id))
          .take(remaining);
        if (batches.length > 0) {
          for (const b of batches) await ctx.db.delete(b._id);
          return reschedule();
        }
        await ctx.db.delete(mr._id);
      }
      return reschedule();
    }

    const proposals = await ctx.db
      .query("qaVisualMappingProposals")
      .withIndex("by_campaign_piece", (q) => q.eq("campaignId", campaignId))
      .take(remaining);
    if (proposals.length > 0) {
      for (const p of proposals) await ctx.db.delete(p._id);
      return reschedule();
    }

    const choices = await ctx.db
      .query("qaVisualMappingChoices")
      .withIndex("by_campaign", (q) => q.eq("campaignId", campaignId))
      .take(remaining);
    if (choices.length > 0) {
      for (const c of choices) await ctx.db.delete(c._id);
      return reschedule();
    }

    const folderChecks = await ctx.db
      .query("qaVisualFolderChecks")
      .withIndex("by_campaign", (q) => q.eq("campaignId", campaignId))
      .take(remaining);
    if (folderChecks.length > 0) {
      for (const fc of folderChecks) await ctx.db.delete(fc._id);
      return reschedule();
    }

    const equivalences = await ctx.db
      .query("qaVisualEquivalences")
      .withIndex("by_campaign", (q) => q.eq("campaignId", campaignId))
      .take(remaining);
    if (equivalences.length > 0) {
      for (const eq of equivalences) await ctx.db.delete(eq._id);
      return reschedule();
    }

    const overrides = await ctx.db
      .query("qaVisualLinkOverrides")
      .withIndex("by_campaign", (q) => q.eq("campaignId", campaignId))
      .take(remaining);
    if (overrides.length > 0) {
      for (const ov of overrides) await ctx.db.delete(ov._id);
      return reschedule();
    }

    const csvEdits = await ctx.db
      .query("qaVisualCsvEdits")
      .withIndex("by_campaign", (q) => q.eq("campaignId", campaignId))
      .take(remaining);
    if (csvEdits.length > 0) {
      for (const ce of csvEdits) await ctx.db.delete(ce._id);
      return reschedule();
    }

    // 12. Everything related is gone — delete the campaign document itself.
    await ctx.db.delete(campaignId);
    return { done: true };
  },
});
