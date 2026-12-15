import { v } from "convex/values";
import { internalMutation } from "../_generated/server";
import { qaCampaign, requireQaUser } from "./access";
import { queueOrDeferSync } from "./campaignSnapshots";

export const csvEdit = v.object({
  csvLine: v.number(),
  column: v.union(
    v.literal("ID_PIEZA"),
    v.literal("CAMPAÑA"),
    v.literal("FASE"),
    v.literal("CANAL"),
    v.literal("MEDIO_PLATAFORMA"),
    v.literal("FORMATO_TIPO"),
  ),
  from: v.string(),
  to: v.string(),
  piece: v.string(),
  reason: v.string(),
  origin: v.union(v.literal("manual"), v.literal("ai")),
  order: v.optional(v.string()),
});

/**
 * Audit of an authorized CSV correction (§5.5). For a registered campaign it also reads Drive
 * again, so the mapping check and the pieces use the corrected file.
 */
export const record = internalMutation({
  args: {
    campaignId: v.optional(v.id("qaVisualCampaigns")),
    driveFolderId: v.string(),
    csvFileId: v.string(),
    csvName: v.string(),
    previousVersion: v.string(),
    newVersion: v.optional(v.string()),
    edits: v.array(csvEdit),
    model: v.optional(v.string()),
  },
  handler: async (ctx, { edits, campaignId, ...args }) => {
    // Before registering there is no campaign yet; a campaign must be the user's.
    const user = campaignId
      ? await qaCampaign(ctx, campaignId).then(({ user, campaign }) => {
          if (!campaign) throw new Error("La campaña ya no está disponible.");
          return user;
        })
      : await requireQaUser(ctx);
    await ctx.db.insert("qaVisualCsvEdits", {
      ...args,
      ...(campaignId ? { campaignId } : {}),
      edits: edits.map(({ piece: _, ...edit }) => edit),
      authorizedBy: user,
    });
    if (campaignId) await queueOrDeferSync(ctx, campaignId, false);
  },
});
