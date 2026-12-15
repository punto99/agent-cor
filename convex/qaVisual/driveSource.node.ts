import type { QaInventory } from "../../app/lib/qa-visual/source";
import type { LinkOverride } from "./model/contracts";
import { mappingReport, type MappingReport } from "./model/mapping";
import {
  campaignFolders,
  DriveRequestError,
  resolveFolderShortcut,
  folderMime,
  googleDocMime,
  isCampaignFolder,
  isCopiesFolder,
  isDriveFolder,
  getDriveFile,
  listDriveFolder,
  type CampaignFolder,
  type DriveFile,
} from "./driveClient";
import {
  contentHash,
  decodeCsv,
  deploymentPieces,
  DriveFolderError,
  driveSources,
  encodeCsv,
  imageMime,
  loadDriveCsv,
  loadDriveMatrix,
  parseDriveCsv,
  pieceImages,
  toQaFile,
  type CsvEncoding,
  type ParsedMatrix,
  type SourceCache,
} from "./driveCsv.node";
import {
  byName,
  collectDeploymentTree,
  folderLister,
  inBatches,
  openFolder,
  type DeploymentSummary,
  type DuplicateConflict,
  type DuplicateIdentical,
} from "./driveDeploymentTree.node";

export {
  collectDeploymentTree,
  contentHash,
  decodeCsv,
  deploymentPieces,
  DriveFolderError,
  driveSources,
  encodeCsv,
  imageMime,
  loadDriveCsv,
  loadDriveMatrix,
  parseDriveCsv,
  pieceImages,
  toQaFile,
  type CsvEncoding,
  type DeploymentSummary,
  type DuplicateConflict,
  type DuplicateIdentical,
  type ParsedMatrix,
  type SourceCache,
};

async function readCampaignRoot(id: string) {
  const root = await resolveFolderShortcut(await getDriveFile(id));
  if (!root)
    throw new DriveRequestError(
      "No tenemos acceso a la carpeta. Compartila como Lector con la cuenta de servicio de QA Visual.",
      404,
    );
  if (root.trashed)
    throw new DriveFolderError("La carpeta está en la papelera de Drive.");
  if (root.mimeType !== folderMime)
    throw new DriveFolderError(
      "El enlace es de un archivo; pegá el de la carpeta de la campaña.",
    );
  if (!root.capabilities?.canListChildren)
    throw new DriveRequestError(
      "No tenemos acceso a la carpeta. Compartila como Lector con la cuenta de servicio de QA Visual.",
      403,
    );
  return { root, children: await listDriveFolder(root.id) };
}

export type SourceSelection = {
  excelFileId?: string;
  csvFileId?: string;
  copiesFileId?: string;
  /** Folders chosen by the user when the campaign does not use the usual names. */
  resourcesFolderId?: string;
  editablesFolderId?: string;
  deploymentFolderId?: string;
  copiesFolderId?: string;
};

const isGoogleDocOrShortcut = (file: DriveFile) =>
  file.mimeType === "application/vnd.google-apps.spreadsheet" ||
  file.mimeType === "application/vnd.google-apps.shortcut";

function matrixCandidates(files: DriveFile[]) {
  return files.filter(
    (file) =>
      !file.name.startsWith("~$") &&
      !isGoogleDocOrShortcut(file) &&
      /\.xlsx$/i.test(file.name),
  );
}
function unsupportedMatrix(files: DriveFile[]) {
  return files.some(
    (f) =>
      /\.xls$/i.test(f.name) ||
      f.mimeType === "application/vnd.google-apps.spreadsheet",
  );
}
/** Every CSV of the production folder is a candidate, whatever its name (like the matrices). */
function csvCandidatesOf(files: DriveFile[]) {
  return files.filter(
    (file) =>
      !file.name.startsWith("~$") &&
      !isGoogleDocOrShortcut(file) &&
      /\.csv$/i.test(file.name),
  );
}
function copyDocCandidatesOf(files: DriveFile[]) {
  return files.filter(
    (file) =>
      !file.name.startsWith("~$") &&
      file.mimeType !== "application/vnd.google-apps.shortcut" &&
      (/\.docx$/i.test(file.name) || file.mimeType === googleDocMime),
  );
}
function pick(candidates: DriveFile[], chosen?: string) {
  if (chosen) return candidates.find((file) => file.id === chosen) ?? null;
  if (candidates.length === 1) return candidates[0];
  return null;
}

