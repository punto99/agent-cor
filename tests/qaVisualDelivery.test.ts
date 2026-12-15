import assert from "node:assert/strict";
import { test } from "node:test";
import { convexTest } from "convex-test";
import schema from "../convex/schema";
import { api, internal } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { hasTaskAccess } from "../convex/data/tasks";
import {
  canViewExternalRequest,
  hasExternalRequestsAccess,
} from "../convex/lib/externalRequestsAccess";
import { canUseTaskWorkspace } from "../convex/lib/workspaceAccess";
import { getFunctionName } from "convex/server";
import type { ActionCtx } from "../convex/_generated/server";
import { inspect, reviewMapping } from "../convex/qaVisual/campaignRegistration";

const modules = {
  "../convex/_generated/server.ts": () => import("../convex/_generated/server"),
  "../convex/qaVisual/access.ts": () => import("../convex/qaVisual/access"),
  "../convex/qaVisual/campaigns.ts": () => import("../convex/qaVisual/campaigns"),
  "../convex/qaVisual/campaignSnapshots.ts": () =>
    import("../convex/qaVisual/campaignSnapshots"),
  "../convex/qaVisual/campaignLifecycle.ts": () =>
    import("../convex/qaVisual/campaignLifecycle"),
  "../convex/qaVisual/clientReview.ts": () => import("../convex/qaVisual/clientReview"),
  "../convex/qaVisual/clientPortal.ts": () => import("../convex/qaVisual/clientPortal"),
  "../convex/qaVisual/folderChecks.ts": () => import("../convex/qaVisual/folderChecks"),
  "../convex/qaVisual/runs.ts": () => import("../convex/qaVisual/runs"),
  "../convex/qaVisual/equivalences.ts": () => import("../convex/qaVisual/equivalences"),
  "../convex/qaVisual/overrides.ts": () => import("../convex/qaVisual/overrides"),
  "../convex/qaVisual/mappingReviews.ts": () =>
    import("../convex/qaVisual/mappingReviews"),
  "../convex/qaVisual/mappingChoices.ts": () =>
    import("../convex/qaVisual/mappingChoices"),
  "../convex/qaVisual/sourceFiles.ts": () => import("../convex/qaVisual/sourceFiles"),
  "../convex/data/userAccess.ts": () => import("../convex/data/userAccess"),
  "../convex/messaging/threads.ts": () => import("../convex/messaging/threads"),
  "../convex/messaging/chat.ts": () => import("../convex/messaging/chat"),
};

