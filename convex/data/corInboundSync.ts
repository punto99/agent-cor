// convex/data/corInboundSync.ts
// =====================================================
// Sync inbound: COR → Convex
//
// Permite al usuario traer manualmente los últimos datos de COR
// para actualizar una task y su proyecto en Convex.
// COR es la fuente de verdad — si algo cambió allá, se refleja acá.
//
// Flujo:
//   1. Usuario clickea RefreshCcw en el dialog
//   2. startPullFromCOR (mutation) verifica auth/permisos y schedula la action
//   3. pullFromCORAction (action) llama a COR API y ejecuta mutations de update
//   4. applyInboundTaskUpdate / applyInboundProjectUpdate aplican cambios atómicamente
// =====================================================

import { v } from "convex/values";
import {
  mutation,
  internalQuery,
  internalMutation,
  internalAction,
  type ActionCtx,
} from "../_generated/server";
import type { Id } from "../_generated/dataModel";
import { paginationOptsValidator } from "convex/server";
import { internal } from "../_generated/api";
import { getAuthUserId } from "@convex-dev/auth/server";
import { getProjectManagementProvider } from "../integrations/registry";
import type { ExternalProject, ProjectManagementProvider } from "../integrations/types";
import { CORNotFoundError } from "../integrations/corProvider";
import { hashText } from "../lib/briefFormat";
import { notifyAnalytics } from "../analytics/notify";
import { isInternalUserActive } from "../lib/internalUserStatus";
import { isDeliveryUser } from "../lib/workspaceAccess";
import { patchTaskWithStatusNotification } from "../lib/taskStatusNotifications";

const SCHEDULED_SYNC_STATE_KEY = "scheduled-cor-inbound-sync";
const SCHEDULED_EXPIRED_SYNC_STATE_KEY = "scheduled-expired-cor-inbound-sync";
const SCHEDULED_SYNC_LEASE_MS = 8 * 60 * 1000;
const SCHEDULED_TASKS_PER_PAGE = 100;
const SCHEDULED_PROJECTS_PER_PAGE = 100;
const SCHEDULED_MAX_WORKERS_PER_DISPATCH = 800;
const SCHEDULED_MAX_PAGES_PER_DISPATCH = 50;
const SCHEDULED_WORKERS_PER_DELAY_BATCH = 100;
const SCHEDULED_WORKER_BATCH_STAGGER_MS = 250;
const SCHEDULED_DISPATCHER_CONTINUE_DELAY_MS = 1_000;
const SCHEDULED_ATTACHMENT_DELAY_MS = 30_000;

const SCHEDULED_TASK_BUCKETS = [
  { key: "active-dated", convexStatus: "active", includeUndated: false },
  { key: "legacy-dated", convexStatus: undefined, includeUndated: false },
  { key: "active-undated", convexStatus: "active", includeUndated: true },
  { key: "legacy-undated", convexStatus: undefined, includeUndated: true },
] as const;

const SCHEDULED_PROJECT_BUCKETS = [
  { key: "active-dated", convexStatus: "active", includeUndated: false },
  { key: "legacy-dated", convexStatus: undefined, includeUndated: false },
  { key: "active-undated", convexStatus: "active", includeUndated: true },
  { key: "legacy-undated", convexStatus: undefined, includeUndated: true },
] as const;

type ScheduledDateMode = "current" | "expired";

function parseCORTaskId(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null;
  const parsed = parseInt(String(raw).trim(), 10);
  return Number.isFinite(parsed) ? parsed : null;
}

function getEcuadorDateKey(now = Date.now()): string {
  const utcMinusFive = new Date(now - 5 * 60 * 60 * 1000);
  return utcMinusFive.toISOString().slice(0, 10);
}

async function isExternalUser(ctx: any, userId: any) {
  const approvedExternalUser = await ctx.db
    .query("approvedExternalUsers")
    .withIndex("by_user", (q: any) => q.eq("userId", userId))
    .unique();
  return Boolean(approvedExternalUser);
}

async function hasFullClientAccess(ctx: any, clientId: any, userId: any) {
  const assignments = await ctx.db
    .query("clientUserAssignments")
    .withIndex("by_client_and_user", (q: any) =>
      q.eq("clientId", clientId).eq("userId", userId),
    )
    .collect();

  return assignments.some(
    (assignment: any) => assignment.brandId === undefined,
  );
}

async function hasTaskAccess(ctx: any, task: any, userId: any) {
  if (!(await isInternalUserActive(ctx, userId))) return false;
  if (await isDeliveryUser(ctx, userId)) return false;
  if (task.clientBrandId) {
    const brand = await ctx.db.get(task.clientBrandId);
    if (!brand?.clientId) return false;

    const assignments = await ctx.db
      .query("clientUserAssignments")
      .withIndex("by_client_and_user", (q: any) =>
        q.eq("clientId", brand.clientId).eq("userId", userId),
      )
      .collect();

    return assignments.some(
      (assignment: any) =>
        assignment.brandId === undefined ||
        assignment.brandId === task.clientBrandId,
    );
  }

  if (task.corClientId) {
    const client = await ctx.db
      .query("corClients")
      .withIndex("by_corClientId", (q: any) =>
        q.eq("corClientId", task.corClientId),
      )
      .unique();
    if (!client) return false;
    return await hasFullClientAccess(ctx, client._id, userId);
  }

  return task.createdBy === String(userId);
}

async function ensureInboundProjectProduct(
  ctx: ActionCtx,
  provider: ProjectManagementProvider,
  project: ExternalProject,
  localClientId: number | undefined,
) {
  if (!project.productId || !project.brandId || (localClientId && localClientId !== project.clientId)) return;
  const catalog = internal.data.subBrands;
  const existing = await ctx.runQuery(catalog.getByCorProductId, { corProductId: project.productId });
  if (existing) return;
  const category = await ctx.runQuery(catalog.getLocalBrandByCorId, { corBrandId: project.brandId });
  if (!category || category.corClientId !== project.clientId) return;
  const products = await provider.listAllProducts();
  const product = products.find(candidate => candidate.id === project.productId &&
    candidate.brandId === category.corBrandId && candidate.clientId === category.corClientId);
  if (!product) throw new Error(`No se pudo resolver el producto COR ${project.productId} para el proyecto ${project.id}.`);
  await ctx.runMutation(catalog.upsertSubBrand, {
    clientBrandId: category._id, clientId: category.clientId, corClientId: product.clientId,
    corBrandId: product.brandId, corProductId: product.id, name: product.name,
  });
}

async function resolveInboundProjectTaxonomy(
  ctx: any,
  args: {
    corClientId?: number;
    corBrandId: number;
    corProductId?: number;
  },
) {
  const brand = await ctx.db
    .query("clientBrands")
    .withIndex("by_corBrandId", (q: any) => q.eq("corBrandId", args.corBrandId))
    .unique();

  const validBrand =
    brand &&
    (args.corClientId === undefined || brand.corClientId === args.corClientId)
      ? brand
      : null;

  let subBrand = null;
  if (validBrand && args.corProductId !== undefined) {
    const candidate = await ctx.db
      .query("subBrands")
      .withIndex("by_corBrandId_and_corProductId", (q: any) =>
        q
          .eq("corBrandId", args.corBrandId)
          .eq("corProductId", args.corProductId!),
      )
      .unique();

    if (candidate && candidate.clientBrandId === validBrand._id) {
      subBrand = candidate;
    }
  }

  return {
    brandId: args.corBrandId,
    productId: args.corProductId,
    clientBrandId: validBrand?._id,
    brandName: validBrand?.name,
    subBrandId: subBrand?._id,
    subBrandName: subBrand?.name,
  };
}

