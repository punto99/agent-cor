import { hasExternalRequestsAccess } from "../lib/externalRequestsAccess";
import { getAuthUserId } from "@convex-dev/auth/server";
import { v } from "convex/values";
import { internalQuery, query } from "../_generated/server";
import { canAdministerPlatform, isExternalRoleTarget } from "../lib/userRoles";
import { externalPieceRole } from "../lib/externalPieceRoles";
import { canUseTaskWorkspace } from "../lib/workspaceAccess";

// Actions resolve the same database-backed authorization as queries/mutations.
export const hasPlatformAdminAccess = internalQuery({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) => await canAdministerPlatform(ctx, userId),
});

async function getApprovedExternalUser(ctx: any, userId: string) {
  return await ctx.db
    .query("approvedExternalUsers")
    .withIndex("by_user", (q: any) => q.eq("userId", userId))
    .unique();
}

export const viewerAccessProfile = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return { isAuthenticated: false, kind: "anonymous" as const };

    const approvedExternalUser = await getApprovedExternalUser(ctx, userId);
    const role = await ctx.db.query("userAccessProfiles").withIndex("by_user", q => q.eq("userId", userId)).unique();
    const internal = !(await isExternalRoleTarget(ctx, userId));
    // Delivery: internal role that only works in QA Visual (campaigns of its clients).
    const isDelivery = internal && role?.platformRole === "delivery";
    const canAccessQaVisual =
      internal &&
      (role?.platformRole === "super_admin" ||
        role?.platformRole === "admin" ||
        isDelivery);
    // Only the two restricted roles lose the brief chat and the tasks; everyone else keeps them.
    const canUseChat = await canUseTaskWorkspace(ctx, userId);
    return {
      canAccessQaVisual,
      isAuthenticated: true,
      canAccessExternalRequests: Boolean(approvedExternalUser) && await hasExternalRequestsAccess(ctx, userId),
      canUseChat,
      canAccessControlPanel: !approvedExternalUser && canUseChat,
      isDelivery,
      // External piece reviewers see the client portal instead of the chat.
      pieceRole: approvedExternalUser ? externalPieceRole(approvedExternalUser.workRole) : null,
      userId,
      kind: approvedExternalUser ? ("external" as const) : ("internal" as const),
      approvedExternalUserId: approvedExternalUser?._id,
    };
  },
});

export const getAccessProfileByUserId = internalQuery({
  args: { userId: v.id("users") },
  handler: async (ctx, args) => {
    const approvedExternalUser = await getApprovedExternalUser(ctx, args.userId);
    return {
      userId: args.userId,
      kind: approvedExternalUser ? ("external" as const) : ("internal" as const),
      approvedExternalUserId: approvedExternalUser?._id,
    };
  },
});

export const getAccessProfileByThread = internalQuery({
  args: { threadId: v.string() },
  handler: async (ctx, args) => {
    const thread = await ctx.db
      .query("chatThreads")
      .withIndex("by_thread", (q) => q.eq("threadId", args.threadId))
      .first();

    if (!thread) return null;

    const approvedExternalUser = await getApprovedExternalUser(
      ctx,
      thread.userId,
    );
    return {
      userId: thread.userId,
      kind: approvedExternalUser ? ("external" as const) : ("internal" as const),
      approvedExternalUserId: approvedExternalUser?._id,
    };
  },
});