export type FolderCheck = {
  key: "folder" | CampaignFolder | "COPIES" | "duplicates" | "ignored";
  status: "ok" | "missing" | "choose" | "info";
  title: string;
  detail?: string;
  /** Folder used for this source, preselected in the folder picker. */
  folderId?: string;
};
export type FolderOption = { id: string; name: string };
export type FolderInspection =
  | { ok: false; error: string }
  | {
      ok: boolean;
      folder: { id: string; name: string };
      checks: FolderCheck[];
      /** Folders the user can pick for each source: the shared folder and up to 3 levels below. */
      folders: FolderOption[];
      matrices: { id: string; name: string }[];
      csvs: { id: string; name: string }[];
      copiesDocs?: { id: string; name: string }[];
      images: number;
      selection: SourceSelection;
      /** Subfolder breakdown and duplicate detection across the pieces folder tree. */
      deploymentSummary?: DeploymentSummary;
      /** Pieces ↔ CSV ↔ matrix check, once the three sources are found (§5.5). */
      mapping?: FolderMapping;
    };

/** Keys of {@link SourceSelection} that pin the folder of each source. */
export const folderSelectionKey = {
  RECURSOS: "resourcesFolderId",
  EDITABLES: "editablesFolderId",
  DESPLIEGUE: "deploymentFolderId",
} as const satisfies Record<CampaignFolder, keyof SourceSelection>;
const roleName: Record<CampaignFolder, string> = {
  RECURSOS: "RECURSOS",
  EDITABLES: "EDITABLES",
  DESPLIEGUE: "DESPLIEGUE o VISUALES",
};
const roleContent: Record<CampaignFolder, string> = {
  RECURSOS: "la matriz Excel",
  EDITABLES: "el CSV de producción",
  DESPLIEGUE: "las piezas a revisar",
};

type RoleFolder =
  | {
      ok: true;
      id: string;
      name: string;
      chosen: boolean;
      canAddChildren: boolean;
    }
  | {
      ok: false;
      problem:
        | "missing"
        | "ambiguous"
        | "unreadable"
        | "trashed"
        | "chosen_gone";
      count?: number;
    };

/**
 * Finds the folder of a source. A folder chosen by the user wins; it must be the shared folder,
 * one of its subfolders or a folder inside one of them, so a campaign never reads outside its
 * own tree. Without a choice, the subfolder is found by its name (RECURSOS, EDITABLES,
 * DESPLIEGUE or VISUALES).
 */
async function resolveRoleFolder(
  root: DriveFile,
  children: DriveFile[],
  role: CampaignFolder,
  chosenId?: string,
): Promise<RoleFolder> {
  const found = (folder: DriveFile, chosen: boolean, name: string) => ({
    ok: true as const,
    id: folder.id,
    name,
    chosen,
    canAddChildren: Boolean(folder.capabilities?.canAddChildren),
  });
  const subfolders = children.filter(isDriveFolder);
  if (chosenId) {
    if (chosenId === root.id) return found(root, true, root.name);
    let candidate = subfolders.find(
      (f) => f.id === chosenId || f.shortcutDetails?.targetId === chosenId,
    );
    let label = candidate?.name;
    if (!candidate) {
      let file: DriveFile | null = null;
      try {
        file = await getDriveFile(chosenId);
      } catch (error) {
        if (
          !(error instanceof DriveRequestError) ||
          ![403, 404].includes(error.status)
        )
          throw error;
      }
      if (file && isDriveFolder(file)) {
        // Walk up to 4 levels to verify `file` is inside `root` (or one of its top-level shortcuts).
        const chain: string[] = [file.name];
        let current: DriveFile | null = file;
        let matched = false;
        for (let depth = 0; depth < 4 && current?.parents?.length; depth++) {
          const directTop = subfolders.find((f) =>
            current!.parents!.includes(f.shortcutDetails?.targetId ?? f.id),
          );
          if (directTop) {
            chain.unshift(directTop.name);
            matched = true;
            break;
          }
          if (current.parents.includes(root.id)) {
            matched = true;
            break;
          }
          const parentId = current.parents[0];
          let parent: DriveFile | null = null;
          try {
            parent = await getDriveFile(parentId);
          } catch (error) {
            if (
              !(error instanceof DriveRequestError) ||
              ![403, 404].includes(error.status)
            )
              throw error;
          }
          if (!parent || parent.trashed) break;
          chain.unshift(parent.name);
          current = parent;
        }
        if (matched) {
          candidate = file;
          label = chain.join(" / ");
        }
      }
    }
    if (!candidate) return { ok: false, problem: "chosen_gone" };
    const folder = await openFolder(candidate);
    if (typeof folder === "string") return { ok: false, problem: folder };
    return found(folder, true, label!);
  }
  const matches = subfolders.filter((file) => isCampaignFolder(file, role));
  if (matches.length !== 1)
    return {
      ok: false,
      problem: matches.length ? "ambiguous" : "missing",
      count: matches.length,
    };
  const folder = await openFolder(matches[0]);
  if (typeof folder === "string") return { ok: false, problem: folder };
  return found(folder, false, matches[0].name);
}

