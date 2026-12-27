import { v } from "convex/values";
import { query } from "../_generated/server";
import { getAuthUserId } from "@convex-dev/auth/server";
import { createBoardLabelReader } from "../lib/boardLabel";
import { getAuthorName } from "../lib/authorName";
import { isInternalUserActive } from "../lib/internalUserStatus";
import { isDeliveryUser } from "../lib/workspaceAccess";

async function isExternalUser(ctx: any, userId: any) {
  const approvedExternalUser = await ctx.db
    .query("approvedExternalUsers")
    .withIndex("by_user", (q: any) => q.eq("userId", userId))
    .unique();
  return Boolean(approvedExternalUser);
}

function formatUserName(user: Record<string, unknown> | null) {
  if (!user) return undefined;
  const name = typeof user.name === "string" ? user.name.trim() : "";
  const email = typeof user.email === "string" ? user.email.trim() : "";
  return name || email || undefined;
}

type ActiveTaskStatus = "active" | undefined;

async function collectActiveTasksByIndex(
  ctx: any,
  buildQuery: (convexStatus: ActiveTaskStatus) => any,
) {
  const activeStatuses: ActiveTaskStatus[] = ["active", undefined];
  const pages = await Promise.all(
    activeStatuses.map((convexStatus) => buildQuery(convexStatus).collect()),
  );
  return pages.flat();
}

