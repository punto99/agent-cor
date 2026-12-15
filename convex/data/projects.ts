// convex/data/projects.ts
// =====================================================
// CRUD de proyectos locales (tabla intermedia Client → Project → Task).
//
// Los proyectos se crean primero en Convex (editables en Panel de Control).
// Cuando el usuario publica, se sincronizan a COR.
// =====================================================

import { v } from "convex/values";
import {
  query,
  mutation,
  internalMutation,
  internalQuery,
  internalAction,
} from "../_generated/server";
import { internal } from "../_generated/api";
import { getAuthUserId } from "@convex-dev/auth/server";
import { getProjectManagementProvider } from "../integrations/registry";
import { shouldRetry, getRetryDelay, formatRetryError, isClientError, MAX_RETRY_ATTEMPTS } from "../lib/corRetry";
import { isInternalUserActive } from "../lib/internalUserStatus";
import { isDeliveryUser } from "../lib/workspaceAccess";
import { positiveDeliverables } from "../lib/deliverableAnalytics";

async function isExternalUser(ctx: any, userId: any) {
  const approvedExternalUser = await ctx.db
    .query("approvedExternalUsers")
    .withIndex("by_user", (q: any) => q.eq("userId", userId))
    .unique();
  return Boolean(approvedExternalUser);
}

/** Active internal user that uses projects and tasks (Delivery only works in QA Visual). */
async function canWorkOnProjects(ctx: any, userId: any) {
  return (await isInternalUserActive(ctx, userId)) && !(await isDeliveryUser(ctx, userId));
}

async function hasFullClientAccess(ctx: any, clientId: any, userId: any) {
  if (!(await canWorkOnProjects(ctx, userId))) return false;
  const assignments = await ctx.db
    .query("clientUserAssignments")
    .withIndex("by_client_and_user", (q: any) =>
      q.eq("clientId", clientId).eq("userId", userId)
    )
    .collect();

  return assignments.some((assignment: any) => assignment.brandId === undefined);
}

async function hasAnyClientAccess(ctx: any, clientId: any, userId: any) {
  if (!(await canWorkOnProjects(ctx, userId))) return false;
  const assignments = await ctx.db
    .query("clientUserAssignments")
    .withIndex("by_client_and_user", (q: any) =>
      q.eq("clientId", clientId).eq("userId", userId)
    )
    .collect();

  return assignments.length > 0;
}

export async function hasProjectAccess(ctx: any, project: any, userId: any) {
  if (!(await canWorkOnProjects(ctx, userId))) return false;
  if (project.clientBrandId) {
    const brand = await ctx.db.get(project.clientBrandId);
    if (!brand?.clientId) return false;

    const assignments = await ctx.db
      .query("clientUserAssignments")
      .withIndex("by_client_and_user", (q: any) =>
        q.eq("clientId", brand.clientId).eq("userId", userId)
      )
      .collect();

    return assignments.some(
      (assignment: any) =>
        assignment.brandId === undefined || assignment.brandId === project.clientBrandId
    );
  }

  if (project.corClientId) {
    const client = await ctx.db
      .query("corClients")
      .withIndex("by_corClientId", (q: any) => q.eq("corClientId", project.corClientId))
      .unique();
    if (!client) return false;
    return await hasFullClientAccess(ctx, client._id, userId);
  }

  return project.createdBy === String(userId);
}

function normalizePage(value: number | undefined, fallback: number) {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(1, Math.trunc(value));
}

function normalizePerPage(value: number | undefined, fallback: number) {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(50, Math.max(1, Math.trunc(value)));
}

function normalizeOptionalCorId(value: number | undefined) {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  const normalized = Math.trunc(value);
  return normalized > 0 ? normalized : undefined;
}

function projectEndsBefore(projectEndDate: string | undefined, dateEnd: string) {
  if (!projectEndDate) return false;
  const normalizedEndDate = projectEndDate.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(normalizedEndDate)) return false;
  return normalizedEndDate < dateEnd;
}

// ==================== QUERIES ====================

/**
 * Obtiene un proyecto por su ID.
 */