// ==================== ENTRY POINT (pública) ====================

/**
 * Mutation pública: el usuario solicita actualizar una task desde COR.
 * Verifica auth + permisos + que la task esté publicada.
 * Schedula la action via scheduler para no bloquear la UI.
 */
export const startPullFromCOR = mutation({
  args: {
    taskId: v.id("tasks"),
  },
  handler: async (ctx, args) => {
    // 1. Auth
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("No autenticado");
    if (await isExternalUser(ctx, userId)) {
      throw new Error(
        "Los usuarios externos no pueden actualizar tasks desde COR.",
      );
    }

    // 2. Leer task
    const task = await ctx.db.get(args.taskId);
    if (!task) throw new Error("Task no encontrada");

    // 3. Solo permitir pull si está publicada y en estado estable
    if (!task.corTaskId) {
      throw new Error("La task no está publicada en el sistema externo.");
    }
    if (task.corSyncStatus === "syncing" || task.corSyncStatus === "retrying") {
      throw new Error(
        "La task se está sincronizando. Espera a que termine antes de actualizar.",
      );
    }

    // 4. Verificar permisos (clientUserAssignments)
    if (!(await hasTaskAccess(ctx, task, userId))) {
      throw new Error(
        `No tienes permisos para actualizar esta task desde COR.`,
      );
    }

    // 5. Programar la action (no bloquea UI)
    await ctx.scheduler.runAfter(
      0,
      internal.data.corInboundSync.pullFromCORAction,
      {
        taskId: args.taskId,
      },
    );

    return { success: true };
  },
});

// ==================== ACTION: llamada a COR ====================

/**
 * Action interna: consulta COR API y actualiza task + proyecto en Convex.
 * Máximo 2 llamadas HTTP: una para task, una para proyecto.
 */
export const pullFromCORAction = internalAction({
  args: {
    taskId: v.id("tasks"),
  },
  handler: async (ctx, args) => {
    console.log("\n========================================");
    console.log("[InboundSync] 🔄 PULL COR → CONVEX");
    console.log(`[InboundSync] Task Convex ID: ${args.taskId}`);
    console.log("========================================\n");

    try {
      // 1. Leer task de Convex para obtener IDs de COR
      const task = await ctx.runQuery(internal.data.tasks.getTaskByIdInternal, {
        taskId: args.taskId as string,
      });

      if (!task) {
        console.error("[InboundSync] ❌ Task no encontrada en Convex");
        return;
      }

      if (!task.corTaskId) {
        console.error("[InboundSync] ❌ Task no tiene corTaskId");
        return;
      }

      const provider = getProjectManagementProvider();
      const corTaskId = parseCORTaskId(task.corTaskId);
      if (corTaskId === null) {
        console.error(
          `[InboundSync] ❌ corTaskId inválido para task ${args.taskId}: ${String(task.corTaskId)}`,
        );
        return;
      }

      // 2. Traer task de COR
      console.log(`[InboundSync] 📡 Consultando task COR ${task.corTaskId}...`);
      let corTask = null;
      try {
        corTask = await provider.getTask(corTaskId);
      } catch (error) {
        if (error instanceof CORNotFoundError) {
          await ctx.runMutation(
            internal.data.corInboundSync.setTaskNotFoundInCOR,
            {
              taskId: args.taskId,
              missing: true,
            },
          );
          console.warn(
            `[InboundSync] ⚠️ Task COR ${task.corTaskId} no encontrada para task ${args.taskId}`,
          );
          corTask = null;
        } else {
          throw error;
        }
      }

      if (!corTask) {
        console.warn(
          `[InboundSync] ⚠️ Task COR ${task.corTaskId} no encontrada (¿eliminada?)`,
        );
      } else {
        await ctx.runMutation(
          internal.data.corInboundSync.setTaskNotFoundInCOR,
          {
            taskId: args.taskId,
            missing: false,
          },
        );

        // Aplicar cambios de la task
        const taskUpdateResult = await ctx.runMutation(
          internal.data.corInboundSync.applyInboundTaskUpdate,
          {
            taskId: args.taskId,
            corTitle: corTask.title,
            corDescription: corTask.description ?? undefined,
            corDeadline: corTask.deadline ?? undefined,
            corPriority: corTask.priority ?? undefined,
            corStatus: corTask.status ?? undefined,
          },
        );

        if (taskUpdateResult?.statusChanged) {
          await ctx.runMutation(
            (internal as any).data.trello.enqueueTrelloOutboundSyncFromCOR,
            { taskId: args.taskId, kind: "status" },
          );
        }

        if (taskUpdateResult?.trelloFieldsChanged) {
          await ctx.runMutation(
            (internal as any).data.trello.enqueueTrelloOutboundSyncFromCOR,
            { taskId: args.taskId, kind: "fields" },
          );
        }

        if (taskUpdateResult?.analyticsChanged) await notifyAnalytics(ctx, [args.taskId]);

        // COR attachments are not imported; outbound uploads remain independent.
      }

      // 3. Traer proyecto de COR (si la task tiene corProjectId)
      if (task.corProjectId && task.projectId) {
        console.log(
          `[InboundSync] 📡 Consultando proyecto COR ${task.corProjectId}...`,
        );
        let corProject = null;
        try {
          corProject = await provider.getProject(task.corProjectId);
        } catch (error) {
          if (error instanceof CORNotFoundError) {
            await ctx.runMutation(
              internal.data.corInboundSync.setProjectNotFoundInCOR,
              {
                projectId: task.projectId,
                missing: true,
              },
            );
            console.warn(
              `[InboundSync] ⚠️ Proyecto COR ${task.corProjectId} no encontrado para proyecto ${task.projectId}`,
            );
            corProject = null;
          } else {
            throw error;
          }
        }

        if (!corProject) {
          console.warn(
            `[InboundSync] ⚠️ Proyecto COR ${task.corProjectId} no encontrado (¿eliminado?)`,
          );
        } else {
          await ctx.runMutation(
            internal.data.corInboundSync.setProjectNotFoundInCOR,
            {
              projectId: task.projectId,
              missing: false,
            },
          );
          await ensureInboundProjectProduct(ctx, provider, corProject, task.corClientId);
          const analyticsChanged = await ctx.runMutation(
            internal.data.corInboundSync.applyInboundProjectUpdate,
            {
              projectId: task.projectId,
              corName: corProject.name,
              corBrief: corProject.brief ?? undefined,
              corStartDate: corProject.startDate ?? undefined,
              corEndDate: corProject.endDate ?? undefined,
              corDeliverables: corProject.deliverables ?? undefined,
              corStatus: corProject.status ?? undefined,
              corEstimatedTime: corProject.estimatedTime ?? undefined,
              corBrandId: corProject.brandId,
              corProductId: corProject.productId,
            },
          );
          if (analyticsChanged) await notifyAnalytics(ctx, [task.projectId]);
        }
      }

      console.log("[InboundSync] ✅ Pull completado");
      console.log("========================================\n");
    } catch (error) {
      console.error(
        "[InboundSync] ❌ Error en pull:",
        error instanceof Error ? error.message : error,
      );
    }
  },
});

