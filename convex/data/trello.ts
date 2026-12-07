import { v } from "convex/values";
import {
  action,
  mutation,
  internalAction,
  internalMutation,
  internalQuery,
} from "../_generated/server";
import { getAuthUserId } from "@convex-dev/auth/server";
import { listMessages, storeFile } from "@convex-dev/agent";
import { components, internal } from "../_generated/api";
import { trelloProvider } from "../integrations/trelloProvider";
import { getProjectManagementProvider } from "../integrations/registry";
import { TASK_STATUS_OPTIONS, getTaskStatusName } from "../lib/taskStatuses";
import { notifyAnalytics } from "../analytics/notify";
import { patchTaskWithStatusNotification } from "../lib/taskStatusNotifications";
import {
  getTrelloDisabledReason,
  isTrelloEnabledForCorClientId,
} from "../lib/trelloPolicy";
import { formatTrelloCommentForCOR } from "../lib/trelloCommentFormat";

const CUSTOM_FIELDS = [
  { key: "requestType", name: "Tipo de requerimiento", type: "text" as const },
  { key: "deliverablesCount", name: "Cantidad de entregables", type: "number" as const },
];

const internalTrello: any = (internal as any).data.trello;
const TRELLO_LABEL_COLORS = [
  "green",
  "yellow",
  "orange",
  "red",
  "purple",
  "blue",
  "sky",
  "lime",
  "pink",
  "black",
];
const LABEL_SYNC_STALE_MS = 60_000;
const LABEL_SYNC_RETRY_DELAYS_MS = [1000, 2000, 4000, 8000];
const CONVEX_TRELLO_CLIENT_IDENTIFIER = "agent-core-convex-trello-sync";
const BUSINESS_TIME_ZONE = "America/Guayaquil";
const TRELLO_OUTBOUND_QUEUE_STATE_KEY = "cor-to-trello-outbound";
const TRELLO_OUTBOUND_SPACING_MS = 30_000;
const TRELLO_OUTBOUND_PROCESSOR_LEASE_MS = 2 * 60_000;
const TRELLO_OUTBOUND_RETRY_DELAYS_MS = [
  60_000,
  2 * 60_000,
  5 * 60_000,
  10 * 60_000,
];

function uniqueStrings(values: string[]): string[] {
  return Array.from(new Set(values.filter(Boolean)));
}

function extractFileIdsFromMessage(msg: any): string[] {
  const ids: string[] = [];

  if (Array.isArray(msg.fileIds)) ids.push(...msg.fileIds);
  if (Array.isArray(msg.metadata?.fileIds)) ids.push(...msg.metadata.fileIds);
  if (Array.isArray(msg.message?.metadata?.fileIds)) {
    ids.push(...msg.message.metadata.fileIds);
  }

  return uniqueStrings(ids);
}

function messageCreationTime(msg: any): number {
  return typeof msg._creationTime === "number" ? msg._creationTime : 0;
}

function markdownLinkLabel(value: string): string {
  return value.replace(/[\r\n]+/g, " ").replace(/\[/g, "(").replace(/\]/g, ")");
}

function markdownFileLink(filename: string, url: string): string {
  return `[${markdownLinkLabel(filename)}](${url})`;
}

function getTrelloBoardUrl(value: {
  trelloBoardUrl?: string;
  trelloBoardId?: string;
}) {
  if (value.trelloBoardUrl) return value.trelloBoardUrl;
  if (value.trelloBoardId) return `https://trello.com/b/${value.trelloBoardId}`;
  return undefined;
}

async function notifyAdminsExternalTrelloManualRequired(
  ctx: any,
  args: {
    approvedExternalUserId: any;
    clientBrandId: any;
  },
) {
  try {
    const notificationContext = await ctx.runQuery(
      internal.data.externalUserAdmin
        .getExternalTrelloManualReviewNotificationContext,
      {
        approvedExternalUserId: args.approvedExternalUserId,
        clientBrandId: args.clientBrandId,
      },
    );

    const adminEmails = notificationContext.adminEmails ?? [];
    if (adminEmails.length === 0) {
      await ctx.runMutation(
        internal.data.externalUserAdmin
          .markExternalTrelloManualReviewNotification,
        {
          approvedExternalUserId: args.approvedExternalUserId,
          error: "No hay emails de administradores configurados.",
        },
      );
      return;
    }

    const apiKey = process.env.RESEND_API_KEY;
    if (!apiKey) {
      await ctx.runMutation(
        internal.data.externalUserAdmin
          .markExternalTrelloManualReviewNotification,
        {
          approvedExternalUserId: args.approvedExternalUserId,
          error: "RESEND_API_KEY no está configurada en Convex.",
        },
      );
      return;
    }

    const approvedUser = notificationContext.approvedUser;
    const brand = notificationContext.brand;
    const client = notificationContext.client;
    const externalName = approvedUser?.name || "Usuario externo sin nombre";
    const externalEmail = approvedUser?.email || "sin email";
    const clientName = client?.name || "Cliente no identificado";
    const brandName = brand?.name || "Categoría no identificada";
    const trelloBoardUrl = getTrelloBoardUrl({
      trelloBoardUrl: brand?.trelloBoardUrl,
      trelloBoardId: brand?.trelloBoardId,
    });
    const reason =
      approvedUser?.trelloMemberSyncError ||
      "No se pudo identificar automáticamente el usuario de Trello.";
    const subject = `Revisar acceso Trello de ${externalName}`;
    const escapedExternalName = escapeHtml(externalName);
    const escapedExternalEmail = escapeHtml(externalEmail);
    const escapedClientName = escapeHtml(clientName);
    const escapedBrandName = escapeHtml(brandName);
    const escapedReason = escapeHtml(reason);
    const escapedTrelloBoardUrl = trelloBoardUrl
      ? escapeHtml(trelloBoardUrl)
      : undefined;
    const text = [
      "Se requiere asociar manualmente un usuario externo con Trello.",
      "",
      `Usuario externo: ${externalName} <${externalEmail}>`,
      `Cliente: ${clientName}`,
      `Categoría: ${brandName}`,
      trelloBoardUrl ? `Board: ${trelloBoardUrl}` : undefined,
      `Motivo: ${reason}`,
      "",
      "Acción requerida: entrar a Usuarios externos y asociar manualmente el miembro de Trello correspondiente.",
    ]
      .filter(Boolean)
      .join("\n");
    const html = `
      <div style="font-family: Arial, sans-serif; color: #111827; line-height: 1.5;">
        <p>Se requiere asociar manualmente un usuario externo con Trello.</p>
        <ul>
          <li><strong>Usuario externo:</strong> ${escapedExternalName} &lt;${escapedExternalEmail}&gt;</li>
          <li><strong>Cliente:</strong> ${escapedClientName}</li>
          <li><strong>Categoría:</strong> ${escapedBrandName}</li>
          ${
            escapedTrelloBoardUrl
              ? `<li><strong>Board:</strong> <a href="${escapedTrelloBoardUrl}">${escapedTrelloBoardUrl}</a></li>`
              : ""
          }
          <li><strong>Motivo:</strong> ${escapedReason}</li>
        </ul>
        <p>Acción requerida: entrar a Usuarios externos y asociar manualmente el miembro de Trello correspondiente.</p>
      </div>
    `;
    const from =
      process.env.RESEND_FROM_EMAIL ?? "Punto99 <digital@pto99.com>";
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from,
        to: adminEmails,
        subject,
        text,
        html,
      }),
    });

    if (!response.ok) {
      const body = await response.text();
      await ctx.runMutation(
        internal.data.externalUserAdmin
          .markExternalTrelloManualReviewNotification,
        {
          approvedExternalUserId: args.approvedExternalUserId,
          error: `Resend no pudo enviar el aviso: ${response.status} ${body}`,
        },
      );
      return;
    }

    await ctx.runMutation(
      internal.data.externalUserAdmin
        .markExternalTrelloManualReviewNotification,
      {
        approvedExternalUserId: args.approvedExternalUserId,
        sentAt: Date.now(),
        error: undefined,
      },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("[TrelloManualReviewEmail] Error:", message);
    await ctx.runMutation(
      internal.data.externalUserAdmin
        .markExternalTrelloManualReviewNotification,
      {
        approvedExternalUserId: args.approvedExternalUserId,
        error: message,
      },
    );
  }
}

