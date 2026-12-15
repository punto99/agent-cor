import { createHash } from "node:crypto";
import sharp from "sharp";
import {
  downloadDriveFile,
  driveToken,
  getDriveFile,
  imageLimit,
  isInsideFolder,
  videoLimit,
  type DriveFile,
} from "./driveClient";
import { imageMime } from "./driveSource.node";
import { isGifMime, isVideoMime } from "./model/media";

/** Fetches Drive's pre-generated video thumbnail when available; returns null on failure. */
async function fetchDriveVideoThumbnail(
  file: DriveFile,
): Promise<Buffer | null> {
  if (!file.thumbnailLink) return null;
  try {
    const token = await driveToken();
    // Request a larger thumbnail than Drive's tiny default (=s220).
    const url = file.thumbnailLink.replace(/=s\d+$/, "=s800");
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) return null;
    const buf = Buffer.from(await response.arrayBuffer());
    return buf.length > 0 ? buf : null;
  } catch {
    return null;
  }
}

async function placeholderWebp(width: number, height: number): Promise<Buffer> {
  const w = Math.max(64, Math.min(640, width || 320));
  const h = Math.max(64, Math.min(640, height || 320));
  return sharp({
    create: {
      width: w,
      height: h,
      channels: 4,
      background: { r: 24, g: 27, b: 36, alpha: 1 },
    },
  })
    .webp({ quality: 75 })
    .toBuffer();
}