export const emergencyCancelInboundSchedules = mutation({
  args: {},
  handler: async (ctx) => {
    const scheduled = await ctx.db.system
      .query("_scheduled_functions")
      .collect();

    let cancelled = 0;
    for (const item of scheduled) {
      const serialized = JSON.stringify(item);
      if (
        serialized.includes("corInboundSync") ||
        serialized.includes("processTrelloOutboundSyncQueue") ||
        serialized.includes("syncTaskFieldsFromCORToTrello") ||
        serialized.includes("syncTaskStatusFromCORToTrello")
      ) {
        await ctx.scheduler.cancel(item._id);
        cancelled += 1;
      }
    }

    return { cancelled };
  },
});

// ==================== SCHEDULED INBOUND SYNC (cron) ====================

type ScheduledCursorMap = Record<string, string>;
type ScheduledEntity = "tasks" | "projects";

function parseScheduledCursorMap(raw: unknown): ScheduledCursorMap {
  if (typeof raw !== "string" || raw.trim() === "") return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }

    const cursors: ScheduledCursorMap = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === "string" && value !== "") {
        cursors[key] = value;
      }
    }
    return cursors;
  } catch {
    return {};
  }
}

function stringifyScheduledCursorMap(cursors: ScheduledCursorMap): string {
  return JSON.stringify(cursors);
}

function getScheduledCursorKey(
  entity: ScheduledEntity,
  dateMode: ScheduledDateMode,
  bucketKey: string,
) {
  return `v2|${entity}|${dateMode}|${bucketKey}`;
}

function isInvalidCursorError(error: unknown) {
  return (
    error instanceof Error &&
    (error.message.includes("InvalidCursor") ||
      error.message.includes("cursor is from a different query"))
  );
}

async function getNextScheduledTaskPage(
  ctx: any,
  args: {
    bucketIndex: number;
    cursorMap: ScheduledCursorMap;
    numItems: number;
    dateMode: ScheduledDateMode;
    dateKey: string;
  },
) {
  let bucketIndex = Math.max(0, args.bucketIndex);
  const cursorMap = { ...args.cursorMap };

  while (bucketIndex < SCHEDULED_TASK_BUCKETS.length) {
    const bucket = SCHEDULED_TASK_BUCKETS[bucketIndex];
    if (args.dateMode === "expired" && bucket.includeUndated) {
      bucketIndex += 1;
      continue;
    }

    const cursorKey = getScheduledCursorKey(
      "tasks",
      args.dateMode,
      bucket.key,
    );
    const runQueryArgs = {
      convexStatus: bucket.convexStatus,
      dateMode: args.dateMode,
      dateKey: args.dateKey,
      includeUndated: bucket.includeUndated,
    };
    let page;
    try {
      page = await ctx.runQuery(
        internal.data.corInboundSync.listTasksForScheduledPull,
        {
          ...runQueryArgs,
          paginationOpts: {
            cursor: cursorMap[cursorKey] || null,
            numItems: args.numItems,
          },
        },
      );
    } catch (error) {
      if (!isInvalidCursorError(error)) throw error;
      console.warn(
        `[InboundSync][Cron] Cursor inválido para tasks ${cursorKey}; se reintenta desde el inicio del bucket.`,
      );
      delete cursorMap[cursorKey];
      page = await ctx.runQuery(
        internal.data.corInboundSync.listTasksForScheduledPull,
        {
          ...runQueryArgs,
          paginationOpts: {
            cursor: null,
            numItems: args.numItems,
          },
        },
      );
    }

    const nextBucketIndex = page.isDone ? bucketIndex + 1 : bucketIndex;
    if (page.isDone) {
      delete cursorMap[cursorKey];
    } else {
      cursorMap[cursorKey] = page.continueCursor;
    }

    if (page.page.length > 0 || !page.isDone) {
      return {
        bucket: bucket.key,
        page: page.page,
        nextBucketIndex,
        nextCursorMap: cursorMap,
        exhausted: false,
      };
    }

    bucketIndex = nextBucketIndex;
  }

  return {
    bucket: "",
    page: [],
    nextBucketIndex: SCHEDULED_TASK_BUCKETS.length,
    nextCursorMap: cursorMap,
    exhausted: true,
  };
}

async function getNextScheduledProjectPage(
  ctx: any,
  args: {
    bucketIndex: number;
    cursorMap: ScheduledCursorMap;
    numItems: number;
    dateMode: ScheduledDateMode;
    dateKey: string;
  },
) {
  let bucketIndex = Math.max(0, args.bucketIndex);
  const cursorMap = { ...args.cursorMap };

  while (bucketIndex < SCHEDULED_PROJECT_BUCKETS.length) {
    const bucket = SCHEDULED_PROJECT_BUCKETS[bucketIndex];
    if (args.dateMode === "expired" && bucket.includeUndated) {
      bucketIndex += 1;
      continue;
    }

    const cursorKey = getScheduledCursorKey(
      "projects",
      args.dateMode,
      bucket.key,
    );
    const runQueryArgs = {
      convexStatus: bucket.convexStatus,
      dateMode: args.dateMode,
      dateKey: args.dateKey,
      includeUndated: bucket.includeUndated,
    };
    let page;
    try {
      page = await ctx.runQuery(
        internal.data.corInboundSync.listProjectsForScheduledPull,
        {
          ...runQueryArgs,
          paginationOpts: {
            cursor: cursorMap[cursorKey] || null,
            numItems: args.numItems,
          },
        },
      );
    } catch (error) {
      if (!isInvalidCursorError(error)) throw error;
      console.warn(
        `[InboundSync][Cron] Cursor inválido para projects ${cursorKey}; se reintenta desde el inicio del bucket.`,
      );
      delete cursorMap[cursorKey];
      page = await ctx.runQuery(
        internal.data.corInboundSync.listProjectsForScheduledPull,
        {
          ...runQueryArgs,
          paginationOpts: {
            cursor: null,
            numItems: args.numItems,
          },
        },
      );
    }

    const nextBucketIndex = page.isDone ? bucketIndex + 1 : bucketIndex;
    if (page.isDone) {
      delete cursorMap[cursorKey];
    } else {
      cursorMap[cursorKey] = page.continueCursor;
    }

    if (page.page.length > 0 || !page.isDone) {
      return {
        bucket: bucket.key,
        page: page.page,
        nextBucketIndex,
        nextCursorMap: cursorMap,
        exhausted: false,
      };
    }

    bucketIndex = nextBucketIndex;
  }

  return {
    bucket: "",
    page: [],
    nextBucketIndex: SCHEDULED_PROJECT_BUCKETS.length,
    nextCursorMap: cursorMap,
    exhausted: true,
  };
}

/**
 * Lista paginada de tasks locales activas para sync programado.
 * Las finalizadas quedan fuera del cron normal.
 */
