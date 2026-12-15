import { ConvexError, v } from "convex/values";
import {
  internalMutation,
  internalQuery,
  mutation,
  query,
  type QueryCtx,
} from "../_generated/server";
import type { Doc } from "../_generated/dataModel";
import { qaCampaign, requireCampaign } from "./access";
import {
  queueOrDeferSync,
  queueSync,
  syncIsRunning,
} from "./campaignSnapshots";
import type { LinkOverride } from "./model/contracts";
import { equivalenceKey, IDENTITY_COLUMNS } from "./model/mapping";
import { pieceKey } from "./model/normalize";

/**
 * Equivalences between the CSV and the client's matrix (§5.5). When an identity column of the
 * CSV and of the matrix say the same with other words («BANNER HOR» and «Banner»), the team
 * may approve it instead of changing the CSV, for every piece of the campaign or only for one
 * piece. An equivalence never applies to another campaign, not even of the same client. They
 * are the only equivalences the linker knows: there are none in the code.
 */
const MAX = 500;
export const equivalence = v.object({
  column: v.string(),
  csvValue: v.string(),
  matrixValue: v.string(),
});

/**
 * Equivalences of the campaign. Rows approved before «for every campaign of the client» was
 * removed (`client`) apply only to the campaign that approved them, as `campaign` rows.
 */
async function active(ctx: QueryCtx, campaign: Doc<"qaVisualCampaigns">) {
  return ctx.db
    .query("qaVisualEquivalences")
    .withIndex("by_campaign", (q) => q.eq("campaignId", campaign._id))
    .filter((q) => q.eq(q.field("revokedAt"), undefined))
    .take(MAX);
}

/** «Only this piece» needs the piece; a row without it applies to the whole campaign. */
const pieceOf = (row: Doc<"qaVisualEquivalences">) =>
  row.scope === "piece" && row.piece ? row.piece : undefined;

/** Equivalences that apply to a campaign, as link overrides of the import and the check. */
export const forCampaign = internalQuery({
  args: { campaignId: v.id("qaVisualCampaigns") },
  handler: async (ctx, { campaignId }): Promise<LinkOverride[]> => {
    const campaign = await ctx.db.get(campaignId);
    if (!campaign) return [];
    return (await active(ctx, campaign)).map((row) => {
      const piece = pieceOf(row);
      return {
        kind: "matrixEquivalence",
        column: row.column,
        from: row.csvValue,
        to: row.matrixValue,
        ...(piece ? { pieceKey: pieceKey(piece) } : {}),
        author: String(row.createdBy),
        at: row._creationTime,
      };
    });
  },
});

export const list = query({
  args: { campaignId: v.id("qaVisualCampaigns") },
  handler: async (ctx, { campaignId }) => {
    const { campaign } = await requireCampaign(ctx, campaignId, {
      draft: true,
    });
    return {
      items: (await active(ctx, campaign)).map((row) => ({
        id: row._id,
        scope: pieceOf(row) ? ("piece" as const) : ("campaign" as const),
        column: row.column,
        csvValue: row.csvValue,
        matrixValue: row.matrixValue,
        piece: row.piece,
        at: row._creationTime,
      })),
    };
  },
});

/** Saves equivalences already verified by `approveEquivalence` and imports again. */
export const record = internalMutation({
  args: {
    campaignId: v.id("qaVisualCampaigns"),
    scope: v.union(v.literal("campaign"), v.literal("piece")),
    piece: v.string(),
    items: v.array(equivalence),
  },
  handler: async (ctx, { campaignId, scope, piece, items }) => {
    const { user, campaign } = await qaCampaign(ctx, campaignId);
    if (!campaign || campaign.status === "archived")
      throw new ConvexError("La campaña ya no está disponible.");
    if (scope === "piece" && !piece.trim())
      throw new ConvexError("La equivalencia no es válida.");
    const columns = new Set<string>(IDENTITY_COLUMNS.map(([name]) => name));
    if (!items.length || items.some((item) => !columns.has(item.column)))
      throw new ConvexError("La equivalencia no es válida.");
    const current = await active(ctx, campaign);
    if (current.length + items.length > MAX)
      throw new ConvexError(`Se pueden aprobar hasta ${MAX} equivalencias.`);
    // A row for the whole campaign already covers every piece; a piece row covers its piece.
    const covers = (row: Doc<"qaVisualEquivalences">) => {
      const own = pieceOf(row);
      return own ? `${pieceKey(own)}|${row.key}` : row.key;
    };
    const known = new Set(current.map(covers));
    let added = 0;
    for (const item of items) {
      const key = equivalenceKey(item as Parameters<typeof equivalenceKey>[0]);
      const mine = scope === "piece" ? `${pieceKey(piece)}|${key}` : key;
      if (known.has(key) || known.has(mine)) continue;
      known.add(mine);
      await ctx.db.insert("qaVisualEquivalences", {
        scope,
        campaignId,
        column: item.column,
        csvValue: item.csvValue.trim(),
        matrixValue: item.matrixValue.trim(),
        key,
        piece,
        createdBy: user,
      });
      added++;
    }
    if (added) await queueOrDeferSync(ctx, campaignId, true);
    return { added };
  },
});

export const revoke = mutation({
  args: {
    campaignId: v.id("qaVisualCampaigns"),
    equivalenceId: v.id("qaVisualEquivalences"),
  },
  handler: async (ctx, { campaignId, equivalenceId }) => {
    const { user, campaign } = await requireCampaign(ctx, campaignId, {
      draft: true,
    });
    const row = await ctx.db.get(equivalenceId);
    if (
      !row ||
      row.revokedAt ||
      !(await active(ctx, campaign)).some((r) => r._id === row._id)
    )
      throw new ConvexError("La equivalencia ya no está vigente.");
    if (campaign.activeImportId || (await syncIsRunning(ctx, campaign.sync)))
      throw new ConvexError(
        "Esperá a que termine la actualización antes de quitar la equivalencia.",
      );
    await ctx.db.patch(row._id, { revokedAt: Date.now(), revokedBy: user });
    await queueSync(ctx, campaignId, true, user);
  },
});