async function getLatestExternalCommentFileLinks(
  ctx: any,
  args: {
    threadId: string;
    taskCreatedAt?: number;
  },
): Promise<Array<{ filename: string; url: string }>> {
  const messagesResult = await listMessages(ctx, components.agent, {
    threadId: args.threadId,
    paginationOpts: { cursor: null, numItems: 20 },
  });

  const userMessagesWithFiles = messagesResult.page
    .filter((msg: any) => msg.message?.role === "user")
    .map((msg: any) => ({
      msg,
      fileIds: extractFileIdsFromMessage(msg),
      createdAt: messageCreationTime(msg),
    }))
    .filter((entry) => entry.fileIds.length > 0)
    .filter(
      (entry) =>
        typeof args.taskCreatedAt !== "number" ||
        entry.createdAt >= args.taskCreatedAt,
    )
    .sort((a, b) => b.createdAt - a.createdAt);
  const latestUserMessageWithFiles = userMessagesWithFiles[0];

  if (!latestUserMessageWithFiles) return [];

  const links: Array<{ filename: string; url: string }> = [];
  for (const fileId of latestUserMessageWithFiles.fileIds) {
    try {
      const fileInfo = await ctx.runQuery(internal.data.tasks.getFileInfoInternal, {
        fileId,
      });
      if (fileInfo?.url && fileInfo.filename) {
        links.push({ filename: fileInfo.filename, url: fileInfo.url });
      }
    } catch (error) {
      console.error("[ExternalTaskComment] No se pudo resolver archivo:", {
        fileId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return links;
}

function normalizeTrelloLabelName(value: string) {
  return value
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function jsonValue(value: unknown) {
  return value === undefined ? undefined : JSON.stringify(value);
}


function formatDeadlineForTrelloDue(value: string | undefined) {
  if (!value) return undefined;

  const match = value.trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return value;

  const [, year, month, day] = match;
  // Trello stores due dates as instants. Noon Ecuador avoids UTC conversion
  // showing the previous calendar day in Trello.
  return `${year}-${month}-${day}T17:00:00.000Z`;
}

function escapeHtml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatInlineMarkdownWithoutLinks(value: string) {
  return escapeHtml(value)
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/__([^_]+)__/g, "<strong>$1</strong>")
    .replace(/\*([^*\n]+)\*/g, "<em>$1</em>")
    .replace(/_([^_\n]+)_/g, "<em>$1</em>");
}

function extractRequestTypeFromDescription(description: string) {
  const match = description.match(/\*\*Tipo de requerimiento:\*\*\s*([^\n]+)/i);
  return match?.[1]?.replace(/<[^>]+>/g, "").trim() || undefined;
}

export const getTaskProjectForTrello = internalQuery({
  args: {
    taskId: v.id("tasks"),
    allowInternal: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const task = await ctx.db.get(args.taskId);
    if (!task || task.convexStatus === "deleted") {
      return { ok: false as const, error: "Task no encontrada." };
    }

    if (task.source !== "external" && !args.allowInternal) {
      return { ok: false as const, error: "Solo se sincronizan a Trello tasks externas." };
    }

    if (!task.projectId) {
      return { ok: false as const, error: "La task no tiene proyecto asociado." };
    }

    const project = await ctx.db.get(task.projectId);
    if (!project || project.convexStatus === "deleted") {
      return { ok: false as const, error: "Proyecto no encontrado." };
    }

    if (!task.clientBrandId) {
      return { ok: false as const, error: "La task no tiene marca asociada." };
    }

    const brand = await ctx.db.get(task.clientBrandId);
    if (!brand) {
      return { ok: false as const, error: "Marca no encontrada." };
    }

    if (!isTrelloEnabledForCorClientId(brand.corClientId)) {
      return {
        ok: false as const,
        skip: true as const,
        trelloDisabled: true as const,
        error: getTrelloDisabledReason(brand.corClientId),
      };
    }

    if (!brand.trelloBoardId) {
      return {
        ok: false as const,
        error: `La marca "${brand.name}" no tiene trelloBoardId configurado.`,
      };
    }

    const listMapping = await ctx.db
      .query("trelloBoardLists")
      .withIndex("by_brand_and_status", (q) =>
        q.eq("clientBrandId", brand._id).eq("status", task.status)
      )
      .unique();

    if (!listMapping) {
      return {
        ok: false as const,
        error: `No hay lista Trello configurada para el status "${getTaskStatusName(task.status)}" en la marca "${brand.name}".`,
      };
    }

    const existingCard = await ctx.db
      .query("trelloCards")
      .withIndex("by_task", (q) => q.eq("taskId", task._id))
      .first();

    const customFields = await ctx.db
      .query("trelloBoardCustomFields")
      .withIndex("by_brand", (q) => q.eq("clientBrandId", brand._id))
      .collect();

    let trelloMemberId: string | undefined;
    if (task.createdBy) {
      const createdByUserId = ctx.db.normalizeId("users", task.createdBy);
      if (createdByUserId) {
        const approvedExternalUser = await ctx.db
          .query("approvedExternalUsers")
          .withIndex("by_user", (q) => q.eq("userId", createdByUserId))
          .unique();
        trelloMemberId = approvedExternalUser?.trelloMemberId;
      }
    }

    return {
      ok: true as const,
      task,
      project,
      brand,
      boardId: brand.trelloBoardId,
      listId: listMapping.trelloListId,
      existingCard,
      customFields,
      trelloMemberId,
    };
  },
});

export const getTaskStatusFromCORTrelloContext = internalQuery({
  args: {
    taskId: v.id("tasks"),
  },
  handler: async (ctx, args) => {
    const task = await ctx.db.get(args.taskId);
    if (!task || task.convexStatus === "deleted") {
      return { ok: false as const, skip: true as const, error: "Task no encontrada." };
    }

    if (!isTrelloEnabledForCorClientId(task.corClientId)) {
      return {
        ok: false as const,
        skip: true as const,
        trelloDisabled: true as const,
        taskId: task._id,
        projectId: task.projectId,
        error: getTrelloDisabledReason(task.corClientId),
      };
    }

    if (!task.clientBrandId) {
      return {
        ok: false as const,
        skip: true as const,
        taskId: task._id,
        projectId: task.projectId,
        error: "La task no tiene categoría asociada para mover card en Trello.",
      };
    }

    const trelloCard = await ctx.db
      .query("trelloCards")
      .withIndex("by_task", (q) => q.eq("taskId", task._id))
      .first();

    if (!trelloCard?.trelloCardId) {
      return {
        ok: false as const,
        skip: true as const,
        taskId: task._id,
        projectId: task.projectId,
        error: "La task no tiene card Trello creada.",
      };
    }

    const listMapping = await ctx.db
      .query("trelloBoardLists")
      .withIndex("by_brand_and_status", (q) =>
        q.eq("clientBrandId", task.clientBrandId!).eq("status", task.status),
      )
      .unique();

    if (!listMapping) {
      return {
        ok: false as const,
        skip: false as const,
        taskId: task._id,
        projectId: task.projectId,
        error: `No hay lista Trello configurada para el status "${getTaskStatusName(task.status)}".`,
      };
    }

    if (trelloCard.trelloBoardId !== listMapping.trelloBoardId) {
      return {
        ok: false as const,
        skip: false as const,
        taskId: task._id,
        projectId: task.projectId,
        error: "La card Trello pertenece a un board distinto al mapping del status.",
      };
    }

    return {
      ok: true as const,
      taskId: task._id,
      projectId: task.projectId,
      trelloCardId: trelloCard.trelloCardId,
      currentTrelloListId: trelloCard.trelloListId,
      targetTrelloListId: listMapping.trelloListId,
      status: task.status,
    };
  },
});

export const getTaskFieldsFromCORTrelloContext = internalQuery({
  args: {
    taskId: v.id("tasks"),
  },
  handler: async (ctx, args) => {
    const task = await ctx.db.get(args.taskId);
    if (!task || task.convexStatus === "deleted") {
      return { ok: false as const, skip: true as const, error: "Task no encontrada." };
    }

    if (!isTrelloEnabledForCorClientId(task.corClientId)) {
      return {
        ok: false as const,
        skip: true as const,
        trelloDisabled: true as const,
        taskId: task._id,
        projectId: task.projectId,
        error: getTrelloDisabledReason(task.corClientId),
      };
    }

    const trelloCard = await ctx.db
      .query("trelloCards")
      .withIndex("by_task", (q) => q.eq("taskId", task._id))
      .first();

    const trelloCardId = trelloCard?.trelloCardId || task.trelloCardId;
    if (!trelloCardId) {
      return {
        ok: false as const,
        skip: true as const,
        taskId: task._id,
        projectId: task.projectId,
        error: "La task no tiene card Trello creada.",
      };
    }

    return {
      ok: true as const,
      taskId: task._id,
      projectId: task.projectId,
      trelloCardId,
      title: task.title,
      description: task.description,
      deadline: task.deadline,
    };
  },
});

export const listBoardMembers: any = action({
  args: {
    clientBrandId: v.optional(v.id("clientBrands")),
    trelloBoardId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    let trelloBoardId = args.trelloBoardId;
    let brandName: string | undefined;

    if (!trelloBoardId && args.clientBrandId) {
      const brand = await ctx.runQuery(internal.data.clientBrands.getById, {
        clientBrandId: args.clientBrandId,
      });
      if (!brand) throw new Error("Categoría no encontrada.");
      if (!isTrelloEnabledForCorClientId(brand.corClientId)) {
        throw new Error(getTrelloDisabledReason(brand.corClientId));
      }
      if (!brand.trelloBoardId) {
        throw new Error(`La categoría "${brand.name}" no tiene trelloBoardId configurado.`);
      }
      trelloBoardId = brand.trelloBoardId;
      brandName = brand.name;
    }

    if (!trelloBoardId) {
      throw new Error("Debes pasar clientBrandId o trelloBoardId.");
    }

    const members = await trelloProvider.getBoardMembers(trelloBoardId);

    return {
      clientBrandId: args.clientBrandId,
      brandName,
      trelloBoardId,
      count: members.length,
      members: members.map((member) => ({
        id: member.id,
        username: member.username,
        fullName: member.fullName,
        email: member.email,
        memberType: member.memberType,
        confirmed: member.confirmed,
      })),
    };
  },
});

export const validateExternalUserBoardMembership: any = internalAction({
  args: {
    userId: v.id("users"),
    clientBrandId: v.id("clientBrands"),
  },
  handler: async (ctx, args) => {
    const brand = await ctx.runQuery(internal.data.clientBrands.getById, {
      clientBrandId: args.clientBrandId,
    });

    if (!brand) {
      return { ok: false as const, error: "La categoría seleccionada no existe." };
    }

    if (!isTrelloEnabledForCorClientId(brand.corClientId)) {
      return {
        ok: false as const,
        trelloDisabled: true as const,
        error: getTrelloDisabledReason(brand.corClientId),
      };
    }

    const approvedExternalUser = await ctx.runQuery(
      internal.data.approvedExternalUsers.getApprovedExternalUserByUserId,
      { userId: args.userId },
    );

    if (!approvedExternalUser) {
      return {
        ok: false as const,
        error: "Este flujo solo está disponible para usuarios externos aprobados.",
      };
    }

    if (!brand.trelloBoardId) {
      return {
        ok: false as const,
        error:
          "Esta categoría todavía no tiene un tablero de Trello configurado. Pide a un administrador que lo configure antes de crear este requerimiento.",
      };
    }

    const members = await trelloProvider.getBoardMembers(brand.trelloBoardId);
    if (approvedExternalUser.trelloMemberId) {
      const member = members.find(
        (candidate) => candidate.id === approvedExternalUser.trelloMemberId,
      );

      if (!member) {
        return {
          ok: false as const,
          error:
            "No tienes permiso en el tablero de Trello de esta categoría. Pide a un administrador que te agregue a Trello antes de crear este requerimiento.",
        };
      }

      return {
        ok: true as const,
        trelloBoardId: brand.trelloBoardId,
        trelloMemberId: member.id,
        trelloUsername: member.username,
        trelloMemberFullName: member.fullName,
        trelloMemberEmail: member.email,
      };
    }

    const normalizeMemberText = (value: string | undefined) =>
      (value ?? "")
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .trim()
        .replace(/\s+/g, " ")
        .toLowerCase();
    const approvedName = normalizeMemberText(approvedExternalUser.name);
    const emailLocalPart = normalizeMemberText(
      approvedExternalUser.email.split("@")[0],
    );

    const pendingInvitation = members.find(
      (candidate) =>
        candidate.confirmed === false &&
        normalizeMemberText(candidate.fullName) === emailLocalPart,
    );
    if (pendingInvitation) {
      await ctx.runMutation(
        internal.data.externalUserAdmin.markExternalTrelloStatus,
        {
          approvedExternalUserId: approvedExternalUser._id,
          status: "pending_invitation",
          error:
            "Invitación pendiente al tablero de Trello. Debe aceptar la invitación para continuar.",
          trelloMemberEmail: pendingInvitation.email,
          trelloMemberFullName: pendingInvitation.fullName,
          trelloUsername: pendingInvitation.username,
        },
      );
      return {
        ok: false as const,
        error:
          "Veo una invitación pendiente al tablero de Trello de esta categoría. Revisa tu correo y acepta la invitación para poder continuar.",
      };
    }

    const confirmedMatches = approvedName
      ? members.filter(
          (candidate) =>
            candidate.confirmed === true &&
            normalizeMemberText(candidate.fullName) === approvedName,
        )
      : [];

    if (confirmedMatches.length === 1) {
      const member = confirmedMatches[0];
      await ctx.runMutation(
        internal.data.externalUserAdmin.markExternalTrelloStatus,
        {
          approvedExternalUserId: approvedExternalUser._id,
          status: "verified",
          verifiedAt: Date.now(),
          error: undefined,
          trelloMemberId: member.id,
          trelloMemberEmail: member.email,
          trelloMemberFullName: member.fullName,
          trelloUsername: member.username,
        },
      );

      return {
        ok: true as const,
        trelloBoardId: brand.trelloBoardId,
        trelloMemberId: member.id,
        trelloUsername: member.username,
        trelloMemberFullName: member.fullName,
        trelloMemberEmail: member.email,
      };
    }

    const manualStatusResult = await ctx.runMutation(
      internal.data.externalUserAdmin.markExternalTrelloStatus,
      {
        approvedExternalUserId: approvedExternalUser._id,
        status: "manual_required",
        error:
          confirmedMatches.length > 1
            ? "Hay más de un miembro de Trello con el mismo nombre."
            : "No se pudo identificar automáticamente el usuario de Trello.",
      },
    );
    if (manualStatusResult?.shouldNotifyManualReview) {
      await notifyAdminsExternalTrelloManualRequired(ctx, {
        approvedExternalUserId: approvedExternalUser._id,
        clientBrandId: args.clientBrandId,
      });
    }

    if (confirmedMatches.length > 1) {
      return {
        ok: false as const,
        error:
          "No pude identificar automáticamente tu usuario de Trello porque hay más de una coincidencia posible. Avisaremos a un administrador para revisar tu acceso.",
      };
    }

    return {
      ok: false as const,
      error:
        "No pude identificar automáticamente tu usuario de Trello. Avisaremos a un administrador para revisar tu acceso.",
    };
  },
});

export const upsertBoardListMapping = internalMutation({
  args: {
    clientBrandId: v.id("clientBrands"),
    trelloBoardId: v.string(),
    status: v.string(),
    name: v.string(),
    trelloListId: v.string(),
  },
  handler: async (ctx, args) => {
    const now = Date.now();
    const existing = await ctx.db
      .query("trelloBoardLists")
      .withIndex("by_brand_and_status", (q) =>
        q.eq("clientBrandId", args.clientBrandId).eq("status", args.status)
      )
      .unique();

    if (existing) {
      await ctx.db.patch(existing._id, {
        trelloBoardId: args.trelloBoardId,
        name: args.name,
        trelloListId: args.trelloListId,
        syncedAt: now,
      });
      return existing._id;
    }

    return await ctx.db.insert("trelloBoardLists", {
      clientBrandId: args.clientBrandId,
      trelloBoardId: args.trelloBoardId,
      status: args.status,
      name: args.name,
      trelloListId: args.trelloListId,
      syncedAt: now,
    });
  },
});

export const upsertCustomFieldMapping = internalMutation({
  args: {
    clientBrandId: v.id("clientBrands"),
    trelloBoardId: v.string(),
    fieldKey: v.string(),
    name: v.string(),
    type: v.string(),
    trelloCustomFieldId: v.string(),
  },
  handler: async (ctx, args) => {
    const now = Date.now();
    const existing = await ctx.db
      .query("trelloBoardCustomFields")
      .withIndex("by_brand_and_key", (q) =>
        q.eq("clientBrandId", args.clientBrandId).eq("fieldKey", args.fieldKey)
      )
      .unique();

    if (existing) {
      await ctx.db.patch(existing._id, {
        trelloBoardId: args.trelloBoardId,
        name: args.name,
        type: args.type,
        trelloCustomFieldId: args.trelloCustomFieldId,
        syncedAt: now,
      });
      return existing._id;
    }

    return await ctx.db.insert("trelloBoardCustomFields", {
      clientBrandId: args.clientBrandId,
      trelloBoardId: args.trelloBoardId,
      fieldKey: args.fieldKey,
      name: args.name,
      type: args.type,
      trelloCustomFieldId: args.trelloCustomFieldId,
      syncedAt: now,
    });
  },
});

export const upsertWebhookMapping = internalMutation({
  args: {
    clientBrandId: v.id("clientBrands"),
    trelloBoardId: v.string(),
    trelloWebhookId: v.string(),
    callbackURL: v.string(),
    active: v.boolean(),
  },
  handler: async (ctx, args) => {
    const now = Date.now();
    const existing = await ctx.db
      .query("trelloWebhooks")
      .withIndex("by_board", (q) => q.eq("trelloBoardId", args.trelloBoardId))
      .first();

    if (existing) {
      await ctx.db.patch(existing._id, {
        clientBrandId: args.clientBrandId,
        trelloWebhookId: args.trelloWebhookId,
        callbackURL: args.callbackURL,
        active: args.active,
        updatedAt: now,
        lastError: undefined,
      });
      return existing._id;
    }

    return await ctx.db.insert("trelloWebhooks", {
      clientBrandId: args.clientBrandId,
      trelloBoardId: args.trelloBoardId,
      trelloWebhookId: args.trelloWebhookId,
      callbackURL: args.callbackURL,
      active: args.active,
      createdAt: now,
      updatedAt: now,
    });
  },
});

export const markWebhookError = internalMutation({
  args: {
    clientBrandId: v.id("clientBrands"),
    trelloBoardId: v.string(),
    error: v.string(),
  },
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("trelloWebhooks")
      .withIndex("by_board", (q) => q.eq("trelloBoardId", args.trelloBoardId))
      .first();

    if (existing) {
      await ctx.db.patch(existing._id, {
        active: false,
        updatedAt: Date.now(),
        lastError: args.error,
      });
      return existing._id;
    }

    return await ctx.db.insert("trelloWebhooks", {
      clientBrandId: args.clientBrandId,
      trelloBoardId: args.trelloBoardId,
      trelloWebhookId: "",
      callbackURL: "",
      active: false,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      lastError: args.error,
    });
  },
});

export const recordWebhookEvent = internalMutation({
  args: {
    trelloActionId: v.string(),
    trelloWebhookId: v.optional(v.string()),
    trelloBoardId: v.optional(v.string()),
    trelloCardId: v.optional(v.string()),
    actionType: v.string(),
    sourceIdentifier: v.optional(v.string()),
    payloadJson: v.string(),
  },
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("trelloWebhookEvents")
      .withIndex("by_action", (q) => q.eq("trelloActionId", args.trelloActionId))
      .unique();

    if (existing) {
      return { eventId: existing._id, duplicate: true };
    }

    const now = Date.now();
    const eventId = await ctx.db.insert("trelloWebhookEvents", {
      trelloActionId: args.trelloActionId,
      trelloWebhookId: args.trelloWebhookId,
      trelloBoardId: args.trelloBoardId,
      trelloCardId: args.trelloCardId,
      actionType: args.actionType,
      sourceIdentifier: args.sourceIdentifier,
      payloadJson: args.payloadJson,
      status: "received",
      receivedAt: now,
    });

    if (args.trelloWebhookId) {
      const webhook = await ctx.db
        .query("trelloWebhooks")
        .withIndex("by_webhook", (q) =>
          q.eq("trelloWebhookId", args.trelloWebhookId!),
        )
        .first();
      if (webhook) {
        await ctx.db.patch(webhook._id, {
          lastEventAt: now,
          updatedAt: now,
        });
      }
    }

    await ctx.scheduler.runAfter(0, internalTrello.processWebhookEvent, {
      eventId,
    });

    return { eventId, duplicate: false };
  },
});

export const getWebhookEventById = internalQuery({
  args: {
    eventId: v.id("trelloWebhookEvents"),
  },
  handler: async (ctx, args) => {
    return await ctx.db.get(args.eventId);
  },
});

export const getTrelloCardContextByCardId = internalQuery({
  args: {
    trelloCardId: v.string(),
  },
  handler: async (ctx, args) => {
    const card = await ctx.db
      .query("trelloCards")
      .withIndex("by_card", (q) => q.eq("trelloCardId", args.trelloCardId))
      .first();
    if (!card) return null;

    const task = await ctx.db.get(card.taskId);
    const project = await ctx.db.get(card.projectId);
    return { card, task, project };
  },
});

export const getStatusByTrelloListId = internalQuery({
  args: {
    trelloListId: v.string(),
  },
  handler: async (ctx, args) => {
    return await ctx.db
      .query("trelloBoardLists")
      .withIndex("by_list", (q) => q.eq("trelloListId", args.trelloListId))
      .first();
  },
});

export const markWebhookEventStatus = internalMutation({
  args: {
    eventId: v.id("trelloWebhookEvents"),
    status: v.string(),
    reason: v.optional(v.string()),
    error: v.optional(v.string()),
    taskId: v.optional(v.id("tasks")),
  },
  handler: async (ctx, args) => {
    await ctx.db.patch(args.eventId, {
      status: args.status,
      reason: args.reason,
      error: args.error,
      taskId: args.taskId,
      processedAt: Date.now(),
    });
  },
});

export const recordInboundChange = internalMutation({
  args: {
    eventId: v.id("trelloWebhookEvents"),
    taskId: v.optional(v.id("tasks")),
    projectId: v.optional(v.id("projects")),
    trelloCardId: v.optional(v.string()),
    actionType: v.string(),
    field: v.string(),
    oldValueJson: v.optional(v.string()),
    newValueJson: v.optional(v.string()),
    applied: v.boolean(),
    requiresReview: v.boolean(),
    reviewStatus: v.optional(v.string()),
    note: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    return await ctx.db.insert("trelloInboundChanges", {
      ...args,
      createdAt: Date.now(),
    });
  },
});

export const applySafeInboundCardUpdate = internalMutation({
  args: {
    taskId: v.id("tasks"),
    projectId: v.optional(v.id("projects")),
    updates: v.object({
      title: v.optional(v.string()),
      description: v.optional(v.string()),
      deadline: v.optional(v.string()),
      status: v.optional(v.string()),
      trelloListId: v.optional(v.string()),
    }),
  },
  handler: async (ctx, args) => {
    const now = Date.now();
    const taskPatch: Record<string, any> = {
      trelloInboundSyncStatus: "pending_review",
      trelloLastInboundAt: now,
      trelloInboundSyncError: undefined,
    };

    if (args.updates.title !== undefined) taskPatch.title = args.updates.title;
    if (args.updates.description !== undefined) {
      taskPatch.description = args.updates.description;
    }
    if (args.updates.deadline !== undefined) {
      taskPatch.deadline = args.updates.deadline;
    }
    if (args.updates.status !== undefined) taskPatch.status = args.updates.status;

    await patchTaskWithStatusNotification(ctx, args.taskId, taskPatch, "trello");

    if (args.projectId) {
      const projectPatch: Record<string, any> = {};
      if (args.updates.title !== undefined) projectPatch.name = args.updates.title;
      if (args.updates.deadline !== undefined) {
        projectPatch.endDate = args.updates.deadline;
      }
      if (Object.keys(projectPatch).length > 0) {
        await ctx.db.patch(args.projectId, projectPatch);
      }
    }

    if (args.updates.trelloListId) {
      const trelloCard = await ctx.db
        .query("trelloCards")
        .withIndex("by_task", (q) => q.eq("taskId", args.taskId))
        .first();
      if (trelloCard) {
        await ctx.db.patch(trelloCard._id, {
          trelloListId: args.updates.trelloListId,
        });
      }
    }
  },
});

export const syncInboundTrelloAttachmentToTask: any = internalAction({
  args: {
    taskId: v.id("tasks"),
    trelloCardId: v.string(),
    trelloAttachmentId: v.string(),
    trelloAttachmentUrl: v.optional(v.string()),
    filename: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const existingAttachment = await ctx.runQuery(
      internal.data.tasks.getTaskAttachmentByTrelloId,
      {
        taskId: args.taskId,
        trelloAttachmentId: args.trelloAttachmentId,
      },
    );

    const task = await ctx.runQuery(internal.data.tasks.getTaskByIdInternal, {
      taskId: args.taskId as string,
    });
    if (!task) {
      throw new Error("Task no encontrada para attachment de Trello.");
    }

    let attachmentId = existingAttachment?._id;
    let storageId = existingAttachment?.storageId;
    let filename =
      existingAttachment?.filename ||
      args.filename ||
      `trello-attachment-${args.trelloAttachmentId}`;
    let mimeType = existingAttachment?.mimeType || "application/octet-stream";
    let fileSize = existingAttachment?.size;
    let blobForCOR: Blob | null = null;

    if (!existingAttachment) {
      const downloaded = await trelloProvider.downloadAttachment({
        cardId: args.trelloCardId,
        attachmentId: args.trelloAttachmentId,
        name: filename,
        url: args.trelloAttachmentUrl,
      });
      filename = downloaded.filename;
      mimeType = downloaded.mimeType;
      fileSize = downloaded.size;
      blobForCOR = downloaded.blob;

      const { file } = await storeFile(ctx, components.agent, downloaded.blob, {
        filename,
      });

      attachmentId = await ctx.runMutation(internal.data.tasks.createTaskAttachment, {
        taskId: args.taskId,
        fileId: file.fileId,
        storageId: file.storageId,
        filename,
        mimeType,
        size: fileSize,
        trelloAttachmentId: args.trelloAttachmentId,
        trelloAttachmentUrl: args.trelloAttachmentUrl || downloaded.url,
      });
      storageId = file.storageId;
    }

    if (task.corTaskId && attachmentId && !existingAttachment?.corAttachmentId) {
      const corTaskId = Number(task.corTaskId);
      if (!Number.isFinite(corTaskId)) {
        throw new Error(`corTaskId inválido para subir attachment: ${task.corTaskId}`);
      }

      const blob =
        blobForCOR || (storageId ? await ctx.storage.get(storageId as any) : null);
      if (!blob) {
        throw new Error("No se encontró el archivo guardado para subirlo a COR.");
      }

      const provider = getProjectManagementProvider();
      const result = await provider.uploadTaskAttachment({
        taskId: corTaskId,
        fileBuffer: await blob.arrayBuffer(),
        filename,
        mimeType,
      });

      if (!result.success || !result.attachment) {
        throw new Error(
          result.error || "No se pudo subir el attachment de Trello a COR.",
        );
      }

      await ctx.runMutation(internal.data.tasks.updateAttachmentCORSync, {
        attachmentId,
        corAttachmentId: result.attachment.id,
        corUrl: result.attachment.url || "",
      });
    }

    return {
      attachmentId,
      filename,
      mimeType,
      size: fileSize,
      alreadyExisted: Boolean(existingAttachment),
      uploadedToCOR: Boolean(task.corTaskId && !existingAttachment?.corAttachmentId),
    };
  },
});

export const markTaskInboundReviewNeeded = internalMutation({
  args: {
    taskId: v.id("tasks"),
    error: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await ctx.db.patch(args.taskId, {
      trelloInboundSyncStatus: "pending_review",
      trelloInboundSyncError: args.error,
      trelloLastInboundAt: Date.now(),
    });
  },
});

export const markTaskInboundSyncError = internalMutation({
  args: {
    taskId: v.id("tasks"),
    error: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await ctx.db.patch(args.taskId, {
      trelloInboundSyncStatus: "error",
      trelloInboundSyncError: args.error,
      trelloLastInboundAt: Date.now(),
    });
  },
});

export const editExternalTaskFromAgent: any = internalAction({
  args: {
    threadId: v.string(),
    taskId: v.optional(v.string()),
    description: v.optional(v.string()),
    deadline: v.optional(v.string()),
    comment: v.optional(v.string()),
    userQuote: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const description =
      typeof args.description === "string" ? args.description.trim() : undefined;
    const deadline =
      typeof args.deadline === "string" ? args.deadline.trim() : undefined;
    const comment =
      typeof args.comment === "string" ? args.comment.trim() : undefined;

    if (description !== undefined || deadline !== undefined) {
      return {
        ok: false,
        error:
          "El agente externo solo puede dejar comentarios. Los cambios de campos deben quedar como comentario para revisión del equipo interno.",
      };
    }

    const context = await ctx.runQuery(
      (internal as any).data.tasks.getExternalEditableTaskContext,
      {
        threadId: args.threadId,
        taskId: args.taskId,
      },
    );

    if (!context?.ok) {
      return {
        ok: false,
        error: context?.error || "No se pudo validar el requerimiento.",
      };
    }

    const task = context.task;
    if (!isTrelloEnabledForCorClientId(task.corClientId)) {
      return {
        ok: false,
        error: "Este requerimiento no está habilitado para operaciones en Trello.",
      };
    }

    const trelloCardId = task.trelloCardId;
    if (!trelloCardId) {
      return {
        ok: false,
        error:
          "El requerimiento todavía no está listo para editarse. Intenta nuevamente en unos minutos.",
      };
    }

    const applied: string[] = [];
    const warnings: string[] = [];
    const fileLinks = await getLatestExternalCommentFileLinks(ctx, {
      threadId: args.threadId,
      taskCreatedAt: task.createdAt,
    });
    const commentParts: string[] = [];

    if (comment && comment.length > 0) {
      commentParts.push(comment);
    }

    if (fileLinks.length > 0) {
      commentParts.push(
        [
          "Archivos adjuntos:",
          ...fileLinks.map((file) => `- ${markdownFileLink(file.filename, file.url)}`),
        ].join("\n"),
      );
    }

    const finalComment = commentParts.join("\n\n").trim();

    if (!finalComment) {
      return {
        ok: false,
        error:
          "Indica el comentario o sube un archivo para agregar al requerimiento.",
      };
    }

    const userQuote = args.userQuote?.trim().slice(0, 2000);
    const remoteComment = [finalComment, userQuote ? `> ${userQuote}` : ""].filter(Boolean).join("\n\n");
    const trelloComment = await trelloProvider.addCommentToCard({
      cardId: trelloCardId,
      text: remoteComment,
    });

    const corTaskId = task.corTaskId ? Number(task.corTaskId) : undefined;
    const shouldSyncToCOR =
      typeof corTaskId === "number" && Number.isFinite(corTaskId);

    const taskMessageId = await ctx.runMutation(
      (internal as any).data.tasks.createTaskMessageInternal,
      {
        taskId: task._id,
        userId: context.userId,
        source: "external_agent",
        message: finalComment,
        userQuote,
        trelloCardId,
        trelloCommentId: trelloComment.id,
        trelloSyncStatus: "synced",
        corTaskId: shouldSyncToCOR ? corTaskId : undefined,
        corMessageSyncStatus: shouldSyncToCOR ? "pending" : "pending_cor_task",
      },
    );

    if (shouldSyncToCOR) {
      const provider = getProjectManagementProvider();
      const result = await provider.postTaskMessage({
        taskId: corTaskId!,
        message:
          fileLinks.length > 0
            ? formatTrelloCommentForCOR(remoteComment)
            : remoteComment,
      });

      await ctx.runMutation(
        (internal as any).data.tasks.updateTaskMessageSyncStatusInternal,
        {
          taskMessageId,
          corMessageSyncStatus: result.success ? "synced" : "error",
          corMessageSyncError: result.success
            ? undefined
            : result.error || "No se pudo publicar el comentario en COR.",
        },
      );

      if (!result.success) {
        warnings.push(
          "El comentario se publicó en Trello, pero quedó pendiente de sincronizar con el equipo interno.",
        );
      }
    }

    applied.push("comment");

    return {
      ok: true,
      applied,
      warnings,
      taskId: String(task._id),
      trelloBoardUrl: getTrelloBoardUrl(context),
      corSyncScheduled: false,
    };
  },
});

export const getSubBrandLabelContext = internalQuery({
  args: {
    subBrandId: v.id("subBrands"),
    clientBrandId: v.id("clientBrands"),
  },
  handler: async (ctx, args) => {
    const subBrand = await ctx.db.get(args.subBrandId);
    if (!subBrand) {
      return { ok: false as const, error: "Marca no encontrada." };
    }
    if (subBrand.clientBrandId !== args.clientBrandId) {
      return {
        ok: false as const,
        error: "La marca no pertenece a la categoría de la task.",
      };
    }

    const siblings = await ctx.db
      .query("subBrands")
      .withIndex("by_brand", (q) => q.eq("clientBrandId", args.clientBrandId))
      .collect();

    siblings.sort((a, b) => {
      const byName = a.name.localeCompare(b.name);
      if (byName !== 0) return byName;
      return a.corProductId - b.corProductId;
    });

    return {
      ok: true as const,
      subBrand,
      siblings: siblings.map((sibling) => ({
        _id: sibling._id,
        name: sibling.name,
        corProductId: sibling.corProductId,
      })),
    };
  },
});

export const claimSubBrandLabelSync = internalMutation({
  args: {
    subBrandId: v.id("subBrands"),
    clientBrandId: v.id("clientBrands"),
  },
  handler: async (ctx, args) => {
    const now = Date.now();
    const subBrand = await ctx.db.get(args.subBrandId);
    if (!subBrand) {
      return { status: "error" as const, error: "Marca no encontrada." };
    }
    if (subBrand.clientBrandId !== args.clientBrandId) {
      return {
        status: "error" as const,
        error: "La marca no pertenece a la categoría de la task.",
      };
    }

    if (subBrand.trelloLabelId) {
      if (subBrand.trelloLabelSyncStatus !== "synced") {
        await ctx.db.patch(subBrand._id, {
          trelloLabelSyncStatus: "synced",
          trelloLabelSyncError: undefined,
          trelloLabelSyncedAt: subBrand.trelloLabelSyncedAt ?? now,
        });
      }
      return {
        status: "synced" as const,
        labelId: subBrand.trelloLabelId,
        labelName: subBrand.trelloLabelName ?? subBrand.name,
        labelColor: subBrand.trelloLabelColor,
      };
    }

    if (
      subBrand.trelloLabelSyncStatus === "syncing" &&
      subBrand.trelloLabelSyncStartedAt &&
      now - subBrand.trelloLabelSyncStartedAt < LABEL_SYNC_STALE_MS
    ) {
      return { status: "locked" as const };
    }

    await ctx.db.patch(subBrand._id, {
      trelloLabelSyncStatus: "syncing",
      trelloLabelSyncError: undefined,
      trelloLabelSyncStartedAt: now,
    });

    return { status: "claimed" as const };
  },
});

export const markSubBrandLabelSynced = internalMutation({
  args: {
    subBrandId: v.id("subBrands"),
    clientBrandId: v.id("clientBrands"),
    trelloLabelId: v.string(),
    trelloLabelName: v.string(),
    trelloLabelColor: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const subBrand = await ctx.db.get(args.subBrandId);
    if (!subBrand) throw new Error("Marca no encontrada.");
    if (subBrand.clientBrandId !== args.clientBrandId) {
      throw new Error("La marca no pertenece a la categoría de la task.");
    }

    const now = Date.now();
    await ctx.db.patch(subBrand._id, {
      trelloLabelId: args.trelloLabelId,
      trelloLabelName: args.trelloLabelName,
      trelloLabelColor: args.trelloLabelColor,
      trelloLabelSyncStatus: "synced",
      trelloLabelSyncError: undefined,
      trelloLabelSyncedAt: now,
      trelloLabelSyncStartedAt: undefined,
    });
  },
});

export const markSubBrandLabelError = internalMutation({
  args: {
    subBrandId: v.id("subBrands"),
    clientBrandId: v.id("clientBrands"),
    error: v.string(),
  },
  handler: async (ctx, args) => {
    const subBrand = await ctx.db.get(args.subBrandId);
    if (!subBrand) return;
    if (subBrand.clientBrandId !== args.clientBrandId) return;

    await ctx.db.patch(subBrand._id, {
      trelloLabelSyncStatus: "error",
      trelloLabelSyncError: args.error,
      trelloLabelSyncStartedAt: undefined,
    });
  },
});

export const markTrelloCardSyncing = internalMutation({
  args: {
    taskId: v.id("tasks"),
    projectId: v.id("projects"),
    clientBrandId: v.id("clientBrands"),
    trelloBoardId: v.string(),
    trelloListId: v.string(),
  },
  handler: async (ctx, args) => {
    const now = Date.now();
    const existing = await ctx.db
      .query("trelloCards")
      .withIndex("by_task", (q) => q.eq("taskId", args.taskId))
      .first();

    if (existing) {
      await ctx.db.patch(existing._id, {
        trelloBoardId: args.trelloBoardId,
        trelloListId: args.trelloListId,
        syncStatus: "syncing",
        syncError: undefined,
      });
      return existing._id;
    }

    return await ctx.db.insert("trelloCards", {
      taskId: args.taskId,
      projectId: args.projectId,
      clientBrandId: args.clientBrandId,
      trelloBoardId: args.trelloBoardId,
      trelloListId: args.trelloListId,
      syncStatus: "syncing",
      createdAt: now,
    });
  },
});

export const markTrelloCardSynced = internalMutation({
  args: {
    taskId: v.id("tasks"),
    projectId: v.id("projects"),
    trelloListId: v.string(),
    trelloCardId: v.string(),
    trelloCardUrl: v.string(),
    createdWithBrand: v.optional(v.object({ subBrandId: v.optional(v.id("subBrands")) })),
  },
  handler: async (ctx, args) => {
    const now = Date.now();
    const existing = await ctx.db
      .query("trelloCards")
      .withIndex("by_task", (q) => q.eq("taskId", args.taskId))
      .first();

    if (existing) {
      await ctx.db.patch(existing._id, {
        trelloListId: args.trelloListId,
        trelloCardId: args.trelloCardId,
        trelloCardUrl: args.trelloCardUrl,
        syncStatus: "synced",
        syncError: undefined,
        syncedAt: now,
      });
    }

    await ctx.db.patch(args.taskId, {
      trelloCardId: args.trelloCardId,
      trelloCardUrl: args.trelloCardUrl,
      trelloSyncStatus: "synced",
      trelloSyncError: undefined,
      trelloSyncedAt: now,
    });

    if (args.createdWithBrand) {
      const task = await ctx.db.get(args.taskId);
      if (task && task.subBrandId !== args.createdWithBrand.subBrandId) {
        await ctx.runMutation(internalTrello.enqueueTrelloOutboundSyncFromCOR, {
          taskId: task._id, kind: "brand", previousSubBrandId: args.createdWithBrand.subBrandId,
        });
      }
    }

    await ctx.db.patch(args.projectId, {
      trelloCardId: args.trelloCardId,
      trelloCardUrl: args.trelloCardUrl,
      trelloSyncStatus: "synced",
      trelloSyncError: undefined,
      trelloSyncedAt: now,
    });

    const panelEntries = await ctx.db
      .query("taskPanelEntries")
      .withIndex("by_task", (q) => q.eq("taskId", args.taskId))
      .collect();
    const pendingPanelEntries = panelEntries
      .filter(
        (entry) =>
          entry.trelloState === "deferred" || entry.trelloState === "waiting",
      )
      .sort(
        (a, b) =>
          a.createdAt - b.createdAt ||
          a._creationTime - b._creationTime ||
          a._id.localeCompare(b._id),
      );
    if (pendingPanelEntries.length > 0) {
      for (const entry of pendingPanelEntries) {
        const patch: {
          trelloState: string;
          trelloError: undefined;
          retryCount: number;
          nextCheckAt?: number;
        } = {
          trelloState: "waiting",
          trelloError: undefined,
          retryCount: 0,
        };
        if ((entry.leaseUntil ?? 0) <= now) {
          patch.nextCheckAt = now;
        }
        await ctx.db.patch(entry._id, patch);
      }
      await ctx.scheduler.runAfter(
        0,
        internal.data.taskPanelSync.syncTaskEntries,
        {
          entryIds: pendingPanelEntries.map((entry) => entry._id),
        },
      );
    }
  },
});

export const markTrelloCardListSyncedFromCOR = internalMutation({
  args: {
    taskId: v.id("tasks"),
    projectId: v.optional(v.id("projects")),
    trelloListId: v.string(),
  },
  handler: async (ctx, args) => {
    const now = Date.now();
    const existing = await ctx.db
      .query("trelloCards")
      .withIndex("by_task", (q) => q.eq("taskId", args.taskId))
      .first();

    if (existing) {
      await ctx.db.patch(existing._id, {
        trelloListId: args.trelloListId,
        syncStatus: "synced",
        syncError: undefined,
        syncedAt: now,
      });
    }

    await ctx.db.patch(args.taskId, {
      trelloSyncStatus: "synced",
      trelloSyncError: undefined,
      trelloSyncedAt: now,
    });

    if (args.projectId) {
      await ctx.db.patch(args.projectId, {
        trelloSyncStatus: "synced",
        trelloSyncError: undefined,
        trelloSyncedAt: now,
      });
    }
  },
});

export const markTrelloCardFieldsSyncedFromCOR = internalMutation({
  args: {
    taskId: v.id("tasks"),
    projectId: v.optional(v.id("projects")),
  },
  handler: async (ctx, args) => {
    const now = Date.now();
    const existing = await ctx.db
      .query("trelloCards")
      .withIndex("by_task", (q) => q.eq("taskId", args.taskId))
      .first();

    if (existing) {
      await ctx.db.patch(existing._id, {
        syncedAt: now,
      });
    }

    await ctx.db.patch(args.taskId, {
      trelloSyncedAt: now,
    });

    if (args.projectId) {
      await ctx.db.patch(args.projectId, {
        trelloSyncedAt: now,
      });
    }
  },
});

export const markTrelloCardError = internalMutation({
  args: {
    taskId: v.id("tasks"),
    projectId: v.optional(v.id("projects")),
    error: v.string(),
  },
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("trelloCards")
      .withIndex("by_task", (q) => q.eq("taskId", args.taskId))
      .first();

    if (existing) {
      await ctx.db.patch(existing._id, {
        syncStatus: "error",
        syncError: args.error,
      });
    }

    await ctx.db.patch(args.taskId, {
      trelloSyncStatus: "error",
      trelloSyncError: args.error,
    });

    if (args.projectId) {
      await ctx.db.patch(args.projectId, {
        trelloSyncStatus: "error",
        trelloSyncError: args.error,
      });
    }
  },
});

async function ensureTrelloLabelForSubBrand(ctx: any, args: {
  subBrandId: any;
  clientBrandId: any;
  boardId: string;
}) {
  for (let attempt = 0; attempt <= LABEL_SYNC_RETRY_DELAYS_MS.length; attempt += 1) {
    const claim = await ctx.runMutation(internalTrello.claimSubBrandLabelSync, {
      subBrandId: args.subBrandId,
      clientBrandId: args.clientBrandId,
    });

    if (claim.status === "synced") {
      console.log(
        `[TrelloSync] Usando label Trello existente para marca ${args.subBrandId}: ${claim.labelId}`
      );
      return claim.labelId;
    }

    if (claim.status === "locked") {
      const delay = LABEL_SYNC_RETRY_DELAYS_MS[attempt];
      if (delay === undefined) {
        throw new Error(
          "La etiqueta Trello de esta marca todavía se está sincronizando. Intenta nuevamente en unos segundos.",
        );
      }
      console.log(
        `[TrelloSync] Label Trello para marca ${args.subBrandId} en sincronización; reintento en ${delay}ms`
      );
      await sleep(delay);
      continue;
    }

    if (claim.status === "error") {
      throw new Error(claim.error);
    }

    try {
      const context = await ctx.runQuery(internalTrello.getSubBrandLabelContext, {
        subBrandId: args.subBrandId,
        clientBrandId: args.clientBrandId,
      });
      if (!context.ok) throw new Error(context.error);

      const subBrand = context.subBrand;
      const siblingIndex = Math.max(
        0,
        context.siblings.findIndex(
          (sibling: any) => String(sibling._id) === String(args.subBrandId),
        ),
      );
      const color = TRELLO_LABEL_COLORS[siblingIndex % TRELLO_LABEL_COLORS.length];
      const desiredName = subBrand.name.trim();
      const desiredNameNormalized = normalizeTrelloLabelName(desiredName);

      console.log(
        `[TrelloSync] Asegurando label Trello "${desiredName}" para marca ${args.subBrandId}`
      );

      const labels = await trelloProvider.getBoardLabels(args.boardId);
      let label = labels.find(
        (candidate) => normalizeTrelloLabelName(candidate.name || "") === desiredNameNormalized,
      );

      if (label) {
        console.log(
          `[TrelloSync] Label Trello encontrada por nombre "${desiredName}": ${label.id}`
        );
      } else {
        label = await trelloProvider.createBoardLabel({
          boardId: args.boardId,
          name: desiredName,
          color,
        });
        console.log(
          `[TrelloSync] Label Trello creada "${desiredName}" (${color}): ${label.id}`
        );
      }

      await ctx.runMutation(internalTrello.markSubBrandLabelSynced, {
        subBrandId: args.subBrandId,
        clientBrandId: args.clientBrandId,
        trelloLabelId: label.id,
        trelloLabelName: label.name || desiredName,
        trelloLabelColor: label.color || color,
      });

      return label.id;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await ctx.runMutation(internalTrello.markSubBrandLabelError, {
        subBrandId: args.subBrandId,
        clientBrandId: args.clientBrandId,
        error: message,
      });
      throw error;
    }
  }

  throw new Error("No se pudo sincronizar la etiqueta Trello de la marca.");
}

async function syncTaskAttachmentsToTrello(ctx: any, args: {
  taskId: any;
  cardId: string;
}) {
  const attachments = await ctx.runQuery(
    internal.data.tasks.getTaskAttachmentsForTrello,
    { taskId: args.taskId },
  );

  if (attachments.length === 0) {
    await ctx.runMutation(internal.data.tasks.updateTaskTrelloAttachmentSummary, {
      taskId: args.taskId,
      status: "synced",
    });
    return { total: 0, synced: 0, failed: 0 };
  }

  console.log(
    `[TrelloSync][Attachments] Subiendo ${attachments.length} archivo(s) a card ${args.cardId}`
  );

  let synced = 0;
  let failed = 0;
  const errors: string[] = [];

  for (const attachment of attachments) {
    if (attachment.trelloAttachmentId) {
      synced += 1;
      continue;
    }

    try {
      const blob = await ctx.storage.get(attachment.storageId as any);
      if (!blob) {
        throw new Error(`Blob no encontrado para storageId ${attachment.storageId}`);
      }

      const trelloAttachment = await trelloProvider.addCardAttachment({
        cardId: args.cardId,
        name: attachment.filename,
        file: blob,
      });

      await ctx.runMutation(internal.data.tasks.updateAttachmentTrelloSync, {
        attachmentId: attachment._id,
        trelloAttachmentId: trelloAttachment.id,
        trelloAttachmentUrl: trelloAttachment.url,
      });

      synced += 1;
      console.log(
        `[TrelloSync][Attachments] ✅ ${attachment.filename} → Trello attachment ${trelloAttachment.id}`
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      failed += 1;
      errors.push(`${attachment.filename}: ${message}`);
      console.error(
        `[TrelloSync][Attachments] ⚠️ Error subiendo ${attachment.filename}: ${message}`
      );

      await ctx.runMutation(internal.data.tasks.updateAttachmentTrelloError, {
        attachmentId: attachment._id,
        error: message,
      });
    }
  }

  const status =
    failed === 0 ? "synced" : synced > 0 ? "partial" : "error";
  await ctx.runMutation(internal.data.tasks.updateTaskTrelloAttachmentSummary, {
    taskId: args.taskId,
    status,
    error: errors.length > 0 ? errors.join(" | ") : undefined,
  });

  console.log(
    `[TrelloSync][Attachments] Resultado task ${args.taskId}: ${synced}/${attachments.length} subidos, ${failed} error(es)`
  );

  return { total: attachments.length, synced, failed };
}

// Sincroniza attachments agregados desde el chat después de que la card ya
// existe. La exclusividad fileId -> task se valida antes en data/tasks.ts.
export const syncPendingTaskAttachmentsToTrello: any = internalAction({
  args: {
    taskId: v.id("tasks"),
  },
  handler: async (ctx, args) => {
    const task = await ctx.runQuery(internal.data.tasks.getTaskByIdInternal, {
      taskId: String(args.taskId),
    });
    if (!task?.trelloCardId) {
      return { total: 0, synced: 0, failed: 0, skipped: true };
    }
    return await syncTaskAttachmentsToTrello(ctx, {
      taskId: args.taskId,
      cardId: task.trelloCardId,
    });
  },
});

function isClientFacingAttachmentFilename(filename: string | undefined) {
  return Boolean(filename && filename.toLowerCase().includes("cliente"));
}

export const syncClientAttachmentsFromCORToTrello: any = internalAction({
  args: {
    taskId: v.id("tasks"),
  },
  handler: async (ctx, args) => {
    const context = await ctx.runQuery(
      internalTrello.getTaskFieldsFromCORTrelloContext,
      { taskId: args.taskId },
    );

    if (!context.ok) {
      console.log(
        `[TrelloSync][Attachments][COR] No se suben attachments para task ${args.taskId}: ${context.error}`,
      );
      return { success: false, skipped: true, error: context.error };
    }

    const attachments = await ctx.runQuery(
      internal.data.tasks.getTaskAttachmentsForTrello,
      { taskId: args.taskId },
    );
    const clientAttachments = attachments.filter((attachment: any) =>
      !attachment.panelEntryId && isClientFacingAttachmentFilename(attachment.filename),
    );
    const pendingAttachments = clientAttachments.filter(
      (attachment: any) => !attachment.trelloAttachmentId,
    );

    if (pendingAttachments.length === 0) {
      console.log(
        `[TrelloSync][Attachments][COR] Task ${args.taskId}: no hay attachments cliente pendientes para Trello`,
      );
      return {
        success: true,
        total: clientAttachments.length,
        synced: 0,
        failed: 0,
      };
    }

    console.log(
      `[TrelloSync][Attachments][COR] Subiendo ${pendingAttachments.length} attachment(s) cliente a card ${context.trelloCardId}`,
    );

    let synced = 0;
    let failed = 0;
    let skipped = 0;
    const errors: string[] = [];

    for (const attachment of pendingAttachments) {
      const claimed = await ctx.runMutation(
        internal.data.tasks.claimAttachmentTrelloSync,
        {
          taskId: args.taskId,
          attachmentId: attachment._id,
        },
      );

      if (!claimed) {
        skipped += 1;
        continue;
      }

      try {
        const blob = await ctx.storage.get(claimed.storageId as any);
        if (!blob) {
          throw new Error(`Blob no encontrado para storageId ${claimed.storageId}`);
        }

        const trelloAttachment = await trelloProvider.addCardAttachment({
          cardId: context.trelloCardId,
          name: claimed.filename,
          file: blob,
        });

        await ctx.runMutation(internal.data.tasks.updateAttachmentTrelloSync, {
          attachmentId: claimed._id,
          trelloAttachmentId: trelloAttachment.id,
          trelloAttachmentUrl: trelloAttachment.url,
        });

        synced += 1;
        console.log(
          `[TrelloSync][Attachments][COR] ✅ ${claimed.filename} → Trello attachment ${trelloAttachment.id}`,
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        failed += 1;
        errors.push(`${claimed.filename}: ${message}`);
        console.error(
          `[TrelloSync][Attachments][COR] ⚠️ Error subiendo ${claimed.filename}: ${message}`,
        );

        await ctx.runMutation(internal.data.tasks.updateAttachmentTrelloError, {
          attachmentId: claimed._id,
          error: message,
        });
      }
    }

    if (synced > 0 || failed > 0) {
      const status =
        failed === 0 ? "synced" : synced > 0 ? "partial" : "error";
      await ctx.runMutation(internal.data.tasks.updateTaskTrelloAttachmentSummary, {
        taskId: args.taskId,
        status,
        error: errors.length > 0 ? errors.join(" | ") : undefined,
      });
    }

    return {
      success: failed === 0,
      total: clientAttachments.length,
      synced,
      failed,
      skipped,
    };
  },
});

export const scheduleCreateCardForExternalTask = internalMutation({
  args: {
    taskId: v.id("tasks"),
    requestType: v.string(),
    deliverablesCount: v.number(),
  },
  handler: async (ctx, args) => {
    const task = await ctx.db.get(args.taskId);
    if (!task || task.convexStatus === "deleted") {
      console.warn(
        `[TrelloSync] No se programa card para task ${args.taskId}: task no encontrada.`
      );
      return { scheduled: false, skipped: true, error: "Task no encontrada." };
    }

    if (!isTrelloEnabledForCorClientId(task.corClientId)) {
      const reason = getTrelloDisabledReason(task.corClientId);
      console.log(
        `[TrelloSync] No se programa card para task ${args.taskId}: ${reason}`
      );
      return { scheduled: false, skipped: true, trelloDisabled: true, reason };
    }

    console.log(
      `[TrelloSync] Programando creación de card para task ${args.taskId} (tipo: ${args.requestType}, entregables: ${args.deliverablesCount})`
    );
    await ctx.scheduler.runAfter(0, internalTrello.createCardForExternalTask, args);
    return { scheduled: true };
  },
});

export const startPublishTaskToTrello = mutation({
  args: {
    taskId: v.id("tasks"),
  },
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("No autenticado.");

    const approvedExternalUser = await ctx.db
      .query("approvedExternalUsers")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .unique();
    if (approvedExternalUser) {
      throw new Error("Este flujo está disponible solo para usuarios internos.");
    }

    const task = await ctx.db.get(args.taskId);
    if (!task || task.convexStatus === "deleted") {
      throw new Error("Task no encontrada.");
    }
    if (task.convexStatus === "archived") {
      throw new Error("No se puede publicar en Trello una tarea archivada.");
    }
    if (task.archiveSyncStatus === "syncing") {
      throw new Error("La tarea se está archivando. Espera a que termine.");
    }

    if (!isTrelloEnabledForCorClientId(task.corClientId)) {
      throw new Error("Esta task no está habilitada para publicación en Trello.");
    }

    if (task.trelloCardId) {
      return {
        success: true,
        message: "Esta task ya está publicada en Trello.",
        trelloCardId: task.trelloCardId,
        trelloCardUrl: task.trelloCardUrl,
      };
    }

    if (task.trelloSyncStatus === "syncing") {
      throw new Error("Esta task ya se está publicando en Trello.");
    }

    if (!task.projectId) {
      throw new Error("La task no tiene proyecto asociado.");
    }

    const project = await ctx.db.get(task.projectId);
    if (!project || project.convexStatus === "deleted") {
      throw new Error("Proyecto no encontrado.");
    }

    const taskDeliverablesCount =
      typeof task.deliverablesCount === "number" &&
      Number.isFinite(task.deliverablesCount) &&
      task.deliverablesCount > 0
        ? Math.trunc(task.deliverablesCount)
        : undefined;
    const projectDeliverablesCount =
      typeof project.deliverables === "number" &&
      Number.isFinite(project.deliverables) &&
      project.deliverables > 0
        ? Math.trunc(project.deliverables)
        : undefined;
    const deliverablesCount = taskDeliverablesCount ?? projectDeliverablesCount;

    if (!deliverablesCount) {
      throw new Error(
        "La task no tiene una cantidad de entregables válida para publicar en Trello.",
      );
    }

    await ctx.db.patch(task._id, {
      trelloSyncStatus: "syncing",
      trelloSyncError: undefined,
    });

    await ctx.scheduler.runAfter(0, internalTrello.createCardForExternalTask, {
      taskId: task._id,
      deliverablesCount,
      allowInternal: true,
      assignCreatedByMember: false,
    });

    return {
      success: true,
      message: "Publicación en Trello iniciada.",
    };
  },
});

export const archiveUnpublishedTask: any = internalAction({
  args: {
    taskId: v.id("tasks"),
    projectId: v.optional(v.id("projects")),
    archiveProject: v.boolean(),
    trelloCardId: v.optional(v.string()),
    archivedBy: v.string(),
  },
  handler: async (ctx, args) => {
    try {
      if (args.trelloCardId) {
        const card = await trelloProvider.archiveCard(args.trelloCardId);
        if (card.closed === false) {
          throw new Error("Trello no confirmó el archivado de la card.");
        }
      }

      const archived = await ctx.runMutation(
        internal.data.tasks.completeArchiveUnpublishedTask,
        {
          taskId: args.taskId,
          projectId: args.projectId,
          archiveProject: args.archiveProject,
          archivedBy: args.archivedBy,
        },
      );
      await notifyAnalytics(ctx, [args.taskId, archived.projectArchived ? args.projectId : undefined]);
      return archived;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await ctx.runMutation(
        internal.data.tasks.markArchiveUnpublishedTaskError,
        {
          taskId: args.taskId,
          error: message,
        },
      );
      return { success: false, error: message };
    }
  },
});

export const createCardForExternalTask: any = internalAction({
  args: {
    taskId: v.id("tasks"),
    requestType: v.optional(v.string()),
    deliverablesCount: v.number(),
    allowInternal: v.optional(v.boolean()),
    assignCreatedByMember: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    console.log(`[TrelloSync] Iniciando creación de card para task ${args.taskId}`);
    const data = await ctx.runQuery(internalTrello.getTaskProjectForTrello, {
      taskId: args.taskId,
      allowInternal: args.allowInternal,
    });

    if (!data.ok) {
      console.warn(`[TrelloSync] No se puede crear card para task ${args.taskId}: ${data.error}`);
      if (data.trelloDisabled) {
        return {
          success: true,
          skipped: true,
          trelloDisabled: true,
          reason: data.error,
        };
      }
      await ctx.runMutation(internalTrello.markTrelloCardError, {
        taskId: args.taskId,
        error: data.error,
      });
      return { success: false, error: data.error };
    }

    if (data.existingCard?.trelloCardId && data.existingCard.syncStatus === "synced") {
      console.log(
        `[TrelloSync] Task ${args.taskId} ya tiene card sincronizada: ${data.existingCard.trelloCardId}`
      );
      await ctx.runMutation(internalTrello.markTrelloCardSynced, {
        taskId: data.task._id,
        projectId: data.project._id,
        trelloListId: data.listId,
        trelloCardId: data.existingCard.trelloCardId,
        trelloCardUrl: data.existingCard.trelloCardUrl || "",
      });
      return {
        success: true,
        cardId: data.existingCard.trelloCardId,
        url: data.existingCard.trelloCardUrl,
      };
    }

    await ctx.runMutation(internalTrello.markTrelloCardSyncing, {
      taskId: data.task._id,
      projectId: data.project._id,
      clientBrandId: data.brand._id,
      trelloBoardId: data.boardId,
      trelloListId: data.listId,
    });

    try {
      console.log(
        `[TrelloSync] Creando card en board ${data.boardId}, list ${data.listId}, brand "${data.brand.name}"`
      );
      const idLabels: string[] = [];
      if (data.task.subBrandId) {
        const labelId = await ensureTrelloLabelForSubBrand(ctx, {
          subBrandId: data.task.subBrandId,
          clientBrandId: data.brand._id,
          boardId: data.boardId,
        });
        idLabels.push(labelId);
      }

      const description = await ctx.runAction(internal.integrations.trelloDescription.toMarkdown, {
        description: data.task.description,
      });
      const card = await trelloProvider.createCard({
        idList: data.listId,
        name: data.task.title,
        desc: description,
        due: formatDeadlineForTrelloDue(data.task.deadline),
        idLabels: idLabels.length > 0 ? idLabels : undefined,
      });

      const fieldsByKey = new Map(
        data.customFields.map((field: any) => [field.fieldKey, field]),
      );

      const customValues = [
        { key: "requestType", value: args.requestType ?? extractRequestTypeFromDescription(description) ?? "Sin especificar" },
        { key: "deliverablesCount", value: args.deliverablesCount },
      ];

      for (const customValue of customValues) {
        const field = fieldsByKey.get(customValue.key) as any;
        if (!field) continue;
        await trelloProvider.setCustomFieldValue({
          cardId: card.id,
          customFieldId: field.trelloCustomFieldId,
          type: field.type,
          value: customValue.value,
        });
      }

      await syncTaskAttachmentsToTrello(ctx, {
        taskId: data.task._id,
        cardId: card.id,
      });

      await ctx.runMutation(internalTrello.markTrelloCardSynced, {
        taskId: data.task._id,
        projectId: data.project._id,
        trelloListId: data.listId,
        trelloCardId: card.id,
        trelloCardUrl: card.url || card.shortUrl || "",
        createdWithBrand: { subBrandId: data.task.subBrandId },
      });

      if (args.assignCreatedByMember !== false && data.trelloMemberId) {
        try {
          await trelloProvider.addMemberToCard({
            cardId: card.id,
            memberId: data.trelloMemberId,
          });
        } catch (memberError) {
          const message =
            memberError instanceof Error ? memberError.message : String(memberError);
          console.error(
            `[TrelloSync] Error agregando miembro ${data.trelloMemberId} a card ${card.id}: ${message}`,
          );
          await ctx.runMutation(internalTrello.markTrelloCardError, {
            taskId: data.task._id,
            projectId: data.project._id,
            error: `Card creada, pero no se pudo agregar al usuario externo como miembro: ${message}`,
          });
        }
      }

      console.log(`[TrelloSync] Card creada para task ${args.taskId}: ${card.id}`);
      return { success: true, cardId: card.id, url: card.url || card.shortUrl };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`[TrelloSync] Error creando card para task ${args.taskId}: ${message}`);
      await ctx.runMutation(internalTrello.markTrelloCardError, {
        taskId: data.task._id,
        projectId: data.project._id,
        error: message,
      });
      return { success: false, error: message };
    }
  },
});

function isTrelloRateLimitError(message: string) {
  return (
    message.includes("429") ||
    message.includes("API_TOKEN_LIMIT_EXCEEDED") ||
    message.toLowerCase().includes("rate limit")
  );
}

function getTrelloOutboundRetryDelayMs(message: string, attempt: number) {
  const index = Math.min(attempt, TRELLO_OUTBOUND_RETRY_DELAYS_MS.length - 1);
  const delay = TRELLO_OUTBOUND_RETRY_DELAYS_MS[index];
  return isTrelloRateLimitError(message)
    ? Math.max(delay, 5 * 60_000)
    : delay;
}

const taskBrandArgs = {
  taskId: v.id("tasks"),
  previousSubBrandIds: v.array(v.id("subBrands")),
};

export const getTaskBrandForTrello = internalQuery({
  args: taskBrandArgs,
  handler: async (ctx, args) => {
    const task = await ctx.db.get(args.taskId);
    if (!task || task.convexStatus === "deleted" || !isTrelloEnabledForCorClientId(task.corClientId)) return null;
    const mapping = await ctx.db.query("trelloCards").withIndex("by_task", q => q.eq("taskId", args.taskId)).first();
    const cardId = mapping?.trelloCardId || task.trelloCardId;
    if (!cardId) return null;
    const desired = task.subBrandId ? await ctx.db.get(task.subBrandId) : null;
    if ((task.productId !== undefined || task.subBrandId) &&
        (!desired || desired.clientBrandId !== task.clientBrandId || desired.corClientId !== task.corClientId)) {
      throw new Error("La marca COR todavía no está vinculada al catálogo del cliente.");
    }
    const category = task.clientBrandId ? await ctx.db.get(task.clientBrandId) : null;
    const previous = await Promise.all(args.previousSubBrandIds.map(id => ctx.db.get(id)));
    return {
      cardId, desired, categoryBoardId: category?.trelloBoardId,
      previous: previous.filter(brand => brand !== null && brand.corClientId === task.corClientId)
        .map(brand => ({ labelId: brand!.trelloLabelId, name: brand!.trelloLabelName || brand!.name })),
    };
  },
});

export const syncTaskBrandToTrello = internalAction({
  args: taskBrandArgs,
  handler: async (ctx, args) => {
    const data = await ctx.runQuery(internal.data.trello.getTaskBrandForTrello, args);
    if (!data) return { skipped: true };
    const card = await trelloProvider.getCardLabels(data.cardId);
    let desiredLabelId: string | undefined;
    if (data.desired) {
      if (card.idBoard === data.categoryBoardId) {
        desiredLabelId = await ensureTrelloLabelForSubBrand(ctx, {
          subBrandId: data.desired._id, clientBrandId: data.desired.clientBrandId, boardId: card.idBoard,
        });
      } else {
        // Labels belong to a board. Keep a moved card on its actual board.
        const labels = await trelloProvider.getBoardLabels(card.idBoard);
        const name = normalizeTrelloLabelName(data.desired.name);
        const label = labels.find(label => normalizeTrelloLabelName(label.name) === name)
          ?? await trelloProvider.createBoardLabel({
            boardId: card.idBoard, name: data.desired.name, color: data.desired.trelloLabelColor || "green",
          });
        desiredLabelId = label.id;
      }
      if (desiredLabelId && !card.labels.some(label => label.id === desiredLabelId)) {
        await trelloProvider.addCardLabel(data.cardId, desiredLabelId);
      }
    }
    for (const prior of data.previous) {
      let old = card.labels.find(label => label.id === prior.labelId);
      if (!old && (!prior.labelId || card.idBoard !== data.categoryBoardId)) {
        const matches = card.labels.filter(label => normalizeTrelloLabelName(label.name) === normalizeTrelloLabelName(prior.name));
        if (matches.length === 1) old = matches[0];
      }
      if (old && old.id !== desiredLabelId) {
        await trelloProvider.removeCardLabel(data.cardId, old.id);
        card.labels = card.labels.filter(label => label.id !== old.id);
      }
    }
    return { success: true };
  },
});

export const enqueueTrelloOutboundSyncFromCOR = internalMutation({
  args: {
    taskId: v.id("tasks"),
    kind: v.union(v.literal("status"), v.literal("fields"), v.literal("brand")),
    previousSubBrandId: v.optional(v.id("subBrands")),
  },
  handler: async (ctx, args) => {
    const now = Date.now();
    const task = await ctx.db.get(args.taskId);
    if (!task || task.convexStatus === "deleted") {
      return {
        queued: false,
        skipped: true,
        reason: "Task no encontrada.",
      };
    }

    if (!isTrelloEnabledForCorClientId(task.corClientId)) {
      return {
        queued: false,
        skipped: true,
        trelloDisabled: true,
        reason: getTrelloDisabledReason(task.corClientId),
      };
    }

    const trelloCard = await ctx.db
      .query("trelloCards")
      .withIndex("by_task", (q) => q.eq("taskId", args.taskId))
      .first();
    const trelloCardId = trelloCard?.trelloCardId || task.trelloCardId;
    if (!trelloCardId) {
      return {
        queued: false,
        skipped: true,
        reason: "La task no tiene card Trello creada.",
      };
    }

    if (args.kind === "status" && !trelloCard?.trelloCardId) {
      return {
        queued: false,
        skipped: true,
        reason: "La task no tiene mapping Trello para mover status.",
      };
    }

    const existing = await ctx.db
      .query("trelloOutboundSyncQueue")
      .withIndex("by_task_kind", (q) =>
        q.eq("taskId", args.taskId).eq("kind", args.kind),
      )
      .first();

    const brandPatch = args.kind === "brand" ? {
      brandRevision: (existing?.brandRevision ?? 0) + 1,
      previousSubBrandIds: [...new Set([
        ...(existing?.previousSubBrandIds ?? []),
        ...(args.previousSubBrandId ? [args.previousSubBrandId] : []),
      ])],
    } : {};

    if (
      existing &&
      (existing.status === "pending" ||
        existing.status === "retrying" ||
        existing.status === "processing")
    ) {
      await ctx.db.patch(existing._id, {
        ...brandPatch,
        updatedAt: now,
        lastError: undefined,
      });
      return {
        queued: true,
        deduped: true,
        queueId: existing._id,
        nextRunAt: existing.nextRunAt,
      };
    }

    const queuePatch = {
      ...brandPatch,
      status: "pending",
      nextRunAt: now,
      processingUntil: undefined,
      attempt: 0,
      lastError: undefined,
      updatedAt: now,
    };

    const queueId = existing
      ? existing._id
      : await ctx.db.insert("trelloOutboundSyncQueue", {
          taskId: args.taskId,
          kind: args.kind,
          createdAt: now,
          ...queuePatch,
        });

    if (existing) {
      await ctx.db.patch(existing._id, queuePatch);
    }

    await ctx.scheduler.runAfter(
      0,
      internalTrello.processTrelloOutboundSyncQueue,
      {},
    );

    return { queued: true, deduped: false, queueId, nextRunAt: now };
  },
});

export const claimNextTrelloOutboundSync = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    const state = await ctx.db
      .query("trelloOutboundSyncState")
      .withIndex("by_key", (q) => q.eq("key", TRELLO_OUTBOUND_QUEUE_STATE_KEY))
      .unique();

    if (state?.processorLeaseUntil && state.processorLeaseUntil > now) {
      return {
        claimed: false as const,
        waitMs: null,
      };
    }

    if (state?.nextRunAt && state.nextRunAt > now) {
      return {
        claimed: false as const,
        waitMs: state.nextRunAt - now,
      };
    }

    let item = await ctx.db
      .query("trelloOutboundSyncQueue")
      .withIndex("by_status_nextRunAt", (q) =>
        q.eq("status", "pending").lte("nextRunAt", now),
      )
      .order("asc")
      .first();

    if (!item) {
      item = await ctx.db
        .query("trelloOutboundSyncQueue")
        .withIndex("by_status_nextRunAt", (q) =>
          q.eq("status", "retrying").lte("nextRunAt", now),
        )
        .order("asc")
        .first();
    }

    if (!item) {
      item = await ctx.db
        .query("trelloOutboundSyncQueue")
        .withIndex("by_status_processingUntil", (q) =>
          q.eq("status", "processing").lte("processingUntil", now),
        )
        .order("asc")
        .first();
    }

    if (!item) {
      const nextPending = await ctx.db
        .query("trelloOutboundSyncQueue")
        .withIndex("by_status_nextRunAt", (q) => q.eq("status", "pending"))
        .order("asc")
        .first();
      const nextRetrying = await ctx.db
        .query("trelloOutboundSyncQueue")
        .withIndex("by_status_nextRunAt", (q) => q.eq("status", "retrying"))
        .order("asc")
        .first();
      const nextRunAt = [nextPending?.nextRunAt, nextRetrying?.nextRunAt]
        .filter((value): value is number => typeof value === "number")
        .sort((a, b) => a - b)[0];

      return {
        claimed: false as const,
        waitMs:
          typeof nextRunAt === "number" ? Math.max(0, nextRunAt - now) : null,
      };
    }

    await ctx.db.patch(item._id, {
      status: "processing",
      processingUntil: now + TRELLO_OUTBOUND_PROCESSOR_LEASE_MS,
      updatedAt: now,
    });

    const statePatch = {
      nextRunAt: now + TRELLO_OUTBOUND_SPACING_MS,
      processorLeaseUntil: now + TRELLO_OUTBOUND_PROCESSOR_LEASE_MS,
      updatedAt: now,
    };
    if (state) {
      await ctx.db.patch(state._id, statePatch);
    } else {
      await ctx.db.insert("trelloOutboundSyncState", {
        key: TRELLO_OUTBOUND_QUEUE_STATE_KEY,
        ...statePatch,
      });
    }

    await ctx.scheduler.runAfter(
      TRELLO_OUTBOUND_PROCESSOR_LEASE_MS + 1000,
      internalTrello.processTrelloOutboundSyncQueue,
      {},
    );

    return {
      claimed: true as const,
      queueId: item._id,
      taskId: item.taskId,
      kind: item.kind,
      brandRevision: item.brandRevision,
      previousSubBrandIds: item.previousSubBrandIds,
      attempt: item.attempt,
    };
  },
});

