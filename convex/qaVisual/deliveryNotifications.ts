import { getAuthUserId } from "@convex-dev/auth/server";
import { v } from "convex/values";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import {
  internalAction,
  internalMutation,
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from "../_generated/server";
import {
  assignedToCampaignClient,
  externalPieceRoleOf,
} from "./clientAccess";
import { deliveryNotificationEmail } from "./model/deliveryNotifications";

export async function canReceiveDeliveryNotification(
  ctx: QueryCtx,
  userId: Id<"users">,
  campaign: Doc<"qaVisualCampaigns">,
) {
  if (
    campaign.status !== "active" ||
    !campaign.client ||
    !campaign.clientReview?.enabled
  ) {
    return false;
  }
  const role = await externalPieceRoleOf(ctx, userId);
  if (!role) return false;
  return assignedToCampaignClient(ctx, userId, campaign);
}

/**
 * Creates one platform + email notification per authorized external piece reviewer
 * of the campaign's client (and brand, if scoped), inside the same transaction as publishDelivery.
 */
export async function enqueueDeliveryNotifications(
  ctx: MutationCtx,
  args: {
    campaign: Doc<"qaVisualCampaigns">;
    deliveryId: Id<"qaVisualDeliveries">;
    roundNumber: number;
    pieceCount: number;
    message?: string;
    publishedAt: number;
  },
) {
  const { campaign, deliveryId, roundNumber, pieceCount, message, publishedAt } =
    args;
  if (!campaign.client || !campaign.clientReview?.enabled) return;

  const assignments = await ctx.db
    .query("clientUserAssignments")
    .withIndex("by_client", (q) => q.eq("clientId", campaign.client!.clientId))
    .collect();

  const uniqueUsers = [...new Set(assignments.map((a) => a.userId))];
  let scheduled = 0;

  for (const userId of uniqueUsers) {
    if (!(await canReceiveDeliveryNotification(ctx, userId, campaign))) continue;

    const existing = await ctx.db
      .query("qaVisualDeliveryNotifications")
      .withIndex("by_delivery_user", (q) =>
        q.eq("deliveryId", deliveryId).eq("userId", userId),
      )
      .unique();
    if (existing) continue;

    const id = await ctx.db.insert("qaVisualDeliveryNotifications", {
      userId,
      campaignId: campaign._id,
      deliveryId,
      roundNumber,
      pieceCount,
      ...(message ? { message } : {}),
      read: false,
      createdAt: publishedAt,
      emailState: "pending",
      attempts: 0,
      nextAttemptAt: publishedAt,
    });

    await ctx.scheduler.runAfter(
      scheduled * 1000,
      internal.qaVisual.deliveryNotifications.sendEmail,
      { id },
    );
    scheduled++;
  }
}

export const unread = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return [];
    const rows = await ctx.db
      .query("qaVisualDeliveryNotifications")
      .withIndex("by_user_read", (q) =>
        q.eq("userId", userId).eq("read", false),
      )
      .collect();
    const result = [];
    for (const row of rows) {
      const campaign = await ctx.db.get(row.campaignId);
      if (
        !campaign ||
        !(await canReceiveDeliveryNotification(ctx, userId, campaign))
      )
        continue;
      result.push({
        id: row._id,
        campaignId: row.campaignId,
        campaignName: campaign.name,
        roundNumber: row.roundNumber,
        pieceCount: row.pieceCount,
        createdAt: row.createdAt,
      });
    }
    return result.sort((a, b) => b.createdAt - a.createdAt);
  },
});

export const markReadForCampaign = mutation({
  args: { campaignId: v.id("qaVisualCampaigns") },
  handler: async (ctx, { campaignId }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return;
    const rows = await ctx.db
      .query("qaVisualDeliveryNotifications")
      .withIndex("by_user_read", (q) =>
        q.eq("userId", userId).eq("read", false),
      )
      .collect();
    for (const row of rows) {
      if (row.campaignId === campaignId) {
        await ctx.db.patch(row._id, { read: true });
      }
    }
  },
});