export const getProject = query({
  args: { projectId: v.id("projects") },
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("No autenticado");
    if (await isExternalUser(ctx, userId)) return null;

    const project = await ctx.db.get(args.projectId);
    if (project?.convexStatus === "deleted") return null;
    if (project && !(await hasProjectAccess(ctx, project, userId))) return null;
    return project;
  },
});

/**
 * Lista proyectos creados por el usuario autenticado.
 */
export const listMyProjects = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("No autenticado");
    if (await isExternalUser(ctx, userId)) return [];
    if (!(await canWorkOnProjects(ctx, userId))) return [];

    const projectsById = new Map<string, any>();

    const ownProjects = await ctx.db
      .query("projects")
      .withIndex("by_createdBy", (q) => q.eq("createdBy", userId))
      .collect();
    for (const project of ownProjects) projectsById.set(project._id, project);

    const assignments = await ctx.db
      .query("clientUserAssignments")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .collect();

    for (const assignment of assignments) {
      if (assignment.brandId) {
        const brandProjects = await ctx.db
          .query("projects")
          .withIndex("by_clientBrandId", (q) => q.eq("clientBrandId", assignment.brandId))
          .collect();
        for (const project of brandProjects) projectsById.set(project._id, project);
        continue;
      }

      const client = await ctx.db.get(assignment.clientId);
      if (!client) continue;

      const clientProjects = await ctx.db
        .query("projects")
        .withIndex("by_corClientId", (q) => q.eq("corClientId", client.corClientId))
        .collect();
      for (const project of clientProjects) projectsById.set(project._id, project);
    }

    return Array.from(projectsById.values())
      .filter((p) => p.convexStatus !== "deleted")
      .sort((a, b) => b._creationTime - a._creationTime);
  },
});

/**
 * Busca un proyecto por threadId.
 * Uso interno — el agente necesita saber si ya existe un proyecto para el thread actual.
 */
export const getProjectByThread = internalQuery({
  args: { threadId: v.string() },
  handler: async (ctx, args) => {
    const project = await ctx.db
      .query("projects")
      .withIndex("by_threadId", (q) => q.eq("threadId", args.threadId))
      .unique();
    if (project?.convexStatus === "deleted") return null;
    return project;
  },
});

/**
 * Obtiene un proyecto por su ID (uso interno desde actions).
 */
export const getProjectInternal = internalQuery({
  args: { projectId: v.id("projects") },
  handler: async (ctx, args) => {
    const project = await ctx.db.get(args.projectId);
    if (project?.convexStatus === "deleted") return null;
    return project;
  },
});

