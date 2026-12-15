import type { Id } from "../_generated/dataModel";
import { externalPieceRole } from "./externalPieceRoles";

/**
 * Restricted roles:
 * - internal `delivery` (platformRole): works only in QA Visual, on its clients' campaigns,
 *   without access to the brief chat, tasks or control panel.
 * External users with a piece role (workRole pieceReview / pieceApproval) keep full access
 * to the brief chat and their client's tasks ("Mis tareas"), plus the "Revisión de piezas" tab.
 */

export async function isDeliveryUser(ctx: any, userId: Id<"users">) {
  const profile = await ctx.db
    .query("userAccessProfiles")
    .withIndex("by_user", (q: any) => q.eq("userId", userId))
    .first();
  return profile?.platformRole === "delivery";
}

export async function isExternalPieceReviewer(ctx: any, userId: Id<"users">) {
  const external = await ctx.db
    .query("approvedExternalUsers")
    .withIndex("by_user", (q: any) => q.eq("userId", userId))
    .first();
  return Boolean(external && externalPieceRole(external.workRole));
}

/** Brief chat, tasks and control panel: everyone except internal delivery users. */
export async function canUseTaskWorkspace(ctx: any, userId: Id<"users">) {
  return !(await isDeliveryUser(ctx, userId));
}
