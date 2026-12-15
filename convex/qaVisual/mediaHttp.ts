import type { Id } from "../_generated/dataModel";
import { v } from "convex/values";
import { internal } from "../_generated/api";
import {
  httpAction,
  internalAction,
  type ActionCtx,
} from "../_generated/server";
import type { DriveInspection } from "./driveAnalysis";
import { variantMime, type ImageVariant } from "./imageCopies";

const headers = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
};

async function openDriveImage(
  ctx: ActionCtx,
  fileArgs: {
    driveFolderId: string;
    deploymentFolderId?: string;
    id: string;
    version: string;
  },
): Promise<Response> {
  const file = await ctx.runAction(
    internal.qaVisual.drive.authorizeMedia,
    fileArgs,
  );
  if (!file) return new Response(null, { status: 404, headers });
  const image = await fetch(file.url, {
    headers: { Authorization: `Bearer ${file.token}` },
    signal: AbortSignal.timeout(30_000),
  });
  if (image.status === 404) return new Response(null, { status: 404, headers });
  const length = image.headers.get("Content-Length");
  if (
    !image.ok ||
    !image.body ||
    (length !== null && Number(length) !== file.size)
  )
    return new Response(null, { status: 502, headers });
  return new Response(image.body, {
    headers: { ...headers, "Content-Type": file.mime },
  });
}

// Prepared images are immutable per creative version, so the browser may keep them.
const immutable = {
  "Cache-Control": "private, max-age=31536000, immutable",
  "X-Content-Type-Options": "nosniff",
};

const isVariant = (value: string | null): value is ImageVariant =>
  value === "thumbnail" || value === "preview" || value === "analysis";

/** Immutable stored media: ETag for 304, plus HTTP Range (206) so videos stream and seek smoothly. */
async function storedImage(
  ctx: ActionCtx,
  request: Request,
  storageId: Id<"_storage"> | null,
  variant: ImageVariant,
) {
  if (!storageId) return new Response(null, { status: 404, headers });
  const etag = `"${storageId}"`;
  if (request.headers.get("If-None-Match") === etag)
    return new Response(null, { status: 304, headers: { ...immutable, ETag: etag } });
  const blob = await ctx.storage.get(storageId);
  if (!blob) return new Response(null, { status: 404, headers });
  const contentType = blob.type || variantMime(variant);
  const rangeHeader = request.headers.get("Range");
  if (rangeHeader && blob.size > 0) {
    const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
    if (match) {
      const total = blob.size;
      const start = match[1] ? Number(match[1]) : Math.max(0, total - Number(match[2] || 0));
      const end = match[2] ? Math.min(total - 1, Number(match[2])) : total - 1;
      if (Number.isFinite(start) && Number.isFinite(end) && start >= 0 && start <= end && end < total) {
        const chunk = blob.slice(start, end + 1, contentType);
        return new Response(chunk, {
          status: 206,
          headers: {
            ...immutable,
            ETag: etag,
            "Content-Type": contentType,
            "Accept-Ranges": "bytes",
            "Content-Range": `bytes ${start}-${end}/${total}`,
            "Content-Length": String(chunk.size),
          },
        });
      }
    }
  }
  return new Response(blob, {
    headers: {
      ...immutable,
      ETag: etag,
      "Content-Type": contentType,
      "Accept-Ranges": "bytes",
      "Content-Length": String(blob.size),
    },
  });
}

