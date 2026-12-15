import assert from "node:assert/strict";
import { createHash, generateKeyPairSync } from "node:crypto";
import { test, type TestContext } from "node:test";
import JSZip from "jszip";
import { folderMime, type DriveFile } from "../convex/qaVisual/driveClient";
import {
  inspectDriveFolder,
  listDriveCampaign,
} from "../convex/qaVisual/driveSource.node";
import sharp from "sharp";
import { authorizeMedia } from "../convex/qaVisual/drive";
import { buildAssistantSystemPrompt } from "../convex/qaVisual/campaignAssistant";
import {
  restoreVersion,
  uploadNewVersion,
} from "../convex/qaVisual/pieceVersionUpload";
import { prepareDriveImage } from "../convex/qaVisual/preview.node";
import { qaAssistant } from "../convex/qaVisual/qaModels";

const cells = {
  A1: "CAMPAÑA",
  A6: "Semana",
  B6: "NOTORIEDAD",
  C6: "OFFLINE",
  D6: "META",
  E6: "Post Estático",
  G6: "PNG",
  I6: "1080",
  J6: "1080",
  K6: "1. DOMICILIO HOY FESTIN DE LOCURA\n2. EXPRESS 21 de octubre COMBO FAMILIAR",
  L6: "1. $8,99\n2. $12,50",
  A7: "Semana",
  B7: "NOTORIEDAD",
  C7: "OFFLINE",
  D7: "META",
  E7: "Stories Estáticas",
  G7: "PNG",
  I7: "1080",
  J7: "1920",
  K7: "1. DOMICILIO HOY FESTIN DE LOCURA",
  L7: "1. $8,99",
  A8: "Semana",
  B8: "CONVERSION",
  C8: "OFFLINE",
  D8: "META",
  E8: "Post Estático",
  G8: "PNG",
  I8: "1080",
  J8: "1080",
  K8: "1. AUTORAPIDO HOY ALITAS",
  L8: "1. $4,50",
};
const images = [
  {
    name: "post_domicilio_festin_de_locura_hoy.png",
    width: 1080,
    height: 1080,
  },
  { name: "story_domicilio_festin_de_locura.png", width: 1080, height: 1920 },
  { name: "combo_familiar_express_octubre_21.png" },
  { name: "expectativa.png" },
];

const privateKey = generateKeyPairSync("rsa", {
  modulusLength: 2048,
}).privateKey.export({ type: "pkcs8", format: "pem" });
const folder = (id: string, name: string, parents?: string[]): DriveFile => ({
  id,
  name,
  mimeType: folderMime,
  parents,
  capabilities: { canListChildren: true, canAddChildren: true },
});
const url = "https://drive.google.com/drive/folders/root";

async function workbook() {
  const zip = new JSZip();
  zip.file(
    "xl/workbook.xml",
    '<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="PRODUCCION" r:id="r1"/></sheets></workbook>',
  );
  zip.file(
    "xl/_rels/workbook.xml.rels",
    '<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>',
  );
  zip.file(
    "xl/worksheets/sheet1.xml",
    `<worksheet><sheetData>${Object.entries(cells)
      .map(
        ([r, value]) =>
          `<c r="${r}" t="inlineStr"><is><t xml:space="preserve">${value}</t></is></c>`,
      )
      .join("")}</sheetData></worksheet>`,
  );
  return zip.generateAsync({ type: "nodebuffer" });
}