export const listPublishedLocalProjectsForClient = query({
  args: {
    clientId: v.id("corClients"),
    brandId: v.optional(v.number()),
    productId: v.optional(v.number()),
    page: v.optional(v.number()),
    perPage: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("No autenticado");
    if (await isExternalUser(ctx, userId)) {
      throw new Error("Esta búsqueda está disponible solo para usuarios internos.");
    }

    const client = await ctx.db.get(args.clientId);
    if (!client) {
      throw new Error("Cliente no encontrado.");
    }

    const hasAccess = await hasAnyClientAccess(ctx, args.clientId, userId);
    if (!hasAccess) {
      throw new Error("No tienes permisos para consultar proyectos de este cliente.");
    }

    const page = normalizePage(args.page, 1);
    const perPage = normalizePerPage(args.perPage, 20);
    const brandId = normalizeOptionalCorId(args.brandId);
    const productId = brandId
      ? normalizeOptionalCorId(args.productId)
      : undefined;
    const today = new Date().toISOString().slice(0, 10);
    const projectsById = new Map<string, any>();

    const byClientId = await ctx.db
      .query("projects")
      .withIndex("by_clientId", (q) => q.eq("clientId", args.clientId))
      .collect();
    for (const project of byClientId) {
      projectsById.set(String(project._id), project);
    }

    const byCorClientId = await ctx.db
      .query("projects")
      .withIndex("by_corClientId", (q) => q.eq("corClientId", client.corClientId))
      .collect();
    for (const project of byCorClientId) {
      projectsById.set(String(project._id), project);
    }

    const clientBrands = await ctx.db
      .query("clientBrands")
      .withIndex("by_client", (q) => q.eq("clientId", args.clientId))
      .collect();
    for (const brand of clientBrands) {
      const brandProjects = await ctx.db
        .query("projects")
        .withIndex("by_clientBrandId", (q) => q.eq("clientBrandId", brand._id))
        .collect();
      for (const project of brandProjects) {
        projectsById.set(String(project._id), project);
      }
    }

    const projects = Array.from(projectsById.values())
      .filter((project) => {
        if (project.convexStatus === "deleted") return false;
        if (!project.corProjectId) return false;
        if (project.corSyncStatus !== "synced") return false;
        if (projectEndsBefore(project.endDate, today)) return false;
        if (brandId !== undefined && project.brandId !== brandId) return false;
        if (productId !== undefined && project.productId !== productId) return false;
        return true;
      })
      .sort((a, b) => {
        const aEnd = a.endDate || "9999-12-31";
        const bEnd = b.endDate || "9999-12-31";
        if (aEnd !== bEnd) return aEnd.localeCompare(bEnd);
        return a.name.localeCompare(b.name, "es", { sensitivity: "base" });
      });

    const total = projects.length;
    const lastPage = Math.max(1, Math.ceil(total / perPage));
    const start = (page - 1) * perPage;

    return {
      client: {
        clientId: client._id,
        name: client.name,
        corClientId: client.corClientId,
      },
      projects: projects.slice(start, start + perPage).map((project) => ({
        id: project.corProjectId as number,
        localProjectId: project._id,
        name: project.name,
        endDate: project.endDate,
        status: project.status,
        deliverables: project.deliverables,
      })),
      page,
      perPage,
      total,
      lastPage,
    };
  },
});

// ==================== MUTATIONS ====================

/**
 * Crea un proyecto local en Convex.
 * Llamado internamente por el flujo del createTaskTool.
 * El proyecto nace con corSyncStatus = "pending" (editable antes de publicar).
 */
export const createProjectInternal = internalMutation({
  args: {
    name: v.string(),
    brief: v.optional(v.string()),
    startDate: v.optional(v.string()),
    endDate: v.optional(v.string()),
    status: v.string(),
    clientId: v.optional(v.id("corClients")),
    createdBy: v.optional(v.string()),
    threadId: v.optional(v.string()),
    corClientId: v.optional(v.number()),
    pmId: v.optional(v.number()),
    deliverables: v.optional(v.number()),
    estimatedTime: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const projectId = await ctx.db.insert("projects", {
      updatedAt: Date.now(),
      name: args.name,
      brief: args.brief,
      startDate: args.startDate,
      endDate: args.endDate,
      status: args.status,
      convexStatus: "active",
      clientId: args.clientId,
      createdBy: args.createdBy,
      threadId: args.threadId,
      corClientId: args.corClientId,
      pmId: args.pmId,
      deliverables: args.deliverables,
      estimatedTime: args.estimatedTime,
      corSyncStatus: "pending",
    });

    console.log(`[projects] ✅ Proyecto creado: "${args.name}" (ID: ${projectId})`);
    return projectId;
  },
});

/**
 * Soft delete de proyecto local (Convex): marca convexStatus="deleted".
 * No elimina ni modifica nada en COR.
 */