export const driveMedia = httpAction(async (ctx, request) => {
  const params = new URL(request.url).searchParams;
  // Client portal image (§23.6): access is checked against the delivered item.
  const itemId = params.get("item");
  const itemVariant = params.get("variant");
  if (itemId && isVariant(itemVariant)) {
    if (itemId.length > 64) return new Response(null, { status: 404, headers });
    const storageId = await ctx
      .runQuery(internal.qaVisual.clientPortal.itemMedia, {
        itemId,
        variant: itemVariant,
      })
      .catch(() => null);
    return storedImage(ctx, request, storageId, itemVariant);
  }
  // Voice comment playback for internal reviewers and, when visible, for the client.
  const audioId = params.get("audio");
  if (audioId) {
    if (audioId.length > 64) return new Response(null, { status: 404, headers });
    const audio = await ctx
      .runQuery(internal.qaVisual.audio.audioMedia, { commentId: audioId })
      .catch(() => null);
    const blob = audio && (await ctx.storage.get(audio.storageId));
    return blob
      ? new Response(blob, {
          headers: { ...immutable, "Content-Type": audio.mimeType },
        })
      : new Response(null, { status: 404, headers });
  }
  const campaignId = params.get("campaign");
  const creativeVersion = params.get("version");
  const requestedVariant = params.get("variant");
  if (campaignId && creativeVersion && isVariant(requestedVariant)) {
    const storageId = await ctx
      .runQuery(internal.qaVisual.imageCopies.versionMedia, {
        campaignId: campaignId as Id<"qaVisualCampaigns">,
        pieceVersionId: creativeVersion as Id<"qaVisualPieceVersions">,
        variant: requestedVariant,
      })
      .catch(() => null);
    return storedImage(ctx, request, storageId, requestedVariant);
  }
  const id = params.get("id");
  const version = params.get("v");
  if (
    !campaignId ||
    campaignId.length > 128 ||
    !id ||
    !/^[a-zA-Z0-9_-]{1,150}$/.test(id) ||
    !version ||
    !/^\d{1,30}$/.test(version)
  )
    return new Response(null, { status: 404, headers });

  const variant = params.get("variant");
  if (variant === "thumbnail" || variant === "analysis") {
    const storageId = await ctx
      .runQuery(internal.qaVisual.imageCopies.mediaStorage, {
        campaignId,
        id,
        version,
        variant,
      })
      .catch(() => null);
    const image = storageId && (await ctx.storage.get(storageId));
    return image
      ? new Response(image, {
          headers: {
            ...headers,
            "Content-Type":
              variant === "analysis" ? "image/jpeg" : "image/webp",
          },
        })
      : new Response(null, { status: 404, headers });
  }

  if (variant !== null) return new Response(null, { status: 404, headers });
  const campaign = await ctx
    .runQuery(internal.qaVisual.campaigns.getActive, { campaignId })
    .catch(() => null);
  if (!campaign) return new Response(null, { status: 404, headers });

  try {
    return await openDriveImage(ctx, {
      driveFolderId: campaign.driveFolderId,
      deploymentFolderId: campaign.sourceSelection?.deploymentFolderId,
      id,
      version,
    });
  } catch (error) {
    console.error(
      "QA Visual: no se pudo abrir la imagen de Google Drive",
      error,
    );
    return new Response(null, { status: 502, headers });
  }
});

type ProbeResult = Omit<DriveInspection, "sampleFile"> & {
  viewer: { mime: string | null; bytes: number };
};

export const probe = internalAction({
  args: { folderUrl: v.string() },
  handler: async (ctx, { folderUrl }): Promise<ProbeResult> => {
    const { sampleFile, ...result } = await ctx.runAction(
      internal.qaVisual.driveAnalysis.inspectCampaign,
      { folderUrl },
    );
    const { bytes: expectedBytes, ...fileArgs } = sampleFile;
    const image = await openDriveImage(ctx, fileArgs);
    if (!image.ok)
      throw new Error(
        `El visor no pudo leer la imagen de Drive (HTTP ${image.status}).`,
      );
    const imageBytes = (await image.arrayBuffer()).byteLength;
    if (imageBytes !== expectedBytes)
      throw new Error("El visor recibió una imagen incompleta.");
    return {
      ...result,
      viewer: { mime: image.headers.get("Content-Type"), bytes: imageBytes },
    };
  },
});