async function setup() {
  const t = convexTest(schema, modules);
  const ids = await t.run(async (ctx) => {
    const user = (name: string) => ctx.db.insert("users", { name });
    const profile = async (
      userId: Id<"users">,
      platformRole: "user" | "admin" | "super_admin" | "delivery",
    ) => {
      await ctx.db.insert("userAccessProfiles", {
        userId,
        platformRole,
        updatedAt: 1,
        updatedBy: userId,
      });
    };
    const superAdmin = await user("Super");
    await profile(superAdmin, "super_admin");
    const delivery = await user("Delivery cliente A");
    await profile(delivery, "delivery");
    const brandDelivery = await user("Delivery marca A1");
    await profile(brandDelivery, "delivery");
    const regular = await user("Usuario");
    await profile(regular, "user");
    const noRole = await user("Sin rol");

    const clientA = await ctx.db.insert("corClients", { corClientId: 1, name: "Cliente A", syncedAt: 1 });
    const clientB = await ctx.db.insert("corClients", {
      corClientId: 2,
      name: "Cliente B",
      syncedAt: 1,
      externalBoardEnabled: true,
    });
    const brandA1 = await ctx.db.insert("clientBrands", {
      clientId: clientA, corClientId: 1, corBrandId: 11, name: "Marca A1", syncedAt: 1,
    });
    const brandA2 = await ctx.db.insert("clientBrands", {
      clientId: clientA, corClientId: 1, corBrandId: 12, name: "Marca A2", syncedAt: 1,
    });
    const assign = (userId: Id<"users">, clientId: Id<"corClients">, brandId?: Id<"clientBrands">) =>
      ctx.db.insert("clientUserAssignments", { userId, clientId, ...(brandId ? { brandId } : {}), assignedAt: 1 });
    await assign(delivery, clientA);
    await assign(brandDelivery, clientA, brandA1);
    await assign(regular, clientA);

    // Externals of client B (board enabled): one with a piece role, one without.
    const pieceReviewer = await user("Revisora externa");
    await ctx.db.insert("approvedExternalUsers", {
      email: "revisa@cliente.com", userId: pieceReviewer, workRole: "pieceReview", createdAt: 1,
    });
    await assign(pieceReviewer, clientB);
    const briefExternal = await user("Externo de briefs");
    await ctx.db.insert("approvedExternalUsers", { email: "brief@cliente.com", userId: briefExternal, createdAt: 1 });
    await assign(briefExternal, clientB);

    const campaign = (
      name: string,
      client?: { clientId: Id<"corClients">; brandId?: Id<"clientBrands"> },
      status: "active" | "archived" = "active",
    ) =>
      ctx.db.insert("qaVisualCampaigns", {
        name,
        driveFolderId: `folder-${name}`,
        reviewKey: `key-${name}`,
        status,
        createdBy: superAdmin,
        ...(client ? { client } : {}),
        clientReview: { enabled: true, agencyLabel: "PTO99" },
      });
    const cA = await campaign("A", { clientId: clientA });
    const cA1 = await campaign("A1", { clientId: clientA, brandId: brandA1 });
    const cA2 = await campaign("A2", { clientId: clientA, brandId: brandA2 });
    const cB = await campaign("B", { clientId: clientB });
    const cLegacy = await campaign("Sin cliente");
    const cBArchived = await campaign("B archivada", { clientId: clientB }, "archived");
    return {
      superAdmin, delivery, brandDelivery, regular, noRole, pieceReviewer, briefExternal,
      clientA, clientB, brandA1, brandA2, cA, cA1, cA2, cB, cLegacy, cBArchived,
    };
  });
  const as = (userId: Id<"users">) => t.withIdentity({ subject: `${userId}|session` });
  return { t, as, ...ids };
}

const page = { cursor: null, numItems: 50 };
const names = (rows: { name: string }[]) => rows.map((r) => r.name).sort();

test("Delivery only lists the campaigns of its clients; a brand assignment covers only that brand", async () => {
  const s = await setup();
  const list = (userId: Id<"users">, status: "active" | "archived" = "active") =>
    s.as(userId).query(api.qaVisual.campaigns.list, { status, paginationOpts: page });
  assert.deepEqual(names((await list(s.superAdmin)).page), ["A", "A1", "A2", "B", "Sin cliente"]);
  assert.deepEqual(names((await list(s.delivery)).page), ["A", "A1", "A2"]);
  assert.deepEqual(names((await list(s.brandDelivery)).page), ["A1"]);
  assert.deepEqual(names((await list(s.delivery, "archived")).page), []);
  assert.deepEqual(names((await list(s.superAdmin, "archived")).page), ["B archivada"]);
  assert.equal((await s.as(s.delivery).query(api.qaVisual.campaigns.counts, {})).active.value, 3);
  assert.equal((await s.as(s.brandDelivery).query(api.qaVisual.campaigns.counts, {})).active.value, 1);
  assert.equal((await s.as(s.superAdmin).query(api.qaVisual.campaigns.counts, {})).active.value, 5);
  // Users without a QA role never get in, whatever clients they have.
  for (const user of [s.regular, s.noRole, s.pieceReviewer, s.briefExternal])
    await assert.rejects(list(user), /Acceso denegado/);
});