function folderProblem(
  role: CampaignFolder,
  result: Extract<RoleFolder, { ok: false }>,
) {
  const content = roleContent[role];
  switch (result.problem) {
    case "missing":
      return {
        title: `No se encontró la carpeta ${roleName[role]}`,
        detail: `Elegí la carpeta donde está ${content}.`,
      };
    case "ambiguous":
      return {
        title: `Hay ${result.count} carpetas ${roleName[role]}`,
        detail: `Elegí cuál tiene ${content}.`,
      };
    case "chosen_gone":
      return {
        title: `La carpeta elegida para ${content} ya no está disponible`,
        detail: "Elegí otra carpeta de la campaña.",
      };
    case "trashed":
      return {
        title: `La carpeta de ${content} está en la papelera de Drive`,
        detail: "Restaurala o elegí otra carpeta.",
      };
    default:
      return {
        title: `No se puede leer la carpeta de ${content}`,
        detail:
          "Revisá que esté compartida con la cuenta de servicio o elegí otra carpeta.",
      };
  }
}

async function folderOptions(
  root: DriveFile,
  children: DriveFile[],
  list: (id: string, foldersOnly?: boolean) => Promise<DriveFile[]>,
): Promise<FolderOption[]> {
  const options: FolderOption[] = [
    { id: root.id, name: `${root.name} (carpeta compartida)` },
  ];
  const subfolders = children.filter(isDriveFolder).sort(byName).slice(0, 60);
  const level2 = await inBatches(subfolders, 8, async (folder) => {
    const id = folder.shortcutDetails?.targetId ?? folder.id;
    const files = await list(id, true).catch(() => [] as DriveFile[]);
    return {
      folder,
      id,
      inner: files.filter(isDriveFolder).slice(0, 40),
    };
  });
  const level2Entries = level2.flatMap(({ folder, inner }) =>
    inner.map((sub) => ({
      parentName: folder.name,
      sub,
      subId: sub.shortcutDetails?.targetId ?? sub.id,
    })),
  );
  const level3ByParent = new Map<string, DriveFile[]>();
  const level3Results = await inBatches(
    level2Entries.slice(0, 60),
    8,
    async (entry) => {
      const files = await list(entry.subId, true).catch(() => [] as DriveFile[]);
      return { id: entry.subId, inner: files.filter(isDriveFolder).slice(0, 30) };
    },
  );
  for (const item of level3Results) level3ByParent.set(item.id, item.inner);

  for (const { folder, id, inner } of level2) {
    options.push({ id, name: folder.name });
    for (const sub of inner) {
      const subId = sub.shortcutDetails?.targetId ?? sub.id;
      const prefix = `${folder.name} / ${sub.name}`;
      options.push({ id: subId, name: prefix });
      for (const leaf of level3ByParent.get(subId) ?? []) {
        const leafId = leaf.shortcutDetails?.targetId ?? leaf.id;
        options.push({ id: leafId, name: `${prefix} / ${leaf.name}` });
      }
    }
  }
  return options.slice(0, 300);
}

