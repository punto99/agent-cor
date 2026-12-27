"use node";

import { gzipSync } from "node:zlib";
import { getAuthUserId } from "@convex-dev/auth/server";
import { v } from "convex/values";
import { internal } from "../_generated/api";
import { action, internalAction, type ActionCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { driveReviewKey } from "./analysisInput.node";
import {
  DriveFolderError,
  inspectDriveFolder,
  parseFolderUrl,
  type FolderInspection,
  type SourceSelection,
} from "./driveSource.node";
import {
  applyCsvFix as applyFix,
  checkCsvFix as checkFix,
  checkEquivalences,
  reviewMapping as review,
  type CsvFixResult,
  type MappingReview,
} from "./csvRepair.node";
import { csvEdit } from "./csvEdits";
import { equivalence } from "./equivalences";
import type { BatchResult } from "./mappingReviews";
import type { LinkOverride } from "./model/contracts";
import type { Equivalence } from "./model/mapping";
import { sourceSelectionKey } from "./model/mappingReview";
import { campaignSources } from "./sourceCache.node";
import { campaignClient } from "./campaigns";
import { llmUsageAgentNames } from "../llmUsage/labels";
import { llmUsageSink } from "../llmUsage/track";

type RegistrationResult =
  | { name: string; campaignId: string }
  | { error: string; inspection?: FolderInspection };
const selection = {
  excelFileId: v.optional(v.string()),
  csvFileId: v.optional(v.string()),
  copiesFileId: v.optional(v.string()),
  resourcesFolderId: v.optional(v.string()),
  editablesFolderId: v.optional(v.string()),
  deploymentFolderId: v.optional(v.string()),
  copiesFolderId: v.optional(v.string()),
};
const folderUrl = (id: string) =>
  `https://drive.google.com/drive/folders/${id}`;
const registeredElsewhere = "Esta carpeta ya está registrada.";

/** False when the folder belongs to a campaign of a client the user cannot see. */
async function folderAvailable(ctx: ActionCtx, url: string) {
  let driveFolderId: string;
  try {
    driveFolderId = parseFolderUrl(url);
  } catch {
    return true; // An invalid link fails later with its own message.
  }
  return ctx.runQuery(internal.qaVisual.campaigns.folderAvailable, {
    driveFolderId,
  });
}

/** Step 1 of the registration dialog: read-only checklist of the folder. */
export const inspect = action({
  args: { folderUrl: v.string(), ...selection },
  handler: async (ctx, { folderUrl, ...chosen }): Promise<FolderInspection> => {
    await ctx.runQuery(internal.qaVisual.access.viewerIsQaAdmin, {});
    if (!(await folderAvailable(ctx, folderUrl)))
      return { ok: false, error: registeredElsewhere };
    try {
      return await inspectDriveFolder(folderUrl, chosen);
    } catch (error) {
      console.error("QA Visual: no se pudo verificar la carpeta", error);
      return {
        ok: false,
        error:
          "No se pudo leer la carpeta. Revisá la conexión con Google Drive e intentá de nuevo.",
      };
    }
  },
});

/** Exclusions and equivalences saved for a campaign or a draft, for the folder check. */
async function savedLinks(ctx: ActionCtx, campaignId: Id<"qaVisualCampaigns">) {
  const [excluded, overrides] = await Promise.all([
    ctx.runQuery(internal.qaVisual.overrides.excludedKeys, { campaignId }),
    ctx.runQuery(internal.qaVisual.equivalences.forCampaign, { campaignId }),
  ]);
  return { excluded: new Set(excluded), overrides };
}

/**
 * Saves the check so the dialog shows it at once next time (§5.5). Only a check of the
 * folder (not an error) is saved; failing to save it never fails the action.
 */
async function rememberCheck(
  ctx: ActionCtx,
  campaignId: Id<"qaVisualCampaigns">,
  inspection: FolderInspection | undefined,
) {
  if (!inspection || !("folder" in inspection)) return;
  try {
    const data = gzipSync(JSON.stringify(inspection));
    await ctx.runMutation(internal.qaVisual.folderChecks.save, {
      campaignId,
      selectionKey: sourceSelectionKey(inspection.selection),
      data: data.buffer.slice(
        data.byteOffset,
        data.byteOffset + data.byteLength,
      ) as ArrayBuffer,
    });
  } catch (error) {
    console.warn("QA Visual: no se pudo guardar la verificación", error);
  }
}

/**
 * Step 2 → 3 of the dialog: saves the verified folder as a draft campaign (or resumes the
 * draft of the same folder), so what is decided about the pieces is saved as it happens.
 */
export const startDraft = action({
  args: {
    folderUrl: v.string(),
    replaceTrashed: v.optional(v.boolean()),
    // Required for a new campaign; a draft being resumed keeps its own when omitted.
    client: v.optional(campaignClient),
    ...selection,
  },
  handler: async (
    ctx,
    { folderUrl: url, replaceTrashed, client, ...chosen },
  ): Promise<
    | { campaignId: Id<"qaVisualCampaigns">; inspection: FolderInspection }
    | {
        error: string;
        inspection?: FolderInspection;
        conflict?: {
          status: "archived" | "trashed";
          campaignId: Id<"qaVisualCampaigns">;
          name: string;
          trashedAt?: number;
        };
      }
  > => {
    await ctx.runQuery(internal.qaVisual.access.viewerIsQaAdmin, {});
    // What is read now is kept for the draft once it exists.
    const sources = campaignSources(ctx);
    try {
      const preview = await inspectDriveFolder(
        url,
        chosen,
        undefined,
        undefined,
        sources,
      );
      if (!("folder" in preview) || !preview.ok)
        return {
          inspection: preview,
          error:
            "error" in preview
              ? preview.error
              : "La carpeta todavía no tiene todo lo necesario. Revisá la lista de verificación.",
        };
      const result = await ctx.runMutation(
        internal.qaVisual.campaigns.saveDraft,
        {
          name: preview.folder.name,
          driveFolderId: preview.folder.id,
          reviewKey: driveReviewKey(preview.folder.id),
          sourceSelection: preview.selection,
          ...(replaceTrashed ? { replaceTrashed: true } : {}),
          ...(client ? { client } : {}),
        },
      );
      if (result.status === "existing")
        return { error: "Esta carpeta ya está registrada." };
      if (result.status === "archived")
        return {
          error:
            "Esta carpeta pertenece a una campaña archivada. Para crear una nueva, primero tenés que eliminar la campaña archivada (o podés volver a activarla).",
          conflict: {
            status: "archived",
            campaignId: result.campaignId,
            name: result.name,
          },
        };
      if (result.status === "trashed")
        return {
          error:
            "Esta carpeta pertenece a una campaña que está en la papelera. Podés restaurarla o eliminarla definitivamente para crear una nueva.",
          conflict: {
            status: "trashed",
            campaignId: result.campaignId,
            name: result.name,
            trashedAt: result.trashedAt,
          },
        };
      await sources.attach(result.campaignId);
      // A resumed draft may already have exclusions and equivalences.
      const links = await savedLinks(ctx, result.campaignId);
      const inspection =
        links.excluded.size || links.overrides.length
          ? await inspectDriveFolder(
              url,
              chosen,
              links.excluded,
              links.overrides,
              sources,
            )
          : preview;
      await rememberCheck(ctx, result.campaignId, inspection);
      return { campaignId: result.campaignId, inspection };
    } catch (error) {
      if (error instanceof DriveFolderError) return { error: error.message };
      console.error("QA Visual: no se pudo guardar el borrador", error);
      return {
        error:
          "No se pudo guardar la campaña. Revisá la conexión con Google Drive e intentá de nuevo.",
      };
    }
  },
});

/** «Crear campaña»: verifies the draft's folder again, activates it and imports it. */
export const add = action({
  args: {
    campaignId: v.id("qaVisualCampaigns"),
    // Only for a draft saved before the client was required.
    client: v.optional(campaignClient),
    ...selection,
  },
  handler: async (
    ctx,
    { campaignId, client, ...chosen },
  ): Promise<RegistrationResult> => {
    const campaign = await ctx.runQuery(
      internal.qaVisual.campaigns.getEditable,
      { campaignId },
    );
    if (!campaign) return { error: "La campaña ya no está disponible." };
    if (campaign.status === "active")
      return { name: campaign.name, campaignId };
    try {
      const links = await savedLinks(ctx, campaignId);
      const preview = await inspectDriveFolder(
        folderUrl(campaign.driveFolderId),
        chosen,
        links.excluded,
        links.overrides,
        campaignSources(ctx, campaignId),
      );
      if (!("folder" in preview) || !preview.ok)
        return {
          inspection: preview,
          error:
            "error" in preview
              ? preview.error
              : "La carpeta todavía no tiene todo lo necesario. Revisá la lista de verificación.",
        };
      const result = await ctx.runMutation(
        internal.qaVisual.campaigns.activate,
        {
          campaignId,
          name: preview.folder.name,
          sourceSelection: preview.selection,
          ...(client ? { client } : {}),
        },
      );
      if (result.status === "missing")
        return { error: "La campaña ya no está disponible." };
      if (result.status === "needsClient")
        return { error: "Elegí el cliente de la campaña antes de crearla." };
      return { name: preview.folder.name, campaignId };
    } catch (error) {
      if (error instanceof DriveFolderError) return { error: error.message };
      console.error("QA Visual: no se pudo registrar la campaña", error);
      return {
        error:
          "No se pudo registrar la campaña. Revisá la conexión con Google Drive e intentá de nuevo.",
      };
    }
  },
});

/** Lists the source candidates of a campaign or a draft (used by «Elegir fuentes»). */
export const inspectCampaign = action({
  args: { campaignId: v.id("qaVisualCampaigns"), ...selection },
  handler: async (
    ctx,
    { campaignId, ...chosen },
  ): Promise<FolderInspection> => {
    const campaign = await ctx.runQuery(
      internal.qaVisual.campaigns.getEditable,
      { campaignId },
    );
    if (!campaign)
      return { ok: false, error: "La campaña ya no está disponible." };
    try {
      // The dialog always sends its whole selection (it starts from the saved one), so a
      // cleared folder or file goes back to automatic detection.
      const links = await savedLinks(ctx, campaignId);
      const inspection = await inspectDriveFolder(
        folderUrl(campaign.driveFolderId),
        chosen,
        links.excluded,
        links.overrides,
        campaignSources(ctx, campaignId),
      );
      await rememberCheck(ctx, campaignId, inspection);
      return inspection;
    } catch {
      return {
        ok: false,
        error:
          "No se pudo leer la carpeta. Volvé a verificar en unos instantes.",
      };
    }
  },
});

export const chooseSources = action({
  args: { campaignId: v.id("qaVisualCampaigns"), ...selection },
  handler: async (
    ctx,
    { campaignId, ...chosen },
  ): Promise<{ error?: string; inspection?: FolderInspection }> => {
    const campaign = await ctx.runQuery(internal.qaVisual.campaigns.getActive, {
      campaignId,
    });
    if (!campaign) return { error: "La campaña ya no está disponible." };
    let preview: FolderInspection;
    try {
      const { excluded, overrides } = await savedLinks(ctx, campaignId);
      preview = await inspectDriveFolder(
        folderUrl(campaign.driveFolderId),
        chosen,
        excluded,
        overrides,
        campaignSources(ctx, campaignId),
      );
    } catch (error) {
      console.error("QA Visual: no se pudieron verificar las fuentes", error);
      return {
        error:
          "No se pudo leer la carpeta. Revisá la conexión con Google Drive e intentá de nuevo.",
      };
    }
    if ("error" in preview)
      return { error: preview.error, inspection: preview };
    if (!preview.ok)
      return {
        error: "La carpeta cambió. Revisá las fuentes y volvé a verificar.",
        inspection: preview,
      };
    await ctx.runMutation(internal.qaVisual.campaigns.setSources, {
      campaignId,
      sourceSelection: preview.selection,
    });
    await rememberCheck(ctx, campaignId, preview);
    return {};
  },
});

/** Target folder of the mapping actions: a folder before registering or a campaign. */
async function mappingTarget(
  ctx: ActionCtx,
  url: string | undefined,
  campaignId: Id<"qaVisualCampaigns"> | undefined,
): Promise<
  | { error: string }
  | {
      url: string;
      excluded: Set<string>;
      overrides: LinkOverride[];
      campaign?: Doc<"qaVisualCampaigns">;
      sources?: ReturnType<typeof campaignSources>;
    }
> {
  await ctx.runQuery(internal.qaVisual.access.viewerIsQaAdmin, {});
  if (!campaignId) {
    if (!url) return { error: "Pegá un enlace de carpeta de Google Drive." };
    if (!(await folderAvailable(ctx, url))) return { error: registeredElsewhere };
    return { url, excluded: new Set(), overrides: [] };
  }
  const campaign = await ctx.runQuery(internal.qaVisual.campaigns.getEditable, {
    campaignId,
  });
  if (!campaign) return { error: "La campaña ya no está disponible." };
  return {
    url: folderUrl(campaign.driveFolderId),
    ...(await savedLinks(ctx, campaignId)),
    campaign,
    sources: campaignSources(ctx, campaignId),
  };
}
const where = {
  folderUrl: v.optional(v.string()),
  campaignId: v.optional(v.id("qaVisualCampaigns")),
  ...selection,
};
const connectionError =
  "No se pudo leer la carpeta. Revisá la conexión con Google Drive e intentá de nuevo.";

/**
 * §5.5 «Revisar con Gemini»: explains every difference of the mapping and proposes how to
 * fix it, verified by code. Nothing is written. The model gets the pieces, the CSV rows and the
 * identity, size and date of the candidate orders of the matrix, read-only.
 */
export const reviewMapping = action({
  // `pieces`: one batch of the panel; without it every difference is reviewed.
  args: { ...where, pieces: v.optional(v.array(v.string())) },
  handler: async (
    ctx,
    { folderUrl: url, campaignId, pieces, ...chosen },
  ): Promise<MappingReview> => {
    if (pieces && pieces.length > 50)
      return { error: "Se revisan hasta 50 piezas por vez.", suggestions: [] };
    const target = await mappingTarget(ctx, url, campaignId);
    if ("error" in target) return { error: target.error, suggestions: [] };
    const userId = (await getAuthUserId(ctx)) ?? undefined;
    try {
      return await review(
        {
          ...target,
          selection: chosen,
          onUsage: llmUsageSink(ctx, {
            agentName: llmUsageAgentNames.qaVisualCsvRepair,
            ...(userId ? { userId: String(userId) } : {}),
          }),
        },
        pieces,
      );
    } catch (error) {
      console.error("QA Visual: no se pudo revisar el mapeo", error);
      return { error: connectionError, suggestions: [] };
    }
  },
});

/** A durable Workpool job. Authorization is checked when the review is started. */
export const reviewBatch = internalAction({
  args: { batchId: v.id("qaVisualMappingBatches"), attempt: v.number() },
  handler: async (ctx, args): Promise<BatchResult> => {
    const input = await ctx.runQuery(
      internal.qaVisual.mappingReviews.batchInput,
      args,
    );
    if (!input)
      return { proposals: [], error: "La revisión ya no está disponible." };
    const links = await savedLinks(ctx, input.campaignId);
    const result = await review(
      {
        url: folderUrl(input.folderId),
        selection: input.selection,
        ...links,
        sources: campaignSources(ctx, input.campaignId),
        onUsage: llmUsageSink(ctx, {
          agentName: llmUsageAgentNames.qaVisualCsvRepair,
          ...(input.userId ? { userId: String(input.userId) } : {}),
        }),
      },
      input.pieces,
    );
    const error =
      result.error || result.suggestions.find((s) => s.failed)?.explanation;
    if (error) return { proposals: [], error };
    return {
      model: result.model,
      proposals: result.suggestions.map(
        ({
          piece,
          source,
          explanation,
          csvLine,
          order,
          recommendedMode,
          rejected,
          edits,
          inputKey,
          deps,
        }) => ({
          piece,
          source,
          explanation,
          csvLine,
          order,
          ...(recommendedMode ? { recommendedMode } : {}),
          rejected,
          hasEdits: edits.length > 0,
          inputKey,
          deps,
        }),
      ),
    };
  },
});

/** Verifies the changes chosen in the panel before the user authorizes them. */
export const checkCsvFix = action({
  args: { ...where, csvHash: v.string(), edits: v.array(csvEdit) },
  handler: async (
    ctx,
    { folderUrl: url, campaignId, csvHash, edits, ...chosen },
  ): Promise<{
    error?: string;
    errors?: string[];
    warnings?: string[];
    next?: string[];
  }> => {
    if (edits.length > 1000) return { error: "Demasiados cambios." };
    const target = await mappingTarget(ctx, url, campaignId);
    if ("error" in target) return { error: target.error };
    try {
      return await checkFix({ ...target, selection: chosen }, csvHash, edits);
    } catch (error) {
      console.error("QA Visual: no se pudo verificar el CSV", error);
      return { error: connectionError };
    }
  },
});

/** Writes the changes the user authorized, after verifying them again against Drive. */
export const applyCsvFix = action({
  args: {
    ...where,
    /** `contentHash` of the CSV the panel showed. */
    csvHash: v.string(),
    edits: v.array(csvEdit),
    model: v.optional(v.string()),
  },
  handler: async (
    ctx,
    { folderUrl: url, campaignId, csvHash, edits, model, ...chosen },
  ): Promise<CsvFixResult & { inspection?: FolderInspection }> => {
    if (edits.length > 1000) return { error: "Demasiados cambios." };
    const target = await mappingTarget(ctx, url, campaignId);
    if ("error" in target) return { error: target.error };
    let result: Awaited<ReturnType<typeof applyFix>>;
    try {
      result = await applyFix({ ...target, selection: chosen }, csvHash, edits);
    } catch (error) {
      console.error("QA Visual: no se pudo corregir el CSV", error);
      return {
        error:
          "No se pudo corregir el CSV. Revisá la conexión con Google Drive e intentá de nuevo.",
      };
    }
    const { csv, previousVersion, ...response } = result;
    if (!csv || !previousVersion) return response;
    await ctx.runMutation(internal.qaVisual.csvEdits.record, {
      ...(target.campaign ? { campaignId: target.campaign._id } : {}),
      driveFolderId:
        target.campaign?.driveFolderId ??
        target.url.split("/folders/")[1]?.split(/[/?]/)[0] ??
        "",
      csvFileId: csv.id,
      csvName: csv.name,
      previousVersion,
      ...(csv.version ? { newVersion: csv.version } : {}),
      edits,
      ...(model && edits.some((e) => e.origin === "ai") ? { model } : {}),
    });
    // Drive listing can briefly lag behind PATCH; retry until the new version is visible.
    let inspection: FolderInspection | undefined;
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt) await new Promise((resolve) => setTimeout(resolve, 600));
      inspection = await inspectDriveFolder(
        target.url,
        chosen,
        target.excluded,
        target.overrides,
        target.sources,
      ).catch(() => undefined);
      if (
        inspection &&
        "folder" in inspection &&
        inspection.mapping?.status === "ready" &&
        inspection.mapping.csv.version !== previousVersion
      )
        break;
    }
    if (target.campaign)
      await rememberCheck(ctx, target.campaign._id, inspection);
    return { ...response, inspection };
  },
});

