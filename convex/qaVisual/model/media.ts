/** Shared media-type helpers for QA Visual (images, animated GIFs, and videos). */

export type MediaKind = "image" | "gif" | "video";

export const VIDEO_MIMES = new Set([
  "video/mp4",
  "video/quicktime",
  "video/webm",
]);

export const GIF_MIMES = new Set(["image/gif"]);

export const IMAGE_MIMES = new Set(["image/png", "image/jpeg"]);

export function isVideoMime(mime?: string | null): boolean {
  return Boolean(mime && VIDEO_MIMES.has(mime.toLowerCase()));
}

export function isGifMime(mime?: string | null): boolean {
  return Boolean(mime && GIF_MIMES.has(mime.toLowerCase()));
}

export function isVideoFileName(name: string): boolean {
  return /\.(mp4|mov|webm)$/i.test(name);
}

export function isGifFileName(name: string): boolean {
  return /\.gif$/i.test(name);
}

export function mediaKindOf(
  fileName: string,
  mimeType?: string | null,
): MediaKind {
  if (isVideoMime(mimeType) || isVideoFileName(fileName)) return "video";
  if (isGifMime(mimeType) || isGifFileName(fileName)) return "gif";
  return "image";
}

/** Formats seconds into m:ss (e.g. 4 -> "0:04", 65 -> "1:05"). */
export function formatTimestamp(sec: number): string {
  const clamped = Math.max(0, Math.floor(sec));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}