export async function readFolderState(url: string, selection: SourceSelection) {
  let id: string;
  try {
    id = parseFolderUrl(url);
  } catch (error) {
    return { error: (error as Error).message };
  }
  let root: DriveFile, children: DriveFile[];
  try {
    ({ root, children } = await readCampaignRoot(id));
  } catch (error) {
    if (error instanceof DriveFolderError) return { error: error.message };
    if (error instanceof DriveRequestError && [403, 404].includes(error.status))
      return {
        error:
          "No tenemos acceso. Compartí la carpeta como Lector con la cuenta de servicio de QA Visual.",
      };
    throw error;
  }
  const list = folderLister();
  const roles = {} as Record<CampaignFolder, RoleFolder>;
  const listings = new Map<CampaignFolder, DriveFile[]>();
  let deploymentTree: Awaited<ReturnType<typeof collectDeploymentTree>> | undefined;
  await Promise.all(
    campaignFolders.map(async (role) => {
      const result = await resolveRoleFolder(
        root,
        children,
        role,
        selection[folderSelectionKey[role]],
      );
      roles[role] = result;
      if (!result.ok) return;
      try {
        if (role === "DESPLIEGUE") {
          deploymentTree = await collectDeploymentTree(result.id, list);
          listings.set(role, deploymentTree.uniqueImages);
        } else {
          listings.set(role, await list(result.id));
        }
      } catch {
        roles[role] = { ok: false, problem: "unreadable" };
      }
    }),
  );
  // Optional 4th folder: COPIES (never blocks campaign creation or sync)
  let copiesFolder: RoleFolder = { ok: false, problem: "missing" };
  let copiesFiles: DriveFile[] = [];
  if (selection.copiesFolderId) {
    // Reuse the same tree-bounded resolution as required folders
    copiesFolder = await resolveRoleFolder(
      root,
      children,
      "RECURSOS", // unused when chosenId is passed
      selection.copiesFolderId,
    );
  } else {
    const matches = children.filter(isCopiesFolder);
    if (matches.length === 1) {
      const opened = await openFolder(matches[0]);
      if (typeof opened === "string") {
        copiesFolder = { ok: false, problem: opened };
      } else {
        copiesFolder = {
          ok: true,
          id: opened.id,
          name: matches[0].name,
          chosen: false,
          canAddChildren: Boolean(opened.capabilities?.canAddChildren),
        };
      }
    } else if (matches.length > 1) {
      copiesFolder = { ok: false, problem: "ambiguous", count: matches.length };
    }
  }
  if (copiesFolder.ok) {
    try {
      copiesFiles = await list(copiesFolder.id);
    } catch {
      copiesFolder = { ok: false, problem: "unreadable" };
    }
  }

  const matrices = matrixCandidates(listings.get("RECURSOS") ?? []);
  const csvs = csvCandidatesOf(listings.get("EDITABLES") ?? []);
  const copiesDocs = copyDocCandidatesOf(copiesFiles);
  const deployment = deploymentTree?.uniqueImages ?? [];
  return {
    root,
    children,
    list,
    roles,
    listings,
    matrices,
    csvs,
    copiesFolder,
    copiesDocs,
    deployment,
    deploymentTree,
    matrix: pick(matrices, selection.excelFileId),
    csv: pick(csvs, selection.csvFileId),
    copyDoc: pick(copiesDocs, selection.copiesFileId),
  };
}

