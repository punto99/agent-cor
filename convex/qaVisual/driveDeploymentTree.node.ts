"use node";

import { pieceKey } from "./model/normalize";
import {
  folderMime,
  isDriveFolder,
  listDriveFolder,
  resolveFolderShortcut,
  type DriveFile,
} from "./driveClient";
import { imageMime } from "./driveCsv.node";

export type DuplicateIdentical = { name: string; paths: string[] };
export type DuplicateConflict = {
  name: string;
  files: { path: string; modifiedTime?: string; size?: number }[];
};
export type DeploymentSummary = {
  subfolders: { path: string; count: number }[];
  identicalDuplicates: DuplicateIdentical[];
  conflictingDuplicates: DuplicateConflict[];
};

export const byName = (a: DriveFile, b: DriveFile) =>
  a.name.localeCompare(b.name, "es");

/** Folder listings are shared when the same folder holds more than one source. */
export function folderLister() {
  const full = new Map<string, Promise<DriveFile[]>>();
  const folders = new Map<string, Promise<DriveFile[]>>();
  return (id: string, foldersOnly = false) => {
    const existing = full.get(id);
    if (existing) return existing;
    if (foldersOnly) {
      let cached = folders.get(id);
      if (!cached) {
        cached = listDriveFolder(id, true).then((list) => list.sort(byName));
        folders.set(id, cached);
      }
      return cached;
    }
    const files = listDriveFolder(id).then((list) => list.sort(byName));
    full.set(id, files);
    return files;
  };
}

export async function openFolder(
  file: DriveFile,
): Promise<DriveFile | "unreadable" | "trashed"> {
  let folder: DriveFile | null;
  try {
    folder = await resolveFolderShortcut(file);
  } catch {
    return "unreadable";
  }
  if (folder?.trashed) return "trashed";
  if (folder?.mimeType !== folderMime || !folder.capabilities?.canListChildren)
    return "unreadable";
  return folder;
}

export async function inBatches<T, R>(
  items: T[],
  size: number,
  run: (item: T) => Promise<R>,
) {
  const results: R[] = [];
  for (let i = 0; i < items.length; i += size)
    results.push(...(await Promise.all(items.slice(i, i + size).map(run))));
  return results;
}

const MAX_DEPLOYMENT_DEPTH = 5;
const MAX_DEPLOYMENT_SUBFOLDERS = 120;

/**
 * Recursively collects all PNG/JPEG pieces inside the deployment folder tree.
 * Identical copies (same filename key and identical MD5) are deduplicated cleanly;
 * same-name files with different content are flagged explicitly as conflicts.
 */
export async function collectDeploymentTree(
  folderId: string,
  list: (id: string, foldersOnly?: boolean) => Promise<DriveFile[]> = folderLister(),
): Promise<{
  files: DriveFile[];
  uniqueImages: DriveFile[];
  ignored: { file: DriveFile; path: string }[];
  summary: DeploymentSummary;
}> {
  const visited = new Set<string>([folderId]);
  let folderCount = 0;
  const collected: { file: DriveFile; path: string }[] = [];
  const ignored: { file: DriveFile; path: string }[] = [];
  const folderCounts = new Map<string, number>();

  async function walk(id: string, prefix: string, depth: number) {
    const items = await list(id);
    const subfolders: { folder: DriveFile; path: string }[] = [];
    for (const item of items) {
      if (isDriveFolder(item)) {
        if (depth < MAX_DEPLOYMENT_DEPTH && folderCount < MAX_DEPLOYMENT_SUBFOLDERS) {
          folderCount++;
          subfolders.push({
            folder: item,
            path: prefix ? `${prefix} / ${item.name}` : item.name,
          });
        }
        continue;
      }
      if (item.version && imageMime(item)) {
        collected.push({ file: item, path: prefix });
        if (prefix) folderCounts.set(prefix, (folderCounts.get(prefix) ?? 0) + 1);
      } else {
        ignored.push({ file: item, path: prefix });
      }
    }
    await inBatches(subfolders, 6, async ({ folder, path }) => {
      const opened = await openFolder(folder);
      if (typeof opened === "string" || visited.has(opened.id)) return;
      visited.add(opened.id);
      await walk(opened.id, path, depth + 1);
    });
  }

  await walk(folderId, "", 0);

  const byKey = new Map<string, { file: DriveFile; path: string }[]>();
  for (const entry of collected) {
    const key = pieceKey(entry.file.name);
    const group = byKey.get(key);
    if (group) group.push(entry);
    else byKey.set(key, [entry]);
  }

  const files: DriveFile[] = [];
  const uniqueImages: DriveFile[] = [];
  const identicalDuplicates: DuplicateIdentical[] = [];
  const conflictingDuplicates: DuplicateConflict[] = [];

  for (const group of byKey.values()) {
    if (group.length === 1) {
      files.push(group[0].file);
      uniqueImages.push(group[0].file);
      continue;
    }
    const uniqueIds = new Set(group.map((g) => g.file.id));
    const md5s = group.map((g) => g.file.md5Checksum);
    const allSameContent =
      uniqueIds.size === 1 ||
      (md5s.every(Boolean) && new Set(md5s).size === 1);
    if (allSameContent) {
      const sorted = [...group].sort(
        (a, b) =>
          a.path.localeCompare(b.path, "es") ||
          a.file.id.localeCompare(b.file.id),
      );
      files.push(sorted[0].file);
      uniqueImages.push(sorted[0].file);
      identicalDuplicates.push({
        name: sorted[0].file.name,
        paths: sorted.map((g) => g.path || "(carpeta principal)"),
      });
    } else {
      const sorted = [...group].sort(
        (a, b) =>
          (Date.parse(b.file.modifiedTime ?? "") || 0) -
            (Date.parse(a.file.modifiedTime ?? "") || 0) ||
          a.path.localeCompare(b.path, "es") ||
          a.file.id.localeCompare(b.file.id),
      );
      uniqueImages.push(sorted[0].file);
      const seenIds = new Set<string>();
      for (const entry of sorted) {
        if (seenIds.has(entry.file.id)) continue;
        seenIds.add(entry.file.id);
        files.push(entry.file);
      }
      conflictingDuplicates.push({
        name: sorted[0].file.name,
        files: sorted.map((g) => ({
          path: g.path || "(carpeta principal)",
          ...(g.file.modifiedTime ? { modifiedTime: g.file.modifiedTime } : {}),
          ...(Number(g.file.size) > 0 ? { size: Number(g.file.size) } : {}),
        })),
      });
    }
  }

  const subfolders = [...folderCounts.entries()]
    .sort(([a], [b]) => a.localeCompare(b, "es"))
    .map(([path, count]) => ({ path, count }));

  return {
    files,
    uniqueImages,
    ignored,
    summary: {
      subfolders,
      identicalDuplicates: identicalDuplicates.sort((a, b) =>
        a.name.localeCompare(b.name, "es"),
      ),
      conflictingDuplicates: conflictingDuplicates.sort((a, b) =>
        a.name.localeCompare(b.name, "es"),
      ),
    },
  };
}
