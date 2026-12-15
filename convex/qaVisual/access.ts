import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import { getAuthUserId } from "@convex-dev/auth/server";
import type { QueryCtx } from "../_generated/server";
import { internalQuery } from "../_generated/server";
import { isExternalRoleTarget } from "../lib/userRoles";
import { isInternalUserActive } from "../lib/internalUserStatus";

/**
 * Campaigns a QA user can work on. `null` = every campaign (super_admin). A Delivery user
 * sees the campaigns of the clients assigned to it: a whole-client assignment covers every
 * campaign of that client; a brand assignment covers only the campaigns of that brand.
 */
export type QaScope = { clients: Set<string>; brands: Set<string> } | null;
export type QaViewer = { userId: Id<"users">; scope: QaScope };

const brandKey = (clientId: Id<"corClients">, brandId: Id<"clientBrands">) =>
  `${clientId}:${brandId}`;

/**
 * QA Visual users: internal `super_admin` and `admin` (every campaign) and internal `delivery`
 * (only the campaigns of its clients). Throws for everyone else. Functions that work on a
 * campaign must use `qaCampaign`, `requireCampaign` or `requireVersion`, which also check the
 * scope.
 */
export async function requireQaViewer(ctx: QueryCtx): Promise<QaViewer> {
  const userId = await getAuthUserId(ctx);
  if (!userId) throw new Error("Acceso denegado");
  const role = await ctx.db
    .query("userAccessProfiles")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .unique();
  const platformRole = role?.platformRole;
  if (
    (platformRole !== "super_admin" &&
      platformRole !== "admin" &&
      platformRole !== "delivery") ||
    (await isExternalRoleTarget(ctx, userId))
  ) {
    throw new Error("Acceso denegado");
  }
  if (platformRole === "super_admin") return { userId, scope: null };
  // A deactivated internal user keeps its assignments but loses access, as in the tasks.
  if (!(await isInternalUserActive(ctx, userId))) throw new Error("Acceso denegado");
  if (platformRole === "admin") return { userId, scope: null };
  const assignments = await ctx.db
    .query("clientUserAssignments")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .collect();
  const scope = { clients: new Set<string>(), brands: new Set<string>() };
  for (const a of assignments) {
    if (a.brandId) scope.brands.add(brandKey(a.clientId, a.brandId));
    else scope.clients.add(String(a.clientId));
  }
  return { userId, scope };
}

/** QA user without a campaign (lists, upload URLs, folder checks before registering). */
export async function requireQaUser(ctx: QueryCtx) {
  return (await requireQaViewer(ctx)).userId;
}

/** Whether the client (and brand) of a campaign is inside the viewer's scope. */
export function clientInScope(
  scope: QaScope,
  client: { clientId: Id<"corClients">; brandId?: Id<"clientBrands"> } | undefined,
) {
  if (!scope) return true;
  if (!client) return false;
  if (scope.clients.has(String(client.clientId))) return true;
  return Boolean(
    client.brandId && scope.brands.has(brandKey(client.clientId, client.brandId)),
  );
}

export function campaignInScope(
  viewer: QaViewer,
  campaign: Pick<Doc<"qaVisualCampaigns">, "client">,
) {
  return clientInScope(viewer.scope, campaign.client);
}

/**
 * The campaign, in any status, when the viewer can work on it; otherwise `campaign: null`
 * (a campaign of another client behaves exactly as a missing one).
 */
export async function qaCampaign(
  ctx: QueryCtx,
  campaignId: Id<"qaVisualCampaigns">,
) {
  const viewer = await requireQaViewer(ctx);
  const campaign = await ctx.db.get(campaignId);
  return {
    user: viewer.userId,
    viewer,
    campaign: campaign && campaignInScope(viewer, campaign) ? campaign : null,
  };
}

/** Same as `qaCampaign` for a viewer already resolved. */
export function visibleCampaign<T extends Pick<Doc<"qaVisualCampaigns">, "client">>(
  viewer: QaViewer,
  campaign: T | null | undefined,
): T | null {
  return campaign && campaignInScope(viewer, campaign) ? campaign : null;
}

/** Whether the viewer can use QA Visual at all (actions call it before any work). */
export const viewerIsQaAdmin = internalQuery({
  args: {},
  handler: async (ctx) => Boolean(await requireQaViewer(ctx)),
});

/** `draft`: also accepts a campaign being registered (only the mapping functions do). */
export async function requireCampaign(
  ctx: QueryCtx,
  campaignId: Id<"qaVisualCampaigns">,
  { draft = false } = {},
) {
  const { user, viewer, campaign } = await qaCampaign(ctx, campaignId);
  if (
    !campaign ||
    !(campaign.status === "active" || (draft && campaign.status === "draft"))
  )
    throw new ConvexError({
      code: "campaign_unavailable",
      message: "La campaña ya no está disponible.",
    });
  return { user, viewer, campaign };
}
export async function requireVersion(
  ctx: QueryCtx,
  pieceVersionId: Id<"qaVisualPieceVersions">,
) {
  const version = await ctx.db.get(pieceVersionId);
  if (!version || version.status === "staged")
    throw new ConvexError({
      code: "version_unavailable",
      message: "La versión ya no está disponible.",
    });
  const access = await requireCampaign(ctx, version.campaignId);
  return { ...access, version };
}