/** Read-only preview used by the two-step registration dialog. Nothing is written. */
export async function inspectDriveFolder(
  url: string,
  selection: SourceSelection = {},
  excluded: Set<string> = new Set(),
  overrides: LinkOverride[] = [],
  sources: SourceCache = driveSources,
): Promise<FolderInspection> {
  const state = await readFolderState(url, selection);
  if ("error" in state) return { ok: false, error: state.error! };
  const {
    root,
    roles,
    listings,
    matrices,
    csvs,
    copiesFolder,
    copiesDocs,
    deployment,
    deploymentTree,
    matrix,
    csv,
    copyDoc,
  } = state;
  const checks: FolderCheck[] = [
    {
      key: "folder",
      status: "ok",
      title: root.name,
      detail:
        "Accesible para QA Visual. La matriz del cliente nunca se modifica; el CSV solo se edita si pedís corregirlo o para completar celdas vacías de la columna COPY.",
    },
  ];
  for (const role of campaignFolders) {
    const result = roles[role];
    if (!result.ok)
      checks.push({
        key: role,
        status:
          result.problem === "unreadable" || result.problem === "trashed"
            ? "missing"
            : "choose",
        ...folderProblem(role, result),
      });
  }
  const images = deployment.filter((file) => file.version && imageMime(file));
  const named = (role: CampaignFolder) => {
    const result = roles[role];
    return result.ok ? result.name : roleName[role];
  };
  const folderId = (role: CampaignFolder) => {
    const result = roles[role];
    return result.ok ? result.id : undefined;
  };
  if (listings.has("RECURSOS"))
    checks.push({
      key: "RECURSOS",
      folderId: folderId("RECURSOS"),
      ...(matrices.length === 0
        ? {
            status: "missing" as const,
            title: `${named("RECURSOS")} · falta la matriz Excel`,
            detail: unsupportedMatrix(listings.get("RECURSOS") ?? [])
              ? "Formato no admitido: convertí la matriz a .xlsx."
              : "Subí la matriz del cliente en formato .xlsx o elegí otra carpeta.",
          }
        : matrix
          ? {
              status: "ok" as const,
              title: `${named("RECURSOS")} · matriz del cliente`,
              detail: matrix.name,
            }
          : {
              status: "choose" as const,
              title: selection.excelFileId
                ? `${named("RECURSOS")} · la matriz elegida ya no está disponible`
                : `${named("RECURSOS")} · ${matrices.length} matrices Excel`,
              detail: "Elegí la que corresponde al pedido de esta campaña.",
            }),
    });
  if (listings.has("EDITABLES"))
    checks.push({
      key: "EDITABLES",
      folderId: folderId("EDITABLES"),
      ...(csvs.length === 0
        ? {
            status: "missing" as const,
            title: `${named("EDITABLES")} · falta el CSV de producción`,
            detail: "Subí el CSV de producción en formato .csv o elegí otra carpeta.",
          }
        : csv
          ? {
              status: "ok" as const,
              title: `${named("EDITABLES")} · CSV de producción`,
              detail: csv.name,
            }
          : {
              status: "choose" as const,
              title: selection.csvFileId
                ? `${named("EDITABLES")} · el CSV elegido ya no está disponible`
                : `${named("EDITABLES")} · ${csvs.length} CSV`,
              detail: "Elegí el CSV de producción de esta campaña.",
            }),
    });
  const summary = deploymentTree?.summary;
  const importableCount = deploymentTree?.files.length ?? images.length;
  if (listings.has("DESPLIEGUE")) {
    const subfolderSummary = summary?.subfolders.length
      ? `Incluye ${summary.subfolders.length} ${summary.subfolders.length === 1 ? "subcarpeta" : "subcarpetas"}: ${summary.subfolders
          .slice(0, 6)
          .map((s) => `${s.path} (${s.count})`)
          .join(", ")}${summary.subfolders.length > 6 ? ` y ${summary.subfolders.length - 6} más` : ""}.`
      : undefined;
    checks.push({
      key: "DESPLIEGUE",
      folderId: folderId("DESPLIEGUE"),
      ...(images.length
        ? {
            status:
              importableCount > 1000 ? ("missing" as const) : ("ok" as const),
            title:
              importableCount > images.length
                ? `${named("DESPLIEGUE")} · ${images.length} ${images.length === 1 ? "pieza única" : "piezas únicas"} (${importableCount} archivos)`
                : `${named("DESPLIEGUE")} · ${images.length} ${images.length === 1 ? "pieza" : "piezas"} (PNG, JPEG, GIF o video)`,
            detail:
              importableCount > 1000
                ? "Supera el límite de 1000 piezas por campaña."
                : subfolderSummary ??
                  "Se preparan miniaturas e imágenes de análisis después de importar.",
          }
        : {
            status: "info" as const,
            title: `${named("DESPLIEGUE")} · todavía no hay imágenes`,
            detail:
              "Podés registrar la campaña igual; las piezas aparecen al actualizar desde Drive.",
          }),
    });
  }
  if (
    summary &&
    (summary.conflictingDuplicates.length > 0 ||
      summary.identicalDuplicates.length > 0)
  ) {
    const conflicts = summary.conflictingDuplicates.length;
    const identical = summary.identicalDuplicates.length;
    const parts: string[] = [];
    if (conflicts > 0)
      parts.push(
        `${conflicts} ${conflicts === 1 ? "pieza tiene versiones distintas" : "piezas tienen versiones distintas"} en más de una subcarpeta (se toma la más reciente para mapear; revisalas en Drive para evitar analizar la versión equivocada).`,
      );
    if (identical > 0)
      parts.push(
        `${identical} ${identical === 1 ? "archivo está copiado idéntico" : "archivos están copiados idénticos"} en más de una subcarpeta y se unifican automáticamente.`,
      );
    checks.push({
      key: "duplicates",
      status: "info",
      title:
        conflicts > 0
          ? `${conflicts} ${conflicts === 1 ? "archivo repetido con contenido distinto" : "archivos repetidos con contenido distinto"} entre subcarpetas`
          : `${identical} ${identical === 1 ? "copia idéntica" : "copias idénticas"} entre subcarpetas`,
      detail: parts.join(" "),
    });
  }
  const ignored = deploymentTree?.ignored ?? [];
  if (ignored.length)
    checks.push({
      key: "ignored",
      status: "info",
      title: `${ignored.length} ${ignored.length === 1 ? "archivo" : "archivos"} de ${named("DESPLIEGUE")} no se analizan`,
      detail: "Solo se revisan imágenes (PNG, JPEG, GIF) y videos (MP4, MOV, WebM); otros formatos se ignoran.",
    });
  // Optional COPIES check — ALWAYS status "ok" or "info", NEVER blocks campaign creation
  if (copiesFolder.ok) {
    checks.push({
      key: "COPIES",
      folderId: copiesFolder.id,
      ...(copiesDocs.length === 0
        ? {
            status: "info" as const,
            title: `${copiesFolder.name} (opcional) · sin documento de copies`,
            detail:
              "No hay archivos .docx ni Google Docs en esta carpeta. Podés registrar la campaña igual.",
          }
        : copyDoc
          ? {
              status: "ok" as const,
              title: `${copiesFolder.name} (opcional) · documento de copies`,
              detail: copyDoc.name,
            }
          : {
              status: "info" as const,
              title: `${copiesFolder.name} (opcional) · ${copiesDocs.length} documentos de copies`,
              detail:
                "Podés elegir cuál usar o registrar la campaña sin copies y configurarlo después.",
            }),
    });
  } else {
    checks.push({
      key: "COPIES",
      status: "info",
      title: "COPIES (opcional) · sin carpeta seleccionada",
      detail:
        "No se detectó una carpeta COPIES. Es opcional: podés elegir una o crear la campaña sin copies.",
    });
  }

  const chosenFolders: SourceSelection = {};
  for (const role of campaignFolders) {
    const result = roles[role];
    if (result.ok && result.chosen)
      chosenFolders[folderSelectionKey[role]] = result.id;
  }
  if (copiesFolder.ok && copiesFolder.chosen) {
    chosenFolders.copiesFolderId = copiesFolder.id;
  }
  return {
    ok:
      checks.every(
        (check) => check.status === "ok" || check.status === "info",
      ) && importableCount <= 1000,
    folder: { id: root.id, name: root.name },
    checks,
    folders: await folderOptions(root, state.children, state.list),
    matrices: matrices.map(({ id, name }) => ({ id, name })),
    csvs: csvs.map(({ id, name }) => ({ id, name })),
    copiesDocs: copiesDocs.map(({ id, name }) => ({ id, name })),
    images: images.length,
    selection: {
      ...chosenFolders,
      ...(matrix ? { excelFileId: matrix.id } : {}),
      ...(csv ? { csvFileId: csv.id } : {}),
      ...(copyDoc ? { copiesFileId: copyDoc.id } : {}),
    },
    ...(summary ? { deploymentSummary: summary } : {}),
    mapping: await folderMapping(state, excluded, overrides, sources),
  };
}

