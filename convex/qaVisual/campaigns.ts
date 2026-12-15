import { publishedId, readImport } from "./importRead";
import { importId } from "./model/importContracts";
import { ConvexError, v } from "convex/values";
import { paginationOptsValidator } from "convex/server";
import {
  internalMutation,
  internalQuery,
  mutation,
  query,
  type QueryCtx,
} from "../_generated/server";
import { queueSync, syncIsRunning } from "./campaignSnapshots";
import {
  campaignInScope,
  clientInScope,
  qaCampaign,
  requireCampaign,
  requireQaUser,
  requireQaViewer,
  type QaScope,
  type QaViewer,
} from "./access";
import type { Id } from "../_generated/dataModel";
import { isCurrentReview } from "./model/verdict";
import { pieceClientStatus } from "./clientReview";
import { clearCampaignReviews } from "./mappingReviews";
import { beginCampaignPurge } from "./campaignLifecycle";
import { deleteFolderChecks } from "./folderChecks";
import { deleteCampaignSources } from "./sourceFiles";
import { mappingLocked } from "./model/mappingStatus";

const sourceSelection = v.object({
  excelFileId: v.optional(v.string()),
  csvFileId: v.optional(v.string()),
  copiesFileId: v.optional(v.string()),
  resourcesFolderId: v.optional(v.string()),
  editablesFolderId: v.optional(v.string()),
  deploymentFolderId: v.optional(v.string()),
  copiesFolderId: v.optional(v.string()),
});
/** Client (and optionally brand) of a campaign: chosen when it is created, it never changes. */
export const campaignClient = v.object({
  clientId: v.id("corClients"),
  brandId: v.optional(v.id("clientBrands")),
});

/** Validates a client chosen for a new campaign: it exists, the brand is its own, in scope. */
async function chosenClient(
  ctx: QueryCtx,
  viewer: QaViewer,
  client: { clientId: Id<"corClients">; brandId?: Id<"clientBrands"> },
) {
  if (!(await ctx.db.get(client.clientId)))
    throw new ConvexError("Elegí un cliente válido.");
  if (client.brandId) {
    const brand = await ctx.db.get(client.brandId);
    if (brand?.clientId !== client.clientId)
      throw new ConvexError("La marca no pertenece a ese cliente.");
  }
  if (!clientInScope(viewer.scope, client))
    throw new ConvexError(
      "No tenés acceso a ese cliente o marca. Elegí uno de tus clientes asignados.",
    );
  return {
    clientId: client.clientId,
    ...(client.brandId ? { brandId: client.brandId } : {}),
  };
}

const campaignStatus = v.union(
  v.literal("active"),
  v.literal("archived"),
  v.literal("trashed"),
);

/**
 * Restricts a campaigns query to the viewer's clients (Delivery). `null` scope = no filter.
 * A brand assignment only covers campaigns of that brand, never the whole client.
 */
function inScopeFilter(scope: Exclude<QaScope, null>) {
  const clients = [...scope.clients];
  const brands = [...scope.brands].map((key) => key.split(":"));
  return (q: any) =>
    q.or(
      ...clients.map((clientId) => q.eq(q.field("client.clientId"), clientId)),
      ...brands.map(([clientId, brandId]) =>
        q.and(
          q.eq(q.field("client.clientId"), clientId),
          q.eq(q.field("client.brandId"), brandId),
        ),
      ),
    );
}
const emptyScope = (scope: QaScope) =>
  scope !== null && scope.clients.size === 0 && scope.brands.size === 0;

