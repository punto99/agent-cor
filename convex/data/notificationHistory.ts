import { getAuthorName, getCommentAuthorName } from "../lib/authorName";
import { getAuthUserId } from "@convex-dev/auth/server";
import { paginationOptsValidator } from "convex/server";
import { mergedStream, stream } from "convex-helpers/server/stream";
import { query } from "../_generated/server";
import type { Doc } from "../_generated/dataModel";
import schema from "../schema";
import { canReceiveComment } from "../lib/commentNotifications";
import { canReceiveTaskCreation } from "../lib/taskCreationNotifications";
import { canReceiveTaskStatus } from "../lib/taskStatusNotifications";
import { getTaskStatusName } from "../lib/taskStatuses";
import { canReceiveDeliveryNotification } from "../qaVisual/deliveryNotifications";

// Merge indexed streams before pagination, including existing read records.
// Authorization runs before returning each item, even on subsequent pages.
export const list = query({
  args: { paginationOpts: paginationOptsValidator },
  handler: async (ctx, { paginationOpts }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return { page: [], isDone: true, continueCursor: "" };
    const external = Boolean(await ctx.db.query("approvedExternalUsers").withIndex("by_user", q => q.eq("userId", userId)).unique());
    const db = stream(ctx.db, schema);
    return await mergedStream<
      | Doc<"commentNotifications">
      | Doc<"taskCreationNotifications">
      | Doc<"taskStatusNotifications">
      | Doc<"qaVisualDeliveryNotifications">
    >([
      db.query("commentNotifications").withIndex("by_user_created", q => q.eq("userId", userId)).order("desc"),
      db.query("taskCreationNotifications").withIndex("by_user_created", q => q.eq("userId", userId)).order("desc"),
      db.query("taskStatusNotifications").withIndex("by_user_created", q => q.eq("userId", userId)).order("desc"),
      db.query("qaVisualDeliveryNotifications").withIndex("by_user_created", q => q.eq("userId", userId)).order("desc"),
    ], ["createdAt", "_creationTime", "_id"])
      .map(async row => {
        if ("deliveryId" in row) {
          const campaign = await ctx.db.get(row.campaignId);
          if (!campaign || !(await canReceiveDeliveryNotification(ctx, userId, campaign))) return null;
          const pieces = `${row.pieceCount} ${row.pieceCount === 1 ? "pieza" : "piezas"}`;
          return {
            id: row._id,
            taskId: undefined,
            campaignId: campaign._id,
            roundNumber: row.roundNumber,
            title: campaign.name,
            kind: "delivery" as const,
            author: campaign.clientReview?.agencyLabel || "Agencia",
            external,
            read: row.read,
            createdAt: row.createdAt,
            context: `Ronda ${row.roundNumber} · ${pieces}`,
          };
        }
        const task = await ctx.db.get(row.taskId);
        if (!task) return null;
        if ("fromStatus" in row) {
          if (!(await canReceiveTaskStatus(ctx, userId, task))) return null;
          return { id: row._id, taskId: task._id, campaignId: undefined, roundNumber: undefined, title: task.title, kind: "status" as const, author: "", external, read: row.read, createdAt: row.createdAt, context: `${getTaskStatusName(row.fromStatus)} → ${getTaskStatusName(row.toStatus)}` };
        }
        if ("messageId" in row) {
          const message = await ctx.db.get(row.messageId);
          if (!message || !(await canReceiveComment(ctx, userId, task, message, row.kind))) return null;
          const author = await getCommentAuthorName(ctx, message, message.source === "cor" ? "COR" : "Autor sin nombre");
          return { id: row._id, taskId: task._id, campaignId: undefined, roundNumber: undefined, title: task.title, kind: row.kind === "mention" ? "mention" as const : "comment" as const, author, external, read: row.read, createdAt: row.createdAt, context: "" };
        }
        if (!(await canReceiveTaskCreation(ctx, userId, task))) return null;
        const creator = task.createdBy ? ctx.db.normalizeId("users", task.createdBy) : null;
        return { id: row._id, taskId: task._id, campaignId: undefined, roundNumber: undefined, title: task.title, kind: "task" as const, author: await getAuthorName(ctx, creator), external, read: row.read, createdAt: row.createdAt, context: [task.corClientName, task.subBrandName].filter(Boolean).join(" · ") };
      })
      .paginate({ ...paginationOpts, numItems: Math.min(50, Math.max(1, paginationOpts.numItems)), maximumRowsRead: 200 });
  },
});