export const softDeleteProject = mutation({
  args: {
    projectId: v.id("projects"),
  },
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("No autenticado");
    if (await isExternalUser(ctx, userId)) {
      throw new Error("Los usuarios externos no pueden eliminar proyectos desde el panel.");
    }

    const project = await ctx.db.get(args.projectId);
    if (!project) throw new Error("Proyecto no encontrado");
    if (!(await hasProjectAccess(ctx, project, userId))) {
      throw new Error("No tienes permisos para eliminar este proyecto.");
    }

    if (project.convexStatus === "deleted") {
      return { success: true, message: "El proyecto ya estaba eliminado." };
    }

    await ctx.db.patch(args.projectId, {
      updatedAt: Date.now(),
      convexStatus: "deleted",
    });

    // Al eliminar proyecto localmente, eliminar también sus tasks locales para evitar huérfanos.
    const projectTasks = await ctx.db
      .query("tasks")
      .withIndex("by_projectId", (q) => q.eq("projectId", args.projectId))
      .collect();

    for (const task of projectTasks) {
      await ctx.db.patch(task._id, {
        updatedAt: Date.now(),
        convexStatus: "deleted",
      });
    }

    return {
      success: true,
      message: `Proyecto eliminado del panel junto con ${projectTasks.length} tarea(s).`,
    };
  },
});

/**
 * Actualiza campos de un proyecto existente.
 * Usado desde el Panel de Control para edición pre/post-publicación.
 * Si el proyecto está publicado en COR, dispara sincronización automática.
 */
export const updateProjectFields = mutation({
  args: {
    projectId: v.id("projects"),
    name: v.optional(v.string()),
    brief: v.optional(v.string()),
    startDate: v.optional(v.string()),
    endDate: v.optional(v.string()),
    status: v.optional(v.string()),
    estimatedTime: v.optional(v.number()),
    billable: v.optional(v.boolean()),
    incomeType: v.optional(v.string()),
    deliverables: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("No autenticado");
    if (await isExternalUser(ctx, userId)) {
      throw new Error("Los usuarios externos no pueden editar proyectos desde el panel.");
    }

    const project = await ctx.db.get(args.projectId);
    if (!project) throw new Error("Proyecto no encontrado");

    // ─── Bloquear edición durante sincronización ───
    if (project.corSyncStatus === "syncing" || project.corSyncStatus === "retrying") {
      throw new Error(
        "El proyecto se está sincronizando con el sistema externo. Espera a que termine la sincronización antes de editar."
      );
    }

    // ─── Validación de permisos (clientUserAssignments) ───
    if (!(await hasProjectAccess(ctx, project, userId))) {
      throw new Error("No tienes permisos para editar este proyecto.");
    }

    // Construir objeto de actualización solo con los campos proporcionados
    const updates: Record<string, unknown> = {};
    if (args.name !== undefined) updates.name = args.name;
    if (args.brief !== undefined) updates.brief = args.brief;
    if (args.startDate !== undefined) updates.startDate = args.startDate;
    if (args.endDate !== undefined) updates.endDate = args.endDate;
    if (args.status !== undefined) updates.status = args.status;
    if (args.estimatedTime !== undefined) updates.estimatedTime = args.estimatedTime;
    if (args.billable !== undefined) updates.billable = args.billable;
    if (args.incomeType !== undefined) updates.incomeType = args.incomeType;
    if (args.deliverables !== undefined) updates.deliverables = args.deliverables;

    if (Object.keys(updates).length === 0) return;

    await ctx.db.patch(args.projectId, { ...updates, updatedAt: Date.now() });
    console.log(`[projects] ✅ Proyecto "${project.name}" actualizado (${Object.keys(updates).join(", ")})`);

    // Programar sync a COR si corresponde
    const changedFields = Object.keys(updates);
    await ctx.scheduler.runAfter(0, internal.data.projects.scheduleProjectSyncToCOR, {
      projectId: args.projectId,
      changedFields,
    });
  },
});

/**
 * Mutation interna para actualizar un proyecto (llamada desde editProjectTool del agente).
 */
export const updateProjectInternal = internalMutation({
  args: {
    projectId: v.id("projects"),
    updates: v.object({
      name: v.optional(v.string()),
      brief: v.optional(v.string()),
      startDate: v.optional(v.string()),
      endDate: v.optional(v.string()),
      deliverables: v.optional(v.number()),
      estimatedTime: v.optional(v.number()),
    }),
  },
  handler: async (ctx, args) => {
    console.log(`[projects.updateProjectInternal] Actualizando proyecto ${args.projectId}...`);
    const project = await ctx.db.get(args.projectId);
    if (!project) throw new Error("Proyecto no encontrado");

    const updateData: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(args.updates)) {
      if (value !== undefined) {
        updateData[key] = value;
      }
    }

    if (Object.keys(updateData).length === 0) return args.projectId;

    await ctx.db.patch(args.projectId, { ...updateData, updatedAt: Date.now() });
    console.log(`[projects.updateProjectInternal] ✅ Proyecto actualizado`);
    return args.projectId;
  },
});