/** Lightweight, paginated cards. Piece totals have independent subscriptions. */
export const list = query({
  args: { status: campaignStatus, paginationOpts: paginationOptsValidator },
  handler: async (ctx, args) => {
    const { scope } = await requireQaViewer(ctx);
    if (emptyScope(scope))
      return { page: [], isDone: true, continueCursor: "" };
    const ordered = ctx.db
      .query("qaVisualCampaigns")
      .withIndex("by_status", (q) => q.eq("status", args.status))
      .order("desc");
    const result = await (scope
      ? ordered.filter(inScopeFilter(scope))
      : ordered
    ).paginate(args.paginationOpts);
    return {
      ...result,
      page: await Promise.all(
        result.page.map(async (campaign) => {
          const syncing =
            campaign.status === "active" &&
            (Boolean(campaign.activeImportId) ||
              (await syncIsRunning(ctx, campaign.sync)));
          const syncError =
            campaign.syncError ??
            (campaign.sync && !syncing && campaign.status === "active"
              ? "Se interrumpió la importación de Drive. Intentá actualizar de nuevo."
              : undefined);
          const currentId = publishedId(campaign);
          const snapshot = currentId ? await readImport(ctx, currentId) : null;
          const importing = campaign.activeImportId
            ? await ctx.db.get(campaign.activeImportId)
            : null;
          const activeRuns =
            campaign.status === "active"
              ? await Promise.all(
                  (["preparing", "running"] as const).map((state) =>
                    ctx.db
                      .query("qaVisualRuns")
                      .withIndex("by_campaign_state", (q) =>
                        q.eq("campaign", campaign.reviewKey).eq("state", state),
                      )
                      .first(),
                  ),
                )
              : [];
          return {
            _id: campaign._id,
            name: campaign.name,
            status: campaign.status,
            createdAt: campaign._creationTime,
            lastSyncedAt: campaign.lastSyncedAt,
            trashedAt: campaign.trashedAt,
            previousStatus: campaign.previousStatus,
            imported: Boolean(currentId),
            syncing,
            syncError,
            snapshotId: currentId,
            needsSources:
              campaign.syncNeedsSources ??
              Boolean(syncError?.includes("Elegir fuentes")),
            importStage: syncing
              ? importing?.stage === "parsing"
                ? "reading"
                : importing?.stage === "writing"
                  ? "publishing"
                  : (importing?.stage ?? campaign.sync?.stage ?? "listing")
              : null,
            importImages: syncing
              ? (importing?.counts.images ?? campaign.sync?.images)
              : undefined,
            sourceSelection: campaign.sourceSelection ?? {},
            folderUrl: `https://drive.google.com/drive/folders/${campaign.driveFolderId}`,
            noticeKeys: (snapshot?.notices ?? []).map(
              (message) => `campaign:${message}`,
            ),
            analyzing: activeRuns.some(Boolean),
            mapping: {
              unmapped: campaign.mappingCheck?.unmapped ?? 0,
              excluded: campaign.mappingCheck?.excluded ?? 0,
              locked: mappingLocked(campaign),
            },
          };
        }),
      ),
    };
  },
});

export const counts = query({
  args: {},
  handler: async (ctx) => {
    const { scope } = await requireQaViewer(ctx);
    const count = async (status: "active" | "archived" | "trashed") => {
      if (emptyScope(scope)) return { value: 0, more: false };
      const byStatus = ctx.db
        .query("qaVisualCampaigns")
        .withIndex("by_status", (q) => q.eq("status", status));
      const rows = await (scope
        ? byStatus.filter(inScopeFilter(scope))
        : byStatus
      ).take(1001);
      return { value: Math.min(rows.length, 1000), more: rows.length > 1000 };
    };
    return {
      active: await count("active"),
      archived: await count("archived"),
      trashed: await count("trashed"),
    };
  },
});