test("a campaign of another client behaves as a missing one for every kind of function", async () => {
  const s = await setup();
  const d = s.as(s.delivery);
  await assert.rejects(
    d.query(api.qaVisual.campaigns.analysisInstructions, { campaignId: s.cB }),
    /ya no está disponible/,
  );
  await assert.rejects(
    d.mutation(api.qaVisual.campaigns.setAnalysisInstructions, { campaignId: s.cB, instructions: "x" }),
    /ya no está disponible/,
  );
  await assert.rejects(d.mutation(api.qaVisual.campaignLifecycle.archive, { campaignId: s.cB }));
  await assert.rejects(d.mutation(api.qaVisual.campaignLifecycle.trash, { campaignId: s.cB }));
  await assert.rejects(d.mutation(api.qaVisual.campaignLifecycle.unarchive, { campaignId: s.cBArchived }));
  await assert.rejects(d.mutation(api.qaVisual.campaignSnapshots.refresh, { campaignId: s.cB }));
  await assert.rejects(d.query(api.qaVisual.clientReview.settings, { campaignId: s.cB }));
  await assert.rejects(d.query(api.qaVisual.equivalences.list, { campaignId: s.cB }));
  assert.equal(await d.mutation(api.qaVisual.runs.cancel, { campaignId: s.cB }), 0);
  assert.equal(await d.query(api.qaVisual.folderChecks.latest, { campaignId: s.cB }), null);
  assert.equal(await d.query(api.qaVisual.campaignSnapshots.viewer, { campaignId: s.cB }), null);
  assert.equal(await d.query(internal.qaVisual.campaigns.getActive, { campaignId: s.cB }), null);
  assert.equal(await d.query(internal.qaVisual.campaigns.getEditable, { campaignId: s.cLegacy }), null);
  // Brand-restricted Delivery: the whole-client campaign is out of scope too.
  await assert.rejects(
    s.as(s.brandDelivery).query(api.qaVisual.campaigns.analysisInstructions, { campaignId: s.cA }),
  );

  // Its own campaigns work normally (Delivery can do everything inside QA Visual).
  await d.mutation(api.qaVisual.campaigns.setAnalysisInstructions, { campaignId: s.cA, instructions: "Ok" });
  assert.equal((await d.query(api.qaVisual.campaigns.analysisInstructions, { campaignId: s.cA })).instructions, "Ok");
  assert.ok(await d.query(internal.qaVisual.campaigns.getActive, { campaignId: s.cA }));
  await d.mutation(api.qaVisual.campaignLifecycle.archive, { campaignId: s.cA2 });
  await d.mutation(api.qaVisual.campaignLifecycle.unarchive, { campaignId: s.cA2 });
  await s.as(s.brandDelivery).mutation(api.qaVisual.campaigns.setAnalysisInstructions, {
    campaignId: s.cA1, instructions: "Marca",
  });
  // super_admin keeps access to everything, including campaigns without a client.
  assert.ok(await s.as(s.superAdmin).query(internal.qaVisual.campaigns.getActive, { campaignId: s.cLegacy }));
  assert.ok(await s.as(s.superAdmin).query(internal.qaVisual.campaigns.getActive, { campaignId: s.cB }));
  // admin also has full QA Visual access to every campaign.
  const adminUser = await s.t.run(async (ctx) => {
    const id = await ctx.db.insert("users", { email: "admin@agency.test", name: "Admin" });
    await ctx.db.insert("userAccessProfiles", {
      userId: id,
      platformRole: "admin",
      updatedAt: Date.now(),
      updatedBy: s.superAdmin,
    });
    return id;
  });
  const adminAccess = await s.as(adminUser).query(api.data.userAccess.viewerAccessProfile, {});
  assert.equal(adminAccess.isAuthenticated && adminAccess.canAccessQaVisual, true);
  assert.ok(await s.as(adminUser).query(internal.qaVisual.campaigns.getActive, { campaignId: s.cLegacy }));
  assert.ok(await s.as(adminUser).query(internal.qaVisual.campaigns.getActive, { campaignId: s.cB }));
});