/**
 * Mutation interna: programa la sincronización de ediciones locales hacia COR.
 * Verifica que el proyecto esté publicado, marca "syncing" y schedula la action.
 */
export const scheduleProjectSyncToCOR = internalMutation({
  args: {
    projectId: v.id("projects"),
    changedFields: v.array(v.string()),
  },
  handler: async (ctx, args) => {
    const project = await ctx.db.get(args.projectId);
    if (!project) return;

    if (!project.corProjectId) {
      console.log(`[scheduleProjectSyncToCOR] Proyecto ${args.projectId} no está publicado en COR, omitiendo sync.`);
      return;
    }

    // Solo permitir sync si el proyecto está en estado sincronizable
    if (!project.corProjectId) return;
    if (!["synced", "retrying", "error"].includes(project.corSyncStatus || "")) {
      console.log(`[scheduleProjectSyncToCOR] Proyecto ${args.projectId} en estado "${project.corSyncStatus}", omitiendo sync.`);
      return;
    }

    console.log(`[scheduleProjectSyncToCOR] 🔄 Programando sync para proyecto ${args.projectId}`);
    await ctx.db.patch(args.projectId, {
      corSyncStatus: "syncing",
      corSyncAttempt: 0,
      corSyncError: undefined,
    });

    await ctx.scheduler.runAfter(0, internal.data.projects.syncProjectEditToCORAction, {
      projectId: args.projectId,
      changedFields: args.changedFields,
      attempt: 0,
    });
  },
});

/**
 * Campos de proyecto que tienen equivalente directo en COR.
 */
const COR_PROJECT_SYNCABLE_FIELDS = new Set([
  "name", "brief", "startDate", "endDate", "deliverables", "estimatedTime", "status",
]);

/**
 * Action interna: sincroniza una edición local de proyecto hacia COR.
 * Incluye reintentos automáticos con backoff exponencial.
 */