/** Small pages keep full review/input documents out of the campaign-list response. */
export const pieceSummaries = query({
  args: {
    campaignId: v.id("qaVisualCampaigns"),
    snapshotId: v.optional(importId),
    paginationOpts: paginationOptsValidator,
  },
  handler: async (ctx, { campaignId, paginationOpts }) => {
    const { campaign } = await qaCampaign(ctx, campaignId);
    if (!campaign) throw new ConvexError("La campaña ya no está disponible.");
    const result = await ctx.db
      .query("qaVisualPieces")
      .withIndex("by_campaign", (q) =>
        q.eq("campaignId", campaignId).eq("status", "active"),
      )
      .paginate({
        ...paginationOpts,
        numItems: Math.min(paginationOpts.numItems, 50),
      });
    return {
      ...result,
      page: await Promise.all(
        result.page.map(async (piece) => {
          const version = piece.currentVersionId
            ? await ctx.db.get(piece.currentVersionId)
            : null;
          const input = piece.currentImportPieceId
            ? await ctx.db.get(piece.currentImportPieceId)
            : null;
          const decision = version?.currentDecisionId
            ? await ctx.db.get(version.currentDecisionId)
            : null;
          const recentReviews = version
            ? await ctx.db
                .query("qaVisualReviews")
                .withIndex("by_version", (q) =>
                  q.eq("pieceVersionId", version._id),
                )
                .order("desc")
                .take(10)
            : [];
          // Match the reviewer's view: consider current-input reviews in creation order,
          // ignoring cancelled re-runs so a valid completed verdict is not lost.
          const review = version
            ? (recentReviews.find(
                (r) =>
                  r.status !== "cancelled" &&
                  isCurrentReview(r.input, version.currentInputHash),
              ) ?? null)
            : null;
          const unresolvedDuplicate = Boolean(
            input?.input.issues?.some((i) => i.code === "file_duplicate_name"),
          );
          // Only the fields needed for the stage: the client approval is the final one.
          const client = await pieceClientStatus(ctx, piece);
          return {
            id: piece._id,
            client: client
              ? { state: client.state, internalAhead: client.internalAhead }
              : null,
            approved:
              decision?.decision === "approved" &&
              decision.aiSeen.inputHash === version?.currentInputHash,
            unresolvedDuplicate,
            verdict:
              review && review.status === "completed"
                ? (review.verdict ?? null)
                : null,
            failed: Boolean(review && review.status === "failed"),
            issueKeys: (input?.input.issues ?? []).map((issue) =>
              issue.scope === "campaign"
                ? `campaign:${issue.message}`
                : `${piece._id}:${issue.id}`,
            ),
          };
        }),
      ),
    };
  },
});

/** The service account e-mail is not secret: people need it to share the folder. */
export const serviceAccount = query({
  args: {},
  handler: async (ctx) => {
    await requireQaUser(ctx);
    try {
      const account = JSON.parse(
        process.env.QA_VISUAL_GOOGLE_SERVICE_ACCOUNT_JSON ?? "",
      ) as { client_email?: unknown };
      return typeof account.client_email === "string"
        ? account.client_email
        : null;
    } catch {
      return null;
    }
  },
});

export const getActive = internalQuery({
  args: { campaignId: v.string() },
  handler: async (ctx, { campaignId }) => {
    const id = ctx.db.normalizeId("qaVisualCampaigns", campaignId);
    if (!id) {
      await requireQaUser(ctx);
      return null;
    }
    const { campaign } = await qaCampaign(ctx, id);
    return campaign?.status === "active" ? campaign : null;
  },
});

/**
 * Before registering, a folder can be checked or its CSV corrected only if it is not the
 * folder of a campaign the user cannot see (another client's).
 */
export const folderAvailable = internalQuery({
  args: { driveFolderId: v.string() },
  handler: async (ctx, { driveFolderId }) => {
    const viewer = await requireQaViewer(ctx);
    const existing = await ctx.db
      .query("qaVisualCampaigns")
      .withIndex("by_drive_folder", (q) => q.eq("driveFolderId", driveFolderId))
      .first();
    return !existing || campaignInScope(viewer, existing);
  },
});

/** A campaign that is active or still a draft: the mapping panel works on both. */
export const getEditable = internalQuery({
  args: { campaignId: v.string() },
  handler: async (ctx, { campaignId }) => {
    const id = ctx.db.normalizeId("qaVisualCampaigns", campaignId);
    if (!id) {
      await requireQaUser(ctx);
      return null;
    }
    const { campaign } = await qaCampaign(ctx, id);
    return campaign && campaign.status !== "archived" ? campaign : null;
  },
});

/**
 * Saves the folder and its sources as a draft when the user goes to the pieces, so links,
 * exclusions and choices have a campaign from the start. The draft of the same folder is
 * resumed; nothing is imported until `activate`.
 */
