"use node";

import { v } from "convex/values";
import { internalAction } from "../_generated/server";
import { driveContentUrl, driveToken, getDriveFile, imageLimit, isCampaignFolder, isInsideFolder, videoLimit } from "./driveClient";
import { imageMime } from "./driveSource.node";
import { isVideoMime } from "./model/media";

export const authorizeMedia = internalAction({
  args: {
    driveFolderId: v.string(),
    /** Pieces folder chosen by the user; otherwise DESPLIEGUE or VISUALES under the campaign. */
    deploymentFolderId: v.optional(v.string()),
    id: v.string(),
    version: v.string(),
  },
  handler: async (_ctx, { driveFolderId, deploymentFolderId, id, version }) => {
    const file = await getDriveFile(id);
    const parentId = file?.parents?.[0];
    if (!file || file.trashed || file.version !== version || !parentId) return null;
    let authorized = deploymentFolderId
      ? await isInsideFolder(file, deploymentFolderId)
      : false;
    if (!authorized) {
      // Fallback: walk up to check whether any ancestor is a DESPLIEGUE/VISUALES folder under driveFolderId.
      let currentId: string | undefined = parentId;
      for (let depth = 0; depth < 6 && currentId; depth++) {
        const folder = await getDriveFile(currentId);
        if (!folder || folder.trashed) break;
        if (
          isCampaignFolder(folder, "DESPLIEGUE") &&
          folder.parents?.includes(driveFolderId)
        ) {
          authorized = true;
          break;
        }
        currentId = folder.parents?.[0];
      }
    }
    if (!authorized) return null;

    const mime = imageMime(file);
    const size = Number(file.size);
    const limit = isVideoMime(mime) ? videoLimit : imageLimit;
    if (!mime || !Number.isSafeInteger(size) || size <= 0 || size > limit) return null;
    return { url: driveContentUrl(file.id), token: await driveToken(), mime, size };
  },
});
