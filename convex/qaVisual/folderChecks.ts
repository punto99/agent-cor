import { v } from "convex/values";
import type { Id } from "../_generated/dataModel";
import {
  internalMutation,
  query,
  type MutationCtx,
} from "../_generated/server";
import { qaCampaign } from "./access";
import { sourceSelectionKey } from "./model/mappingReview";

/**
 * §5.5: the last check of the folder of a campaign or a draft (sources, pieces, CSV and matrix
 * mapping). The dialog shows it as soon as it opens and checks Drive again in the background,
 * instead of waiting for Drive every time. Data is gzipped JSON of the inspection.
 */
const MAX_BYTES = 900_000;

/** The saved check, only while the campaign still uses the sources it was made with. */
export const latest = query({
  args: { campaignId: v.id("qaVisualCampaigns") },
  handler: async (ctx, { campaignId }) => {
    // A campaign that is no longer available (or of another client) has nothing to show.
    const { campaign } = await qaCampaign(ctx, campaignId);
    if (!campaign || campaign.status === "archived") return null;
    const row = await ctx.db
      .query("qaVisualFolderChecks")
      .withIndex("by_campaign", (q) => q.eq("campaignId", campaignId))
      .unique();
    if (
      !row ||
      row.selectionKey !== sourceSelectionKey(campaign.sourceSelection)
    )
      return null;
    return { data: row.data, checkedAt: row.checkedAt };
  },
});

export const save = internalMutation({
  args: {
    campaignId: v.id("qaVisualCampaigns"),
    selectionKey: v.string(),
    data: v.bytes(),
  },
  handler: async (ctx, { campaignId, selectionKey, data }) => {
    const campaign = await ctx.db.get(campaignId);
    const row = await ctx.db
      .query("qaVisualFolderChecks")
      .withIndex("by_campaign", (q) => q.eq("campaignId", campaignId))
      .unique();
    if (!campaign || campaign.status === "archived") {
      if (row) await ctx.db.delete(row._id);
      return;
    }
    // Too large to keep in a document: the dialog waits for Drive, as before.
    if (data.byteLength > MAX_BYTES) {
      if (row) await ctx.db.delete(row._id);
      return;
    }
    const value = { selectionKey, data, checkedAt: Date.now() };
    if (row) await ctx.db.patch(row._id, value);
    else await ctx.db.insert("qaVisualFolderChecks", { campaignId, ...value });
  },
});

export async function deleteFolderChecks(
  ctx: MutationCtx,
  campaignId: Id<"qaVisualCampaigns">,
) {
  for (const row of await ctx.db
    .query("qaVisualFolderChecks")
    .withIndex("by_campaign", (q) => q.eq("campaignId", campaignId))
    .collect())
    await ctx.db.delete(row._id);
}