export const markTrelloOutboundSyncSuccess = internalMutation({
  args: {
    queueId: v.id("trelloOutboundSyncQueue"),
    brandRevision: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const now = Date.now();
    const item = await ctx.db.get(args.queueId);
    if (!item) return;
    const changedDuringSync = item.kind === "brand" && item.brandRevision !== args.brandRevision;
    await ctx.db.patch(args.queueId, {
      status: changedDuringSync ? "pending" : "synced",
      previousSubBrandIds: changedDuringSync ? item.previousSubBrandIds : undefined,
      nextRunAt: changedDuringSync ? now : item.nextRunAt,
      processingUntil: undefined,
      lastError: undefined,
      updatedAt: now,
    });

    const state = await ctx.db
      .query("trelloOutboundSyncState")
      .withIndex("by_key", (q) => q.eq("key", TRELLO_OUTBOUND_QUEUE_STATE_KEY))
      .unique();
    if (state) {
      await ctx.db.patch(state._id, {
        processorLeaseUntil: undefined,
        updatedAt: now,
      });
    }
  },
});

export const markTrelloOutboundSyncFailure = internalMutation({
  args: {
    queueId: v.id("trelloOutboundSyncQueue"),
    error: v.string(),
  },
  handler: async (ctx, args) => {
    const item = await ctx.db.get(args.queueId);
    if (!item) return;

    const now = Date.now();
    const attempt = item.attempt + 1;
    const shouldRetry = attempt < 8;
    const nextRunAt = shouldRetry
      ? now + getTrelloOutboundRetryDelayMs(args.error, item.attempt)
      : item.nextRunAt;

    await ctx.db.patch(args.queueId, {
      status: shouldRetry ? "retrying" : "error",
      nextRunAt,
      processingUntil: undefined,
      attempt,
      lastError: args.error,
      updatedAt: now,
    });

    const state = await ctx.db
      .query("trelloOutboundSyncState")
      .withIndex("by_key", (q) => q.eq("key", TRELLO_OUTBOUND_QUEUE_STATE_KEY))
      .unique();
    if (state) {
      await ctx.db.patch(state._id, {
        processorLeaseUntil: undefined,
        updatedAt: now,
      });
    }

    if (shouldRetry) {
      await ctx.scheduler.runAfter(
        Math.max(0, nextRunAt - now),
        internalTrello.processTrelloOutboundSyncQueue,
        {},
      );
    }
  },
});

