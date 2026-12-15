import { v } from "convex/values";
import type { Id } from "../_generated/dataModel";
import {
  internalMutation,
  internalQuery,
  type MutationCtx,
} from "../_generated/server";
import { sourceKind } from "./validators";

export const find = internalQuery({
  args: {
    campaignId: v.id("qaVisualCampaigns"),
    driveFileId: v.string(),
    driveVersion: v.string(),
  },
  handler: (ctx, args) =>
    ctx.db
      .query("qaVisualSourceFiles")
      .withIndex("by_campaign_drive", (q) =>
        q
          .eq("campaignId", args.campaignId)
          .eq("driveFileId", args.driveFileId)
          .eq("driveVersion", args.driveVersion),
      )
      .unique(),
});
/**
 * A stored copy of the same file with the same content (Drive md5) under another Drive
 * version: Drive changes the version for permissions, a rename or a move too.
 */
export const findContent = internalQuery({
  args: {
    campaignId: v.id("qaVisualCampaigns"),
    driveFileId: v.string(),
    md5: v.string(),
  },
  handler: async (ctx, args) => {
    const rows = await ctx.db
      .query("qaVisualSourceFiles")
      .withIndex("by_campaign_drive", (q) =>
        q.eq("campaignId", args.campaignId).eq("driveFileId", args.driveFileId),
      )
      .order("desc")
      .take(50);
    return rows.find((row) => row.md5 === args.md5) ?? null;
  },
});

export const save = internalMutation({
  args: {
    importId: v.id("qaVisualImports"),
    epoch: v.number(),
    kind: sourceKind,
    driveFileId: v.string(),
    driveVersion: v.string(),
    md5: v.optional(v.string()),
    sha256: v.string(),
    name: v.string(),
    mimeType: v.string(),
    bytes: v.number(),
    modifiedAt: v.number(),
    storageId: v.id("_storage"),
    parsedId: v.id("_storage"),
    parserVersion: v.string(),
  },
  handler: async (ctx, { importId, epoch, ...source }) => {
    const row = await ctx.db.get(importId),
      campaign = row && (await ctx.db.get(row.campaignId));
    if (
      !row ||
      row.epoch !== epoch ||
      campaign?.activeImportId !== importId ||
      !["running", "building"].includes(row.status)
    )
      return null;
    const existing = await ctx.db
      .query("qaVisualSourceFiles")
      .withIndex("by_campaign_drive", (q) =>
        q
          .eq("campaignId", row.campaignId)
          .eq("driveFileId", source.driveFileId)
          .eq("driveVersion", source.driveVersion),
      )
      .unique();
    if (existing) {
      if (existing.sha256 !== source.sha256)
        throw new Error("La fuente cambió sin cambiar su versión de Drive.");
      if (source.storageId !== existing.storageId)
        await ctx.storage.delete(source.storageId);
      if (
        existing.parsedId &&
        existing.parserVersion === source.parserVersion
      ) {
        if (source.parsedId !== existing.parsedId)
          await ctx.storage.delete(source.parsedId);
      } else {
        if (existing.parsedId) await ctx.storage.delete(existing.parsedId);
        await ctx.db.patch(existing._id, {
          parsedId: source.parsedId,
          parserVersion: source.parserVersion,
        });
      }
      return (await ctx.db.get(existing._id))!;
    }
    const same = await ctx.db
      .query("qaVisualSourceFiles")
      .withIndex("by_campaign_sha", (q) =>
        q
          .eq("campaignId", row.campaignId)
          .eq("kind", source.kind)
          .eq("sha256", source.sha256),
      )
      .first();
    if (same && same.storageId !== source.storageId) {
      await ctx.storage.delete(source.storageId);
      source.storageId = same.storageId;
    }
    const id = await ctx.db.insert("qaVisualSourceFiles", {
      campaignId: row.campaignId,
      ...source,
    });
    return (await ctx.db.get(id))!;
  },
});

/** Delete only unadopted action uploads, including after an ambiguous retry. */
export const discard = internalMutation({
  args: { storageIds: v.array(v.id("_storage")) },
  handler: async (ctx, { storageIds }) => {
    for (const id of storageIds) {
      const raw = await ctx.db
        .query("qaVisualSourceFiles")
        .withIndex("by_storage", (q) => q.eq("storageId", id))
        .first();
      const parsed = await ctx.db
        .query("qaVisualSourceFiles")
        .withIndex("by_parsed", (q) => q.eq("parsedId", id))
        .first();
      const plan = await ctx.db
        .query("qaVisualImports")
        .withIndex("by_plan", (q) => q.eq("planStorageId", id))
        .first();
      if (!raw && !parsed && !plan) await ctx.storage.delete(id);
    }
  },
});

/**
 * A source read for the mapping panel (§5.5) of a campaign or a draft, kept by its Drive
 * version so the panel, Gemini and the CSV fixes do not download it again. Same format as
 * the import's: the import of the campaign reuses it.
 */
export const remember = internalMutation({
  args: {
    campaignId: v.id("qaVisualCampaigns"),
    kind: sourceKind,
    driveFileId: v.string(),
    driveVersion: v.string(),
    md5: v.optional(v.string()),
    sha256: v.string(),
    name: v.string(),
    mimeType: v.string(),
    bytes: v.number(),
    modifiedAt: v.number(),
    storageId: v.id("_storage"),
    parsedId: v.id("_storage"),
    parserVersion: v.string(),
  },
  handler: async (ctx, { campaignId, ...source }) => {
    const campaign = await ctx.db.get(campaignId);
    const existing = await ctx.db
      .query("qaVisualSourceFiles")
      .withIndex("by_campaign_drive", (q) =>
        q
          .eq("campaignId", campaignId)
          .eq("driveFileId", source.driveFileId)
          .eq("driveVersion", source.driveVersion),
      )
      .unique();
    if (!campaign || campaign.status === "archived" || existing) {
      // Another action saved it first (or the campaign is gone): keep the stored copy.
      if (existing?.storageId !== source.storageId)
        await ctx.storage.delete(source.storageId);
      if (existing?.parsedId !== source.parsedId)
        await ctx.storage.delete(source.parsedId);
      return existing?._id ?? null;
    }
    return ctx.db.insert("qaVisualSourceFiles", { campaignId, ...source });
  },
});

/** Files of a discarded draft: it has no import that may use them. */
export async function deleteCampaignSources(
  ctx: MutationCtx,
  campaignId: Id<"qaVisualCampaigns">,
) {
  const blobs = new Set<Id<"_storage">>();
  for (const row of await ctx.db
    .query("qaVisualSourceFiles")
    .withIndex("by_campaign_drive", (q) => q.eq("campaignId", campaignId))
    .collect()) {
    blobs.add(row.storageId);
    if (row.parsedId) blobs.add(row.parsedId);
    await ctx.db.delete(row._id);
  }
  for (const id of blobs) await ctx.storage.delete(id);
}