export const claimEmail = internalMutation({
  args: { id: v.id("qaVisualDeliveryNotifications") },
  handler: async (ctx, { id }) => {
    const row = await ctx.db.get(id);
    const now = Date.now();
    if (
      !row ||
      !["pending", "sending"].includes(row.emailState) ||
      row.nextAttemptAt > now
    )
      return null;

    const campaign = await ctx.db.get(row.campaignId);
    if (
      !campaign ||
      !(await canReceiveDeliveryNotification(ctx, row.userId, campaign))
    ) {
      await ctx.db.patch(id, {
        emailState: "cancelled",
        emailError: "El destinatario ya no tiene acceso a esta campaña.",
      });
      return null;
    }

    if (
      row.attempts >= 8 ||
      (row.firstAttemptAt !== undefined &&
        now - row.firstAttemptAt >= 23 * 60 * 60 * 1000)
    ) {
      await ctx.db.patch(id, {
        emailState: "failed",
        emailError:
          "Se agotaron los reintentos seguros. Revisar el envío en Resend antes de reenviar.",
      });
      return null;
    }

    const user = await ctx.db.get(row.userId);
    const email = user?.email?.trim();
    if (!email) {
      await ctx.db.patch(id, {
        emailState: "failed",
        emailError: "Usuario sin correo configurado.",
      });
      return null;
    }

    let payload = row.emailPayload;
    try {
      if (!process.env.RESEND_API_KEY)
        throw new Error("Falta RESEND_API_KEY en Convex.");
      if (!payload) {
        const baseUrl = process.env.APP_URL || process.env.SITE_URL;
        if (!baseUrl) throw new Error("Falta APP_URL o SITE_URL en Convex.");
        payload = JSON.stringify(
          deliveryNotificationEmail({
            from: process.env.RESEND_FROM_EMAIL || "Punto99 <digital@pto99.com>",
            to: email,
            baseUrl,
            campaignId: campaign._id,
            campaignName: campaign.name,
            roundNumber: row.roundNumber,
            pieceCount: row.pieceCount,
            agencyLabel: campaign.clientReview?.agencyLabel || "Agencia",
            message: row.message,
          }),
        );
      } else if (JSON.parse(payload).to[0] !== email) {
        await ctx.db.patch(id, {
          emailState: "cancelled",
          emailError: "El correo del destinatario cambió durante el envío.",
        });
        return null;
      }
    } catch (error) {
      await ctx.db.patch(id, {
        emailState: "pending",
        nextAttemptAt: now + 300000,
        emailError:
          error instanceof Error
            ? error.message
            : "Configuración de correo inválida.",
      });
      return null;
    }

    const attempt = row.attempts + 1;
    await ctx.db.patch(id, {
      emailState: "sending",
      attempts: attempt,
      firstAttemptAt: row.firstAttemptAt ?? now,
      nextAttemptAt: now + 120000,
      emailPayload: payload,
      emailError: undefined,
    });
    return { payload, attempt, key: `qa-visual-delivery/${id}` };
  },
});

export const finishEmail = internalMutation({
  args: {
    id: v.id("qaVisualDeliveryNotifications"),
    attempt: v.number(),
    resendId: v.optional(v.string()),
    error: v.optional(v.string()),
    retry: v.boolean(),
  },
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.id);
    if (!row || row.emailState !== "sending" || row.attempts !== args.attempt)
      return;
    await ctx.db.patch(
      row._id,
      args.resendId
        ? {
            emailState: "sent",
            resendId: args.resendId,
            emailSentAt: Date.now(),
            emailError: undefined,
          }
        : {
            emailState: args.retry && row.attempts < 8 ? "pending" : "failed",
            emailError: args.error || "No se pudo confirmar el envío.",
            nextAttemptAt:
              Date.now() + Math.min(3600000, 60000 * 2 ** row.attempts),
          },
    );
  },
});

export const sendEmail = internalAction({
  args: { id: v.id("qaVisualDeliveryNotifications") },
  handler: async (ctx, { id }): Promise<void> => {
    const claim = await ctx.runMutation(
      internal.qaVisual.deliveryNotifications.claimEmail,
      { id },
    );
    if (!claim) return;
    let resendId: string | undefined;
    let error: string | undefined;
    let retry = false;
    try {
      const response = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
          "Content-Type": "application/json",
          "Idempotency-Key": claim.key,
        },
        body: claim.payload,
        signal: AbortSignal.timeout(15000),
      });
      const data = await response.json();
      if (response.ok && typeof data.id === "string") resendId = data.id;
      else {
        error = `Resend ${response.status}: ${typeof data.name === "string" ? data.name : "respuesta sin confirmación"}`;
        retry =
          response.status >= 500 ||
          response.status === 429 ||
          data.name === "concurrent_idempotent_requests" ||
          response.ok;
      }
    } catch {
      error = "No se pudo confirmar la respuesta de Resend.";
      retry = true;
    }
    await ctx.runMutation(
      internal.qaVisual.deliveryNotifications.finishEmail,
      { id, attempt: claim.attempt, resendId, error, retry },
    );
  },
});

export const sweep = internalMutation({
  args: {},
  handler: async (ctx) => {
    for (const state of ["pending", "sending"] as const) {
      const rows = await ctx.db
        .query("qaVisualDeliveryNotifications")
        .withIndex("by_email_due", (q) =>
          q.eq("emailState", state).lte("nextAttemptAt", Date.now()),
        )
        .take(25);
      for (const [index, row] of rows.entries()) {
        await ctx.scheduler.runAfter(
          index * 1000,
          internal.qaVisual.deliveryNotifications.sendEmail,
          { id: row._id },
        );
      }
    }
  },
});