export function parseFolderUrl(url: string) {
  let id: string | undefined;
  try {
    if (url.length > 2048) throw new Error();
    const link = new URL(url.trim());
    if (
      link.origin === "https://drive.google.com" &&
      !link.username &&
      !link.password
    ) {
      id =
        link.pathname.match(
          /^\/(?:a\/[^/]+\/)?drive\/(?:(?:u\/\d+|mobile)\/)?folders\/([a-zA-Z0-9_-]{1,150})\/?$/,
        )?.[1] ??
        (link.pathname === "/open"
          ? link.searchParams.get("id")?.match(/^[a-zA-Z0-9_-]{1,150}$/)?.[0]
          : undefined);
    }
  } catch {
    // Invalid URLs use the same message as unsupported Drive links.
  }
  if (!id)
    throw new DriveFolderError("Pegá un enlace de carpeta de Google Drive.");
  return id;
}

export async function validateDriveFolder(url: string) {
  const id = parseFolderUrl(url);
  const { root } = await readCampaignRoot(id);
  return { name: root.name, driveFolderId: root.id };
}

/** Message stored on the campaign when a source folder cannot be resolved during a sync. */
function folderNotice(
  role: CampaignFolder,
  result: Extract<RoleFolder, { ok: false }>,
) {
  const { title, detail } = folderProblem(role, result);
  return result.problem === "unreadable" || result.problem === "trashed"
    ? `${title}. ${detail}`
    : `${title}. ${detail.replace(/\.$/, "")} desde «Elegir fuentes».`;
}