test("a new campaign needs a client the user can access, and a brand when only brands are assigned", async () => {
  const s = await setup();
  const draft = (folder: string, client?: { clientId: Id<"corClients">; brandId?: Id<"clientBrands"> }) => ({
    name: folder, driveFolderId: folder, reviewKey: folder, ...(client ? { client } : {}),
  });
  const save = (userId: Id<"users">, args: ReturnType<typeof draft>) =>
    s.as(userId).mutation(internal.qaVisual.campaigns.saveDraft, args);

  await assert.rejects(save(s.delivery, draft("f1")), /Elegí el cliente/);
  await assert.rejects(save(s.delivery, draft("f1", { clientId: s.clientB })), /No tenés acceso/);
  await assert.rejects(save(s.brandDelivery, draft("f1", { clientId: s.clientA })), /No tenés acceso/);
  await assert.rejects(
    save(s.brandDelivery, draft("f1", { clientId: s.clientA, brandId: s.brandA2 })),
    /No tenés acceso/,
  );
  await assert.rejects(
    save(s.superAdmin, draft("f1", { clientId: s.clientB, brandId: s.brandA1 })),
    /no pertenece/,
  );
  const ok = await save(s.brandDelivery, draft("f1", { clientId: s.clientA, brandId: s.brandA1 }));
  assert.equal(ok.status, "draft");
  assert.equal((await save(s.delivery, draft("f2", { clientId: s.clientA }))).status, "draft");
  assert.equal((await save(s.superAdmin, draft("f3", { clientId: s.clientB }))).status, "draft");

  // The folder of another client's campaign is "already registered", without its name.
  const taken = await save(s.delivery, draft("folder-B", { clientId: s.clientA }));
  assert.equal(taken.status, "existing");
  assert.ok(!("name" in taken));

  // Drafts are listed by scope too.
  assert.deepEqual(names(await s.as(s.brandDelivery).query(api.qaVisual.campaigns.drafts, {})), ["f1"]);
  assert.deepEqual(names(await s.as(s.delivery).query(api.qaVisual.campaigns.drafts, {})), ["f1", "f2"]);
  assert.deepEqual(names(await s.as(s.superAdmin).query(api.qaVisual.campaigns.drafts, {})), ["f1", "f2", "f3"]);

  // A draft saved before the rule (no client) is not created until it gets one.
  const legacy = await s.t.run((ctx) =>
    ctx.db.insert("qaVisualCampaigns", {
      name: "Viejo", driveFolderId: "old", reviewKey: "old", status: "draft", createdBy: s.superAdmin,
    }),
  );
  const activate = (client?: { clientId: Id<"corClients"> }) =>
    s.as(s.superAdmin).mutation(internal.qaVisual.campaigns.activate, {
      campaignId: legacy, name: "Viejo", sourceSelection: {}, ...(client ? { client } : {}),
    });
  assert.equal((await activate()).status, "needsClient");
  // Delivery cannot even see it (it has no client).
  assert.equal(
    (
      await s.as(s.delivery).mutation(internal.qaVisual.campaigns.activate, {
        campaignId: legacy, name: "Viejo", sourceSelection: {}, client: { clientId: s.clientA },
      })
    ).status,
    "missing",
  );
});

test("the client picker offers the assigned clients and, for brand assignments, only those brands", async () => {
  const s = await setup();
  assert.deepEqual(await s.as(s.delivery).query(api.qaVisual.campaigns.clientOptions, {}), [
    { id: s.clientA, name: "Cliente A", wholeClient: true },
  ]);
  assert.deepEqual(await s.as(s.brandDelivery).query(api.qaVisual.campaigns.clientOptions, {}), [
    { id: s.clientA, name: "Cliente A", wholeClient: false },
  ]);
  assert.deepEqual(
    (await s.as(s.brandDelivery).query(api.qaVisual.campaigns.clientBrands, { clientId: s.clientA })).map((b) => b.name),
    ["Marca A1"],
  );
  assert.deepEqual(
    (await s.as(s.delivery).query(api.qaVisual.campaigns.clientBrands, { clientId: s.clientA })).map((b) => b.name),
    ["Marca A1", "Marca A2"],
  );
  assert.deepEqual(
    (await s.as(s.superAdmin).query(api.qaVisual.campaigns.clientOptions, {})).map((c) => c.name),
    ["Cliente A", "Cliente B"],
  );
});