export const listTasksForScheduledPull = internalQuery({
  args: {
    convexStatus: v.optional(v.union(v.literal("active"), v.literal("deleted"))),
    dateMode: v.union(v.literal("current"), v.literal("expired")),
    dateKey: v.string(),
    includeUndated: v.boolean(),
    paginationOpts: paginationOptsValidator,
  },
  handler: async (ctx, args) => {
    const matchesDateMode = (deadline: unknown) => {
      if (args.includeUndated) return deadline === undefined;
      if (typeof deadline !== "string" || deadline.trim() === "") return false;
      if (args.dateMode === "expired") {
        return deadline < args.dateKey;
      }
      return deadline >= args.dateKey;
    };

    // Both ranges page by creation time. A date update cannot reorder a dated task mid-scan.
    const tasks = ctx.db.query("tasks");
    const range = args.includeUndated
      ? tasks.withIndex("by_convexStatus_deadline", (q) =>
          q.eq("convexStatus", args.convexStatus).eq("deadline", undefined),
        )
      : tasks.withIndex("by_convexStatus", (q) =>
          q.eq("convexStatus", args.convexStatus),
        );
    const page = await range.order("desc").paginate(args.paginationOpts);

    return {
      ...page,
      page: page.page.filter((task) => {
        if (task.status === "finalizada") return false;
        if (!task.corTaskId) return false;
        if (
          task.corSyncStatus === "syncing" ||
          task.corSyncStatus === "retrying"
        ) {
          return false;
        }
        return matchesDateMode(task.deadline);
      }),
    };
  },
});

/**
 * Lista paginada de proyectos locales activos para sync programado.
 * Los finalizados quedan fuera del cron normal.
 */
export const listProjectsForScheduledPull = internalQuery({
  args: {
    convexStatus: v.optional(v.union(v.literal("active"), v.literal("deleted"))),
    dateMode: v.union(v.literal("current"), v.literal("expired")),
    dateKey: v.string(),
    includeUndated: v.boolean(),
    paginationOpts: paginationOptsValidator,
  },
  handler: async (ctx, args) => {
    const matchesDateMode = (endDate: unknown) => {
      if (args.includeUndated) return endDate === undefined;
      if (typeof endDate !== "string" || endDate.trim() === "") return false;
      if (args.dateMode === "expired") {
        return endDate < args.dateKey;
      }
      return endDate >= args.dateKey;
    };

    const projects = ctx.db.query("projects");
    const range = args.includeUndated
      ? projects.withIndex("by_convexStatus_endDate", (q) =>
          q.eq("convexStatus", args.convexStatus).eq("endDate", undefined),
        )
      : projects.withIndex("by_convexStatus", (q) =>
          q.eq("convexStatus", args.convexStatus),
        );
    const page = await range.order("desc").paginate(args.paginationOpts);

    return {
      ...page,
      page: page.page.filter((project) => {
        if (project.status === "finished") return false;
        if (!project.corProjectId) return false;
        if (
          project.corSyncStatus === "syncing" ||
          project.corSyncStatus === "retrying"
        ) {
          return false;
        }
        return matchesDateMode(project.endDate);
      }),
    };
  },
});

export const claimScheduledInboundSyncRun = internalMutation({
  args: {
    stateKey: v.string(),
  },
  handler: async (ctx, args) => {
    const now = Date.now();
    const existing = await ctx.db
      .query("corInboundSyncState")
      .withIndex("by_key", (q) => q.eq("key", args.stateKey))
      .unique();

    if (existing?.leaseUntil && existing.leaseUntil > now) {
      return {
        claimed: false as const,
        leaseUntil: existing.leaseUntil,
      };
    }

    const baseState: {
      taskStatusIndex: number;
      taskBucketCursors: ScheduledCursorMap;
      projectStatusIndex: number;
      projectBucketCursors: ScheduledCursorMap;
    } = {
      taskStatusIndex: 0,
      taskBucketCursors: {},
      projectStatusIndex: 0,
      projectBucketCursors: {},
    };

    const patch = {
      taskStatusIndex: baseState.taskStatusIndex,
      taskCursor: "",
      taskBucketCursorsJson: stringifyScheduledCursorMap(
        baseState.taskBucketCursors,
      ),
      projectStatusIndex: baseState.projectStatusIndex,
      projectCursor: "",
      projectBucketCursorsJson: stringifyScheduledCursorMap(
        baseState.projectBucketCursors,
      ),
      leaseUntil: now + SCHEDULED_SYNC_LEASE_MS,
      lastRunAt: now,
      lastError: "",
      updatedAt: now,
    };

    if (existing) {
      await ctx.db.patch(existing._id, patch);
    } else {
      await ctx.db.insert("corInboundSyncState", {
        key: args.stateKey,
        ...patch,
      });
    }

    return {
      claimed: true as const,
      ...baseState,
    };
  },
});

export const completeScheduledInboundSyncRun = internalMutation({
  args: {
    stateKey: v.string(),
    taskStatusIndex: v.number(),
    taskBucketCursorsJson: v.string(),
    projectStatusIndex: v.number(),
    projectBucketCursorsJson: v.string(),
    taskCount: v.number(),
    projectCount: v.number(),
  },
  handler: async (ctx, args) => {
    const state = await ctx.db
      .query("corInboundSyncState")
      .withIndex("by_key", (q) => q.eq("key", args.stateKey))
      .unique();
    if (!state) return;

    const now = Date.now();
    await ctx.db.patch(state._id, {
      taskStatusIndex: args.taskStatusIndex,
      taskCursor: "",
      taskBucketCursorsJson: args.taskBucketCursorsJson,
      projectStatusIndex: args.projectStatusIndex,
      projectCursor: "",
      projectBucketCursorsJson: args.projectBucketCursorsJson,
      leaseUntil: 0,
      lastCompletedAt: now,
      lastError: "",
      lastTaskCount: args.taskCount,
      lastProjectCount: args.projectCount,
      updatedAt: now,
    });
  },
});

export const failScheduledInboundSyncRun = internalMutation({
  args: {
    stateKey: v.string(),
    error: v.string(),
  },
  handler: async (ctx, args) => {
    const state = await ctx.db
      .query("corInboundSyncState")
      .withIndex("by_key", (q) => q.eq("key", args.stateKey))
      .unique();
    if (!state) return;

    await ctx.db.patch(state._id, {
      leaseUntil: 0,
      lastError: args.error,
      updatedAt: Date.now(),
    });
  },
});

export const extendScheduledInboundSyncRun = internalMutation({
  args: {
    stateKey: v.string(),
  },
  handler: async (ctx, args) => {
    const state = await ctx.db
      .query("corInboundSyncState")
      .withIndex("by_key", (q) => q.eq("key", args.stateKey))
      .unique();
    if (!state) return;

    const now = Date.now();
    await ctx.db.patch(state._id, {
      leaseUntil: now + SCHEDULED_SYNC_LEASE_MS,
      updatedAt: now,
    });
  },
});

function getScheduledWorkerDelay(workerIndex: number) {
  return (
    Math.floor(workerIndex / SCHEDULED_WORKERS_PER_DELAY_BATCH) *
    SCHEDULED_WORKER_BATCH_STAGGER_MS
  );
}