export const syncProjectEditToCORAction = internalAction({
  args: {
    projectId: v.id("projects"),
    changedFields: v.array(v.string()),
    attempt: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const attempt = args.attempt ?? 0;
    console.log("\n========================================");
    console.log("[SyncProjectEdit] 🔄 SINCRONIZANDO PROYECTO → COR");
    console.log(`[SyncProjectEdit] Proyecto Convex ID: ${args.projectId}`);
    console.log(`[SyncProjectEdit] Campos cambiados: ${args.changedFields.join(", ")}`);
    console.log(`[SyncProjectEdit] Intento: ${attempt + 1}/${MAX_RETRY_ATTEMPTS}`);
    console.log("========================================\n");

    try {
      const project = await ctx.runQuery(internal.data.projects.getProjectInternal, {
        projectId: args.projectId,
      });

      if (!project) {
        console.error("[SyncProjectEdit] ❌ Proyecto no encontrado en Convex");
        return;
      }

      if (!["synced", "syncing", "retrying"].includes(project.corSyncStatus || "")) {
        console.error(`[SyncProjectEdit] ❌ Proyecto no está en estado sincronizable (estado: ${project.corSyncStatus}). Abortando.`);
        return;
      }

      const corProjectId = project.corProjectId;
      if (!corProjectId) {
        console.error("[SyncProjectEdit] ❌ Proyecto no tiene corProjectId. Abortando.");
        return;
      }

      // Solo sincronizar campos que aplican
      const syncableChanges = args.changedFields.filter((f) => COR_PROJECT_SYNCABLE_FIELDS.has(f));
      if (syncableChanges.length === 0) {
        console.log("[SyncProjectEdit] ℹ️ No hay campos sincronizables con COR");
        // Restaurar a synced ya que no hay nada que sincronizar
        await ctx.runMutation(internal.data.projects.updateProjectPublishStatus, {
          projectId: args.projectId,
          corSyncStatus: "synced",
        });
        return;
      }

      console.log(`[SyncProjectEdit] 📝 Campos a sincronizar: ${syncableChanges.join(", ")}`);

      const updatePayload: Record<string, unknown> = {};
      if (syncableChanges.includes("name")) updatePayload.name = project.name;
      if (syncableChanges.includes("brief")) updatePayload.brief = project.brief;
      if (syncableChanges.includes("startDate")) updatePayload.startDate = project.startDate;
      if (syncableChanges.includes("endDate")) updatePayload.endDate = project.endDate;
      if (syncableChanges.includes("deliverables")) updatePayload.deliverables = project.deliverables;
      if (syncableChanges.includes("estimatedTime")) updatePayload.estimatedTime = project.estimatedTime;
      if (syncableChanges.includes("status")) updatePayload.status = project.status;

      const provider = getProjectManagementProvider();
      const result = await provider.updateProject(corProjectId, updatePayload as any);

      if (!result.success) {
        throw new Error(result.error || "Error desconocido de COR");
      }

      // ÉXITO — marcar como synced y limpiar estado de retry
      await ctx.runMutation(internal.data.projects.updateProjectSyncMetadata, {
        projectId: args.projectId,
        corSyncStatus: "synced",
        corSyncedAt: Date.now(),
        corSyncAttempt: 0,
        corSyncError: undefined,
      });

      console.log(`[SyncProjectEdit] ✅ Sincronización completada`);
      console.log("========================================\n");
    } catch (error) {
      const errorMsg = formatRetryError(error);
      console.error(`[SyncProjectEdit] ❌ Error (intento ${attempt + 1}):`, errorMsg);

      // Errores 4xx son de validación/cliente — nunca se resuelven reintentando
      const canRetry = !isClientError(error) && shouldRetry(attempt);

      if (canRetry) {
        const delay = getRetryDelay(attempt)!;
        console.log(`[SyncProjectEdit] 🔄 Reintentando en ${delay / 1000}s (intento ${attempt + 2}/${MAX_RETRY_ATTEMPTS})`);

        await ctx.runMutation(internal.data.projects.updateProjectSyncMetadata, {
          projectId: args.projectId,
          corSyncStatus: "retrying",
          corSyncError: `Intento ${attempt + 1}/${MAX_RETRY_ATTEMPTS} falló: ${errorMsg}`,
          corSyncAttempt: attempt + 1,
        });

        await ctx.scheduler.runAfter(delay, internal.data.projects.syncProjectEditToCORAction, {
          projectId: args.projectId,
          changedFields: args.changedFields,
          attempt: attempt + 1,
        });
      } else {
        if (isClientError(error)) {
          console.error(`[SyncProjectEdit] 🚫 Error de cliente (4xx) — no se reintenta: ${errorMsg}`);
        } else {
          console.error(`[SyncProjectEdit] 🚫 Reintentos agotados para proyecto ${args.projectId}`);
        }
        await ctx.runMutation(internal.data.projects.updateProjectSyncMetadata, {
          projectId: args.projectId,
          corSyncStatus: "error",
          corSyncError: isClientError(error)
            ? `Error de validación COR (no reintentable): ${errorMsg}`
            : `Falló después de ${MAX_RETRY_ATTEMPTS} intentos. Último error: ${errorMsg}`,
          corSyncAttempt: attempt,
        });
      }
    }
  },
});

/**
 * Mutation interna para actualizar metadata de sync de proyecto.
 */