test("the client of a campaign cannot be changed when sending to the client", async () => {
  const s = await setup();
  const configure = (campaignId: Id<"qaVisualCampaigns">, clientId: Id<"corClients">, brandId?: Id<"clientBrands">) =>
    s.as(s.superAdmin).mutation(api.qaVisual.clientReview.configure, {
      campaignId, clientId, ...(brandId ? { brandId } : {}), enabled: true, agencyLabel: "PTO99",
    });
  await assert.rejects(configure(s.cA, s.clientB), /no se puede cambiar/);
  await assert.rejects(configure(s.cA, s.clientA, s.brandA1), /no se puede cambiar/);
  await configure(s.cA, s.clientA);
  // A campaign created before the rule, without a client, gets one here once.
  await configure(s.cLegacy, s.clientB);
  await assert.rejects(configure(s.cLegacy, s.clientA), /no se puede cambiar/);
});

test("Delivery previews the client portal only for its clients' campaigns", async () => {
  const s = await setup();
  const portal = await s.as(s.delivery).query(api.qaVisual.clientPortal.campaigns, {});
  assert.equal(portal.mode, "preview");
  assert.deepEqual(names(portal.campaigns), ["A", "A1", "A2"]);
  await assert.rejects(s.as(s.delivery).query(api.qaVisual.clientPortal.gallery, { campaignId: s.cB }));
  const all = await s.as(s.superAdmin).query(api.qaVisual.clientPortal.campaigns, {});
  assert.deepEqual(names(all.campaigns), ["A", "A1", "A2", "B"]);
});

test("only the restricted roles lose the chat, the tasks and the control panel", async () => {
  const s = await setup();
  const profile = (userId: Id<"users">) => s.as(userId).query(api.data.userAccess.viewerAccessProfile, {});
  const d = await profile(s.delivery);
  assert.ok(d.isAuthenticated && d.kind === "internal");
  assert.equal(d.canAccessQaVisual, true);
  assert.equal(d.canUseChat, false);
  assert.equal(d.canAccessControlPanel, false);
  assert.equal(d.isDelivery, true);
  for (const userId of [s.regular, s.noRole, s.superAdmin]) {
    const p = await profile(userId);
    assert.ok(p.isAuthenticated);
    assert.equal(p.canUseChat, true);
    assert.equal(p.canAccessControlPanel, true);
    assert.equal(p.isDelivery, false);
  }
  assert.equal((await profile(s.regular)).canAccessQaVisual, false);
  assert.equal((await profile(s.superAdmin)).canAccessQaVisual, true);

  // External with a piece role keeps brief chat and "Mis tareas" (when enabled), plus pieceRole.
  const piece = await profile(s.pieceReviewer);
  assert.ok(piece.isAuthenticated);
  assert.equal(piece.pieceRole, "pieceReview");
  assert.equal(piece.canAccessExternalRequests, true);
  assert.equal(piece.canUseChat, true);
  assert.equal(piece.canAccessControlPanel, false);
  // External without a piece role keeps "Mis tareas" and the chat as before.
  const brief = await profile(s.briefExternal);
  assert.ok(brief.isAuthenticated);
  assert.equal(brief.canAccessExternalRequests, true);
  assert.equal(brief.canUseChat, true);
  assert.equal(brief.canAccessControlPanel, false);

  // The brief chat refuses internal delivery in the backend, not only in the UI.
  await assert.rejects(
    s.as(s.delivery).mutation(api.messaging.threads.createThread, {}),
    /chat de briefs/,
  );
  await assert.rejects(
    s.as(s.delivery).mutation(api.messaging.chat.sendMessage, { threadId: "t", prompt: "hola" }),
    /chat de briefs/,
  );
  // Everyone else (including external piece reviewers) passes this check.
  for (const userId of [s.regular, s.noRole, s.superAdmin, s.briefExternal, s.pieceReviewer]) {
    await s.as(userId).mutation(api.messaging.chat.sendMessage, { threadId: "t", prompt: "hola" }).then(
      () => undefined,
      (error: Error) => assert.doesNotMatch(String(error), /chat de briefs/),
    );
  }

  await s.t.run(async (ctx) => {
    // Delivery is assigned to client A for QA Visual, but never gets its tasks.
    const task = { corClientId: 1 } as never;
    assert.equal(await hasTaskAccess(ctx, task, s.delivery), false);
    assert.equal(await hasTaskAccess(ctx, task, s.regular), true);
    assert.equal(await canUseTaskWorkspace(ctx, s.delivery), false);
    assert.equal(await canUseTaskWorkspace(ctx, s.regular), true);
    assert.equal(await canUseTaskWorkspace(ctx, s.noRole), true);
    assert.equal(await canUseTaskWorkspace(ctx, s.pieceReviewer), true);
    // External tasks of client B (board enabled).
    const external = { source: "external", clientId: s.clientB, convexStatus: "active" } as never;
    assert.equal(await hasExternalRequestsAccess(ctx, s.pieceReviewer), true);
    assert.equal(await canViewExternalRequest(ctx, s.pieceReviewer, external), true);
    assert.equal(await hasExternalRequestsAccess(ctx, s.briefExternal), true);
    assert.equal(await canViewExternalRequest(ctx, s.briefExternal, external), true);
  });
});

