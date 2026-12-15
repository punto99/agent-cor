"use node";

import sharp from "sharp";

const GEMINI_API_BASE = "https://generativelanguage.googleapis.com";
const MAX_INLINE_VIDEO_BYTES = 18 * 1024 * 1024;
const MAX_GIF_KEYFRAMES = 6;

export function shouldUseGeminiFileApi(bytesLength: number): boolean {
  return bytesLength > MAX_INLINE_VIDEO_BYTES;
}

function geminiApiKey(): string {
  const key =
    process.env.GOOGLE_GENERATIVE_AI_API_KEY ||
    process.env.GEMINI_API_KEY ||
    "";
  if (!key) throw new Error("Falta GOOGLE_GENERATIVE_AI_API_KEY para subir videos a Gemini.");
  return key;
}

/**
 * Uploads a video (>18 MB) to the Gemini Files API, waits until state === ACTIVE,
 * and returns its URI + resource name so the caller can delete it in `finally`.
 */
export async function uploadVideoToGemini(
  bytes: Uint8Array,
  mediaType: string,
  displayName: string,
  signal: AbortSignal,
): Promise<{ uri: string; name: string }> {
  const key = geminiApiKey();
  const startRes = await fetch(
    `${GEMINI_API_BASE}/upload/v1beta/files?key=${encodeURIComponent(key)}`,
    {
      method: "POST",
      headers: {
        "X-Goog-Upload-Protocol": "resumable",
        "X-Goog-Upload-Command": "start",
        "X-Goog-Upload-Header-Content-Length": String(bytes.byteLength),
        "X-Goog-Upload-Header-Content-Type": mediaType,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ file: { display_name: displayName.slice(0, 120) } }),
      signal,
    },
  );
  if (!startRes.ok) {
    throw new Error(`Gemini Files API start HTTP ${startRes.status}`);
  }
  const uploadUrl = startRes.headers.get("x-goog-upload-url");
  if (!uploadUrl) {
    throw new Error("Gemini Files API no devolvió x-goog-upload-url");
  }

  const uploadRes = await fetch(uploadUrl, {
    method: "POST",
    headers: {
      "Content-Length": String(bytes.byteLength),
      "X-Goog-Upload-Offset": "0",
      "X-Goog-Upload-Command": "upload, finalize",
    },
    body: Buffer.from(bytes),
    signal,
  });
  if (!uploadRes.ok) {
    throw new Error(`Gemini Files API upload HTTP ${uploadRes.status}`);
  }
  const uploaded = (await uploadRes.json()) as {
    file?: { name?: string; uri?: string; state?: string };
  };
  const name = uploaded.file?.name;
  const uri = uploaded.file?.uri;
  if (!name || !uri) {
    throw new Error("Gemini Files API no devolvió el archivo subido.");
  }

  // Wait until Gemini finishes processing the video (typically 2-10s for short ads).
  let state = uploaded.file?.state ?? "PROCESSING";
  const deadline = Date.now() + 60_000;
  while (state === "PROCESSING" && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 2_000));
    const checkRes = await fetch(
      `${GEMINI_API_BASE}/v1beta/${name}?key=${encodeURIComponent(key)}`,
      { signal },
    );
    if (!checkRes.ok) break;
    const info = (await checkRes.json()) as { state?: string };
    state = info.state ?? "ACTIVE";
  }
  if (state !== "ACTIVE") {
    await deleteGeminiFile(name).catch(() => {});
    throw new Error(`El video no quedó listo en Gemini (estado: ${state}).`);
  }
  return { uri, name };
}

export async function deleteGeminiFile(name: string): Promise<void> {
  const key =
    process.env.GOOGLE_GENERATIVE_AI_API_KEY ||
    process.env.GEMINI_API_KEY ||
    "";
  if (!key) return;
  await fetch(
    `${GEMINI_API_BASE}/v1beta/${name}?key=${encodeURIComponent(key)}`,
    { method: "DELETE", signal: AbortSignal.timeout(10_000) },
  ).catch(() => {});
}

export type GifKeyframe = {
  image: Uint8Array;
  timestampSec: number;
};

/**
 * Extracts up to 6 evenly spaced JPEG keyframes from a GIF with approximate timestamps.
 * Works for both single-frame and animated GIFs without needing external binaries.
 */
export async function extractGifKeyframes(
  bytes: Uint8Array,
): Promise<GifKeyframe[]> {
  const buf = Buffer.from(bytes);
  const meta = await sharp(buf, { limitInputPixels: 32_000_000 }).metadata();
  const totalPages = Math.max(1, meta.pages ?? 1);
  const delays = meta.delay ?? [];

  // Build cumulative timestamp (in seconds) for each page.
  const pageTimes: number[] = [];
  let accMs = 0;
  for (let i = 0; i < totalPages; i++) {
    pageTimes.push(Math.round((accMs / 1000) * 10) / 10);
    accMs += delays[i] ?? 100;
  }

  const indices: number[] = [];
  if (totalPages <= MAX_GIF_KEYFRAMES) {
    for (let i = 0; i < totalPages; i++) indices.push(i);
  } else {
    for (let i = 0; i < MAX_GIF_KEYFRAMES; i++) {
      indices.push(
        Math.round((i * (totalPages - 1)) / (MAX_GIF_KEYFRAMES - 1)),
      );
    }
  }
  const uniqueIndices = [...new Set(indices)];
  const frames: GifKeyframe[] = [];
  for (const page of uniqueIndices) {
    const jpeg = await sharp(buf, { page, limitInputPixels: 32_000_000 })
      .resize({ width: 1600, height: 1600, fit: "inside", withoutEnlargement: true })
      .flatten({ background: "#ffffff" })
      .jpeg({ quality: 85 })
      .toBuffer();
    frames.push({
      image: new Uint8Array(jpeg),
      timestampSec: pageTimes[page] ?? 0,
    });
  }
  return frames;
}