export const scheduleNextTrelloOutboundSyncProcessor = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    const state = await ctx.db
      .query("trelloOutboundSyncState")
      .withIndex("by_key", (q) => q.eq("key", TRELLO_OUTBOUND_QUEUE_STATE_KEY))
      .unique();
    if (state?.processorLeaseUntil && state.processorLeaseUntil > now) return;

    const nextPending = await ctx.db
      .query("trelloOutboundSyncQueue")
      .withIndex("by_status_nextRunAt", (q) => q.eq("status", "pending"))
      .order("asc")
      .first();
    const nextRetrying = await ctx.db
      .query("trelloOutboundSyncQueue")
      .withIndex("by_status_nextRunAt", (q) => q.eq("status", "retrying"))
      .order("asc")
      .first();
    const nextRunAt = [nextPending?.nextRunAt, nextRetrying?.nextRunAt]
      .filter((value): value is number => typeof value === "number")
      .sort((a, b) => a - b)[0];

    if (typeof nextRunAt !== "number") return;

    await ctx.scheduler.runAfter(
      Math.max(0, nextRunAt - now),
      internalTrello.processTrelloOutboundSyncQueue,
      {},
    );
  },
});

export const processTrelloOutboundSyncQueue: any = internalAction({
  args: {},
  handler: async (ctx) => {
    const claim = await ctx.runMutation(
      internalTrello.claimNextTrelloOutboundSync,
      {},
    );

    if (!claim.claimed) {
      if (typeof claim.waitMs === "number") {
        await ctx.scheduler.runAfter(
          Math.max(0, claim.waitMs),
          internalTrello.processTrelloOutboundSyncQueue,
          {},
        );
      }
      return { success: true, claimed: false };
    }

    let result: any;
    try {
      if (claim.kind === "brand") {
        result = await ctx.runAction(internalTrello.syncTaskBrandToTrello, {
          taskId: claim.taskId, previousSubBrandIds: claim.previousSubBrandIds ?? [],
        });
      } else {
        const action = claim.kind === "status"
          ? internalTrello.syncTaskStatusFromCORToTrello
          : internalTrello.syncTaskFieldsFromCORToTrello;
        result = await ctx.runAction(action, { taskId: claim.taskId });
      }

      if (result?.success || result?.skipped) {
        await ctx.runMutation(internalTrello.markTrelloOutboundSyncSuccess, {
          queueId: claim.queueId, brandRevision: claim.brandRevision,
        });
      } else {
        await ctx.runMutation(internalTrello.markTrelloOutboundSyncFailure, {
          queueId: claim.queueId,
          error: result?.error || "Sync Trello falló sin detalle.",
        });
      }
    } catch (error) {
      await ctx.runMutation(internalTrello.markTrelloOutboundSyncFailure, {
        queueId: claim.queueId,
        error: error instanceof Error ? error.message : String(error),
      });
    }

    await ctx.runMutation(
      internalTrello.scheduleNextTrelloOutboundSyncProcessor,
      {},
    );

    return { success: true, claimed: true, kind: claim.kind };
  },
});