test("before registering, the folder of another client's campaign cannot be checked or corrected", async () => {
  const s = await setup();
  const available = (userId: Id<"users">, driveFolderId: string) =>
    s.as(userId).query(internal.qaVisual.campaigns.folderAvailable, { driveFolderId });
  assert.equal(await available(s.delivery, "folder-B"), false);
  assert.equal(await available(s.delivery, "folder-A"), true);
  assert.equal(await available(s.delivery, "new-folder"), true);
  assert.equal(await available(s.superAdmin, "folder-B"), true);

  // The actions stop before reading Drive when the folder is not available.
  const ctx = {
    runQuery: async (fn: unknown) =>
      getFunctionName(fn as never) !== "qaVisual/campaigns:folderAvailable",
  } as unknown as ActionCtx;
  const folderUrl = "https://drive.google.com/drive/folders/folder-B";
  type Action<A, R> = { _handler(ctx: ActionCtx, args: A): Promise<R> };
  const checked = await (inspect as unknown as Action<{ folderUrl: string }, { error?: string }>)
    ._handler(ctx, { folderUrl });
  assert.match(checked.error ?? "", /ya está registrada/);
  const reviewed = await (reviewMapping as unknown as Action<{ folderUrl: string }, { error?: string }>)
    ._handler(ctx, { folderUrl });
  assert.match(reviewed.error ?? "", /ya está registrada/);
});

test("restricted roles get no conversations; everyone else keeps theirs", async () => {
  const s = await setup();
  await s.t.run(async (ctx) => {
    const workspaceId = await ctx.db.insert("workspaces", { ownerId: s.delivery, createdAt: 1 });
    for (const userId of [s.delivery, s.regular])
      await ctx.db.insert("chatThreads", {
        threadId: `thread-${userId}`, userId, workspaceId, title: "Brief viejo", createdAt: 1, updatedAt: 1,
      });
  });
  const threads = (userId: Id<"users">) =>
    s.as(userId).query(api.messaging.threads.getMyThreads, { paginationOpts: { cursor: null, numItems: 20 } });
  assert.equal((await threads(s.delivery)).page.length, 0);
  assert.equal((await threads(s.pieceReviewer)).page.length, 0);
  assert.equal((await threads(s.regular)).page.length, 1);
  assert.deepEqual(await s.as(s.delivery).query(api.messaging.threads.searchMyThreads, { search: "brief" }), []);
  assert.equal((await s.as(s.regular).query(api.messaging.threads.searchMyThreads, { search: "brief" })).length, 1);
});