export const dispatchScheduledInboundSyncPage = internalAction({
  args: {
    stateKey: v.string(),
    dateMode: v.union(v.literal("current"), v.literal("expired")),
    dateKey: v.string(),
    label: v.string(),
    taskStatusIndex: v.number(),
    taskBucketCursorsJson: v.string(),
    projectStatusIndex: v.number(),
    projectBucketCursorsJson: v.string(),
    totalTaskCount: v.number(),
    totalProjectCount: v.number(),
    tasksExhausted: v.boolean(),
    projectsExhausted: v.boolean(),
  },
  handler: async (ctx, args) => {
    let taskStatusIndex = args.taskStatusIndex;
    let taskBucketCursors = parseScheduledCursorMap(
      args.taskBucketCursorsJson,
    );
    let projectStatusIndex = args.projectStatusIndex;
    let projectBucketCursors = parseScheduledCursorMap(
      args.projectBucketCursorsJson,
    );
    let totalTaskCount = args.totalTaskCount;
    let totalProjectCount = args.totalProjectCount;
    let scheduledWorkers = 0;
    let scannedPages = 0;
    let tasksExhausted = args.tasksExhausted;
    let projectsExhausted = args.projectsExhausted;

    try {
      while (
        !tasksExhausted &&
        scheduledWorkers < SCHEDULED_MAX_WORKERS_PER_DISPATCH &&
        scannedPages < SCHEDULED_MAX_PAGES_PER_DISPATCH
      ) {
        const tasksPage = await getNextScheduledTaskPage(ctx, {
          bucketIndex: taskStatusIndex,
          cursorMap: taskBucketCursors,
          numItems: SCHEDULED_TASKS_PER_PAGE,
          dateMode: args.dateMode,
          dateKey: args.dateKey,
        });
        scannedPages += 1;
        taskStatusIndex = tasksPage.nextBucketIndex;
        taskBucketCursors = tasksPage.nextCursorMap;
        tasksExhausted = tasksPage.exhausted;

        for (const task of tasksPage.page as Array<{ _id: Id<"tasks"> }>) {
          await ctx.scheduler.runAfter(
            getScheduledWorkerDelay(scheduledWorkers),
            internal.data.corInboundSync.pullTaskFromCORWorker,
            { taskId: task._id },
          );
          scheduledWorkers += 1;
          totalTaskCount += 1;
        }
      }

      while (
        tasksExhausted &&
        !projectsExhausted &&
        scheduledWorkers < SCHEDULED_MAX_WORKERS_PER_DISPATCH &&
        scannedPages < SCHEDULED_MAX_PAGES_PER_DISPATCH
      ) {
        const projectsPage = await getNextScheduledProjectPage(ctx, {
          bucketIndex: projectStatusIndex,
          cursorMap: projectBucketCursors,
          numItems: SCHEDULED_PROJECTS_PER_PAGE,
          dateMode: args.dateMode,
          dateKey: args.dateKey,
        });
        scannedPages += 1;
        projectStatusIndex = projectsPage.nextBucketIndex;
        projectBucketCursors = projectsPage.nextCursorMap;
        projectsExhausted = projectsPage.exhausted;

        for (const project of projectsPage.page as Array<{
          _id: Id<"projects">;
        }>) {
          await ctx.scheduler.runAfter(
            getScheduledWorkerDelay(scheduledWorkers),
            internal.data.corInboundSync.pullProjectFromCORWorker,
            { projectId: project._id },
          );
          scheduledWorkers += 1;
          totalProjectCount += 1;
        }
      }

      if (tasksExhausted && projectsExhausted) {
        await ctx.runMutation(
          internal.data.corInboundSync.completeScheduledInboundSyncRun,
          {
            stateKey: args.stateKey,
            taskStatusIndex,
            taskBucketCursorsJson:
              stringifyScheduledCursorMap(taskBucketCursors),
            projectStatusIndex,
            projectBucketCursorsJson:
              stringifyScheduledCursorMap(projectBucketCursors),
            taskCount: totalTaskCount,
            projectCount: totalProjectCount,
          },
        );

        console.log(
          `[InboundSync][Cron] ✅ Corrida ${args.label} despachada completa. Tasks: ${totalTaskCount}, Proyectos: ${totalProjectCount}`,
        );
        return;
      }

      await ctx.runMutation(
        internal.data.corInboundSync.extendScheduledInboundSyncRun,
        { stateKey: args.stateKey },
      );
      await ctx.scheduler.runAfter(
        SCHEDULED_DISPATCHER_CONTINUE_DELAY_MS,
        internal.data.corInboundSync.dispatchScheduledInboundSyncPage,
        {
          stateKey: args.stateKey,
          dateMode: args.dateMode,
          dateKey: args.dateKey,
          label: args.label,
          taskStatusIndex,
          taskBucketCursorsJson: stringifyScheduledCursorMap(taskBucketCursors),
          projectStatusIndex,
          projectBucketCursorsJson:
            stringifyScheduledCursorMap(projectBucketCursors),
          totalTaskCount,
          totalProjectCount,
          tasksExhausted,
          projectsExhausted,
        },
      );

      console.log(
        `[InboundSync][Cron] ↪️ Corrida ${args.label} continúa. Workers despachados en este bloque: ${scheduledWorkers}, acumulado tasks/proyectos: ${totalTaskCount}/${totalProjectCount}`,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await ctx.runMutation(
        internal.data.corInboundSync.failScheduledInboundSyncRun,
        { stateKey: args.stateKey, error: message },
      );
      throw error;
    }
  },
});

async function runScheduledInboundSync(
  ctx: any,
  args: {
    stateKey: string;
    dateMode: ScheduledDateMode;
    label: string;
  },
) {
  const dateKey = getEcuadorDateKey();

  console.log("\n========================================");
  console.log(
    `[InboundSync][Cron] ⏱️ Inicio corrida programada ${args.label} COR → Convex (fecha Ecuador: ${dateKey})`,
  );
  console.log("========================================\n");

  const state = await ctx.runMutation(
    internal.data.corInboundSync.claimScheduledInboundSyncRun,
    { stateKey: args.stateKey },
  );

  if (!state.claimed) {
    console.log(
      `[InboundSync][Cron] ⏭️ Hay otra corrida activa para ${args.label} hasta ${state.leaseUntil}, se omite`,
    );
    return;
  }

  try {
    await ctx.scheduler.runAfter(
      0,
      internal.data.corInboundSync.dispatchScheduledInboundSyncPage,
      {
        stateKey: args.stateKey,
        dateMode: args.dateMode,
        dateKey,
        label: args.label,
        taskStatusIndex: state.taskStatusIndex,
        taskBucketCursorsJson: stringifyScheduledCursorMap(
          state.taskBucketCursors,
        ),
        projectStatusIndex: state.projectStatusIndex,
        projectBucketCursorsJson: stringifyScheduledCursorMap(
          state.projectBucketCursors,
        ),
        totalTaskCount: 0,
        totalProjectCount: 0,
        tasksExhausted: false,
        projectsExhausted: false,
      },
    );

    console.log(
      `[InboundSync][Cron] 🚀 Dispatcher ${args.label} agendado para despachar todos los registros elegibles`,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await ctx.runMutation(
      internal.data.corInboundSync.failScheduledInboundSyncRun,
      { stateKey: args.stateKey, error: message },
    );
    throw error;
  }
}

/**
 * Orquestador programado por cron frecuente.
 * Dispara un dispatcher que recorre todos los registros vigentes elegibles.
 */
export const runScheduledInboundSyncAction = internalAction({
  args: {},
  handler: async (ctx) => {
    await runScheduledInboundSync(ctx, {
      stateKey: SCHEDULED_SYNC_STATE_KEY,
      dateMode: "current",
      label: "vigente",
    });
  },
});

/**
 * Orquestador programado diario para tasks/proyectos vencidos.
 */
export const runScheduledExpiredInboundSyncAction = internalAction({
  args: {},
  handler: async (ctx) => {
    await runScheduledInboundSync(ctx, {
      stateKey: SCHEDULED_EXPIRED_SYNC_STATE_KEY,
      dateMode: "expired",
      label: "vencida",
    });
  },
});

// La vinculación puede cambiar entre el aviso, la lectura de COR y la escritura.
function matchesWebhookTarget(
  webhookCorId: number | undefined,
  currentCorId: number | string | undefined,
  record: { convexStatus?: string; corSyncStatus?: string },
) {
  if (webhookCorId === undefined) return true;
  if (String(currentCorId) !== String(webhookCorId)) return false;
  if (record.convexStatus && record.convexStatus !== "active") return false;
  if (record.corSyncStatus === "syncing" || record.corSyncStatus === "retrying") {
    throw new Error(`COR webhook ${webhookCorId}: outbound sync in progress`);
  }
  return true;
}

export const pullTaskFromCORWorker = internalAction({
  args: {
    taskId: v.id("tasks"),
    webhookCorId: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const task = await ctx.runQuery(
      internal.data.tasks.getTaskCORSyncSnapshotInternal,
      {
        taskId: args.taskId as unknown as string,
      },
    );

    if (!task || !matchesWebhookTarget(args.webhookCorId, task.corTaskId, task)) return;

    if (args.webhookCorId === undefined && task.status === "finalizada") {
      console.log(
        `[InboundSync][Cron] ⏭️ Task ${args.taskId} finalizada, se omite`,
      );
      return;
    }

    if (!task.corTaskId) {
      console.log(
        `[InboundSync][Cron] ⏭️ Task ${args.taskId} sin corTaskId, se omite`,
      );
      return;
    }

    if (task.corSyncStatus === "syncing" || task.corSyncStatus === "retrying") {
      console.log(
        `[InboundSync][Cron] ⏭️ Task ${args.taskId} en ${task.corSyncStatus}, se omite`,
      );
      return;
    }

    const corTaskId = parseCORTaskId(task.corTaskId);
    if (corTaskId === null) {
      console.warn(
        `[InboundSync][Cron] ⚠️ Task ${args.taskId} tiene corTaskId inválido (${task.corTaskId})`,
      );
      return;
    }

    const provider = getProjectManagementProvider();
    let corTask = null;
    try {
      corTask = await provider.getTask(corTaskId);
    } catch (error) {
      if (error instanceof CORNotFoundError) {
        await ctx.runMutation(
          internal.data.corInboundSync.setTaskNotFoundInCOR,
          {
            taskId: args.taskId,
            webhookCorId: args.webhookCorId,
            missing: true,
          },
        );
        console.warn(
          `[InboundSync][Cron] ⚠️ Task COR ${task.corTaskId} no encontrada para task ${args.taskId}`,
        );
        return;
      }
      throw error;
    }
    if (!corTask) {
      console.warn(
        `[InboundSync][Cron] ⚠️ Task COR ${task.corTaskId} no encontrada para task ${args.taskId}`,
      );
      return;
    }

    await ctx.runMutation(internal.data.corInboundSync.setTaskNotFoundInCOR, {
      taskId: args.taskId,
      webhookCorId: args.webhookCorId,
      missing: false,
    });

    const taskUpdateResult = await ctx.runMutation(
      internal.data.corInboundSync.applyInboundTaskUpdate,
      {
        taskId: args.taskId,
        webhookCorId: args.webhookCorId,
        corTitle: corTask.title,
        corDescription: corTask.description ?? undefined,
        corDeadline: corTask.deadline ?? undefined,
        corPriority: corTask.priority ?? undefined,
        corStatus: corTask.status ?? undefined,
      },
    );

    if (taskUpdateResult?.statusChanged) {
      await ctx.runMutation(
        (internal as any).data.trello.enqueueTrelloOutboundSyncFromCOR,
        { taskId: args.taskId, kind: "status" },
      );
    }

    if (taskUpdateResult?.trelloFieldsChanged) {
      await ctx.runMutation(
        (internal as any).data.trello.enqueueTrelloOutboundSyncFromCOR,
        { taskId: args.taskId, kind: "fields" },
      );
    }

    if (taskUpdateResult?.analyticsChanged) await notifyAnalytics(ctx, [args.taskId]);

    if (args.webhookCorId !== undefined) return;
    await ctx.scheduler.runAfter(
      SCHEDULED_ATTACHMENT_DELAY_MS,
      internal.data.corInboundSync.pullTaskAttachmentsFromCORWorker,
      {
        taskId: args.taskId,
        corTaskId,
      },
    );
  },
});

/**
 * Worker separado para attachments del cron.
 * Conserva el envío a Trello de archivos ya guardados en Convex.
 * No importa ni elimina adjuntos locales a partir de COR.
 */
export const pullTaskAttachmentsFromCORWorker = internalAction({
  args: {
    taskId: v.id("tasks"),
    corTaskId: v.number(),
  },
  handler: async (ctx, args) => {
    const task = await ctx.runQuery(
      internal.data.tasks.getTaskCORSyncSnapshotInternal,
      {
        taskId: args.taskId as unknown as string,
      },
    );

    if (!task) return;
    if (task.status === "finalizada") {
      console.log(
        `[InboundSync][Attachments] ⏭️ Task ${args.taskId} finalizada, se omite`,
      );
      return;
    }
    if (task.corSyncStatus === "syncing" || task.corSyncStatus === "retrying") {
      console.log(
        `[InboundSync][Attachments] ⏭️ Task ${args.taskId} en ${task.corSyncStatus}, se omite`,
      );
      return;
    }

    const currentCorTaskId = parseCORTaskId(task.corTaskId);
    if (currentCorTaskId !== args.corTaskId) {
      console.warn(
        `[InboundSync][Attachments] ⚠️ Task ${args.taskId} cambió de corTaskId, se omite`,
      );
      return;
    }

    try {
      await ctx.runAction(
        (internal as any).data.trello.syncClientAttachmentsFromCORToTrello,
        { taskId: args.taskId },
      );
    } catch (error) {
      console.warn(
        `[InboundSync][Attachments] ⚠️ No se pudieron sincronizar attachments cliente a Trello para task ${args.taskId}:`,
        error,
      );
    }
  },
});

/**
 * Worker de proyecto para sync inbound programado.
 * Evita conflictos saltando proyectos en syncing/retrying.
 */
export const pullProjectFromCORWorker = internalAction({
  args: {
    projectId: v.id("projects"),
    webhookCorId: v.optional(v.number()),
    verifyDeletion: v.optional(v.literal(true)),
  },
  handler: async (ctx, args) => {
    const project = await ctx.runQuery(
      internal.data.projects.getProjectInternal,
      {
        projectId: args.projectId,
      },
    );

    if (!project || !matchesWebhookTarget(args.webhookCorId, project.corProjectId, project)) return;

    if (args.webhookCorId === undefined && project.status === "finished") {
      console.log(
        `[InboundSync][Cron] ⏭️ Proyecto ${args.projectId} finalizado, se omite`,
      );
      return;
    }

    if (!project.corProjectId) {
      console.log(
        `[InboundSync][Cron] ⏭️ Proyecto ${args.projectId} sin corProjectId, se omite`,
      );
      return;
    }

    if (
      project.corSyncStatus === "syncing" ||
      project.corSyncStatus === "retrying"
    ) {
      console.log(
        `[InboundSync][Cron] ⏭️ Proyecto ${args.projectId} en ${project.corSyncStatus}, se omite`,
      );
      return;
    }

    const provider = getProjectManagementProvider();
    let corProject = null;
    try {
      corProject = await provider.getProject(project.corProjectId);
    } catch (error) {
      if (error instanceof CORNotFoundError) {
        // COR returns 204 for missing projects in this tenant. An empty 200 is ambiguous.
        if (args.verifyDeletion && error.httpStatus !== 204 && error.httpStatus !== 404) {
          throw new Error(`Respuesta inconclusa de COR para el proyecto ${project.corProjectId}: HTTP ${error.httpStatus}`);
        }
        await ctx.runMutation(
          internal.data.corInboundSync.setProjectNotFoundInCOR,
          {
            projectId: args.projectId,
            webhookCorId: args.webhookCorId,
            missing: true,
          },
        );
        console.warn(
          `[InboundSync][Cron] ⚠️ Proyecto COR ${project.corProjectId} no encontrado para proyecto ${args.projectId}`,
        );
        return;
      }
      throw error;
    }
    if (args.verifyDeletion) {
      if (corProject?.id !== project.corProjectId) {
        throw new Error(`No se pudo verificar el proyecto COR ${project.corProjectId}`);
      }
      console.info(`[COR webhook] project.deleted ignorado: el proyecto ${project.corProjectId} sigue en COR`);
      return;
    }
    if (!corProject) {
      console.warn(
        `[InboundSync][Cron] ⚠️ Proyecto COR ${project.corProjectId} no encontrado para proyecto ${args.projectId}`,
      );
      return;
    }

    await ctx.runMutation(
      internal.data.corInboundSync.setProjectNotFoundInCOR,
      {
        projectId: args.projectId,
        webhookCorId: args.webhookCorId,
        missing: false,
      },
    );

    await ensureInboundProjectProduct(ctx, provider, corProject, project.corClientId);
    const analyticsChanged = await ctx.runMutation(
      internal.data.corInboundSync.applyInboundProjectUpdate,
      {
        projectId: args.projectId,
        webhookCorId: args.webhookCorId,
        corName: corProject.name,
        corBrief: corProject.brief ?? undefined,
        corStartDate: corProject.startDate ?? undefined,
        corEndDate: corProject.endDate ?? undefined,
        corDeliverables: corProject.deliverables ?? undefined,
        corStatus: corProject.status ?? undefined,
        corEstimatedTime: corProject.estimatedTime ?? undefined,
        corBrandId: corProject.brandId,
        corProductId: corProject.productId,
      },
    );
    if (analyticsChanged) await notifyAnalytics(ctx, [args.projectId]);
  },
});

/**
 * Marca si la task local ya no existe en COR.
 */
export const setTaskNotFoundInCOR = internalMutation({
  args: {
    taskId: v.id("tasks"),
    webhookCorId: v.optional(v.number()),
    missing: v.boolean(),
  },
  handler: async (ctx, args) => {
    const task = await ctx.db.get(args.taskId);
    if (!task || !matchesWebhookTarget(args.webhookCorId, task.corTaskId, task)) return;

    if (args.missing) {
      await ctx.db.patch(args.taskId, {
        corTaskMissingInCOR: true,
        corSyncError:
          "No encontrada en COR: la tarea no fue encontrada en COR y posiblemente fue eliminada.",
      });
      return;
    }

    const patch: Record<string, string | boolean> = {
      corTaskMissingInCOR: false,
    };

    if (
      task.corSyncError?.startsWith("Eliminado en COR:") ||
      task.corSyncError?.startsWith("No encontrada en COR:")
    ) {
      patch.corSyncError = "";
    }

    await ctx.db.patch(args.taskId, patch as any);
  },
});

/**
 * Marca si el proyecto local ya no existe en COR y propaga el estado a sus tasks.
 */
export const setProjectNotFoundInCOR = internalMutation({
  args: {
    projectId: v.id("projects"),
    webhookCorId: v.optional(v.number()),
    missing: v.boolean(),
  },
  handler: async (ctx, args) => {
    const project = await ctx.db.get(args.projectId);
    if (!project || !matchesWebhookTarget(args.webhookCorId, project.corProjectId, project)) return;

    if (args.missing) {
      await ctx.db.patch(args.projectId, {
        corMissingInCOR: true,
        corSyncError:
          "No encontrado en COR: el proyecto no fue encontrado en COR y posiblemente fue eliminado.",
      });
    } else {
      const patch: Record<string, string | boolean> = {
        corMissingInCOR: false,
      };

      if (
        project.corSyncError?.startsWith("Eliminado en COR:") ||
        project.corSyncError?.startsWith("No encontrado en COR:")
      ) {
        patch.corSyncError = "";
      }

      await ctx.db.patch(args.projectId, patch as any);
    }

    const tasks = await ctx.db
      .query("tasks")
      .withIndex("by_projectId", (q) => q.eq("projectId", args.projectId))
      .collect();

    for (const task of tasks) {
      await ctx.db.patch(task._id, {
        corProjectMissingInCOR: args.missing,
      });
    }
  },
});

// ==================== MUTATIONS: aplicar cambios ====================

/**
 * Aplica cambios de COR a una task en Convex.
 * Guarda atómica: si corSyncStatus cambió (outbound sync en curso), aborta.
 * Solo escribe si al menos un campo cambió (evita re-renders innecesarios).
 */
export const applyInboundTaskUpdate = internalMutation({
  args: {
    taskId: v.id("tasks"),
    webhookCorId: v.optional(v.number()),
    corTitle: v.string(),
    corDescription: v.optional(v.string()),
    corDeadline: v.optional(v.string()),
    corPriority: v.optional(v.number()),
    corStatus: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    // Re-leer la task (estado fresco, atómico dentro de la mutation)
    const task = await ctx.db.get(args.taskId);
    if (!task || !matchesWebhookTarget(args.webhookCorId, task.corTaskId, task)) {
      return {
        updated: false,
        analyticsChanged: false,
        statusChanged: false,
        trelloFieldsChanged: false,
      };
    }

    // Guarda de conflicto: si un outbound sync se inició, no tocar
    if (
      !(args.webhookCorId !== undefined && task.corSyncStatus === undefined) &&
      task.corSyncStatus !== "synced" &&
      task.corSyncStatus !== "error" &&
      task.corSyncStatus !== "pending"
    ) {
      console.log(
        `[InboundSync] ⏭️ Task ${args.taskId} en estado "${task.corSyncStatus}", omitiendo update inbound`,
      );
      return {
        updated: false,
        analyticsChanged: false,
        statusChanged: false,
        trelloFieldsChanged: false,
      };
    }

    // Comparar campos — solo escribir si hay diferencia
    const updates: Record<string, unknown> = {};

    if (args.corTitle !== task.title) updates.title = args.corTitle;
    if (
      args.corDescription !== undefined &&
      args.corDescription !== (task.description ?? "")
    ) {
      updates.description = args.corDescription;
    }
    if (args.corDeadline !== undefined && args.corDeadline !== task.deadline) {
      updates.deadline = args.corDeadline;
    }
    if (args.corPriority !== undefined && args.corPriority !== task.priority) {
      updates.priority = args.corPriority;
    }
    const statusChanged =
      args.corStatus !== undefined && args.corStatus !== task.status;
    if (statusChanged) {
      updates.status = args.corStatus;
    }

    const titleChanged = updates.title !== undefined;
    const descriptionChanged = updates.description !== undefined;
    const deadlineChanged = updates.deadline !== undefined;
    const trelloFieldsChanged =
      titleChanged || descriptionChanged || deadlineChanged;

    if (Object.keys(updates).length === 0) {
      console.log(
        `[InboundSync] ✅ Task ${args.taskId} ya está al día — sin cambios`,
      );
      return {
        updated: false,
        analyticsChanged: false,
        statusChanged: false,
        trelloFieldsChanged: false,
      };
    }

    // Actualizar timestamps de sync (NO lastLocalEditAt — esto no es edición local)
    updates.corSyncedAt = Date.now();
    if (updates.description) {
      updates.corDescriptionHash = hashText(updates.description as string);
    }

    await patchTaskWithStatusNotification(ctx, args.taskId, updates as any, "cor");
    console.log(
      `[InboundSync] ✅ Task ${args.taskId} actualizada: ${Object.keys(updates)
        .filter((k) => !k.startsWith("cor"))
        .join(", ")}`,
    );
    return { updated: true, analyticsChanged: statusChanged || titleChanged || deadlineChanged, statusChanged, trelloFieldsChanged };
  },
});

/**
 * Aplica cambios de COR a un proyecto en Convex.
 * Misma lógica de guarda atómica y comparación que la task.
 */
export const applyInboundProjectUpdate = internalMutation({
  args: {
    projectId: v.id("projects"),
    webhookCorId: v.optional(v.number()),
    corName: v.string(),
    corBrief: v.optional(v.string()),
    corStartDate: v.optional(v.string()),
    corEndDate: v.optional(v.string()),
    corDeliverables: v.optional(v.number()),
    corStatus: v.optional(v.string()),
    corEstimatedTime: v.optional(v.number()),
    corBrandId: v.optional(v.number()),
    corProductId: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const project = await ctx.db.get(args.projectId);
    if (!project || !matchesWebhookTarget(args.webhookCorId, project.corProjectId, project)) return;

    // Guarda de conflicto
    if (
      !(args.webhookCorId !== undefined && project.corSyncStatus === undefined) &&
      project.corSyncStatus !== "synced" &&
      project.corSyncStatus !== "error" &&
      project.corSyncStatus !== "pending"
    ) {
      console.log(
        `[InboundSync] ⏭️ Proyecto ${args.projectId} en estado "${project.corSyncStatus}", omitiendo update inbound`,
      );
      return;
    }

    // Comparar campos
    const updates: Record<string, unknown> = {};

    if (args.corName !== project.name) updates.name = args.corName;
    if (
      args.corBrief !== undefined &&
      args.corBrief !== (project.brief ?? "")
    ) {
      updates.brief = args.corBrief;
    }
    if (
      args.corStartDate !== undefined &&
      args.corStartDate !== project.startDate
    ) {
      updates.startDate = args.corStartDate;
    }
    if (args.corEndDate !== undefined && args.corEndDate !== project.endDate) {
      updates.endDate = args.corEndDate;
    }
    if (
      args.corDeliverables !== undefined &&
      args.corDeliverables !== project.deliverables
    ) {
      updates.deliverables = args.corDeliverables;
    }
    if (args.corStatus !== undefined && args.corStatus !== project.status) {
      updates.status = args.corStatus;
    }
    if (
      args.corEstimatedTime !== undefined &&
      args.corEstimatedTime !== project.estimatedTime
    ) {
      updates.estimatedTime = args.corEstimatedTime;
    }
    if (args.corBrandId !== undefined) {
      const taxonomy = await resolveInboundProjectTaxonomy(ctx, {
        corClientId: project.corClientId,
        corBrandId: args.corBrandId,
        corProductId: args.corProductId,
      });

      if (taxonomy.brandId !== project.brandId)
        updates.brandId = taxonomy.brandId;
      if (taxonomy.clientBrandId !== project.clientBrandId) {
        updates.clientBrandId = taxonomy.clientBrandId;
      }
      if (taxonomy.brandName !== project.brandName)
        updates.brandName = taxonomy.brandName;
      if (taxonomy.productId !== project.productId)
        updates.productId = taxonomy.productId;
      if (taxonomy.subBrandId !== project.subBrandId) {
        updates.subBrandId = taxonomy.subBrandId;
      }
      if (taxonomy.subBrandName !== project.subBrandName) {
        updates.subBrandName = taxonomy.subBrandName;
      }
    }

    if (Object.keys(updates).length === 0) {
      console.log(
        `[InboundSync] ✅ Proyecto ${args.projectId} ya está al día — sin cambios`,
      );
      return;
    }

    updates.corSyncedAt = Date.now();

    const analyticsChanged = ["status", "deliverables", "clientBrandId", "subBrandId"].some(field => field in updates);
    await ctx.db.patch(args.projectId, analyticsChanged ? { ...updates, updatedAt: Date.now() } : updates);
    if (["productId", "subBrandId", "subBrandName"].some(field => field in updates)) {
      await ctx.scheduler.runAfter(0, internal.data.corInboundSync.reconcileProjectTaskBrands, {
        projectId: args.projectId,
      });
    }
    console.log(
      `[InboundSync] ✅ Proyecto ${args.projectId} actualizado: ${Object.keys(
        updates,
      )
        .filter((k) => !k.startsWith("cor"))
        .join(", ")}`,
    );
    return analyticsChanged;
  },
});

// Each page reads the latest project so a later COR edit also wins over queued pages.
export const reconcileProjectTaskBrands = internalMutation({
  args: { projectId: v.id("projects"), cursor: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const project = await ctx.db.get(args.projectId);
    if (!project || project.convexStatus === "deleted") return;
    // Retain the previous mapping until the COR product can be resolved locally.
    if (project.productId !== undefined && !project.subBrandId) {
      console.warn("[InboundSync] Producto pendiente en catálogo", project._id, project.productId);
      return;
    }
    const tasks = await ctx.db.query("tasks")
      .withIndex("by_projectId", q => q.eq("projectId", args.projectId))
      .paginate({ cursor: args.cursor ?? null, numItems: 6 });
    const taxonomy = {
      brandId: project.brandId,
      brandName: project.brandName,
      clientBrandId: project.clientBrandId,
      productId: project.productId,
      subBrandId: project.subBrandId,
      subBrandName: project.subBrandName,
    };
    const changed: Id<"tasks">[] = [];
    for (const task of tasks.page) {
      if (task.convexStatus === "deleted") continue;
      if (task.corClientId !== undefined && project.corClientId !== undefined &&
          task.corClientId !== project.corClientId) continue;
      if (task.clientId && project.clientId && task.clientId !== project.clientId) continue;
      if (Object.entries(taxonomy).every(([key, value]) => task[key as keyof typeof taxonomy] === value)) continue;
      let previousSubBrandId = task.subBrandId;
      if (!previousSubBrandId && task.productId !== undefined && task.brandId !== undefined) {
        const prior = await ctx.db.query("subBrands").withIndex("by_corBrandId_and_corProductId",
          q => q.eq("corBrandId", task.brandId!).eq("corProductId", task.productId!)).unique();
        if (prior && (!task.corClientId || prior.corClientId === task.corClientId)) previousSubBrandId = prior._id;
      }
      await ctx.db.patch(task._id, { ...taxonomy, updatedAt: Date.now() });
      await ctx.runMutation(internal.data.trello.enqueueTrelloOutboundSyncFromCOR, {
        taskId: task._id, kind: "brand", previousSubBrandId,
      });
      changed.push(task._id);
    }
    await notifyAnalytics(ctx, changed);
    if (!tasks.isDone) {
      await ctx.scheduler.runAfter(0, internal.data.corInboundSync.reconcileProjectTaskBrands, {
        projectId: args.projectId, cursor: tasks.continueCursor,
      });
    }
    return { updatedTasks: changed.length, more: !tasks.isDone };
  },
});
