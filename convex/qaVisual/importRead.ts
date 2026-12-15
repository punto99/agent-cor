import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
export type PublishedImportId = Id<"qaVisualImports">;
export type ImportedPiece = Doc<"qaVisualImportPieces">;
export const publishedId = (campaign: Doc<"qaVisualCampaigns">) =>
  campaign.currentImportId;

export async function readImport(ctx: QueryCtx, id: PublishedImportId) {
  const data = await ctx.db.get(id);
  if (!data) return null;
  if (
    !["ready", "superseded"].includes(data.status) ||
    !data.excelFileId ||
    !data.csvFileId ||
    !data.ruleVersion ||
    !data.deploymentFolderId
  )
    return null;
  return {
    ...data,
    excelDocumentId: data.excelFileId,
    csvDocumentId: data.csvFileId,
    ruleVersion: data.ruleVersion,
    deploymentFolderId: data.deploymentFolderId,
  };
}
export async function readPieces(
  ctx: QueryCtx,
  id: PublishedImportId,
  all = false,
): Promise<ImportedPiece[]> {
  return all
    ? ctx.db
        .query("qaVisualImportPieces")
        .withIndex("by_import_order", (q) => q.eq("importId", id))
        .collect()
    : ctx.db
        .query("qaVisualImportPieces")
        .withIndex("by_import_visible", (q) =>
          q.eq("importId", id).eq("disposition", "active"),
        )
        .collect();
}
export function sourceDetails(source: Doc<"qaVisualSourceFiles"> | null) {
  return source
    ? {
        name: source.name,
        bytes: source.bytes ?? 0,
        updatedAt: source.modifiedAt,
      }
    : null;
}