export const saveDraft = internalMutation({
  args: {
    name: v.string(),
    driveFolderId: v.string(),
    reviewKey: v.string(),
    sourceSelection: v.optional(sourceSelection),
    replaceTrashed: v.optional(v.boolean()),
    client: v.optional(campaignClient),
  },
  handler: async (ctx, { replaceTrashed, client, ...args }) => {
    const viewer = await requireQaViewer(ctx);
    const createdBy = viewer.userId;
    const chosen = client ? await chosenClient(ctx, viewer, client) : null;
    const existing = await ctx.db
      .query("qaVisualCampaigns")
      .withIndex("by_drive_folder", (q) =>
        q.eq("driveFolderId", args.driveFolderId),
      )
      .unique();
    // A campaign of a client the user cannot see is reported as registered, without details.
    if (existing && !campaignInScope(viewer, existing))
      return { status: "existing" as const, campaignId: existing._id };
    if (existing?.status === "draft") {
      // The campaign is not created yet: the client chosen now replaces the draft's.
      await ctx.db.patch(existing._id, {
        name: args.name,
        sourceSelection: args.sourceSelection,
        ...(chosen ? { client: chosen } : {}),
      });
      return { status: "draft" as const, campaignId: existing._id };
    }
    if (existing?.status === "trashed" && replaceTrashed) {
      await beginCampaignPurge(ctx, existing._id);
    } else if (existing) {
      return {
        status:
          existing.status === "active"
            ? ("existing" as const)
            : existing.status === "trashed"
              ? ("trashed" as const)
              : ("archived" as const),
        campaignId: existing._id,
        name: existing.name,
        trashedAt: existing.trashedAt,
      };
    }
    if (!chosen) throw new ConvexError("Elegí el cliente de la campaña.");
    // Ensure reviewKey is unique even if a previous campaign for this folder is still purging.
    let reviewKey = args.reviewKey;
    const keyConflict = await ctx.db
      .query("qaVisualCampaigns")
      .withIndex("by_review_key", (q) => q.eq("reviewKey", reviewKey))
      .first();
    if (keyConflict) {
      reviewKey = `${args.reviewKey}:${Date.now()}`;
    }
    const campaignId = await ctx.db.insert("qaVisualCampaigns", {
      ...args,
      reviewKey,
      status: "draft",
      createdBy,
      client: chosen,
    });
    return { status: "draft" as const, campaignId };
  },
});

/** «Crear campaña»: the draft becomes active with its verified sources and is imported. */
export const activate = internalMutation({
  args: {
    campaignId: v.id("qaVisualCampaigns"),
    name: v.string(),
    sourceSelection,
    // Only for a draft saved before the client was required (it has none yet).
    client: v.optional(campaignClient),
  },
  handler: async (ctx, { campaignId, name, sourceSelection, client }) => {
    const { viewer, campaign } = await qaCampaign(ctx, campaignId);
    if (campaign?.status !== "draft")
      return {
        status:
          campaign?.status === "active"
            ? ("existing" as const)
            : ("missing" as const),
      };
    // Every campaign belongs to a client; it is fixed from here on.
    const owner =
      campaign.client ?? (client ? await chosenClient(ctx, viewer, client) : null);
    if (!owner) return { status: "needsClient" as const };
    await clearCampaignReviews(ctx, campaignId);
    // The choices and the answers of Gemini stay for «Resolver mapeo» of the campaign.
    await ctx.db.patch(campaignId, {
      status: "active",
      name,
      sourceSelection,
      client: owner,
    });
    await queueSync(ctx, campaignId);
    return { status: "created" as const };
  },
});

/** Campaigns whose registration was not finished, to continue or discard them. */
export const drafts = query({
  args: {},
  handler: async (ctx) => {
    const { scope } = await requireQaViewer(ctx);
    if (emptyScope(scope)) return [];
    const drafts = ctx.db
      .query("qaVisualCampaigns")
      .withIndex("by_status", (q) => q.eq("status", "draft"))
      .order("desc");
    const rows = await (scope
      ? drafts.filter(inScopeFilter(scope))
      : drafts
    ).take(50);
    return rows.map((campaign) => ({
      _id: campaign._id,
      name: campaign.name,
      createdAt: campaign._creationTime,
      folderUrl: `https://drive.google.com/drive/folders/${campaign.driveFolderId}`,
      sourceSelection: campaign.sourceSelection ?? {},
      // Drafts saved before the client was required still need one to be created.
      hasClient: Boolean(campaign.client),
    }));
  },
});

/**
 * Deletes a draft with what was saved for it: exclusions, equivalences, choices, Gemini's
 * answers, the last folder check and the copies of its CSV and matrix. The CSV
 * corrections already written in Drive stay, and so does their audit (without the draft).
 */