/** A campaign whose folders do not use the usual names. */
async function drive(t: TestContext) {
  const previous = process.env.QA_VISUAL_GOOGLE_SERVICE_ACCOUNT_JSON;
  process.env.QA_VISUAL_GOOGLE_SERVICE_ACCOUNT_JSON = JSON.stringify({
    client_email: "qa@example.test",
    private_key: privateKey,
  });
  t.after(() => {
    if (previous === undefined)
      delete process.env.QA_VISUAL_GOOGLE_SERVICE_ACCOUNT_JSON;
    else process.env.QA_VISUAL_GOOGLE_SERVICE_ACCOUNT_JSON = previous;
  });
  const excelBytes = await workbook();
  const excel: DriveFile = {
    id: "excel",
    name: "MATRIZ.xlsx",
    mimeType:
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    version: "1",
    size: String(excelBytes.length),
  };
  const listings: Record<string, DriveFile[]> = {
    root: [
      folder("client", "Material cliente"),
      folder("production", "Producción"),
      folder("visuals", "Visuales"),
    ],
    client: [excel],
    production: [folder("csv-folder", "CSV", ["production"])],
    "csv-folder": [],
    visuals: images.map((image, i) => ({
      id: `image-${i}`,
      name: image.name,
      mimeType: "image/png",
      version: "1",
      md5Checksum: `hash-${i}`,
      size: "10",
      parents: ["visuals"],
      ...(image.width
        ? { imageMediaMetadata: { width: image.width, height: image.height } }
        : {}),
    })),
  };
  const metadata: Record<string, DriveFile> = {
    root: folder("root", "Campaña sin nombres"),
    "csv-folder": folder("csv-folder", "CSV", ["production"]),
    foreign: folder("foreign", "Otra campaña", ["elsewhere"]),
  };
  const uploads: { url: URL; body: string }[] = [];
  let uploadResponse: () => Response = () => Response.json({ id: "new-csv" });
  t.mock.method(
    globalThis,
    "fetch",
    async (input: string | URL, init?: RequestInit) => {
      const request = new URL(String(input));
      if (request.hostname === "oauth2.googleapis.com")
        return Response.json({ access_token: "test-only", expires_in: 3600 });
      if (init?.method === "POST") {
        assert.equal(request.pathname, "/upload/drive/v3/files");
        uploads.push({
          url: request,
          body: Buffer.from(init.body as Uint8Array).toString("utf8"),
        });
        return uploadResponse();
      }
      const id = decodeURIComponent(request.pathname.split("/").at(-1)!);
      if (request.searchParams.get("alt") === "media") {
        assert.equal(id, "excel");
        return new Response(Uint8Array.from(excelBytes));
      }
      if (metadata[id]) return Response.json(metadata[id]);
      const parent = request.searchParams.get("q")?.match(/^'([^']+)'/)?.[1];
      if (!parent) return Response.json({ error: {} }, { status: 404 });
      assert.ok(parent in listings, `unexpected listing ${parent}`);
      return Response.json({ files: listings[parent] });
    },
  );
  return {
    listings,
    uploads,
    respond: (fn: () => Response) => (uploadResponse = fn),
  };
}

test("VISUALES is detected as the pieces folder and other sources can be any folder of the campaign", async (t) => {
  await drive(t);
  const detected = await inspectDriveFolder(url);
  assert.ok("folder" in detected);
  assert.equal(detected.ok, false);
  const status = (key: string) =>
    detected.checks.find((check) => check.key === key)?.status;
  assert.equal(status("DESPLIEGUE"), "ok");
  assert.equal(status("RECURSOS"), "choose");
  assert.equal(status("EDITABLES"), "choose");
  assert.deepEqual(
    detected.folders.map((f) => f.name),
    [
      "Campaña sin nombres (carpeta compartida)",
      "Material cliente",
      "Producción",
      "Producción / CSV",
      "Visuales",
    ],
  );

  const chosen = await inspectDriveFolder(url, {
    resourcesFolderId: "client",
    editablesFolderId: "csv-folder",
  });
  assert.ok("folder" in chosen);
  assert.deepEqual(chosen.selection, {
    resourcesFolderId: "client",
    editablesFolderId: "csv-folder",
    excelFileId: "excel",
  });
  assert.equal(
    chosen.checks.find((c) => c.key === "EDITABLES")?.status,
    "missing",
  );

  // Google Sheets named *.xlsx are rejected as unsupported spreadsheets, not listed as .xlsx.
  const d = await drive(t);
  d.listings.client = [
    {
      id: "sheet-as-xlsx",
      name: "MATRIZ.xlsx",
      mimeType: "application/vnd.google-apps.spreadsheet",
      version: "1",
    },
  ];
  const sheetCheck = await inspectDriveFolder(url, {
    resourcesFolderId: "client",
    editablesFolderId: "csv-folder",
  });
  assert.ok("folder" in sheetCheck);
  assert.equal(sheetCheck.matrices.length, 0);
  assert.match(
    sheetCheck.checks.find((c) => c.key === "RECURSOS")?.detail ?? "",
    /convertí la matriz a \.xlsx/i,
  );

  // Mobile, Workspace domain and /open?id= Drive URLs are accepted.
  for (const variant of [
    "https://drive.google.com/drive/mobile/folders/root",
    "https://drive.google.com/a/example.com/drive/folders/root",
    "https://drive.google.com/open?id=root",
  ]) {
    const res = await inspectDriveFolder(variant);
    assert.ok("folder" in res && res.folder.id === "root", variant);
  }

  // Folders outside the shared folder are never read, even if the account can see them.
  const outside = await inspectDriveFolder(url, {
    resourcesFolderId: "foreign",
  });
  assert.ok("folder" in outside);
  assert.match(
    outside.checks.find((c) => c.key === "RECURSOS")!.title,
    /ya no está disponible/,
  );
});