export const listMyClientProjects = query({
  args: {
    status: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return [];
    if (await isExternalUser(ctx, userId)) return [];
    if (!(await isInternalUserActive(ctx, userId))) return [];
    if (await isDeliveryUser(ctx, userId)) return [];

    const userIdStr = String(userId);
    const assignments = await ctx.db
      .query("clientUserAssignments")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .collect();

    if (assignments.length === 0) return [];

    const fullClientIds = new Set<string>();
    const brandIds = new Set<string>();
    const authorizedClientIds = new Set<string>();

    for (const assignment of assignments) {
      authorizedClientIds.add(String(assignment.clientId));
      if (assignment.brandId) {
        brandIds.add(String(assignment.brandId));
      } else {
        fullClientIds.add(String(assignment.clientId));
      }
    }

    const clientsById = new Map<string, any>();
    const clientDocs = await Promise.all(
      Array.from(authorizedClientIds).map((clientId) => ctx.db.get(clientId as any)),
    );
    for (const client of clientDocs) {
      if (client) clientsById.set(String(client._id), client);
    }

    const brandsById = new Map<string, any>();
    const [assignedBrandDocs, fullClientBrandLists] = await Promise.all([
      Promise.all(Array.from(brandIds).map((brandId) => ctx.db.get(brandId as any))),
      Promise.all(
        Array.from(fullClientIds).map((clientId) =>
          ctx.db
            .query("clientBrands")
            .withIndex("by_client", (q) => q.eq("clientId", clientId as any))
            .collect(),
        ),
      ),
    ]);
    for (const brand of assignedBrandDocs) {
      if (brand) brandsById.set(String(brand._id), brand);
    }
    for (const clientBrands of fullClientBrandLists) {
      for (const brand of clientBrands) brandsById.set(String(brand._id), brand);
    }

    const tasksById = new Map<string, any>();

    for (const clientId of fullClientIds) {
      const ownClientTasks = await collectActiveTasksByIndex(
        ctx,
        (convexStatus) =>
          ctx.db
            .query("tasks")
            .withIndex(
              "by_createdBy_clientId_convexStatus_status",
              (q: any) => {
                const byClient = q
                  .eq("createdBy", userIdStr)
                  .eq("clientId", clientId as any)
                  .eq("convexStatus", convexStatus);
                return args.status
                  ? byClient.eq("status", args.status)
                  : byClient;
              },
            ),
      );
      for (const task of ownClientTasks) tasksById.set(String(task._id), task);

      const externalClientTasks = await collectActiveTasksByIndex(
        ctx,
        (convexStatus) =>
          ctx.db
            .query("tasks")
            .withIndex("by_clientId_source_convexStatus_status", (q: any) => {
              const bySource = q
                .eq("clientId", clientId as any)
                .eq("source", "external")
                .eq("convexStatus", convexStatus);
              return args.status ? bySource.eq("status", args.status) : bySource;
            }),
      );
      for (const task of externalClientTasks)
        tasksById.set(String(task._id), task);
    }

    for (const brandId of brandIds) {
      // Skip brand-level queries if the user already has full access to its client.
      const brand = brandsById.get(brandId);
      if (brand?.clientId && fullClientIds.has(String(brand.clientId))) continue;
      const ownBrandTasks = await collectActiveTasksByIndex(
        ctx,
        (convexStatus) =>
          ctx.db
            .query("tasks")
            .withIndex(
              "by_createdBy_clientBrandId_convexStatus_status",
              (q: any) => {
                const byBrand = q
                  .eq("createdBy", userIdStr)
                  .eq("clientBrandId", brandId as any)
                  .eq("convexStatus", convexStatus);
                return args.status
                  ? byBrand.eq("status", args.status)
                  : byBrand;
              },
            ),
      );
      for (const task of ownBrandTasks) tasksById.set(String(task._id), task);

      const externalBrandTasks = await collectActiveTasksByIndex(
        ctx,
        (convexStatus) =>
          ctx.db
            .query("tasks")
            .withIndex(
              "by_clientBrandId_source_convexStatus_status",
              (q: any) => {
                const bySource = q
                  .eq("clientBrandId", brandId as any)
                  .eq("source", "external")
                  .eq("convexStatus", convexStatus);
                return args.status
                  ? bySource.eq("status", args.status)
                  : bySource;
              },
            ),
      );
      for (const task of externalBrandTasks)
        tasksById.set(String(task._id), task);
    }

    const readBoardLabel = createBoardLabelReader(ctx);
    const tasksByClient = new Map<string, any[]>();
    const projectsById = new Map<string, any>();
    const creatorInfoById = new Map<
      string,
      { createdByName?: string; createdByEmail?: string }
    >();

    const getCreatorInfo = async (createdBy: unknown) => {
      if (typeof createdBy !== "string" || !createdBy) return {};
      if (creatorInfoById.has(createdBy)) return creatorInfoById.get(createdBy)!;

      const userId = ctx.db.normalizeId("users", createdBy);
      const user = userId
        ? ((await ctx.db.get(userId)) as Record<string, unknown> | null)
        : null;
      const info = {
        createdByName: await getAuthorName(ctx, userId, formatUserName(user) || "Usuario"),
        createdByEmail:
          typeof user?.email === "string" ? user.email.trim() : undefined,
      };
      creatorInfoById.set(createdBy, info);
      return info;
    };

    for (const task of tasksById.values()) {
      if (task.source !== "external" && task.createdBy !== userIdStr) continue;

      const clientId = task.clientId ? String(task.clientId) : null;
      if (!clientId || !clientsById.has(clientId)) continue;

      if (task.clientBrandId) {
        const brand = brandsById.get(String(task.clientBrandId));
        if (!brand?.clientId) continue;

        const hasBrandAccess =
          brandIds.has(String(task.clientBrandId)) ||
          fullClientIds.has(String(brand.clientId));
        if (!hasBrandAccess) continue;
      } else if (!fullClientIds.has(clientId)) {
        continue;
      }

      const taskWithCreator = {
        ...task,
        ...(await getCreatorInfo(task.createdBy)),
        boardLabel: await readBoardLabel(task.subBrandId),
      };

      if (!tasksByClient.has(clientId)) tasksByClient.set(clientId, []);
      tasksByClient.get(clientId)!.push(taskWithCreator);

      if (task.projectId && !projectsById.has(String(task.projectId))) {
        const project = (await ctx.db.get(task.projectId as any)) as any;
        if (project && project.convexStatus !== "deleted") {
          projectsById.set(String(project._id), project);
        }
      }
    }

    return Array.from(clientsById.values())
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((client) => {
        const clientId = String(client._id);
        const tasks = tasksByClient.get(clientId) ?? [];
        const projectsMap = new Map<string, { project: any; tasks: any[] }>();

        for (const task of tasks) {
          const projectKey = task.projectId
            ? String(task.projectId)
            : `task:${task._id}`;
          const project = task.projectId
            ? projectsById.get(String(task.projectId))
            : null;

          if (!projectsMap.has(projectKey)) {
            projectsMap.set(projectKey, {
              project: project ?? {
                _id: projectKey,
                name: "Sin proyecto",
                status: "active",
                createdBy: task.createdBy,
                threadId: task.threadId,
              },
              tasks: [],
            });
          }

          projectsMap.get(projectKey)!.tasks.push(task);
        }

        const brandTaskCounts = new Map<string, number>();
        for (const task of tasks) {
          if (!task.clientBrandId) continue;
          const key = String(task.clientBrandId);
          brandTaskCounts.set(key, (brandTaskCounts.get(key) ?? 0) + 1);
        }

        const brands = Array.from(brandsById.values())
          .filter((brand) => String(brand.clientId) === clientId)
          .sort((a, b) => a.name.localeCompare(b.name));

        const projects = Array.from(projectsMap.values()).sort((a, b) => {
          const aTime = Math.max(...a.tasks.map((task) => task._creationTime));
          const bTime = Math.max(...b.tasks.map((task) => task._creationTime));
          return bTime - aTime;
        });

        return {
          client: {
            _id: client._id,
            name: client.name,
            nomenclature: client.nomenclature,
            corClientId: client.corClientId,
          },
          brands: brands.map((brand) => ({
            _id: brand._id,
            name: brand.name,
            corBrandId: brand.corBrandId,
            taskCount: brandTaskCounts.get(String(brand._id)) ?? 0,
          })),
          taskCount: tasks.length,
          projectCount: projects.length,
          projects,
        };
      });
  },
});