export const discardDraft = mutation({
  args: { campaignId: v.id("qaVisualCampaigns") },
  handler: async (ctx, { campaignId }) => {
    const { campaign } = await qaCampaign(ctx, campaignId);
    if (campaign?.status !== "draft")
      throw new ConvexError(
        "Solo se puede descartar una campaña sin terminar.",
      );
    await clearCampaignReviews(ctx, campaignId, { answers: true });
    await deleteFolderChecks(ctx, campaignId);
    await deleteCampaignSources(ctx, campaignId);
    for (const table of [
      "qaVisualLinkOverrides",
      "qaVisualEquivalences",
      "qaVisualMappingChoices",
    ] as const)
      for (const row of await ctx.db
        .query(table)
        .withIndex("by_campaign", (q) => q.eq("campaignId", campaignId))
        .collect())
        await ctx.db.delete(row._id);
    for (const row of await ctx.db
      .query("qaVisualCsvEdits")
      .withIndex("by_campaign", (q) => q.eq("campaignId", campaignId))
      .collect())
      await ctx.db.patch(row._id, { campaignId: undefined });
    await ctx.db.delete(campaignId);
  },
});

export const setSources = internalMutation({
  args: { campaignId: v.id("qaVisualCampaigns"), sourceSelection },
  handler: async (ctx, { campaignId, sourceSelection }) => {
    const { campaign } = await requireCampaign(ctx, campaignId);
    if (campaign.activeImportId || (await syncIsRunning(ctx, campaign.sync)))
      throw new ConvexError(
        "Esperá a que termine la importación antes de cambiar las fuentes.",
      );
    await ctx.db.patch(campaignId, { sourceSelection });
    await queueSync(ctx, campaignId);
  },
});

export const MAX_ANALYSIS_INSTRUCTIONS = 2000;

/** Instructions of the QA team for the AI review of this campaign. */
export const analysisInstructions = query({
  args: { campaignId: v.id("qaVisualCampaigns") },
  handler: async (ctx, { campaignId }) => {
    const { campaign } = await requireCampaign(ctx, campaignId);
    return {
      instructions: campaign.analysisInstructions ?? "",
      updatedAt: campaign.analysisInstructionsUpdatedAt,
    };
  },
});

export const setAnalysisInstructions = mutation({
  args: { campaignId: v.id("qaVisualCampaigns"), instructions: v.string() },
  handler: async (ctx, { campaignId, instructions }) => {
    const { user } = await requireCampaign(ctx, campaignId);
    const text = instructions.trim();
    if (text.length > MAX_ANALYSIS_INSTRUCTIONS)
      throw new ConvexError(
        `Las instrucciones no pueden superar los ${MAX_ANALYSIS_INSTRUCTIONS} caracteres.`,
      );
    await ctx.db.patch(campaignId, {
      analysisInstructions: text || undefined,
      analysisInstructionsUpdatedAt: Date.now(),
      analysisInstructionsUpdatedBy: user,
    });
  },
});

/**
 * Clients the user can create a campaign for: every client for super_admin, the assigned
 * ones for Delivery. `wholeClient: false` means only some brands are assigned, so a brand is
 * required (see `clientBrands`).
 */
export const clientOptions = query({
  args: {},
  handler: async (ctx) => {
    const { scope } = await requireQaViewer(ctx);
    if (!scope) {
      const rows = await ctx.db.query("corClients").withIndex("by_name").take(500);
      return rows.map((c) => ({ id: c._id, name: c.name, wholeClient: true }));
    }
    const ids = new Set<string>([
      ...scope.clients,
      ...[...scope.brands].map((key) => key.split(":")[0]),
    ]);
    const clients = [];
    for (const id of ids) {
      const client = await ctx.db.get(id as Id<"corClients">);
      if (client)
        clients.push({
          id: client._id,
          name: client.name,
          wholeClient: scope.clients.has(id),
        });
    }
    return clients.sort((a, b) => a.name.localeCompare(b.name, "es"));
  },
});

/** Brands of a client the user can choose for a new campaign. */
export const clientBrands = query({
  args: { clientId: v.id("corClients") },
  handler: async (ctx, { clientId }) => {
    const { scope } = await requireQaViewer(ctx);
    const rows = await ctx.db
      .query("clientBrands")
      .withIndex("by_client", (q) => q.eq("clientId", clientId))
      .take(200);
    return rows
      .filter((b) => clientInScope(scope, { clientId, brandId: b._id }))
      .map((b) => ({ id: b._id, name: b.name }))
      .sort((a, b) => a.name.localeCompare(b.name, "es"));
  },
});