export async function listDriveCampaign(
  id: string,
  selection: SourceSelection = {},
  strict = false,
) {
  const { root, children } = await readCampaignRoot(id);
  const notices: string[] = [];
  let folderNeedsSources = false;
  const list = folderLister();
  const results = await Promise.allSettled(
    campaignFolders.map(async (role) => {
      const result = await resolveRoleFolder(
        root,
        children,
        role,
        selection[folderSelectionKey[role]],
      );
      if (!result.ok) {
        const message = folderNotice(role, result);
        if (result.problem === "unreadable")
          throw new DriveRequestError(message, 403);
        throw new DriveFolderError(
          message,
          result.problem === "trashed" ? undefined : "sources",
        );
      }
      if (role === "DESPLIEGUE") {
        const tree = await collectDeploymentTree(result.id, list);
        return {
          folderId: result.id,
          name: result.name,
          files: tree.files,
          ignored: tree.ignored,
        };
      }
      return {
        folderId: result.id,
        name: result.name,
        files: await list(result.id),
        ignored: [] as { file: DriveFile; path: string }[],
      };
    }),
  );
  const [resources, editables, deployment] = results.map((result, index) => {
    if (result.status === "fulfilled") return result.value;
    if (strict) throw result.reason;
    console.warn(`QA Visual: ${campaignFolders[index]}`, result.reason);
    if (
      result.reason instanceof DriveFolderError &&
      result.reason.code === "sources"
    )
      folderNeedsSources = true;
    notices.push(
      result.reason instanceof DriveFolderError ||
        result.reason instanceof DriveRequestError
        ? result.reason.message
        : `No se pudo leer ${roleName[campaignFolders[index]]} en Google Drive.`,
    );
    return null;
  });

  const matrices = matrixCandidates(resources?.files ?? []);
  const csvCandidates = csvCandidatesOf(editables?.files ?? []);
  const matrix = pick(matrices, selection.excelFileId);
  const csv = pick(csvCandidates, selection.csvFileId);
  if (resources && !matrix)
    notices.push(
      matrices.length
        ? selection.excelFileId
          ? `La matriz elegida ya no está en «${resources.name}». Elegí cuál usar desde «Elegir fuentes».`
          : `Hay más de una matriz Excel en «${resources.name}». Elegí cuál usar desde «Elegir fuentes».`
        : unsupportedMatrix(resources.files)
          ? "Formato no admitido: convertí la matriz a .xlsx."
          : `No se encontró una matriz Excel en «${resources.name}». Subila o elegí otra carpeta desde «Elegir fuentes».`,
    );
  if (editables && !csv)
    notices.push(
      csvCandidates.length
        ? selection.csvFileId
          ? `El CSV elegido ya no está en «${editables.name}». Elegí cuál usar desde «Elegir fuentes».`
          : `Hay más de un CSV en «${editables.name}». Elegí cuál usar desde «Elegir fuentes».`
        : `No se encontró el CSV de producción en «${editables.name}». Subilo en formato .csv o elegí otra carpeta desde «Elegir fuentes».`,
    );

  if (strict && editables && !csvCandidates.length)
    throw new DriveFolderError(
      `No se encontró el CSV de producción en «${editables.name}». Subilo en formato .csv o elegí otra carpeta desde «Elegir fuentes».`,
      "csv_missing",
    );
  const pieces = await deploymentPieces(deployment?.files ?? []);

  const inventory: QaInventory = {
    campaignName: root.name,
    matrix: matrix && toQaFile(matrix),
    csv: csv && toQaFile(csv),
    pieces,
    notices,
  };
  const needsSources = Boolean(
    folderNeedsSources ||
    (resources && !matrix && !unsupportedMatrix(resources.files)) ||
    (editables && !csv),
  );
  return {
    folderId: root.id,
    ignoredFiles: (deployment?.ignored ?? []).map(({ file, path }) => ({
      name: path ? `${path} / ${file.name}` : file.name,
      reason: "Solo se analizan PNG, JPEG, GIF, MP4, MOV y WebM.",
    })),
    inventory,
    matrix,
    csv,
    deployment: deployment && {
      folderId: deployment.folderId,
      files: deployment.files,
    },
    needsSources,
  };
}