test("a sync without the chosen folders asks for sources; with them it reads every source", async (t) => {
  const d = await drive(t);
  const missing = await listDriveCampaign("root");
  assert.equal(missing.needsSources, true);
  assert.ok(
    missing.inventory.notices.some((n) => /RECURSOS.*Elegir fuentes/.test(n)),
  );
  await assert.rejects(listDriveCampaign("root", {}, true), /RECURSOS/);

  d.listings["csv-folder"].push({
    id: "csv",
    name: "PEDIDO.csv",
    mimeType: "text/csv",
    version: "1",
  });
  const listed = await listDriveCampaign("root", {
    resourcesFolderId: "client",
    editablesFolderId: "csv-folder",
  });
  assert.deepEqual(listed.inventory.notices, []);
  assert.equal(listed.needsSources, false);
  assert.equal(listed.matrix?.id, "excel");
  assert.equal(listed.csv?.id, "csv");
  assert.equal(listed.deployment?.folderId, "visuals");
  assert.equal(listed.inventory.pieces.length, 4);
});

test("original images are served from the chosen pieces folder", async (t) => {
  await drive(t);
  const handler = (
    authorizeMedia as unknown as {
      _handler(ctx: unknown, args: Record<string, string>): Promise<unknown>;
    }
  )._handler;
  const image = {
    id: "image-0",
    name: "pieza.png",
    mimeType: "image/png",
    version: "1",
    size: "10",
    parents: ["custom"],
  };
  const metadata = new Map<string, DriveFile>([
    ["image-0", image],
    ["custom", folder("custom", "Finales", ["root"])],
  ]);
  const fetch = globalThis.fetch;
  t.mock.method(
    globalThis,
    "fetch",
    async (input: string | URL, init?: RequestInit) => {
      const id = new URL(String(input)).pathname.split("/").at(-1)!;
      return metadata.has(id)
        ? Response.json(metadata.get(id))
        : fetch(input, init);
    },
  );
  const args = { driveFolderId: "root", id: "image-0", version: "1" };
  assert.equal(
    await handler({}, args),
    null,
    "a folder that is not DESPLIEGUE needs to be chosen",
  );
  assert.ok(await handler({}, { ...args, deploymentFolderId: "custom" }));
});

test("inspectDriveFolder traverses nested subfolders under VISUALES and distinguishes identical vs conflicting duplicates", async (t) => {
  const d = await drive(t);
  // Replace flat VISUALES contents with nested OFFLINE/ANUNCIAR + ONLINE/DOMICILIO + ONLINE/WEB.
  const offline = folder("offline", "OFFLINE", ["visuals"]);
  const online = folder("online", "ONLINE", ["visuals"]);
  const anunciar = folder("anunciar", "ANUNCIAR", ["offline"]);
  const domicilio = folder("domicilio", "DOMICILIO", ["online"]);
  const web = folder("web", "WEB", ["online"]);
  d.listings["visuals"] = [offline, online];
  d.listings["offline"] = [anunciar];
  d.listings["online"] = [domicilio, web];
  d.listings["anunciar"] = [
    {
      id: "img-a",
      name: "PIEZA_OFFLINE.png",
      mimeType: "image/png",
      version: "1",
      md5Checksum: "aaa",
      modifiedTime: "2026-11-12T10:00:00Z",
      parents: ["anunciar"],
    },
  ];
  d.listings["domicilio"] = [
    {
      id: "img-same-1",
      name: "PIEZA_IGUAL.png",
      mimeType: "image/png",
      version: "1",
      md5Checksum: "same-md5",
      modifiedTime: "2026-11-12T10:00:00Z",
      parents: ["domicilio"],
    },
    {
      id: "img-diff-dom",
      name: "PIEZA_DISTINTA.png",
      mimeType: "image/png",
      version: "1",
      md5Checksum: "md5-new",
      modifiedTime: "2026-11-13T16:30:00Z",
      size: "2000",
      parents: ["domicilio"],
    },
  ];
  d.listings["web"] = [
    {
      id: "img-same-2",
      name: "PIEZA_IGUAL.png",
      mimeType: "image/png",
      version: "1",
      md5Checksum: "same-md5",
      modifiedTime: "2026-11-13T16:18:00Z",
      parents: ["web"],
    },
    {
      id: "img-diff-web",
      name: "PIEZA_DISTINTA.png",
      mimeType: "image/png",
      version: "1",
      md5Checksum: "md5-old",
      modifiedTime: "2026-11-13T16:18:00Z",
      size: "1990",
      parents: ["web"],
    },
  ];
  d.listings["csv-folder"].push({
    id: "csv",
    name: "PROD.csv",
    mimeType: "text/csv",
    version: "1",
  });

  const result = await inspectDriveFolder(
    "https://drive.google.com/drive/folders/root",
    {
      resourcesFolderId: "client",
      editablesFolderId: "csv-folder",
    },
  );
  assert.ok("folder" in result);
  assert.equal(result.images, 3);
  assert.equal(result.deploymentSummary?.subfolders.length, 3);
  assert.equal(result.deploymentSummary?.identicalDuplicates.length, 1);
  assert.equal(
    result.deploymentSummary?.identicalDuplicates[0].name,
    "PIEZA_IGUAL.png",
  );
  assert.equal(result.deploymentSummary?.conflictingDuplicates.length, 1);
  assert.equal(
    result.deploymentSummary?.conflictingDuplicates[0].name,
    "PIEZA_DISTINTA.png",
  );
  // Newest version comes first.
  assert.equal(
    result.deploymentSummary?.conflictingDuplicates[0].files[0].path,
    "ONLINE / DOMICILIO",
  );
  assert.ok(result.checks.some((c) => c.key === "duplicates"));
  assert.ok(
    result.folders.some((f) => f.name === "Visuales / OFFLINE / ANUNCIAR"),
  );
});

