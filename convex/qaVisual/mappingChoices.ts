import { ConvexError, v } from "convex/values";
import { mutation, query, type QueryCtx } from "../_generated/server";
import type { Id } from "../_generated/dataModel";
import { requireCampaign } from "./access";
import { mappingChoice, type MappingChoice } from "./model/mappingReview";

/**
 * §5.5: the rows and orders chosen in the mapping panel are saved as they are chosen, so
 * closing the dialog (or losing the connection) does not lose them. They are only proposals:
 * nothing is written in Drive until the user verifies and authorizes the changes.
 *
 * One list per campaign, whatever the Drive version of the CSV: each choice keeps the hash of
 * its row or order, and the panel checks it against the current CSV (`placeChoice`).
 */
const MAX = 1000;

/** The newest list of the campaign (older lists come from the per-version choices). */
async function saved(ctx: QueryCtx, campaignId: Id<"qaVisualCampaigns">) {
  const rows = await ctx.db
    .query("qaVisualMappingChoices")
    .withIndex("by_campaign", (q) => q.eq("campaignId", campaignId))
    .collect();
  return rows.sort((a, b) => b._creationTime - a._creationTime);
}

/** A choice that records something: a row, an order or a dismissed automatic choice. */
const keeps = (c: MappingChoice) =>
  c.csvLine !== undefined || c.order !== undefined || c.dismissed !== undefined;

export const get = query({
  args: { campaignId: v.id("qaVisualCampaigns") },
  handler: async (ctx, { campaignId }) => {
    await requireCampaign(ctx, campaignId, { draft: true });
    const [row] = await saved(ctx, campaignId);
    return row?.choices ?? [];
  },
});

/**
 * Saves the choices of some pieces over the saved ones. A choice without a row, an order or
 * `dismissed` removes the piece's choice.
 */
export const save = mutation({
  args: {
    campaignId: v.id("qaVisualCampaigns"),
    choices: v.array(mappingChoice),
  },
  handler: async (ctx, { campaignId, choices }) => {
    const { user } = await requireCampaign(ctx, campaignId, { draft: true });
    if (
      choices.length > MAX ||
      choices.some(
        (c) =>
          c.piece.length > 500 ||
          (c.order?.length ?? 0) > 200 ||
          (c.rowHash?.length ?? 0) > 100 ||
          (c.orderHash?.length ?? 0) > 100 ||
          (c.dismissed?.length ?? 0) > 100,
      )
    )
      throw new ConvexError("Demasiadas elecciones para guardar.");
    const [row, ...older] = await saved(ctx, campaignId);
    const next = new Map((row?.choices ?? []).map((c) => [c.piece, c]));
    for (const c of choices)
      if (keeps(c)) next.set(c.piece, c);
      else next.delete(c.piece);
    const list = [...next.values()];
    if (list.length > MAX)
      throw new ConvexError("Demasiadas elecciones para guardar.");
    for (const old of older) await ctx.db.delete(old._id);
    if (!list.length) {
      if (row) await ctx.db.delete(row._id);
      return;
    }
    const value = { choices: list, updatedBy: user };
    if (row) await ctx.db.patch(row._id, value);
    else
      await ctx.db.insert("qaVisualMappingChoices", { campaignId, ...value });
  },
});