/**
 * «Son lo mismo»: approves that the CSV and the matrix values of a piece are equivalent, for
 * every piece of the campaign or only for that piece. Never for other campaigns. Verified
 * before saving; files untouched.
 */
export const approveEquivalence = action({
  args: {
    campaignId: v.id("qaVisualCampaigns"),
    ...selection,
    piece: v.string(),
    order: v.string(),
    /** `campaign`: every piece of this campaign; `piece`: only this piece. */
    scope: v.union(v.literal("campaign"), v.literal("piece")),
    equivalences: v.array(equivalence),
  },
  handler: async (
    ctx,
    { campaignId, piece, order, scope, equivalences, ...chosen },
  ): Promise<{ error?: string; inspection?: FolderInspection }> => {
    if (!equivalences.length || equivalences.length > 5)
      return { error: "La equivalencia no es válida." };
    const target = await mappingTarget(ctx, undefined, campaignId);
    if ("error" in target) return { error: target.error };
    try {
      const checked = await checkEquivalences(
        { ...target, selection: chosen },
        piece,
        order,
        equivalences as Equivalence[],
        scope === "piece",
      );
      if (checked.error) return checked;
    } catch (error) {
      console.error("QA Visual: no se pudo verificar la equivalencia", error);
      return { error: connectionError };
    }
    await ctx.runMutation(internal.qaVisual.equivalences.record, {
      campaignId,
      scope,
      piece,
      items: equivalences,
    });
    const overrides = await ctx.runQuery(
      internal.qaVisual.equivalences.forCampaign,
      { campaignId },
    );
    const inspection = await inspectDriveFolder(
      target.url,
      chosen,
      target.excluded,
      overrides,
      target.sources,
    ).catch(() => undefined);
    await rememberCheck(ctx, campaignId, inspection);
    return { ...(inspection ? { inspection } : {}) };
  },
});