test("authorizeMedia allows images nested inside subfolders of the chosen deployment folder", async (t) => {
  await drive(t);
  const handler = (
    authorizeMedia as unknown as {
      _handler(ctx: unknown, args: Record<string, string>): Promise<unknown>;
    }
  )._handler;
  const nestedImage: DriveFile = {
    id: "nested-img",
    name: "pieza.png",
    mimeType: "image/png",
    version: "1",
    size: "100",
    parents: ["anunciar"],
  };
  const metadata = new Map<string, DriveFile>([
    ["nested-img", nestedImage],
    ["anunciar", folder("anunciar", "ANUNCIAR", ["offline"])],
    ["offline", folder("offline", "OFFLINE", ["visuals"])],
    ["visuals", folder("visuals", "VISUALES", ["root"])],
  ]);
  const fetch = globalThis.fetch;
  t.mock.method(
    globalThis,
    "fetch",
    async (input: string | URL, init?: RequestInit) => {
      const id = new URL(String(input)).pathname.split("/").at(-1)!;
      return metadata.has(id)
        ? Response.json(metadata.get(id))
        : fetch(input, init);
    },
  );
  assert.ok(
    await handler(
      {},
      {
        driveFolderId: "root",
        deploymentFolderId: "visuals",
        id: "nested-img",
        version: "1",
      },
    ),
  );
  assert.equal(
    await handler(
      {},
      {
        driveFolderId: "unrelated-root",
        deploymentFolderId: "other-folder",
        id: "nested-img",
        version: "1",
      },
    ),
    null,
  );
});

test("campaign assistant uses Gemini 3.8 Flash and keeps ID_PIEZA in its instructions", () => {
  assert.equal(qaAssistant.modelId, "gemini-3.8-flash");
  const system = buildAssistantSystemPrompt('{"campana":"AVENGERS"}');
  assert.match(system, /ID_PIEZA/);
  assert.match(system, /<diagnostico_campana>/);
  assert.match(system, /AVENGERS/);
});