/**
 * Lightweight lookup for a single task opened via `?taskId=...` in the Control Panel
 * so opening a task modal never triggers a second full `listMyClientProjects` scan.
 */
export const getMyControlPanelTask = query({
  args: {
    taskId: v.string(),
  },
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return null;
    if (await isExternalUser(ctx, userId)) return null;
    if (!(await isInternalUserActive(ctx, userId))) return null;
    if (await isDeliveryUser(ctx, userId)) return null;

    const normalizedId = ctx.db.normalizeId("tasks", args.taskId);
    if (!normalizedId) return null;
    const task = (await ctx.db.get(normalizedId)) as any;
    if (!task) return null;
    if (task.convexStatus !== undefined && task.convexStatus !== "active") return null;

    const userIdStr = String(userId);
    if (task.source !== "external" && task.createdBy !== userIdStr) return null;
    if (!task.clientId) return null;

    const assignments = await ctx.db
      .query("clientUserAssignments")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .collect();
    if (assignments.length === 0) return null;

    const clientIdStr = String(task.clientId);
    const hasFullClient = assignments.some(
      (a) => !a.brandId && String(a.clientId) === clientIdStr,
    );
    if (task.clientBrandId) {
      const brand = (await ctx.db.get(task.clientBrandId)) as any;
      if (!brand?.clientId) return null;
      const hasBrandAccess =
        assignments.some((a) => a.brandId && String(a.brandId) === String(task.clientBrandId)) ||
        assignments.some((a) => !a.brandId && String(a.clientId) === String(brand.clientId));
      if (!hasBrandAccess) return null;
    } else if (!hasFullClient) {
      return null;
    }

    const creatorId = typeof task.createdBy === "string" && task.createdBy
      ? ctx.db.normalizeId("users", task.createdBy)
      : null;
    const creatorUser = creatorId
      ? ((await ctx.db.get(creatorId)) as Record<string, unknown> | null)
      : null;
    const readBoardLabel = createBoardLabelReader(ctx);
    return {
      ...task,
      createdByName: creatorId
        ? await getAuthorName(ctx, creatorId, formatUserName(creatorUser) || "Usuario")
        : undefined,
      createdByEmail:
        typeof creatorUser?.email === "string" ? creatorUser.email.trim() : undefined,
      boardLabel: await readBoardLabel(task.subBrandId),
    };
  },
});