export const updateProjectSyncMetadata = internalMutation({
  args: {
    projectId: v.id("projects"),
    corSyncStatus: v.optional(v.string()),
    corSyncedAt: v.optional(v.number()),
    corSyncAttempt: v.optional(v.number()),
    corSyncError: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const updateData: Record<string, unknown> = {};
    if (args.corSyncStatus !== undefined) updateData.corSyncStatus = args.corSyncStatus;
    if (args.corSyncedAt !== undefined) updateData.corSyncedAt = args.corSyncedAt;
    if (args.corSyncAttempt !== undefined) updateData.corSyncAttempt = args.corSyncAttempt;
    if (args.corSyncError !== undefined) updateData.corSyncError = args.corSyncError;
    // Limpiar error cuando se marca synced
    if (args.corSyncStatus === "synced") {
      updateData.corSyncError = undefined;
      updateData.corSyncAttempt = 0;
    }

    if (Object.keys(updateData).length > 0) {
      await ctx.db.patch(args.projectId, updateData);
    }
  },
});

/**
 * Actualiza el estado de publicación de un proyecto.
 * Llamado desde la action de publicación después de crear en COR.
 */
export const updateProjectPublishStatus = internalMutation({
  args: {
    projectId: v.id("projects"),
    corProjectId: v.optional(v.number()),
    corSyncStatus: v.string(),
    corSyncError: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const updates: Record<string, unknown> = {
      corSyncStatus: args.corSyncStatus,
    };

    if (args.corProjectId !== undefined) {
      updates.corProjectId = args.corProjectId;
    }
    if (args.corSyncError !== undefined) {
      updates.corSyncError = args.corSyncError;
    }
    if (args.corSyncStatus === "synced") {
      updates.corSyncedAt = Date.now();
      updates.corSyncError = undefined;
    }

    await ctx.db.patch(args.projectId, updates);
    console.log(`[projects] 🔄 Proyecto ${args.projectId} → ${args.corSyncStatus}`);
  },
});

export const attachProjectToExistingCORProject = internalMutation({
  args: {
    projectId: v.optional(v.id("projects")),
    taskId: v.optional(v.id("tasks")),
    corProjectId: v.number(),
    name: v.optional(v.string()),
    brief: v.optional(v.string()),
    startDate: v.optional(v.string()),
    endDate: v.optional(v.string()),
    status: v.optional(v.string()),
    deliverables: v.optional(v.number()),
    taskDeliverablesIncluded: v.optional(v.number()),
    estimatedTime: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const previousProject = args.projectId
      ? await ctx.db.get(args.projectId)
      : null;

    const existingProjects = await ctx.db
      .query("projects")
      .withIndex("by_corProjectId", (q) => q.eq("corProjectId", args.corProjectId))
      .collect();
    const canonicalProject = existingProjects
      .filter(
        (project) =>
          project._id !== args.projectId && project.convexStatus !== "deleted",
      )
      .sort((a, b) => a._creationTime - b._creationTime)[0];
    const destination = canonicalProject ?? previousProject;
    const task = args.taskId ? await ctx.db.get(args.taskId) : null;
    const included = args.taskDeliverablesIncluded;

    const updates: Record<string, unknown> = {
      updatedAt: Date.now(),
      corProjectId: args.corProjectId,
      corSyncStatus: "synced",
      corSyncError: undefined,
      corSyncedAt: Date.now(),
      corSyncAttempt: 0,
      corMissingInCOR: undefined,
    };

    if (args.name !== undefined) updates.name = args.name;
    if (args.brief !== undefined) updates.brief = args.brief;
    if (args.startDate !== undefined) updates.startDate = args.startDate;
    if (args.endDate !== undefined) updates.endDate = args.endDate;
    if (args.status !== undefined) updates.status = args.status;
    if (args.deliverables !== undefined) updates.deliverables = args.deliverables;
    if (args.estimatedTime !== undefined) {
      updates.estimatedTime = args.estimatedTime;
    }
    if (destination && task && included !== undefined) {
      const allocation = task.projectDeliverableAllocation;
      const alreadyCovered = task.projectId === destination._id && allocation?.trackedOnProject
        ? allocation.amount : 0;
      updates.deliverablesCoveredByTasks = Math.max(
        0, positiveDeliverables(destination.deliverablesCoveredByTasks) - alreadyCovered,
      ) + positiveDeliverables(included);
    }
    const taskAllocation = task && included !== undefined ? {
      updatedAt: Date.now(),
      projectDeliverableAllocation: { amount: positiveDeliverables(included), trackedOnProject: true },
    } : {};

    if (canonicalProject) {
      await ctx.db.patch(canonicalProject._id, updates);

      if (args.taskId) {
        await ctx.db.patch(args.taskId, {
          projectId: canonicalProject._id,
          ...taskAllocation,
        });
      }

      let deletedUnusedProject = false;
      if (args.projectId && previousProject) {
        const remainingTasksForPreviousProject = await ctx.db
          .query("tasks")
          .withIndex("by_projectId", (q) => q.eq("projectId", args.projectId!))
          .collect();
        const hasOtherActiveTasks = remainingTasksForPreviousProject.some(
          (task) =>
            task._id !== args.taskId && task.convexStatus !== "deleted",
        );

        if (!hasOtherActiveTasks) {
          await ctx.db.delete(args.projectId);
          if (args.taskId) {
            const task = await ctx.db.get(args.taskId);
            if (task) await ctx.db.patch(args.taskId, {
              updatedAt: Date.now(),
              replacedProjectIds: [...new Set([...(task.replacedProjectIds ?? []), args.projectId])],
            });
          }
          deletedUnusedProject = true;
        } else if (task && included !== undefined && !task.projectDeliverableAllocation?.trackedOnProject) {
          // The old project's stored total still includes this amount.
          const covered = task.projectDeliverableAllocation?.amount ?? positiveDeliverables(task.deliverablesCount);
          if (covered > 0) await ctx.db.patch(previousProject._id, {
            updatedAt: Date.now(),
            deliverablesCoveredByTasks: positiveDeliverables(previousProject.deliverablesCoveredByTasks) + covered,
          });
        }
      }

      return {
        projectId: canonicalProject._id,
        reusedExistingProject: true,
        deletedUnusedProject,
      };
    }

    if (!args.projectId || !previousProject) {
      throw new Error("Proyecto seleccionado no encontrado en Convex.");
    }

    await ctx.db.patch(args.projectId, updates);

    if (args.taskId) {
      await ctx.db.patch(args.taskId, {
        projectId: args.projectId,
        ...taskAllocation,
      });
    }

    return {
      projectId: args.projectId,
      reusedExistingProject: false,
      deletedUnusedProject: false,
    };
  },
});