test("uploadNewVersion validates format/permissions, patches Drive revision, deletes temp blob and triggers sync", async (t) => {
  await drive(t);
  const pngBytes = await sharp({
    create: {
      width: 4,
      height: 4,
      channels: 4,
      background: { r: 10, g: 20, b: 30, alpha: 1 },
    },
  })
    .png()
    .toBuffer();
  const jpegBytes = await sharp({
    create: {
      width: 4,
      height: 4,
      channels: 3,
      background: { r: 10, g: 20, b: 30 },
    },
  })
    .jpeg()
    .toBuffer();

  let driveMeta: DriveFile = {
    id: "piece-drive-id",
    name: "PIEZA_1.png",
    mimeType: "image/png",
    version: "3",
    md5Checksum: "different-md5",
    capabilities: { canEdit: true },
  };
  let patchCount = 0;
  const origFetch = globalThis.fetch;
  t.mock.method(
    globalThis,
    "fetch",
    async (input: string | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/files/piece-drive-id")) {
        if (init?.method === "PATCH") {
          patchCount++;
          return Response.json({ ...driveMeta, version: "4" });
        }
        return Response.json(driveMeta);
      }
      return origFetch(input, init);
    },
  );

  const deleted: string[] = [];
  let syncTriggered = 0;
  const makeCtx = (bytes: Buffer) => ({
    runQuery: async () => ({
      campaignId: "camp-1",
      driveFileId: "piece-drive-id",
      driveVersion: "3",
      fileName: "PIEZA_1.png",
    }),
    runMutation: async () => {
      syncTriggered++;
    },
    storage: {
      get: async () => new Blob([new Uint8Array(bytes)]),
      delete: async (id: string) => {
        deleted.push(id);
      },
    },
  });

  const handler = (
    uploadNewVersion as unknown as {
      _handler(
        ctx: unknown,
        args: { pieceId: string; storageId: string },
      ): Promise<{ ok: boolean; error?: string; driveVersion?: string }>;
    }
  )._handler;

  // Wrong format (JPEG for a .png piece) is rejected and temp blob is cleaned up.
  const wrongFmt = await handler(makeCtx(jpegBytes), {
    pieceId: "p1",
    storageId: "s-jpeg",
  });
  assert.equal(wrongFmt.ok, false);
  assert.match(wrongFmt.error ?? "", /PNG/);
  assert.ok(deleted.includes("s-jpeg"));

  // Read-only Drive file is rejected with clear Editor message.
  driveMeta = { ...driveMeta, capabilities: { canEdit: false } };
  const readOnly = await handler(makeCtx(pngBytes), {
    pieceId: "p1",
    storageId: "s-ro",
  });
  assert.equal(readOnly.ok, false);
  assert.match(readOnly.error ?? "", /Editor/);
  assert.ok(deleted.includes("s-ro"));

  // Valid PNG with Editor permission succeeds, patches Drive, deletes temp blob and triggers sync.
  driveMeta = { ...driveMeta, capabilities: { canEdit: true } };
  const ok = await handler(makeCtx(pngBytes), {
    pieceId: "p1",
    storageId: "s-ok",
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.driveVersion, "4");
  assert.equal(patchCount, 1);
  assert.equal(syncTriggered, 1);
  assert.ok(deleted.includes("s-ok"));
});

test("prepareDriveImage tolerates Drive version bumps when md5Checksum still matches", async (t) => {
  await drive(t);
  const pngBytes = await sharp({
    create: { width: 32, height: 32, channels: 4, background: "#11aa44" },
  })
    .png()
    .toBuffer();
  const md5 = createHash("md5").update(pngBytes).digest("hex");

  const meta: DriveFile = {
    id: "piece-img-1",
    name: "PIEZA_TEST.png",
    mimeType: "image/png",
    version: "5", // Drive bumped version asynchronously from "4" to "5"
    md5Checksum: md5,
    size: String(pngBytes.length),
    parents: ["despliegue-folder"],
  };

  t.mock.method(
    globalThis,
    "fetch",
    async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "https://oauth2.googleapis.com/token")
        return Response.json({ access_token: "test-token", expires_in: 3600 });
      if (url.startsWith("https://www.googleapis.com/drive/v3/files/piece-img-1")) {
        if (url.includes("alt=media")) {
          return new Response(new Uint8Array(pngBytes), {
            status: 200,
            headers: { "Content-Type": "image/png" },
          });
        }
        return Response.json(meta);
      }
      return fetch(input, init);
    },
  );

  // Version bumped "4" -> "5" with matching MD5 succeeds.
  const prepared = await prepareDriveImage(
    "despliegue-folder",
    "piece-img-1",
    "4",
    md5,
  );
  assert.equal(prepared.snapshot.width, 32);
  assert.equal(prepared.snapshot.height, 32);
  assert.equal(prepared.snapshot.format, "png");

  // Version bumped "4" -> "5" with a different MD5 still rejects.
  await assert.rejects(
    () =>
      prepareDriveImage(
        "despliegue-folder",
        "piece-img-1",
        "4",
        "00000000000000000000000000000000",
      ),
    /La pieza cambió o ya no está en DESPLIEGUE/,
  );
});

