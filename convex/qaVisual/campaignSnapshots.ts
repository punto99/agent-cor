import { pieceClientStatus } from "./clientReview";
import { requestImport } from "./imports";
import {
  publishedId,
  readImport,
  readPieces,
  sourceDetails,
} from "./importRead";
import { humanState } from "./pieces";
import {
  ANALYSIS_POLICY_VERSION,
  structuredRequirements,
} from "./model/contracts";
import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import {
  internalMutation,
  internalQuery,
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from "../_generated/server";
import { qaCampaign, requireQaUser } from "./access";
import { findImageCopy } from "./imageCopies";
import { importStage } from "./model/importProgress";
import { mappingLocked } from "./model/mappingStatus";

export async function syncIsRunning(
  ctx: QueryCtx,
  sync: Doc<"qaVisualCampaigns">["sync"],
) {
  if (!sync) return false;
  const job = await ctx.db.system.get("_scheduled_functions", sync.jobId);
  return job?.state.kind === "pending" || job?.state.kind === "inProgress";
}

export async function queueSync(
  ctx: MutationCtx,
  campaignId: Id<"qaVisualCampaigns">,
  reprocess = false,
  requestedBy?: Id<"users">,
) {
  const campaign = await ctx.db.get(campaignId);
  // A draft is imported when it is created: its links and exclusions wait until then.
  if (campaign?.status === "draft") return null;
  if (!campaign || (await syncIsRunning(ctx, campaign.sync)))
    throw new Error("Ya hay una importación en curso.");
  return requestImport(
    ctx,
    campaignId,
    reprocess && campaign.currentImportId
      ? "reprocess"
      : campaign.currentImportId
        ? "manual"
        : "register",
    requestedBy,
  );
}

/**
 * Queues a sync immediately or records `pendingSync` if an import is already in flight, so
 * consecutive CSV fixes / equivalences never get silently dropped.
 */
export async function queueOrDeferSync(
  ctx: MutationCtx,
  campaignId: Id<"qaVisualCampaigns">,
  reprocess = false,
  /** Who caused it: a sync with a person behind it analyzes what changed, as «Actualizar» does. */
  requestedBy?: Id<"users">,
) {
  const campaign = await ctx.db.get(campaignId);
  if (!campaign || campaign.status !== "active") return;
  const effectiveReprocess = reprocess && Boolean(campaign.currentImportId);
  if (campaign.activeImportId || (await syncIsRunning(ctx, campaign.sync))) {
    await ctx.db.patch(campaignId, {
      pendingSync: {
        reprocess:
          (campaign.pendingSync?.reprocess ?? true) && effectiveReprocess,
      },
    });
    return;
  }
  await queueSync(ctx, campaignId, effectiveReprocess, requestedBy);
}

export const refresh = mutation({
  args: { campaignId: v.id("qaVisualCampaigns") },
  handler: async (ctx, { campaignId }): Promise<void> => {
    const { user, campaign } = await qaCampaign(ctx, campaignId);
    if (!campaign)
      throw new ConvexError({
        code: "campaign_unavailable",
        message: "La campaña ya no está disponible.",
      });
    await queueSync(ctx, campaignId, false, user);
  },
});

const syncRequest = {
  campaignId: v.id("qaVisualCampaigns"),
  startedAt: v.number(),
};

export const progress = internalMutation({
  args: { ...syncRequest, stage: importStage, images: v.optional(v.number()) },
  handler: async (ctx, { campaignId, startedAt, stage, images }) => {
    const campaign = await ctx.db.get(campaignId);
    if (campaign?.status !== "active" || campaign.sync?.startedAt !== startedAt)
      return false;
    await ctx.db.patch(campaignId, {
      sync: {
        ...campaign.sync,
        stage,
        ...(images === undefined ? {} : { images }),
      },
    });
    return true;
  },
});

export const requestedCampaign = internalQuery({
  args: syncRequest,
  handler: async (ctx, { campaignId, startedAt }) => {
    const campaign = await ctx.db.get(campaignId);
    return campaign?.status === "active" &&
      campaign.sync?.startedAt === startedAt
      ? {
          driveFolderId: campaign.driveFolderId,
          reviewKey: campaign.reviewKey,
          sourceSelection: campaign.sourceSelection ?? {},
        }
      : null;
  },
});

export const fail = internalMutation({
  args: {
    ...syncRequest,
    error: v.string(),
    needsSources: v.optional(v.boolean()),
  },
  handler: async (ctx, { campaignId, startedAt, error, needsSources }) => {
    const campaign = await ctx.db.get(campaignId);
    if (campaign?.sync?.startedAt !== startedAt) return;
    await ctx.db.patch(campaignId, {
      sync: undefined,
      syncError: error,
      syncNeedsSources: needsSources,
    });
  },
});

export const viewer = query({
  args: { campaignId: v.string() },
  handler: async (ctx, { campaignId }) => {
    const id = ctx.db.normalizeId("qaVisualCampaigns", campaignId);
    const campaign = id
      ? (await qaCampaign(ctx, id)).campaign
      : (await requireQaUser(ctx), null);
    if (!campaign || campaign.status !== "active") return null;

    const importing = campaign.activeImportId
      ? await ctx.db.get(campaign.activeImportId)
      : null;
    const syncing =
      Boolean(
        importing &&
        ["queued", "running", "building"].includes(importing.status),
      ) || (await syncIsRunning(ctx, campaign.sync));
    const syncError = campaign.syncError;
    const current = publishedId(campaign);
    const data = current ? await readImport(ctx, current) : null;
    const [excel, csv, pieces] = data
      ? await Promise.all([
          ctx.db.get(data.excelDocumentId),
          ctx.db.get(data.csvDocumentId),
          readPieces(ctx, data._id),
        ])
      : ([null, null, []] as const);

    return {
      campaignId: campaign._id,
      campaignName: campaign.name,
      mapping: {
        unmapped: campaign.mappingCheck?.unmapped ?? 0,
        excluded: campaign.mappingCheck?.excluded ?? 0,
        locked: mappingLocked(campaign),
      },
      syncing,
      syncError,
      lastSyncedAt: campaign.lastSyncedAt,
      snapshotId: data?._id,
      matrix: sourceDetails(excel),
      csv: sourceDetails(csv),
      notices: data?.notices ?? [],
      ignoredFiles: data && "ignoredFiles" in data ? data.ignoredFiles : [],
      missingImages: data && "missingImages" in data ? data.missingImages : [],
      parserOutdated: pieces.some(
        (p) => p.input.policyVersion !== ANALYSIS_POLICY_VERSION || !p.pieceId,
      ),
      pieces: await Promise.all(
        pieces.map(async ({ file, input, pieceId, pieceVersionId }) => {
          const identity = pieceId ? await ctx.db.get(pieceId) : null;
          const version = pieceVersionId
            ? await ctx.db.get(pieceVersionId)
            : null;
          const decision = version?.currentDecisionId
            ? await ctx.db.get(version.currentDecisionId)
            : null;
          const copy = version?.copyId
            ? await ctx.db.get(version.copyId)
            : await findImageCopy(ctx, {
                campaign: campaign.reviewKey,
                id: file.driveId,
                version: file.driveVersion,
              });
          return {
            file,
            production: input.production,
            requirements: structuredRequirements(input),
            pieceId,
            pieceVersionId,
            version: version?.number ?? 1,
            versions: identity?.versionCount ?? 1,
            openThreads: version?.openThreads ?? 0,
            threadCount: version?.threadCount ?? 0,
            humanStatus: version
              ? humanState(version, decision)
              : ("Pendiente" as const),
            issues: input.issues ?? [],
            contextKey: input.contextKey,
            thumbnailReady: Boolean(copy?.files),
            ...(copy && !copy.files && copy.error && !copy.job
              ? { imageError: copy.error }
              : {}),
            client: pieceId
              ? await pieceClientStatus(ctx, {
                  _id: pieceId,
                  currentVersionId: pieceVersionId,
                })
              : null,
          };
        }),
      ),
    };
  },
});