type FolderState = Exclude<
  Awaited<ReturnType<typeof readFolderState>>,
  { error: string }
>;

export async function readMappingSources(
  state: FolderState,
  sources: SourceCache = driveSources,
) {
  if (!state.csv || !state.matrix) return null;
  const [csvBytes, matrix] = await Promise.all([
    sources.csvBytes(state.csv),
    sources.matrix(state.matrix),
  ]);
  return {
    csv: state.csv,
    csvBytes,
    ...decodeCsv(csvBytes),
    matrix,
    images: pieceImages(state.deployment),
  };
}

export type FolderMapping =
  | ({ status: "ready" } & MappingReport & {
        csv: {
          name: string;
          canEdit: boolean;
          version: string;
          contentHash: string;
        };
      })
  | { status: "error"; error: string };

/** Mapping report shown in the folder checklist. Needs the three sources. */
export async function folderMapping(
  state: FolderState,
  excluded: Set<string>,
  overrides: LinkOverride[] = [],
  cache: SourceCache = driveSources,
): Promise<FolderMapping | undefined> {
  if (!state.csv || !state.matrix || !state.listings.has("DESPLIEGUE"))
    return undefined;
  try {
    const sources = await readMappingSources(state, cache);
    if (!sources?.images.length) return undefined;
    return {
      status: "ready",
      ...mappingReport({
        images: sources.images,
        csvText: sources.text,
        matrix: sources.matrix,
        excluded,
        overrides,
      }),
      csv: {
        name: sources.csv.name,
        canEdit: Boolean(sources.csv.capabilities?.canEdit),
        version: sources.csv.version ?? "",
        contentHash: contentHash(sources.csvBytes),
      },
    };
  } catch (error) {
    console.warn("QA Visual: no se pudo revisar el mapeo", error);
    return {
      status: "error",
      error:
        error instanceof Error &&
        /CSV|ID_PIEZA|Plantilla|PRODUCCION|XML de matriz/.test(error.message)
          ? error.message
          : "No se pudo leer el CSV o la matriz para revisar el mapeo.",
    };
  }
}
