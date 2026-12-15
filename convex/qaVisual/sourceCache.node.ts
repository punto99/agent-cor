import { createHash } from "node:crypto";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import type { ActionCtx } from "../_generated/server";
import { parseClientMatrix } from "./clientMatrix.node";
import {
  csvLimit,
  downloadDriveFile,
  matrixLimit,
  type DriveFile,
} from "./driveClient";
import {
  parseDriveCsv,
  type ParsedMatrix,
  type SourceCache,
} from "./driveSource.node";
import { PARSER_VERSION } from "./model/contracts";

type Kind = "excel" | "csv";
type Entry = {
  kind: Kind;
  file: DriveFile;
  bytes: Buffer;
  parsed: unknown;
  saved?: boolean;
};

const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const blob = (bytes: Buffer | string, type: string) =>
  new Blob([typeof bytes === "string" ? bytes : Uint8Array.from(bytes)], {
    type,
  });
/** The import's parsed form of each kind, so the import of the campaign reuses it. */
async function parse(kind: Kind, file: DriveFile, bytes: Buffer) {
  if (kind === "excel") {
    const { bytes: _, ...matrix } = await parseClientMatrix(file.name, bytes);
    return matrix;
  }
  const { bytes: _, ...csv } = parseDriveCsv(bytes);
  return csv;
}

/**
 * The CSV and the matrix of a campaign (or a draft), read once per content (§5.5). Each
 * version is kept in `qaVisualSourceFiles` with its bytes and its parsed form; a new Drive
 * version with the same content (Drive md5) reuses the stored copy, because Drive also changes
 * the version for permissions, a rename or a move. The listing of the folder still comes from
 * Drive, so a file changed in Drive is noticed. Without
 * a campaign yet (the first check of a new folder), what is read waits in memory and is saved
 * by `attach` when the draft is created.
 */
export function campaignSources(
  ctx: ActionCtx,
  campaignId?: Id<"qaVisualCampaigns">,
) {
  let target = campaignId;
  const memory = new Map<string, Promise<Entry>>();
  // The same content is the same entry, whatever its Drive version.
  const keyOf = (file: DriveFile) =>
    `${file.id}:${file.md5Checksum ? `md5:${file.md5Checksum}` : file.version}`;

  async function save(entry: Entry) {
    if (!target || entry.saved || !entry.file.version) return;
    entry.saved = true;
    const stored: Id<"_storage">[] = [];
    try {
      const storageId = await ctx.storage.store(
        blob(entry.bytes, entry.file.mimeType || "application/octet-stream"),
      );
      stored.push(storageId);
      const parsedId = await ctx.storage.store(
        blob(JSON.stringify(entry.parsed), "application/json"),
      );
      stored.push(parsedId);
      await ctx.runMutation(internal.qaVisual.sourceFiles.remember, {
        campaignId: target,
        kind: entry.kind,
        driveFileId: entry.file.id,
        driveVersion: entry.file.version,
        ...(entry.file.md5Checksum ? { md5: entry.file.md5Checksum } : {}),
        sha256: sha(entry.bytes),
        name: entry.file.name,
        mimeType: entry.file.mimeType,
        bytes: entry.bytes.length,
        modifiedAt: Date.parse(entry.file.modifiedTime ?? "") || 0,
        storageId,
        parsedId,
        parserVersion: String(PARSER_VERSION),
      });
    } catch (error) {
      // The copy is only a cache: the panel works without it.
      console.warn("QA Visual: no se pudo guardar la fuente", error);
      await Promise.all(stored.map((id) => ctx.storage.delete(id))).catch(
        () => undefined,
      );
    }
  }

  async function read(kind: Kind, file: DriveFile): Promise<Entry> {
    if (target && file.version) {
      const byVersion = await ctx
        .runQuery(internal.qaVisual.sourceFiles.find, {
          campaignId: target,
          driveFileId: file.id,
          driveVersion: file.version,
        })
        .catch(() => null);
      const known =
        byVersion ??
        (file.md5Checksum
          ? await ctx
              .runQuery(internal.qaVisual.sourceFiles.findContent, {
                campaignId: target,
                driveFileId: file.id,
                md5: file.md5Checksum,
              })
              .catch(() => null)
          : null);
      const stored =
        known && (await ctx.storage.get(known.storageId).catch(() => null));
      if (known && stored) {
        const bytes = Buffer.from(await stored.arrayBuffer());
        const parsedBlob =
          known.parsedId && known.parserVersion === String(PARSER_VERSION)
            ? await ctx.storage.get(known.parsedId)
            : null;
        // Only the matrix needs its parsed form here; the CSV is read from its bytes.
        const parsed =
          kind === "excel"
            ? parsedBlob
              ? JSON.parse(await parsedBlob.text())
              : await parse(kind, file, bytes)
            : undefined;
        return { kind, file, bytes, parsed, saved: true };
      }
    }
    const bytes = await downloadDriveFile(
      file,
      kind === "excel" ? matrixLimit : csvLimit,
    );
    const entry: Entry = {
      kind,
      file,
      bytes,
      parsed: await parse(kind, file, bytes),
    };
    await save(entry);
    return entry;
  }

  function load(kind: Kind, file: DriveFile) {
    const key = keyOf(file);
    let entry = memory.get(key);
    if (!entry) {
      entry = read(kind, file);
      memory.set(key, entry);
      entry.catch(() => memory.delete(key));
    }
    return entry;
  }

  const cache: SourceCache & {
    attach(id: Id<"qaVisualCampaigns">): Promise<void>;
  } = {
    csvBytes: async (file) => (await load("csv", file)).bytes,
    matrix: async (file) => (await load("excel", file)).parsed as ParsedMatrix,
    rememberCsv: async (file, bytes) => {
      if (!file.version) return;
      const entry: Entry = {
        kind: "csv",
        file,
        bytes,
        parsed: await parse("csv", file, bytes),
      };
      memory.set(keyOf(file), Promise.resolve(entry));
      await save(entry);
    },
    async attach(id) {
      target = id;
      for (const entry of memory.values()) {
        const value = await entry.catch(() => undefined);
        if (value) await save(value);
      }
    },
  };
  return cache;
}