test("restoreVersion downloads exact md5 revision, patches Drive, deletes replaced revision and triggers sync", async (t) => {
  await drive(t);
  const v1Bytes = await sharp({
    create: { width: 20, height: 20, channels: 4, background: "#0055ff" },
  })
    .png()
    .toBuffer();
  const v2Bytes = await sharp({
    create: { width: 20, height: 20, channels: 4, background: "#ff0055" },
  })
    .png()
    .toBuffer();
  const v1Md5 = createHash("md5").update(v1Bytes).digest("hex");
  const v2Md5 = createHash("md5").update(v2Bytes).digest("hex");

  let patchBytes: Buffer | null = null;
  let deletedRevId: string | null = null;
  let deleteStatus = 204;
  let syncTriggered = 0;

  t.mock.method(
    globalThis,
    "fetch",
    async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "https://oauth2.googleapis.com/token")
        return Response.json({ access_token: "test-token", expires_in: 3600 });
      if (url.startsWith("https://www.googleapis.com/upload/drive/v3/files/piece-restore-id")) {
        patchBytes = Buffer.from(init?.body as Uint8Array);
        return Response.json({
          id: "piece-restore-id",
          name: "PIEZA_TEST.png",
          mimeType: "image/png",
          version: "6",
          md5Checksum: v1Md5,
        });
      }
      if (url.includes("/files/piece-restore-id/revisions/rev-1?alt=media")) {
        return new Response(new Uint8Array(v1Bytes), {
          status: 200,
          headers: { "Content-Type": "image/png" },
        });
      }
      if (url.includes("/files/piece-restore-id/revisions/rev-2") && init?.method === "DELETE") {
        deletedRevId = "rev-2";
        return new Response(null, { status: deleteStatus });
      }
      if (url.includes("/files/piece-restore-id/revisions")) {
        return Response.json({
          revisions: [
            { id: "rev-1", md5Checksum: v1Md5, mimeType: "image/png", size: String(v1Bytes.length) },
            { id: "rev-2", md5Checksum: v2Md5, mimeType: "image/png", size: String(v2Bytes.length) },
          ],
        });
      }
      if (url.startsWith("https://www.googleapis.com/drive/v3/files/piece-restore-id")) {
        return Response.json({
          id: "piece-restore-id",
          name: "PIEZA_TEST.png",
          mimeType: "image/png",
          version: "5",
          md5Checksum: v2Md5,
          capabilities: { canEdit: true },
        });
      }
      return fetch(input, init);
    },
  );

  const handler = (
    restoreVersion as unknown as {
      _handler(
        ctx: unknown,
        args: { pieceVersionId: string },
      ): Promise<{
        ok: boolean;
        error?: string;
        restoredNumber?: number;
        deletedPreviousRevision?: boolean;
      }>;
    }
  )._handler;

  const makeCtx = (targetOverride?: Record<string, unknown>) => ({
    runQuery: async () =>
      targetOverride ?? {
        alreadyCurrent: false,
        differentDriveFile: false,
        campaignId: "camp-1",
        driveFileId: "piece-restore-id",
        fileName: "PIEZA_TEST.png",
        targetNumber: 1,
        targetContentHash: v1Md5,
        currentNumber: 2,
        currentContentHash: v2Md5,
      },
    runMutation: async () => {
      syncTriggered++;
    },
  });

  // Refuses when target belongs to a different Drive file.
  const diffFile = await handler(makeCtx({ differentDriveFile: true }), {
    pieceVersionId: "pv-1",
  });
  assert.equal(diffFile.ok, false);
  assert.match(diffFile.error ?? "", /otro archivo/);

  // Restores exact v1 bytes, deletes rev-2 and triggers sync.
  const ok = await handler(makeCtx(), { pieceVersionId: "pv-1" });
  assert.equal(ok.ok, true);
  assert.equal(ok.restoredNumber, 1);
  assert.equal(ok.deletedPreviousRevision, true);
  assert.deepEqual(patchBytes, v1Bytes);
  assert.equal(deletedRevId, "rev-2");
  assert.equal(syncTriggered, 1);

  // If Drive returns 403 on DELETE revision, restore still succeeds cleanly.
  deleteStatus = 403;
  const okKeepTemp = await handler(makeCtx(), { pieceVersionId: "pv-1" });
  assert.equal(okKeepTemp.ok, true);
  assert.equal(okKeepTemp.deletedPreviousRevision, false);
  assert.equal(syncTriggered, 2);
});