export const syncTaskStatusFromCORToTrello: any = internalAction({
  args: {
    taskId: v.id("tasks"),
  },
  handler: async (ctx, args) => {
    const context = await ctx.runQuery(
      internalTrello.getTaskStatusFromCORTrelloContext,
      { taskId: args.taskId },
    );

    if (!context.ok) {
      console.log(
        `[TrelloSync][COR] No se mueve card para task ${args.taskId}: ${context.error}`,
      );
      if (!context.skip && context.taskId) {
        await ctx.runMutation(internalTrello.markTrelloCardError, {
          taskId: context.taskId,
          projectId: context.projectId,
          error: context.error,
        });
      }
      return { success: false, skipped: context.skip, error: context.error };
    }

    if (context.currentTrelloListId === context.targetTrelloListId) {
      return {
        success: true,
        skipped: true,
        reason: "La card Trello ya está en la lista correcta.",
      };
    }

    try {
      console.log(
        `[TrelloSync][COR] Moviendo card ${context.trelloCardId} a lista ${context.targetTrelloListId} por status COR "${context.status}"`,
      );
      await trelloProvider.updateCardList({
        cardId: context.trelloCardId,
        idList: context.targetTrelloListId,
      });

      await ctx.runMutation(internalTrello.markTrelloCardListSyncedFromCOR, {
        taskId: context.taskId,
        projectId: context.projectId,
        trelloListId: context.targetTrelloListId,
      });

      return { success: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(
        `[TrelloSync][COR] Error moviendo card Trello para task ${args.taskId}: ${message}`,
      );
      await ctx.runMutation(internalTrello.markTrelloCardError, {
        taskId: context.taskId,
        projectId: context.projectId,
        error: message,
      });
      return { success: false, error: message };
    }
  },
});

export const syncTaskFieldsFromCORToTrello: any = internalAction({
  args: {
    taskId: v.id("tasks"),
  },
  handler: async (ctx, args) => {
    const context = await ctx.runQuery(
      internalTrello.getTaskFieldsFromCORTrelloContext,
      { taskId: args.taskId },
    );

    if (!context.ok) {
      console.log(
        `[TrelloSync][COR] No se actualizan campos de card para task ${args.taskId}: ${context.error}`,
      );
      if (!context.skip && context.taskId) {
        await ctx.runMutation(internalTrello.markTrelloCardError, {
          taskId: context.taskId,
          projectId: context.projectId,
          error: context.error,
        });
      }
      return { success: false, skipped: context.skip, error: context.error };
    }

    try {
      console.log(
        `[TrelloSync][COR] Actualizando campos de card ${context.trelloCardId} desde COR para task ${args.taskId}`,
      );
      const description = await ctx.runAction(internal.integrations.trelloDescription.toMarkdown, {
        description: context.description,
      });
      await trelloProvider.updateCardFields({
        cardId: context.trelloCardId,
        name: context.title,
        desc: description,
        due: formatDeadlineForTrelloDue(context.deadline),
      });

      await ctx.runMutation(internalTrello.markTrelloCardFieldsSyncedFromCOR, {
        taskId: context.taskId,
        projectId: context.projectId,
      });

      return { success: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(
        `[TrelloSync][COR] Error actualizando campos Trello para task ${args.taskId}: ${message}`,
      );
      await ctx.runMutation(internalTrello.markTrelloCardError, {
        taskId: context.taskId,
        projectId: context.projectId,
        error: message,
      });
      return { success: false, error: message };
    }
  },
});

export const processWebhookEvent: any = internalAction({
  args: {
    eventId: v.id("trelloWebhookEvents"),
  },
  handler: async (ctx, args) => {
    const event = await ctx.runQuery(internalTrello.getWebhookEventById, {
      eventId: args.eventId,
    });
    if (!event) return { success: false, error: "Evento no encontrado." };

    if (event.status !== "received") {
      return { success: true, ignored: true, reason: "Evento ya procesado." };
    }

    let payload: any;
    try {
      payload = JSON.parse(event.payloadJson);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await ctx.runMutation(internalTrello.markWebhookEventStatus, {
        eventId: args.eventId,
        status: "failed",
        error: `Payload inválido: ${message}`,
      });
      return { success: false, error: message };
    }

    if (event.sourceIdentifier === CONVEX_TRELLO_CLIENT_IDENTIFIER) {
      await ctx.runMutation(internalTrello.markWebhookEventStatus, {
        eventId: args.eventId,
        status: "ignored",
        reason: "Evento originado por Convex.",
      });
      return { success: true, ignored: true };
    }

    const cardId =
      event.trelloCardId ||
      payload?.action?.data?.card?.id ||
      payload?.action?.data?.card?.idShort;
    if (!cardId) {
      if (event.actionType === "commentCard") {
        console.log("[TrelloWebhook][commentCard] ignored_missing_card", {
          eventId: args.eventId,
          trelloActionId: event.trelloActionId,
        });
      }
      await ctx.runMutation(internalTrello.markWebhookEventStatus, {
        eventId: args.eventId,
        status: "ignored",
        reason: "Evento sin card asociada.",
      });
      return { success: true, ignored: true };
    }

    const context = await ctx.runQuery(internalTrello.getTrelloCardContextByCardId, {
      trelloCardId: cardId,
    });
    const contextCorTaskId = context?.task?.corTaskId
      ? Number(context.task.corTaskId)
      : undefined;
    const isPublishedTaskComment =
      event.actionType === "commentCard" &&
      typeof contextCorTaskId === "number" &&
      Number.isFinite(contextCorTaskId);

    if (!context?.task || (!context.project && !isPublishedTaskComment)) {
      if (event.actionType === "commentCard") {
        console.log("[TrelloWebhook][commentCard] ignored_missing_mapping", {
          eventId: args.eventId,
          trelloActionId: event.trelloActionId,
          trelloCardId: cardId,
          hasTask: Boolean(context?.task),
          hasProject: Boolean(context?.project),
          hasCorTaskId: Boolean(context?.task?.corTaskId),
        });
      }
      await ctx.runMutation(internalTrello.markWebhookEventStatus, {
        eventId: args.eventId,
        status: "ignored",
        reason: "Card Trello sin mapping local.",
      });
      return { success: true, ignored: true };
    }

    const action = payload.action;
    const data = action?.data ?? {};
    const oldValues = data.old ?? {};
    const card = data.card ?? {};
    const safeUpdates: {
      title?: string;
      description?: string;
      deadline?: string;
      status?: string;
      trelloListId?: string;
    } = {};
    let appliedCount = 0;
    let reviewCount = 0;

    try {
      if (event.actionType === "updateCard") {
        if (Object.prototype.hasOwnProperty.call(oldValues, "idList")) {
          await ctx.runMutation(internalTrello.recordInboundChange, {
            eventId: args.eventId,
            taskId: context.task._id,
            projectId: context.project._id,
            trelloCardId: cardId,
            actionType: event.actionType,
            field: "status",
            oldValueJson: jsonValue(oldValues.idList),
            newValueJson: jsonValue(card.idList),
            applied: false,
            requiresReview: false,
            note: "Cambio de lista recibido desde Trello. No se actualizó el status en Convex.",
          });
        }

        if (Object.prototype.hasOwnProperty.call(oldValues, "closed")) {
          const isExpectedLocalArchive =
            card.closed === true &&
            (context.task.archiveSyncStatus === "syncing" ||
              context.task.convexStatus === "archived");
          await ctx.runMutation(internalTrello.recordInboundChange, {
            eventId: args.eventId,
            taskId: context.task._id,
            projectId: context.project._id,
            trelloCardId: cardId,
            actionType: event.actionType,
            field: "closed",
            oldValueJson: jsonValue(oldValues.closed),
            newValueJson: jsonValue(card.closed),
            applied: false,
            requiresReview: !isExpectedLocalArchive,
            reviewStatus: isExpectedLocalArchive ? undefined : "pending",
            note: isExpectedLocalArchive
              ? "Archivado en Trello originado por el archivado local de la tarea."
              : "Archivado/cierre en Trello requiere revisión.",
          });
          if (!isExpectedLocalArchive) reviewCount += 1;
        }

        if (Object.keys(safeUpdates).length > 0) {
          await ctx.runMutation(internalTrello.applySafeInboundCardUpdate, {
            taskId: context.task._id,
            projectId: context.project._id,
            updates: safeUpdates,
          });
          await notifyAnalytics(ctx, [context.task._id]);
        }
      } else if (event.actionType === "commentCard") {
        const trelloCommentId = action?.id;
        const commentText = typeof data.text === "string" ? data.text.trim() : "";
        const author = action?.memberCreator;
        const trelloMemberId = [author?.id, action?.idMemberCreator]
          .find(value => typeof value === "string" && value.trim())?.trim();
        const trelloAuthorName = [author?.fullName, author?.username]
          .find(value => typeof value === "string" && value.trim())?.trim();

        if (!trelloCommentId) {
          console.log("[TrelloWebhook][commentCard] failed_missing_comment_id", {
            eventId: args.eventId,
            trelloActionId: event.trelloActionId,
            trelloCardId: cardId,
            taskId: context.task._id,
          });
          throw new Error("Evento commentCard sin action.id.");
        }

        if (!commentText) {
          await ctx.runMutation(internalTrello.markWebhookEventStatus, {
            eventId: args.eventId,
            status: "ignored",
            taskId: context.task._id,
            reason: "Comentario de Trello vacío.",
          });
          return { success: true, ignored: true };
        }

        const existingMessage = await ctx.runQuery(
          (internal as any).data.tasks.getTaskMessageByTrelloCommentId,
          { trelloCommentId },
        );

        if (existingMessage) {
          await ctx.runMutation(internalTrello.markWebhookEventStatus, {
            eventId: args.eventId,
            status: "processed",
            taskId: context.task._id,
            reason: "Comentario de Trello ya importado.",
          });
          return { success: true, duplicate: true };
        }

        const corTaskId = context.task.corTaskId
          ? Number(context.task.corTaskId)
          : undefined;
        const shouldSyncToCOR =
          typeof corTaskId === "number" && Number.isFinite(corTaskId);

        let userId;
        if (trelloMemberId) {
          try {
            userId = await ctx.runQuery(internal.data.tasks.resolveTrelloCommentUserId, { trelloMemberId }) ?? undefined;
          } catch (error) {
            console.warn("[TrelloWebhook] No se pudo vincular el autor; se guardará el comentario igualmente.", {
              trelloCommentId,
              error: error instanceof Error ? error.message : String(error),
            });
          }
        }

        const taskMessageId = await ctx.runMutation(
          (internal as any).data.tasks.createTaskMessageInternal,
          {
            taskId: context.task._id,
            userId,
            source: "trello",
            message: commentText,
            trelloCardId: cardId,
            trelloCommentId,
            trelloMemberId,
            trelloAuthorName,
            trelloSyncStatus: "synced",
            corTaskId: shouldSyncToCOR ? corTaskId : undefined,
            corMessageSyncStatus: shouldSyncToCOR ? "pending" : "pending_cor_task",
          },
        );

        let corSyncStatus = shouldSyncToCOR ? "pending" : "pending_cor_task";
        let corSyncError: string | undefined;

        if (shouldSyncToCOR) {
          const provider = getProjectManagementProvider();
          const result = await provider.postTaskMessage({
            taskId: corTaskId!,
            message: formatTrelloCommentForCOR(commentText),
          });

          corSyncStatus = result.success ? "synced" : "error";
          corSyncError = result.success
            ? undefined
            : result.error || "No se pudo publicar el comentario en COR.";

          await ctx.runMutation(
            (internal as any).data.tasks.updateTaskMessageSyncStatusInternal,
            {
              taskMessageId,
              corMessageSyncStatus: corSyncStatus,
              corMessageSyncError: corSyncError,
            },
          );

          if (!result.success) {
            console.error("[TrelloWebhook][commentCard] cor_post_failed", {
              eventId: args.eventId,
              trelloCommentId,
              taskMessageId,
              corTaskId,
              error: result.error,
            });
          }
        }

        await ctx.runMutation(internalTrello.recordInboundChange, {
          eventId: args.eventId,
          taskId: context.task._id,
          projectId: context.project?._id,
          trelloCardId: cardId,
          actionType: event.actionType,
          field: "comment_added",
          oldValueJson: undefined,
          newValueJson: jsonValue({
            trelloCommentId,
            taskMessageId,
            corTaskId: shouldSyncToCOR ? corTaskId : undefined,
            corSyncStatus,
            corSyncError,
          }),
          applied: true,
          requiresReview: false,
          note:
            corSyncStatus === "synced"
              ? "Comentario importado desde Trello y publicado en COR."
              : shouldSyncToCOR
                ? "Comentario importado desde Trello; falló la publicación en COR."
                : "Comentario importado desde Trello; la task aún no está publicada en COR.",
        });
        appliedCount += 1;
      } else if (event.actionType === "deleteAttachmentFromCard") {
        const fieldMap: Record<string, string> = {
          deleteAttachmentFromCard: "attachment_removed",
        };
        await ctx.runMutation(internalTrello.recordInboundChange, {
          eventId: args.eventId,
          taskId: context.task._id,
          projectId: context.project._id,
          trelloCardId: cardId,
          actionType: event.actionType,
          field: fieldMap[event.actionType] ?? event.actionType,
          oldValueJson: undefined,
          newValueJson: jsonValue(data),
          applied: false,
          requiresReview: true,
          reviewStatus: "pending",
          note: "Cambio recibido desde Trello; requiere revisión antes de modificar datos locales sensibles.",
        });
        reviewCount += 1;
      } else {
        await ctx.runMutation(internalTrello.markWebhookEventStatus, {
          eventId: args.eventId,
          status: "ignored",
          taskId: context.task._id,
          reason: `Tipo de evento no manejado: ${event.actionType}`,
        });
        return { success: true, ignored: true };
      }

      if (reviewCount > 0) {
        await ctx.runMutation(internalTrello.markTaskInboundReviewNeeded, {
          taskId: context.task._id,
          error: `${reviewCount} cambio(s) de Trello requieren revisión interna.`,
        });
      }

      await ctx.runMutation(internalTrello.markWebhookEventStatus, {
        eventId: args.eventId,
        status: reviewCount > 0 ? "needs_review" : "processed",
        taskId: context.task._id,
        reason: `${appliedCount} cambio(s) aplicado(s), ${reviewCount} pendiente(s) de revisión.`,
      });

      return { success: true, appliedCount, reviewCount };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await ctx.runMutation(internalTrello.markWebhookEventStatus, {
        eventId: args.eventId,
        status: "failed",
        taskId: context.task._id,
        error: message,
      });
      if (event.actionType === "addAttachmentToCard") {
        await ctx.runMutation(internalTrello.markTaskInboundSyncError, {
          taskId: context.task._id,
          error: message,
        });
      } else {
        await ctx.runMutation(internalTrello.markTaskInboundReviewNeeded, {
          taskId: context.task._id,
          error: message,
        });
      }
      return { success: false, error: message };
    }
  },
});

export const syncTrelloWebhookForBrand: any = action({
  args: {
    clientBrandId: v.id("clientBrands"),
  },
  handler: async (ctx, args) => {
    const callbackURL = process.env.TRELLO_WEBHOOK_CALLBACK_URL;
    if (!callbackURL) {
      throw new Error(
        "Falta TRELLO_WEBHOOK_CALLBACK_URL en Convex. Debe ser la URL pública exacta del endpoint /trello/webhook.",
      );
    }

    const brand = await ctx.runQuery(internal.data.clientBrands.getById, {
      clientBrandId: args.clientBrandId,
    });
    if (!brand) throw new Error("Categoría no encontrada.");
    if (!isTrelloEnabledForCorClientId(brand.corClientId)) {
      throw new Error(getTrelloDisabledReason(brand.corClientId));
    }
    if (!brand.trelloBoardId) {
      throw new Error(`La categoría "${brand.name}" no tiene trelloBoardId configurado.`);
    }

    try {
      const webhook = await trelloProvider.createWebhook({
        callbackURL,
        idModel: brand.trelloBoardId,
        description: `Agent Core inbound sync - ${brand.name}`,
      });

      await ctx.runMutation(internalTrello.upsertWebhookMapping, {
        clientBrandId: brand._id,
        trelloBoardId: brand.trelloBoardId,
        trelloWebhookId: webhook.id,
        callbackURL,
        active: webhook.active,
      });

      return {
        success: true,
        clientBrandId: brand._id,
        brand: brand.name,
        trelloBoardId: brand.trelloBoardId,
        trelloWebhookId: webhook.id,
        callbackURL,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await ctx.runMutation(internalTrello.markWebhookError, {
        clientBrandId: brand._id,
        trelloBoardId: brand.trelloBoardId,
        error: message,
      });
      throw error;
    }
  },
});

export const syncTrelloBoardConfigForBrand: any = action({
  args: {
    clientBrandId: v.id("clientBrands"),
  },
  handler: async (ctx, args) => {
    const brand = await ctx.runQuery(internal.data.clientBrands.getById, {
      clientBrandId: args.clientBrandId,
    });

    if (!brand) {
      throw new Error("Marca no encontrada.");
    }

    if (!isTrelloEnabledForCorClientId(brand.corClientId)) {
      throw new Error(getTrelloDisabledReason(brand.corClientId));
    }

    if (!brand.trelloBoardId) {
      throw new Error(`La marca "${brand.name}" no tiene trelloBoardId configurado.`);
    }

    const lists = await trelloProvider.getBoardLists(brand.trelloBoardId);
    const listsByName = new Map(lists.map((list) => [list.name.trim(), list]));
    const syncedLists = [];

    for (const status of TASK_STATUS_OPTIONS) {
      let list = listsByName.get(status.name);
      if (!list) {
        list = await trelloProvider.createList(brand.trelloBoardId, status.name);
      }

      await ctx.runMutation(internalTrello.upsertBoardListMapping, {
        clientBrandId: brand._id,
        trelloBoardId: brand.trelloBoardId,
        status: status.value,
        name: status.name,
        trelloListId: list.id,
      });

      syncedLists.push({ status: status.value, name: status.name, trelloListId: list.id });
    }

    const remoteFields = await trelloProvider.getBoardCustomFields(brand.trelloBoardId);
    const fieldsByName = new Map(
      remoteFields.map((field) => [(field.display?.name || field.name || "").trim(), field]),
    );
    const syncedFields = [];

    for (const fieldConfig of CUSTOM_FIELDS) {
      let field = fieldsByName.get(fieldConfig.name);
      if (!field) {
        field = await trelloProvider.createCustomField({
          boardId: brand.trelloBoardId,
          name: fieldConfig.name,
          type: fieldConfig.type,
        });
      }

      await ctx.runMutation(internalTrello.upsertCustomFieldMapping, {
        clientBrandId: brand._id,
        trelloBoardId: brand.trelloBoardId,
        fieldKey: fieldConfig.key,
        name: fieldConfig.name,
        type: fieldConfig.type,
        trelloCustomFieldId: field.id,
      });

      syncedFields.push({
        fieldKey: fieldConfig.key,
        name: fieldConfig.name,
        trelloCustomFieldId: field.id,
      });
    }

    return {
      success: true,
      brand: brand.name,
      trelloBoardId: brand.trelloBoardId,
      lists: syncedLists,
      customFields: syncedFields,
    };
  },
});