export async function prepareDriveImage(
  folderId: string,
  id: string,
  version: string,
  expectedMd5?: string,
) {
  const file = await getDriveFile(id);
  // Google Drive bumps `file.version` asynchronously after an upload (thumbnails, metadata)
  // without changing the bytes; accept the file when its md5Checksum still matches.
  const matchesContent =
    Boolean(expectedMd5) &&
    Boolean(file?.md5Checksum) &&
    file!.md5Checksum === expectedMd5;
  const mime = file ? imageMime(file) : null;
  if (
    !file ||
    file.trashed ||
    (file.version !== version && !matchesContent) ||
    !mime ||
    !(await isInsideFolder(file, folderId))
  )
    throw new Error("La pieza cambió o ya no está en DESPLIEGUE.");

  // Videos (.mp4, .mov, .webm): store original video for streaming + Gemini, WebP thumbnails for grids.
  if (isVideoMime(mime)) {
    const original = await downloadDriveFile(file, videoLimit);
    const metaW = file.videoMediaMetadata?.width ?? 0;
    const metaH = file.videoMediaMetadata?.height ?? 0;
    const durationMs = Number(file.videoMediaMetadata?.durationMillis ?? 0);
    const durationSec =
      Number.isFinite(durationMs) && durationMs > 0
        ? Math.round((durationMs / 1000) * 10) / 10
        : undefined;
    const thumbSource = await fetchDriveVideoThumbnail(file);
    let thumbnail: Buffer;
    let preview: Buffer;
    let width = metaW;
    let height = metaH;
    if (thumbSource) {
      const thumbImg = sharp(thumbSource, { limitInputPixels: 32_000_000 });
      const meta = await thumbImg.metadata().catch(() => undefined);
      if (!width && meta?.width) width = meta.width;
      if (!height && meta?.height) height = meta.height;
      thumbnail = await thumbImg
        .clone()
        .rotate()
        .resize({ width: 192, height: 192, fit: "inside", withoutEnlargement: true })
        .webp({ quality: 75 })
        .toBuffer();
      preview = await thumbImg
        .clone()
        .rotate()
        .resize({ width: 640, height: 640, fit: "inside", withoutEnlargement: true })
        .webp({ quality: 80 })
        .toBuffer();
    } else {
      thumbnail = await placeholderWebp(192, 192);
      preview = await placeholderWebp(width || 360, height || 360);
    }
    const ext = file.name.split(".").at(-1)?.toLowerCase() || "mp4";
    return {
      bytes: Uint8Array.from(original).buffer,
      analysisMime: mime,
      thumbnail: Uint8Array.from(thumbnail).buffer,
      preview: Uint8Array.from(preview).buffer,
      snapshot: {
        hash: createHash("sha256").update(original).digest("hex"),
        width,
        height,
        format: ext,
        mediaType: mime,
        ...(durationSec !== undefined ? { durationSec } : {}),
      },
    };
  }

  // GIFs: preserve original animated GIF for viewer/analysis, static WebP for fast thumbnails.
  if (isGifMime(mime)) {
    const original = await downloadDriveFile(file, imageLimit);
    const image = sharp(original, { limitInputPixels: 32_000_000 });
    const meta = await image.metadata();
    const width = meta.width ?? 0;
    const height = meta.pageHeight ?? meta.height ?? 0;
    if (!width || !height)
      throw new Error("La pieza no es un GIF compatible.");
    const totalDelayMs = (meta.delay ?? []).reduce((a, b) => a + b, 0);
    const durationSec =
      totalDelayMs > 0 ? Math.round((totalDelayMs / 1000) * 10) / 10 : undefined;
    const firstFrame = sharp(original, { page: 0, limitInputPixels: 32_000_000 });
    const thumbnail = await firstFrame
      .clone()
      .resize({ width: 192, height: 192, fit: "inside", withoutEnlargement: true })
      .webp({ quality: 75 })
      .toBuffer();
    const preview = await firstFrame
      .clone()
      .resize({ width: 640, height: 640, fit: "inside", withoutEnlargement: true })
      .webp({ quality: 80 })
      .toBuffer();
    return {
      bytes: Uint8Array.from(original).buffer,
      analysisMime: "image/gif",
      thumbnail: Uint8Array.from(thumbnail).buffer,
      preview: Uint8Array.from(preview).buffer,
      snapshot: {
        hash: createHash("sha256").update(original).digest("hex"),
        width,
        height,
        format: "gif",
        mediaType: "image/gif",
        ...(durationSec !== undefined ? { durationSec } : {}),
      },
    };
  }

  // Static PNG / JPEG (existing pipeline — unchanged).
  const original = await downloadDriveFile(file, imageLimit);
  const image = sharp(original, { limitInputPixels: 32_000_000 });
  const { width, height, format, orientation } = await image.metadata();
  if (!width || !height || (format !== "png" && format !== "jpeg"))
    throw new Error("La pieza no es una imagen compatible.");
  const render = (size: number, quality: number) =>
    image.clone().rotate()
      .resize({ width: size, height: size, fit: "inside", withoutEnlargement: true })
      .flatten({ background: "#ffffff" })
      .jpeg({ quality })
      .toBuffer();
  let bytes = await render(2000, 92);
  if (bytes.length > 900_000) bytes = await render(1800, 86);
  if (bytes.length > 950_000) bytes = await render(1400, 78);
  if (bytes.length > 1_000_000) throw new Error("La vista de análisis supera el tamaño admitido.");
  const thumbnail = await image.clone().rotate()
    .resize({ width: 192, height: 192, fit: "inside", withoutEnlargement: true })
    .webp({ quality: 75 })
    .toBuffer();
  const preview = await image.clone().rotate()
    .resize({ width: 640, height: 640, fit: "inside", withoutEnlargement: true })
    .webp({ quality: 80 })
    .toBuffer();
  const swapped = orientation !== undefined && orientation >= 5;
  return {
    bytes: Uint8Array.from(bytes).buffer,
    analysisMime: "image/jpeg",
    thumbnail: Uint8Array.from(thumbnail).buffer,
    preview: Uint8Array.from(preview).buffer,
    snapshot: {
      hash: createHash("sha256").update(original).digest("hex"),
      width: swapped ? height : width,
      height: swapped ? width : height,
      format,
    },
  };
}