/**
 * Mutation pública: reintento manual de sincronización de proyecto con COR.
 * Llamada desde la UI cuando el usuario hace clic en "Reintentar" después de un error.
 */
export const retryProjectSync = mutation({
  args: {
    projectId: v.id("projects"),
  },
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("No autenticado");
    if (await isExternalUser(ctx, userId)) {
      throw new Error("Los usuarios externos no pueden sincronizar proyectos con COR.");
    }

    const project = await ctx.db.get(args.projectId);
    if (!project) throw new Error("Proyecto no encontrado");

    // Verificar permisos (clientUserAssignments)
    if (!(await hasProjectAccess(ctx, project, userId))) {
      throw new Error(
        "No tienes permisos para reintentar la sincronización de este proyecto."
      );
    }

    if (!["error", "retrying"].includes(project.corSyncStatus || "")) {
      throw new Error("El proyecto no está en estado de error para reintentar.");
    }

    if (!project.corProjectId) {
      throw new Error("El proyecto no tiene ID de COR. Debe publicarse primero desde la task.");
    }

    console.log(`[retryProjectSync] 🔄 Reintentando sync de proyecto ${args.projectId}`);
    await ctx.db.patch(args.projectId, {
      corSyncStatus: "syncing",
      corSyncAttempt: 0,
      corSyncError: undefined,
    });

    const allSyncFields = ["name", "brief", "startDate", "endDate", "deliverables", "estimatedTime"];
    await ctx.scheduler.runAfter(0, internal.data.projects.syncProjectEditToCORAction, {
      projectId: args.projectId,
      changedFields: allSyncFields,
      attempt: 0,
    });

    return { success: true, message: "Sincronización reintentada" };
  },
});
