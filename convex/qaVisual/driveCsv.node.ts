"use node";

import { createHash } from "node:crypto";
import type { QaFile, QaPieceFile } from "../../app/lib/qa-visual/source";
import { productionByPiece } from "./model/productionCsv";
import { pieceKey } from "./model/normalize";
import type { MappingImage } from "./model/mapping";
import { parseClientMatrix } from "./clientMatrix.node";
import {
  csvLimit,
  downloadDriveFile,
  imageLimit,
  matrixLimit,
  videoLimit,
  type DriveFile,
} from "./driveClient";
import { isVideoMime } from "./model/media";

export function toQaFile(file: DriveFile): QaFile {
  return {
    name: file.name,
    bytes: Number(file.size ?? 0),
    updatedAt: Date.parse(file.modifiedTime ?? "") || 0,
  };
}

export function imageMime(file: DriveFile) {
  if (
    ["image/png", "image/jpeg"].includes(file.mimeType) &&
    /\.png$/i.test(file.name)
  )
    return "image/png";
  if (
    ["image/png", "image/jpeg"].includes(file.mimeType) &&
    /\.jpe?g$/i.test(file.name)
  )
    return "image/jpeg";
  if (file.mimeType === "image/gif" && /\.gif$/i.test(file.name))
    return "image/gif";
  if (
    (file.mimeType === "video/mp4" || file.mimeType === "application/mp4") &&
    /\.mp4$/i.test(file.name)
  )
    return "video/mp4";
  if (
    (file.mimeType === "video/quicktime" || file.mimeType === "video/mov") &&
    /\.mov$/i.test(file.name)
  )
    return "video/quicktime";
  if (file.mimeType === "video/webm" && /\.webm$/i.test(file.name))
    return "video/webm";
  return null;
}

export class DriveFolderError extends Error {
  constructor(
    message: string,
    readonly code?: "sources" | "csv_missing",
  ) {
    super(message);
  }
}

/** The matrix as it is read for the mapping (without its bytes). */
export type ParsedMatrix = Omit<
  Awaited<ReturnType<typeof parseClientMatrix>>,
  "bytes"
>;

/**
 * Where the mapping reads the CSV and the matrix from. `driveSources` downloads them every
 * time; a campaign uses `campaignSources` (sourceCache.node.ts), which keeps each Drive
 * version in Convex and only downloads a version it has not seen.
 */
export type SourceCache = {
  csvBytes(file: DriveFile): Promise<Buffer>;
  matrix(file: DriveFile): Promise<ParsedMatrix>;
  /** The CSV QA Visual just wrote: its new version does not have to be downloaded. */
  rememberCsv(file: DriveFile, bytes: Buffer): Promise<void>;
};

export const driveSources: SourceCache = {
  csvBytes: (file) => downloadDriveFile(file, csvLimit),
  matrix: async (file) => {
    const { bytes: _, ...matrix } = await loadDriveMatrix(file);
    return matrix;
  },
  rememberCsv: async () => {},
};

/** Mapping check and CSV repair (§5.5): reading side. */
export type CsvEncoding = "utf-8" | "windows-1252";

export function decodeCsv(bytes: Buffer): {
  text: string;
  encoding: CsvEncoding;
} {
  try {
    // ignoreBOM keeps the BOM in the text, so writing it back keeps the same bytes.
    return {
      text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
        bytes,
      ),
      encoding: "utf-8",
    };
  } catch {
    return {
      text: new TextDecoder("windows-1252").decode(bytes),
      encoding: "windows-1252",
    };
  }
}

let cp1252: Map<string, number> | undefined;
export function encodeCsv(text: string, encoding: CsvEncoding) {
  if (encoding === "utf-8") return Buffer.from(text, "utf8");
  if (!cp1252) {
    const decoder = new TextDecoder("windows-1252");
    cp1252 = new Map(
      Array.from({ length: 256 }, (_, byte) => [
        decoder.decode(Uint8Array.of(byte)),
        byte,
      ]),
    );
  }
  const bytes = Buffer.alloc(text.length);
  for (let i = 0; i < text.length; i++) {
    const byte = cp1252.get(text[i]);
    if (byte === undefined)
      throw new Error(
        `El CSV usa Windows-1252 y «${text[i]}» no se puede escribir en esa codificación.`,
      );
    bytes[i] = byte;
  }
  return bytes;
}

/**
 * Unique images in DESPLIEGUE for the mapping panel: Drive allows two files with the same
 * name, which would otherwise emit duplicate edits for the same CSV cell.
 */
export const pieceImages = (files: DriveFile[]): MappingImage[] => {
  const seen = new Set<string>();
  const unique: MappingImage[] = [];
  for (const file of files) {
    if (!file.version || !imageMime(file)) continue;
    const key = pieceKey(file.name);
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push({
      name: file.name,
      width: file.imageMediaMetadata?.width ?? file.videoMediaMetadata?.width,
      height:
        file.imageMediaMetadata?.height ?? file.videoMediaMetadata?.height,
    });
  }
  return unique;
};

/**
 * Hash of the content of the CSV. The panel sends back the one it showed and a change is
 * refused if the content changed; the Drive version is not used because Drive also changes
 * it for permissions, a rename or a move.
 */
export const contentHash = (bytes: Buffer) =>
  createHash("sha256").update(bytes).digest("hex");

export async function loadDriveCsv(csv: DriveFile) {
  const bytes = await downloadDriveFile(csv, csvLimit);
  return parseDriveCsv(bytes);
}

export function parseDriveCsv(bytes: Buffer) {
  let text: string, encodingNotice: string | undefined;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    text = new TextDecoder("windows-1252").decode(bytes);
    encodingNotice =
      "El CSV usa Windows-1252; se convirtió a UTF-8 para interpretar sus datos.";
  }
  return { bytes, production: productionByPiece(text), encodingNotice };
}

export async function loadDriveMatrix(matrix: DriveFile) {
  return parseClientMatrix(
    matrix.name,
    await downloadDriveFile(matrix, matrixLimit),
  );
}

export async function deploymentPieces(files: DriveFile[]) {
  const pieces: QaPieceFile[] = [];
  // Same-name files are kept (§6.1): the oldest keeps the base identity.
  const images = files
    .filter((file) => file.version && imageMime(file))
    .sort(
      (a, b) =>
        a.name.localeCompare(b.name, "es") ||
        (Date.parse(a.createdTime ?? "") || 0) -
          (Date.parse(b.createdTime ?? "") || 0) ||
        a.id.localeCompare(b.id),
    );
  if (images.length > 1000)
    throw new DriveFolderError("La campaña supera el límite de 1000 piezas.");
  for (const file of images) {
    if (!file.version) continue;
    const mime = imageMime(file);
    const limit = isVideoMime(mime) ? videoLimit : imageLimit;
    const contentHashValue =
      file.md5Checksum ??
      (Number(file.size) > limit
        ? `oversized:${file.id}:${file.version}`
        : undefined) ??
      createHash("sha256")
        .update(await downloadDriveFile(file, limit))
        .digest("hex");
    pieces.push({
      ...toQaFile(file),
      createdAt: Date.parse(file.createdTime ?? "") || 0,
      mimeType: mime ?? file.mimeType,
      driveId: file.id,
      driveVersion: file.version,
      contentHash: contentHashValue,
    });
  }

  return pieces;
}
