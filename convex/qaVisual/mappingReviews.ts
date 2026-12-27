import { ConvexError, v, type Infer } from "convex/values";
import { vResultValidator, type WorkId } from "@convex-dev/workpool";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import {
  internalMutation,
  internalQuery,
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from "../_generated/server";
import { requireCampaign } from "./access";
import { analysisPool } from "./analysisPool";
import {
  mappingSources,
  REVIEW_BATCH,
  type Proposal,
} from "./model/mappingReview";

const PARALLEL_BATCHES = 3;
const MAX_PIECES = 1000;
/**
 * A run belongs to the sources of the campaign, not to a Drive version of the CSV: each answer
 * records the rows it depends on (`deps`), so it stays valid while those rows do not change.
 */
const scope = {
  campaignId: v.id("qaVisualCampaigns"),
  selection: mappingSources,
};
type Scope = {
  campaignId: Id<"qaVisualCampaigns">;
  selection: Infer<typeof mappingSources>;
};
type RunId = Id<"qaVisualMappingReviews">;
type Batch = Doc<"qaVisualMappingBatches">;
export type BatchResult = {
  proposals: Proposal[];
  model?: string;
  error?: string;
};

function sourceKey({ selection: s }: Scope) {
  return JSON.stringify([
    "sources",
    s.csvFileId,
    s.excelFileId,
    s.deploymentFolderId,
    s.editablesFolderId,
    s.resourcesFolderId,
  ]);
}

function findRun(ctx: QueryCtx, args: Scope) {
  return ctx.db
    .query("qaVisualMappingReviews")
    .withIndex("by_source", (q) =>
      q.eq("campaignId", args.campaignId).eq("sourceKey", sourceKey(args)),
    )
    .unique();
}

function batches(ctx: QueryCtx, runId: RunId, status?: Batch["status"]) {
  return ctx.db
    .query("qaVisualMappingBatches")
    .withIndex("by_run_status", (q) =>
      status ? q.eq("runId", runId).eq("status", status) : q.eq("runId", runId),
    );
}

export const current = query({
  args: scope,
  handler: async (ctx, args) => {
    await requireCampaign(ctx, args.campaignId, { draft: true });
    const run = await findRun(ctx, args);
    if (!run) return null;
    const rows = await batches(ctx, run._id).collect();
    const failed = rows.filter((b) => b.status === "failed");
    return {
      id: run._id,
      status: run.status,
      model: run.model,
      total: rows.reduce((n, b) => n + b.pieces.length, 0),
      done: rows.reduce(
        (n, b) => n + (b.status === "done" ? b.pieces.length : 0),
        0,
      ),
      scheduled: rows
        .filter((b) => b.status === "scheduled")
        .flatMap((b) => b.pieces),
      failed: failed.flatMap((b) =>
        b.pieces.map((piece) => ({ piece, error: b.error! })),
      ),
    };
  },
});

/**
 * The last answer of Gemini for each piece of the campaign, whatever run or CSV version it
 * came from. The panel compares its `deps` with the current rows: current or outdated.
 */
export const proposals = query({
  args: { campaignId: v.id("qaVisualCampaigns") },
  handler: async (ctx, { campaignId }) => {
    await requireCampaign(ctx, campaignId, { draft: true });
    const rows = await ctx.db
      .query("qaVisualMappingProposals")
      .withIndex("by_campaign_piece", (q) => q.eq("campaignId", campaignId))
      .take(MAX_PIECES);
    return rows.map((row) => ({
      ...row.proposal,
      inputKey: row.inputKey,
      model: row.model,
    }));
  },
});

async function remember(
  ctx: MutationCtx,
  campaignId: Id<"qaVisualCampaigns">,
  proposals: Proposal[],
  model: string | undefined,
) {
  for (const proposal of proposals) {
    if (proposal.source !== "ai" || !proposal.inputKey || !proposal.deps)
      continue;
    const row = await ctx.db
      .query("qaVisualMappingProposals")
      .withIndex("by_campaign_piece", (q) =>
        q.eq("campaignId", campaignId).eq("piece", proposal.piece),
      )
      .unique();
    const value = { inputKey: proposal.inputKey, proposal, model };
    if (row) await ctx.db.patch(row._id, value);
    else
      await ctx.db.insert("qaVisualMappingProposals", {
        campaignId,
        piece: proposal.piece,
        ...value,
      });
  }
}

async function fill(ctx: MutationCtx, runId: RunId) {
  const active = await batches(ctx, runId, "scheduled").take(PARALLEL_BATCHES);
  if (active.length === PARALLEL_BATCHES) return;
  const next = await batches(ctx, runId, "waiting").take(
    PARALLEL_BATCHES - active.length,
  );
  for (const batch of next) {
    const batchId = batch._id;
    const attempt = (batch.attempt ?? 0) + 1;
    const workId = await analysisPool.enqueueAction(
      ctx,
      internal.qaVisual.campaignRegistration.reviewBatch,
      { batchId, attempt },
      {
        onComplete: internal.qaVisual.mappingReviews.completed,
        context: { batchId },
      },
    );
    await ctx.db.patch(batchId, { status: "scheduled", workId, attempt });
  }
  if (!active.length && !next.length)
    await ctx.db.patch(runId, { status: "finished" });
}

async function cancelScheduled(ctx: MutationCtx, runId: RunId) {
  for (const batch of await batches(ctx, runId, "scheduled").collect()) {
    if (batch.workId) await analysisPool.cancel(ctx, batch.workId as WorkId);
    await ctx.db.patch(batch._id, { status: "waiting", workId: undefined });
  }
}

async function removeRun(ctx: MutationCtx, runId: RunId) {
  await cancelScheduled(ctx, runId);
  for (const b of await batches(ctx, runId).collect())
    await ctx.db.delete(b._id);
  await ctx.db.delete(runId);
}

/**
 * Stops and deletes the review runs of a campaign. With `answers`, also the saved answers of
 * Gemini (a discarded draft); an activated campaign keeps them for «Resolver mapeo».
 */
export async function clearCampaignReviews(
  ctx: MutationCtx,
  campaignId: Id<"qaVisualCampaigns">,
  { answers = false } = {},
) {
  for (const run of await ctx.db
    .query("qaVisualMappingReviews")
    .withIndex("by_source", (q) => q.eq("campaignId", campaignId))
    .collect())
    await removeRun(ctx, run._id);
  if (answers)
    for (const row of await ctx.db
      .query("qaVisualMappingProposals")
      .withIndex("by_campaign_piece", (q) => q.eq("campaignId", campaignId))
      .collect())
      await ctx.db.delete(row._id);
}

/**
 * Reviews `pieces` with Gemini, in batches. The panel sends the pieces without a valid saved
 * answer, or every piece to review them again. A run in progress for the same sources is
 * reused; a finished or stopped one is replaced (its answers stay saved per piece).
 */
export const start = mutation({
  args: { ...scope, pieces: v.array(v.string()) },
  handler: async (ctx, { pieces, ...args }): Promise<RunId> => {
    await requireCampaign(ctx, args.campaignId, { draft: true });
    if (
      !args.selection.csvFileId ||
      !pieces.length ||
      pieces.length > MAX_PIECES ||
      pieces.some((p) => !p || p.length > 500)
    )
      throw new ConvexError(
        "Actualizá las fuentes antes de revisar las piezas.",
      );
    const existing = await findRun(ctx, args);
    if (existing?.status === "running") return existing._id;
    if (existing) await removeRun(ctx, existing._id);
    const runId = await ctx.db.insert("qaVisualMappingReviews", {
      ...args,
      sourceKey: sourceKey(args),
      status: "running",
    });
    const unique = [...new Set(pieces)];
    for (let i = 0; i < unique.length; i += REVIEW_BATCH)
      await ctx.db.insert("qaVisualMappingBatches", {
        runId,
        pieces: unique.slice(i, i + REVIEW_BATCH),
        status: "waiting",
      });
    await fill(ctx, runId);
    return runId;
  },
});

export const stop = mutation({
  args: { runId: v.id("qaVisualMappingReviews") },
  handler: async (ctx, { runId }) => {
    const run = await ctx.db.get(runId);
    if (!run) return;
    await requireCampaign(ctx, run.campaignId, { draft: true });
    if (run.status !== "running") return;
    await ctx.db.patch(runId, { status: "stopped" });
    await cancelScheduled(ctx, runId);
  },
});

export const batchInput = internalQuery({
  args: { batchId: v.id("qaVisualMappingBatches"), attempt: v.number() },
  handler: async (ctx, { batchId, attempt }) => {
    const batch = await ctx.db.get(batchId);
    if (
      !batch ||
      batch.status !== "scheduled" ||
      batch.attempt !== attempt
    )
      return null;
    const run = await ctx.db.get(batch.runId);
    if (run?.status !== "running") return null;
    const campaign = await ctx.db.get(run.campaignId);
    if (!campaign || campaign.status === "archived") return null;
    return {
      pieces: batch.pieces,
      campaignId: campaign._id,
      folderId: campaign.driveFolderId,
      selection: run.selection,
      userId: campaign.createdBy,
    };
  },
});

export const completed = internalMutation({
  args: {
    workId: v.string(),
    context: v.object({ batchId: v.id("qaVisualMappingBatches") }),
    result: vResultValidator,
  },
  handler: async (ctx, { workId, context, result }) => {
    const batch = await ctx.db.get(context.batchId);
    if (!batch || batch.status !== "scheduled" || batch.workId !== workId)
      return;
    const run = await ctx.db.get(batch.runId);
    if (run?.status !== "running") return;
    const value: BatchResult =
      result.kind === "success"
        ? result.returnValue
        : { proposals: [], error: "Se interrumpió la revisión del lote." };
    await ctx.db.patch(batch._id, {
      status: value.error ? "failed" : "done",
      workId: undefined,
      proposals: value.proposals,
      completedAt: Date.now(),
      error: value.error,
    });
    if (value.model && value.model !== run.model)
      await ctx.db.patch(run._id, { model: value.model });
    await remember(ctx, run.campaignId, value.proposals, value.model);
    await fill(ctx, run._id);
  },
});
