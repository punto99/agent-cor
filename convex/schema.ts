// convex/schema.ts
import { authTables } from "@convex-dev/auth/server";
import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import { analyticsTables } from "./analytics/tables";
import { llmUsageTables } from "./llmUsage/tables";

import { qaVisualTables } from "./qaVisual/tables";

export default defineSchema({
  ...qaVisualTables,
  ...authTables,
  ...analyticsTables,
  ...llmUsageTables,

  // Niveles de administración. No conceden acceso a clientes, categorías o tareas.
  // Solo se guardan perfiles internos; los externos nunca tienen platformRole.
  // `delivery` es un rol restringido: solo QA Visual, sobre las campañas de sus clientes
  // asignados, sin chat de briefs, tareas ni panel de control (convex/lib/workspaceAccess.ts).
  userAccessProfiles: defineTable({
    userId: v.id("users"),
    platformRole: v.union(v.literal("user"), v.literal("admin"), v.literal("super_admin"), v.literal("delivery")),
    workRole: v.optional(v.string()),
    updatedAt: v.number(),
    updatedBy: v.id("users"),
  }).index("by_user", ["userId"])
    .index("by_platform_role", ["platformRole"]),

  userRoleAuditLog: defineTable({
    actorId: v.id("users"),
    targetUserId: v.optional(v.id("users")),
    approvedExternalUserId: v.optional(v.id("approvedExternalUsers")),
    before: v.string(),
    after: v.string(),
    createdAt: v.number(),
  }).index("by_target_user", ["targetUserId"])
    .index("by_external_user", ["approvedExternalUserId"]),

  commentNotifications: defineTable({
    userId: v.id("users"), taskId: v.id("tasks"), messageId: v.id("taskMessages"),
    read: v.boolean(), createdAt: v.number(),
    kind: v.optional(v.union(v.literal("mention"), v.literal("coordinator_comment"))),
    emailState: v.optional(v.union(v.literal("pending"), v.literal("sending"), v.literal("sent"), v.literal("failed"), v.literal("cancelled"))),
    attempts: v.optional(v.number()), nextAttemptAt: v.optional(v.number()), firstAttemptAt: v.optional(v.number()),
    emailPayload: v.optional(v.string()), emailError: v.optional(v.string()),
    resendId: v.optional(v.string()), emailSentAt: v.optional(v.number()),
  }).index("by_user_read", ["userId", "read"])
    .index("by_user_created", ["userId", "createdAt"])
    .index("by_user_task_read", ["userId", "taskId", "read"])
    .index("by_user_message", ["userId", "messageId"])
    .index("by_email_due", ["emailState", "nextAttemptAt"]),

  taskCreationNotifications: defineTable({
    userId: v.id("users"), taskId: v.id("tasks"), read: v.boolean(), createdAt: v.number(),
    emailState: v.union(v.literal("pending"), v.literal("sending"), v.literal("sent"), v.literal("failed"), v.literal("cancelled")),
    attempts: v.number(), nextAttemptAt: v.number(), firstAttemptAt: v.optional(v.number()),
    emailPayload: v.optional(v.string()), emailError: v.optional(v.string()),
    resendId: v.optional(v.string()), emailSentAt: v.optional(v.number()),
  }).index("by_user_read", ["userId", "read"])
    .index("by_user_created", ["userId", "createdAt"])
    .index("by_user_task", ["userId", "taskId"])
    .index("by_email_due", ["emailState", "nextAttemptAt"]),

  taskStatusNotifications: defineTable({
    userId: v.id("users"), taskId: v.id("tasks"),
    fromStatus: v.string(), toStatus: v.string(),
    source: v.union(v.literal("platform"), v.literal("cor"), v.literal("trello")),
    read: v.boolean(), createdAt: v.number(),
    emailState: v.union(v.literal("pending"), v.literal("sending"), v.literal("sent"), v.literal("failed"), v.literal("cancelled")),
    attempts: v.number(), nextAttemptAt: v.number(), firstAttemptAt: v.optional(v.number()),
    emailPayload: v.optional(v.string()), emailError: v.optional(v.string()),
    resendId: v.optional(v.string()), emailSentAt: v.optional(v.number()),
  }).index("by_user_read", ["userId", "read"])
    .index("by_user_created", ["userId", "createdAt"])
    .index("by_email_due", ["emailState", "nextAttemptAt"]),

  // Workspaces - uno por usuario
  workspaces: defineTable({
    ownerId: v.id("users"),
    createdAt: v.number(),
  }).index("by_owner", ["ownerId"]),

  // Preferencias de usuario (theme, etc.)
  preferences: defineTable({
    userId: v.id("users"),
    theme: v.optional(
      v.union(v.literal("light"), v.literal("dark"), v.literal("system")),
    ),
    controlPanelView: v.optional(
      v.union(v.literal("cards"), v.literal("board"), v.literal("list")),
    ),
    updatedAt: v.number(),
  }).index("by_user", ["userId"]),

  // Usuarios externos preaprobados para login por email + OTP.
  // Si el email existe en esta tabla, el usuario puede solicitar un código.
  approvedExternalUsers: defineTable({
    email: v.string(),
    // Solo cambia destinatarios de notificaciones, nunca permisos ni visibilidad.
    isCoordinator: v.optional(v.boolean()),
    workRole: v.optional(v.string()),
    name: v.optional(v.string()),
    userId: v.optional(v.id("users")),
    preapprovedClientAccess: v.optional(
      v.array(
        v.object({
          clientId: v.id("corClients"),
          // undefined = acceso completo al cliente. Array = categorías específicas.
          brandIds: v.optional(v.array(v.id("clientBrands"))),
        }),
      ),
    ),
    trelloMemberId: v.optional(v.string()),
    trelloUsername: v.optional(v.string()),
    trelloMemberEmail: v.optional(v.string()),
    trelloMemberFullName: v.optional(v.string()),
    trelloMemberSyncStatus: v.optional(v.string()),
    trelloMemberSyncError: v.optional(v.string()),
    trelloMemberVerifiedAt: v.optional(v.number()),
    trelloManualReviewNotificationSentAt: v.optional(v.number()),
    trelloManualReviewNotificationError: v.optional(v.string()),
    createdAt: v.number(),
    addedBy: v.optional(v.id("users")),
  })
    .index("by_email", ["email"])
    .index("by_user", ["userId"])
    .index("by_trello_member", ["trelloMemberId"]),

  externalOtpRequestLimits: defineTable({
    email: v.string(),
    requestTimestamps: v.array(v.number()),
    updatedAt: v.number(),
  }).index("by_email", ["email"]),

  // Registro de threads de chat del usuario (para diferenciar de threads de evaluación)
  // Esta tabla complementa la tabla threads del agent component para lógica de negocio
  chatThreads: defineTable({
    threadId: v.string(),
    userId: v.id("users"),
    workspaceId: v.id("workspaces"),
    title: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
    // Bounded UI acknowledgements; never part of the model or attachment content.
    clientMessageReceipts: v.optional(v.array(v.object({
      clientMessageId: v.string(),
      messageId: v.string(),
    }))),
  })
    .index("by_thread", ["threadId"])
    .index("by_user", ["userId"])
    .index("by_workspace", ["workspaceId"])
    .index("by_user_and_updated", ["userId", "updatedAt"]),

  // Borrador único del requerimiento asociado a una conversación.
  // La aplicación mantiene la regla "un thread = una task"; este registro
  // permite vincular archivos a la futura task sin depender del historial del chat.
  taskDrafts: defineTable({
    threadId: v.string(),
    userId: v.id("users"),
    status: v.union(v.literal("collecting"), v.literal("created")),
    taskId: v.optional(v.id("tasks")),
    createdAt: v.number(),
    updatedAt: v.number(),
    completedAt: v.optional(v.number()),
  })
    .index("by_thread", ["threadId"])
    .index("by_thread_and_status", ["threadId", "status"])
    .index("by_user_and_status", ["userId", "status"])
    .index("by_task", ["taskId"]),

  // Ledger durable de cada subida que el usuario realizó en el chat.
  // Un mismo blob/fileId puede ser deduplicado y reutilizado en varias subidas;
  // cada fila conserva la conversación, el mensaje y la task de una subida
  // concreta para impedir asociaciones cruzadas.
  threadUploadedFiles: defineTable({
    draftId: v.id("taskDrafts"),
    threadId: v.string(),
    userId: v.id("users"),
    messageId: v.optional(v.string()),
    fileId: v.string(),
    storageId: v.string(),
    filename: v.string(),
    mimeType: v.string(),
    size: v.optional(v.number()),
    status: v.union(v.literal("pending"), v.literal("attached")),
    taskId: v.optional(v.id("tasks")),
    uploadedAt: v.number(),
    attachedAt: v.optional(v.number()),
    commentOnly: v.optional(v.boolean()),
    commentMessageId: v.optional(v.id("taskMessages")),
  })
    .index("by_file", ["fileId"])
    .index("by_thread_and_file", ["threadId", "fileId"])
    .index("by_thread_message_and_file", ["threadId", "messageId", "fileId"])
    .index("by_draft_and_status", ["draftId", "status"])
    .index("by_thread_and_status", ["threadId", "status"])
    .index("by_task", ["taskId"])
    .index("by_user_and_status", ["userId", "status"]),

  // === Tasks: Estructura idéntica a COR para sincronización 1:1 ===
  // Campos principales = mismos campos que una task de COR:
  //   title       → título de la task
  //   description → toda la info del brief (tipo, marca, objetivo, kpis, etc.)
  //   deadline    → fecha límite
  //   priority    → numérico: 0=Low, 1=Medium, 2=High, 3=Urgent
  //   status      → estado de la task
  tasks: defineTable({
    updatedAt: v.optional(v.number()),
    replacedProjectIds: v.optional(v.array(v.id("projects"))),
    // === Campos 1:1 con COR ===
    title: v.string(),
    description: v.optional(v.string()), // Contiene todos los datos del brief formateados
    deadline: v.optional(v.string()),
    deliverablesCount: v.optional(v.number()), // Entregables propios de la task (local; no existe en COR)
    projectDeliverableAllocation: v.optional(v.object({
      amount: v.number(),
      trackedOnProject: v.boolean(),
    })),
    priority: v.optional(v.number()), // 0=Low, 1=Medium, 2=High, 3=Urgent
    strategicPriority: v.optional(
      v.union(
        // Prioridad estratégica (label en COR)
        v.literal("I_U"),
        v.literal("I_NU"),
        v.literal("NI_U"),
        v.literal("NI_NU"),
      ),
    ),
    status: v.string(),
    convexStatus: v.optional(
      v.union(
        v.literal("active"),
        v.literal("archived"),
        v.literal("deleted"),
      ),
    ),
    // === Campos internos (no van a COR) ===
    threadId: v.string(),
    taskDraftId: v.optional(v.id("taskDrafts")),
    createdBy: v.optional(v.string()),
    projectId: v.optional(v.id("projects")), // Referencia al proyecto LOCAL en Convex
    source: v.optional(v.union(v.literal("internal"), v.literal("external"))),
    clientId: v.optional(v.id("corClients")), // Referencia al cliente LOCAL
    clientBrandId: v.optional(v.id("clientBrands")),
    brandId: v.optional(v.number()), // Marca en COR (brand_id)
    brandName: v.optional(v.string()),
    subBrandId: v.optional(v.id("subBrands")),
    productId: v.optional(v.number()), // Producto en COR (product_id)
    subBrandName: v.optional(v.string()),
    // === Campos de sincronización con herramienta externa (COR, Trello, etc.) ===
    corTaskId: v.optional(v.string()),
    corProjectId: v.optional(v.number()),
    corSyncStatus: v.optional(v.string()), // "pending" | "syncing" | "synced" | "retrying" | "error"
    corSyncError: v.optional(v.string()),
    corSyncedAt: v.optional(v.number()),
    corSyncAttempt: v.optional(v.number()), // Intento actual de sync (0-based)
    corTaskMissingInCOR: v.optional(v.boolean()),
    corProjectMissingInCOR: v.optional(v.boolean()),
    // === Campos para identificar el cliente en el sistema externo ===
    corClientId: v.optional(v.number()),
    corClientName: v.optional(v.string()),
    // === Campos para tracking de sincronización bidireccional ===
    corDescriptionHash: v.optional(v.string()),
    lastLocalEditAt: v.optional(v.number()),
    // Selección final de colaboradores COR propia de la task.
    // undefined = calcular internos autorizados por cliente/categoría antes de publicar.
    // [] = selección explícitamente vacía.
    corCollaboratorUserIds: v.optional(v.array(v.id("users"))),
    // Indica que una publicación con colaboradores debe poder reanudarse sin
    // duplicar proyecto o task. Se conserva el nombre por compatibilidad.
    corExternalCollaboratorsPending: v.optional(v.boolean()),
    // Estado independiente de la publicación principal en COR. Un error aquí
    // no implica que el proyecto o la task hayan fallado al publicarse.
    corCollaboratorSyncStatus: v.optional(
      v.union(
        v.literal("pending"),
        v.literal("syncing"),
        v.literal("synced"),
        v.literal("error"),
      ),
    ),
    corCollaboratorSyncError: v.optional(v.string()),
    // Resultado estructurado del último intento. El error técnico se conserva
    // por separado para logs; estos IDs permiten mostrar un resumen legible.
    corCollaboratorSyncedCorUserIds: v.optional(v.array(v.number())),
    corCollaboratorRejectedCorUserIds: v.optional(v.array(v.number())),
    // === Sincronización con Trello (solo Convex; no se expone como custom fields) ===
    trelloCardId: v.optional(v.string()),
    trelloCardUrl: v.optional(v.string()),
    trelloSyncStatus: v.optional(v.string()), // "pending" | "syncing" | "synced" | "error"
    trelloSyncError: v.optional(v.string()),
    trelloSyncedAt: v.optional(v.number()),
    trelloAttachmentSyncStatus: v.optional(v.string()), // "pending" | "synced" | "partial" | "error"
    trelloAttachmentSyncError: v.optional(v.string()),
    trelloAttachmentSyncedAt: v.optional(v.number()),
    trelloInboundSyncStatus: v.optional(v.string()), // "clean" | "pending_review" | "conflict" | "error"
    trelloInboundSyncError: v.optional(v.string()),
    trelloLastInboundAt: v.optional(v.number()),
    // === Archivado local ===
    archiveSyncStatus: v.optional(
      v.union(
        v.literal("syncing"),
        v.literal("synced"),
        v.literal("error"),
      ),
    ),
    archiveSyncError: v.optional(v.string()),
    archivedAt: v.optional(v.number()),
    archivedBy: v.optional(v.string()),
  })
    .index("by_updatedAt", ["updatedAt"])
    .index("by_thread", ["threadId"])
    .index("by_taskDraftId", ["taskDraftId"])
    .index("by_status", ["status"])
    .index("by_createdBy", ["createdBy"])
    .index("by_projectId", ["projectId"])
    .index("by_projectId_convexStatus", ["projectId", "convexStatus"])
    .index("by_source", ["source"])
    .index("by_clientId", ["clientId"])
    .index("by_clientId_source_status", ["clientId", "source", "status"])
    .index("by_clientId_source_convexStatus_status", [
      "clientId",
      "source",
      "convexStatus",
      "status",
    ])
    .index("by_createdBy_clientId_status", ["createdBy", "clientId", "status"])
    .index("by_createdBy_clientId_convexStatus_status", [
      "createdBy",
      "clientId",
      "convexStatus",
      "status",
    ])
    .index("by_strategicPriority", ["strategicPriority"])
    .index("by_clientBrandId", ["clientBrandId"])
    .index("by_subBrandId", ["subBrandId"])
    .index("by_createdBy_clientBrandId_status", [
      "createdBy",
      "clientBrandId",
      "status",
    ])
    .index("by_createdBy_clientBrandId_convexStatus_status", [
      "createdBy",
      "clientBrandId",
      "convexStatus",
      "status",
    ])
    .index("by_clientBrandId_source_status", [
      "clientBrandId",
      "source",
      "status",
    ])
    .index("by_clientBrandId_source_convexStatus_status", [
      "clientBrandId",
      "source",
      "convexStatus",
      "status",
    ])
    .index("by_corClientId", ["corClientId"])
    .index("by_corTaskId", ["corTaskId"])
    .index("by_convexStatus_corTaskId", ["convexStatus", "corTaskId"])
    .index("by_convexStatus_deadline", ["convexStatus", "deadline"])
    .index("by_convexStatus_corTaskId_deadline", [
      "convexStatus",
      "corTaskId",
      "deadline",
    ])
    .index("by_convexStatus", ["convexStatus"])
    .index("by_corSyncStatus", ["corSyncStatus"])
    .index("by_trelloCardId", ["trelloCardId"])
    .index("by_trelloSyncStatus", ["trelloSyncStatus"])
    .index("by_trelloInboundSyncStatus", ["trelloInboundSyncStatus"]),

  // === Task Attachments: Archivos adjuntos de tasks ===
  // Estructura espejada con COR para sincronización directa.
  // Reemplaza el campo fileIds[] de tasks con una tabla dedicada.
  taskAttachments: defineTable({
    panelEntryId: v.optional(v.id("taskPanelEntries")),
    taskId: v.id("tasks"),
    taskDraftId: v.optional(v.id("taskDrafts")),
    threadUploadedFileId: v.optional(v.id("threadUploadedFiles")),
    // === Datos del archivo ===
    storageId: v.string(), // ID del blob en Convex storage (del agent component)
    fileId: v.string(), // ID del archivo en el agent component (para queries)
    filename: v.string(), // Nombre original del archivo
    mimeType: v.string(), // Tipo MIME (image/png, application/pdf, etc.)
    size: v.optional(v.number()), // Tamaño en bytes
    // === Sincronización con COR ===
    corAttachmentId: v.optional(v.number()), // ID del attachment en COR (null = no sincronizado)
    corUrl: v.optional(v.string()), // URL del archivo en COR
    // === Sincronización con Trello ===
    trelloAttachmentId: v.optional(v.string()),
    trelloAttachmentUrl: v.optional(v.string()),
    trelloSyncStatus: v.optional(v.string()), // "pending" | "syncing" | "synced" | "error"
    trelloSyncError: v.optional(v.string()),
    trelloSyncStartedAt: v.optional(v.number()),
    trelloSyncedAt: v.optional(v.number()),
    // === Metadata ===
    createdAt: v.number(),
  })
    .index("by_task", ["taskId"])
    .index("by_file", ["fileId"])
    .index("by_thread_uploaded_file", ["threadUploadedFileId"])
    .index("by_task_and_cor", ["taskId", "corAttachmentId"])
    .index("by_task_and_trello", ["taskId", "trelloAttachmentId"])
    .index("by_trelloSyncStatus", ["trelloSyncStatus"]),

  // Manual panel uploads are owned by an authenticated user and a specific task.
  taskPanelUploads: defineTable({
    userId: v.id("users"), taskId: v.id("tasks"), key: v.string(),
    filename: v.string(), mimeType: v.string(), size: v.number(),
    state: v.union(v.literal("pending"), v.literal("uploading"), v.literal("ready"), v.literal("failed")),
    fileId: v.optional(v.string()), storageId: v.optional(v.string()),
    entryId: v.optional(v.id("taskPanelEntries")), createdAt: v.number(),
  }).index("by_user_key", ["userId", "key"]),

  taskPanelEntries: defineTable({
    replyTo: v.optional(v.id("taskMessages")),
    userId: v.id("users"), taskId: v.id("tasks"), key: v.string(),
    text: v.string(), uploadIds: v.array(v.id("taskPanelUploads")),
    messageId: v.optional(v.id("taskMessages")), createdAt: v.number(),
    trelloState: v.string(), corState: v.string(),
    trelloError: v.optional(v.string()), corError: v.optional(v.string()),
    leaseUntil: v.optional(v.number()), nextCheckAt: v.number(),
    retryCount: v.optional(v.number()),
  }).index("by_user_key", ["userId", "key"])
    .index("by_task", ["taskId"]).index("by_next_check", ["nextCheckAt"]),

  taskMessages: defineTable({
    mentionedUserIds: v.optional(v.array(v.id("users"))),
    userQuote: v.optional(v.string()),
    replyTo: v.optional(v.id("taskMessages")),
    panelEntryId: v.optional(v.id("taskPanelEntries")),
    taskId: v.id("tasks"),
    userId: v.optional(v.id("users")),
    source: v.union(
      v.literal("external_agent"),
      v.literal("external_panel"),
      v.literal("internal_panel"),
      v.literal("trello"),
      v.literal("cor"),
      v.literal("internal"),
    ),
    message: v.string(),
    // Idempotency and file ownership for the external route without Trello.
    directExternalComment: v.optional(v.boolean()),
    directDeliveryAttempt: v.optional(v.number()),
    requestThreadId: v.optional(v.string()),
    requestMessageId: v.optional(v.string()),
    commentFileIds: v.optional(v.array(v.id("threadUploadedFiles"))),
    trelloCardId: v.optional(v.string()),
    trelloCommentId: v.optional(v.string()),
    // Keep the Trello author even when they have no account in the platform.
    trelloMemberId: v.optional(v.string()),
    trelloAuthorName: v.optional(v.string()),
    trelloSyncStatus: v.optional(v.string()),
    trelloSyncError: v.optional(v.string()),
    trelloSyncedAt: v.optional(v.number()),
    corTaskId: v.optional(v.number()),
    corMessageSyncStatus: v.optional(v.string()),
    corMessageSyncError: v.optional(v.string()),
    corSyncedAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_task", ["taskId"])
    .index("by_user", ["userId"])
    .index("by_trello_comment", ["trelloCommentId"])
    .index("by_request", ["requestThreadId", "requestMessageId"])
    .index("by_cor_status", ["corMessageSyncStatus"]),

  corInboundSyncState: defineTable({
    key: v.string(),
    taskStatusIndex: v.number(),
    taskCursor: v.optional(v.string()),
    taskBucketCursorsJson: v.optional(v.string()),
    projectStatusIndex: v.number(),
    projectCursor: v.optional(v.string()),
    projectBucketCursorsJson: v.optional(v.string()),
    leaseUntil: v.optional(v.number()),
    lastRunAt: v.optional(v.number()),
    lastCompletedAt: v.optional(v.number()),
    lastError: v.optional(v.string()),
    lastTaskCount: v.optional(v.number()),
    lastProjectCount: v.optional(v.number()),
    updatedAt: v.number(),
  }).index("by_key", ["key"]),

  evaluationThreads: defineTable({
    taskId: v.id("tasks"),
    originalThreadId: v.string(),
    evaluationThreadId: v.string(),
    status: v.string(), // "pending" | "in_progress" | "completed"
    createdAt: v.number(),
  })
    .index("by_task", ["taskId"])
    .index("by_evaluation_thread", ["evaluationThreadId"])
    .index("by_status", ["status"])
    .index("by_createdAt", ["createdAt"]),

  taskEvaluations: defineTable({
    taskId: v.id("tasks"),
    evaluationThreadId: v.string(),
    agentEvaluationThreadId: v.optional(v.string()),
    originalThreadId: v.string(),
    requestedBy: v.optional(v.id("users")),
    requestedBySource: v.optional(v.string()), // "auth" | "message" | "taskCreatedBy" | "unknown"
    requestedAt: v.number(),
    completedAt: v.optional(v.number()),
    status: v.union(
      v.literal("processing"),
      v.literal("completed"),
      v.literal("failed"),
    ),
    stage: v.optional(
      v.union(
        v.literal("queued"),
        v.literal("preparing_files"),
        v.literal("generating_gemini"),
        v.literal("generating_openai"),
        v.literal("saving_result"),
        v.literal("completed"),
        v.literal("failed"),
      ),
    ),
    attempt: v.optional(v.number()),
    retryOfEvaluationId: v.optional(v.id("taskEvaluations")),
    scheduledFunctionId: v.optional(v.string()),
    prompt: v.optional(v.string()),
    inputFileIds: v.array(v.string()),
    originalReferenceFileIds: v.optional(v.array(v.string())),
    userMessageId: v.optional(v.string()),
    agentUserMessageId: v.optional(v.string()),
    resultMessageId: v.optional(v.string()),
    agentResultMessageId: v.optional(v.string()),
    resultText: v.optional(v.string()),
    resultProvider: v.optional(v.string()),
    error: v.optional(v.string()),
    clientId: v.optional(v.id("corClients")),
    clientBrandId: v.optional(v.id("clientBrands")),
    taskSource: v.optional(v.union(v.literal("internal"), v.literal("external"))),
    backfilled: v.optional(v.boolean()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_task", ["taskId"])
    .index("by_thread", ["evaluationThreadId"])
    .index("by_agent_thread", ["agentEvaluationThreadId"])
    .index("by_requestedBy", ["requestedBy"])
    .index("by_status", ["status"])
    .index("by_createdAt", ["createdAt"])
    .index("by_updatedAt", ["updatedAt"])
    .index("by_task_and_createdAt", ["taskId", "createdAt"])
    .index("by_requestedBy_and_createdAt", ["requestedBy", "createdAt"])
    .index("by_clientId_and_createdAt", ["clientId", "createdAt"])
    .index("by_userMessageId", ["userMessageId"])
    .index("by_resultMessageId", ["resultMessageId"]),

  // Registro de errores de LLM para monitoreo y debugging
  llmErrors: defineTable({
    provider: v.string(), // "gemini" | "openai"
    model: v.string(), // "gemini-3.7-flash" | "gpt-6-luna"
    agentName: v.string(), // "briefAgent" | "reviewerAgent" | "evaluatorAgent"
    errorType: v.string(), // "rate_limit" | "high_demand" | "timeout" | "unknown"
    errorMessage: v.string(),
    threadId: v.optional(v.string()),
    timestamp: v.number(),
    resolved: v.boolean(), // Si se resolvió con fallback
    fallbackUsed: v.optional(v.string()), // El modelo fallback que se usó
  })
    .index("by_provider", ["provider"])
    .index("by_timestamp", ["timestamp"])
    .index("by_agent", ["agentName"]),

  // Configuración de LLM para testing de fallback
  // Permite desactivar proveedores manualmente para testing
  llmConfig: defineTable({
    provider: v.string(), // "gemini" | "openai"
    enabled: v.boolean(), // true = activo, false = simular caída
    updatedAt: v.number(),
    updatedBy: v.optional(v.string()),
  }).index("by_provider", ["provider"]),

  // Cache temporal de archivos subidos a Google Files API para Gemini.
  // Convex Storage sigue siendo la fuente de verdad; estos registros expiran.
  googleFileUploads: defineTable({
    fileId: v.string(), // ID del archivo en el agent component
    storageId: v.string(), // ID del blob en Convex storage
    source: v.literal("chat_user_upload"),
    filename: v.optional(v.string()),
    mimeType: v.string(),
    sizeBytes: v.optional(v.number()),
    googleFileName: v.string(), // ej: files/abc123
    googleFileUri: v.string(), // URL/URI que Gemini soporta nativamente
    state: v.string(), // "ACTIVE" | "PROCESSING" | "FAILED" | etc.
    uploadedAt: v.number(),
    expiresAt: v.number(),
    updatedAt: v.number(),
    lastError: v.optional(v.string()),
  })
    .index("by_file", ["fileId"])
    .index("by_expiration", ["expiresAt"]),

  // =====================================================
  // RAG - Tablas para búsqueda en documentos
  // =====================================================

  // RAG Documents - Revistas y documentos indexados
  ragDocuments: defineTable({
    filename: v.string(),
    pageCount: v.number(),
    processedAt: v.number(),
    status: v.union(
      v.literal("pending"),
      v.literal("processing"),
      v.literal("completed"),
      v.literal("error"),
    ),
    errorMessage: v.optional(v.string()),
  })
    .index("by_status", ["status"])
    .index("by_filename", ["filename"]),

  // RAG Pages - Páginas de documentos con embeddings
  ragPages: defineTable({
    documentId: v.id("ragDocuments"),
    pageNumber: v.number(),
    text: v.string(),
    imageStorageId: v.optional(v.id("_storage")),
    imageEmbedding: v.optional(v.array(v.float64())),
    ragEntryId: v.optional(v.string()), // Referencia al RAG component
  })
    .index("by_document", ["documentId"])
    .index("by_document_page", ["documentId", "pageNumber"])
    .index("by_rag_entry", ["ragEntryId"])
    .vectorIndex("by_image_embedding", {
      vectorField: "imageEmbedding",
      dimensions: 1536,
      filterFields: ["documentId"],
    }),

  // RAG Entity Images - Imágenes de entidades (productos, personas, etc.) extraídas
  // Para búsqueda visual multimodal con Cohere embed-v-4-0
  entityImages: defineTable({
    documentId: v.id("ragDocuments"),
    pageNumber: v.number(),
    imageStorageId: v.id("_storage"),
    imageEmbedding: v.optional(v.array(v.float64())),
    // Información de la entidad (extraída o manual)
    entityName: v.optional(v.string()),
    entityCode: v.optional(v.string()),
    description: v.optional(v.string()),
    price: v.optional(v.number()),
    // Metadatos
    createdAt: v.number(),
    ragEntryId: v.optional(v.string()),
  })
    .index("by_document", ["documentId"])
    .index("by_page", ["documentId", "pageNumber"])
    .index("by_entity_code", ["entityCode"])
    .vectorIndex("by_image_embedding", {
      vectorField: "imageEmbedding",
      dimensions: 1536,
      filterFields: ["documentId", "pageNumber"],
    }),

  // =====================================================
  // COR Users — Cache de usuarios resueltos en COR
  // =====================================================
  corUsers: defineTable({
    userId: v.id("users"), // Referencia al user de Convex (authTables)
    corUserId: v.number(), // ID del usuario en COR
    corFirstName: v.string(),
    corLastName: v.string(),
    corEmail: v.string(),
    corRoleId: v.optional(v.number()), // 1=C-Level, 2=Director, 3=PM, 4=Collaborator, 5=Freelancer, 6=Client
    corPositionName: v.optional(v.string()),
    // false revoca acceso interno sin borrar asignaciones ni historial.
    // undefined mantiene compatibilidad y se considera activo.
    isActive: v.optional(v.boolean()),
    resolvedAt: v.number(), // Timestamp de cuándo se resolvió por primera vez
    lastVerifiedAt: v.optional(v.number()),
  })
    .index("by_userId", ["userId"])
    .index("by_corUserId", ["corUserId"]),

  // =====================================================
  // COR Clients — Clientes sincronizados desde COR
  // =====================================================
  corClients: defineTable({
    corClientId: v.number(),
    name: v.string(),
    // Only an explicit true enables the external board and its associated notifications.
    // Kept local: COR synchronization must not overwrite this setting.
    externalBoardEnabled: v.optional(v.boolean()),
    nomenclature: v.optional(v.string()), // Abreviatura/iniciales del cliente (ej: "AD" para American Deli). Se usa como prefijo en nombres de proyectos.
    businessName: v.optional(v.string()),
    nameContact: v.optional(v.string()),
    lastNameContact: v.optional(v.string()),
    emailContact: v.optional(v.string()),
    website: v.optional(v.string()),
    description: v.optional(v.string()),
    phone: v.optional(v.string()),
    syncedAt: v.number(),
  })
    .index("by_corClientId", ["corClientId"])
    .index("by_name", ["name"]),

  // =====================================================
  // Client Brands — Marcas de COR asociadas a un cliente
  // =====================================================
  clientBrands: defineTable({
    clientId: v.optional(v.id("corClients")), // Referencia al cliente local, si existe
    corClientId: v.number(), // ID del cliente en COR
    corBrandId: v.number(), // ID de la marca en COR
    name: v.string(),
    syncedAt: v.number(),
    trelloBoardId: v.optional(v.string()), // Se llenará en la integración Trello
    trelloBoardUrl: v.optional(v.string()),
  })
    .index("by_client", ["clientId"])
    .index("by_corClientId", ["corClientId"])
    .index("by_corBrandId", ["corBrandId"])
    .index("by_corClientId_and_corBrandId", ["corClientId", "corBrandId"]),

  // =====================================================
  // Client Knowledge — Lineamientos contextuales para agentes
  // =====================================================
  clientKnowledge: defineTable({
    scope: v.union(v.literal("agency"), v.literal("client")),
    // Para scope="client" este valor debe ser el ID real del cliente en COR.
    // Para scope="agency" se omite: Punto99 no es cliente.
    corClientId: v.optional(v.number()),
    // undefined = disponible para agentes internos y externos.
    audience: v.optional(v.union(v.literal("internal"), v.literal("external"))),
    name: v.string(),
    text: v.string(), // Markdown flexible con toda la informacion de conocimiento.
    source: v.optional(v.string()),
    updatedAt: v.number(),
  })
    .index("by_scope", ["scope"])
    .index("by_corClientId", ["corClientId"])
    .index("by_audience", ["audience"])
    .index("by_corClientId_audience", ["corClientId", "audience"]),

  // =====================================================
  // Sub Brands — Productos de COR asociados a una marca
  // =====================================================
  subBrands: defineTable({
    clientBrandId: v.id("clientBrands"), // Marca local que hereda permisos
    clientId: v.optional(v.id("corClients")), // Cliente local, si existe
    corClientId: v.number(), // ID del cliente en COR
    corBrandId: v.number(), // ID de la marca en COR
    corProductId: v.number(), // ID del producto en COR
    name: v.string(),
    syncedAt: v.number(),
    trelloLabelId: v.optional(v.string()),
    trelloLabelName: v.optional(v.string()),
    trelloLabelColor: v.optional(v.string()),
    trelloLabelSyncStatus: v.optional(v.string()), // "pending" | "syncing" | "synced" | "error"
    trelloLabelSyncError: v.optional(v.string()),
    trelloLabelSyncedAt: v.optional(v.number()),
    trelloLabelSyncStartedAt: v.optional(v.number()),
  })
    .index("by_brand", ["clientBrandId"])
    .index("by_corProductId", ["corProductId"])
    .index("by_corBrandId", ["corBrandId"])
    .index("by_corBrandId_and_corProductId", ["corBrandId", "corProductId"])
    .index("by_trelloLabelSyncStatus", ["trelloLabelSyncStatus"]),

  // =====================================================
  // Client-User Assignments — Qué usuarios pueden usar qué clientes
  // =====================================================
  clientUserAssignments: defineTable({
    clientId: v.id("corClients"), // Referencia al cliente local
    userId: v.id("users"), // Referencia al usuario local
    brandId: v.optional(v.id("clientBrands")), // undefined = acceso a todo el cliente
    assignedAt: v.number(),
    assignedBy: v.optional(v.id("users")), // Quién lo asignó (admin/PM)
  })
    .index("by_client", ["clientId"])
    .index("by_user", ["userId"])
    .index("by_brand", ["brandId"])
    .index("by_client_and_user", ["clientId", "userId"])
    .index("by_client_user_brand", ["clientId", "userId", "brandId"])
    .index("by_user_and_brand", ["userId", "brandId"]),

  // =====================================================
  // Projects — Proyectos locales (Client → Project → Task)
  // =====================================================
  projects: defineTable({
    updatedAt: v.optional(v.number()),
    // === Campos 1:1 con COR ===
    name: v.string(),
    brief: v.optional(v.string()),
    startDate: v.optional(v.string()), // YYYY-MM-DD
    endDate: v.optional(v.string()), // YYYY-MM-DD (deadline)
    status: v.string(), // "active" | "in_process" | "suspended" | "finished"
    convexStatus: v.optional(
      v.union(
        v.literal("active"),
        v.literal("archived"),
        v.literal("deleted"),
      ),
    ),
    estimatedTime: v.optional(v.number()), // Horas estimadas
    billable: v.optional(v.boolean()),
    incomeType: v.optional(v.string()), // "fee" | "one_time" | "hourly_rate" | "contract"
    deliverables: v.optional(v.number()), // Cantidad de entregables
    deliverablesCoveredByTasks: v.optional(v.number()),
    pmId: v.optional(v.number()), // PM en COR (opcional)
    brandId: v.optional(v.number()), // Marca en COR (opcional)
    productId: v.optional(v.number()), // Producto en COR (opcional)
    // === Campos internos (no van a COR) ===
    clientId: v.optional(v.id("corClients")), // Referencia al cliente LOCAL
    createdBy: v.optional(v.string()), // Id<"users"> como string
    threadId: v.optional(v.string()), // Thread que originó este proyecto
    source: v.optional(v.union(v.literal("internal"), v.literal("external"))),
    clientBrandId: v.optional(v.id("clientBrands")),
    brandName: v.optional(v.string()),
    subBrandId: v.optional(v.id("subBrands")),
    subBrandName: v.optional(v.string()),
    // === Campos de sincronización con COR ===
    corProjectId: v.optional(v.number()),
    corClientId: v.optional(v.number()), // Denormalized para fast publish
    corSyncStatus: v.optional(v.string()), // "pending" | "syncing" | "synced" | "retrying" | "error"
    corSyncError: v.optional(v.string()),
    corSyncedAt: v.optional(v.number()),
    corSyncAttempt: v.optional(v.number()), // Intento actual de sync (0-based)
    corMissingInCOR: v.optional(v.boolean()),
    // === Sincronización con Trello (misma card que la task) ===
    trelloCardId: v.optional(v.string()),
    trelloCardUrl: v.optional(v.string()),
    trelloSyncStatus: v.optional(v.string()),
    trelloSyncError: v.optional(v.string()),
    trelloSyncedAt: v.optional(v.number()),
    archivedAt: v.optional(v.number()),
    archivedBy: v.optional(v.string()),
  })
    .index("by_updatedAt", ["updatedAt"])
    .index("by_clientId", ["clientId"])
    .index("by_status", ["status"])
    .index("by_source", ["source"])
    .index("by_clientBrandId", ["clientBrandId"])
    .index("by_subBrandId", ["subBrandId"])
    .index("by_corClientId", ["corClientId"])
    .index("by_corProjectId", ["corProjectId"])
    .index("by_convexStatus_endDate", ["convexStatus", "endDate"])
    .index("by_convexStatus", ["convexStatus"])
    .index("by_createdBy", ["createdBy"])
    .index("by_threadId", ["threadId"])
    .index("by_corSyncStatus", ["corSyncStatus"])
    .index("by_trelloCardId", ["trelloCardId"])
    .index("by_trelloSyncStatus", ["trelloSyncStatus"]),

  deliverableAnalyticsRollups: defineTable({
    rollupKey: v.string(),
    scope: v.union(
      v.literal("global"),
      v.literal("client"),
      v.literal("brand"),
      v.literal("subBrand"),
    ),
    shard: v.number(),
    clientId: v.optional(v.id("corClients")),
    corClientId: v.optional(v.number()),
    clientBrandId: v.optional(v.id("clientBrands")),
    brandId: v.optional(v.number()),
    subBrandId: v.optional(v.id("subBrands")),
    productId: v.optional(v.number()),
    deliverablesTotal: v.number(),
    projectCount: v.number(),
    updatedAt: v.number(),
  })
    .index("by_key", ["rollupKey"])
    .index("by_scope", ["scope"])
    .index("by_client", ["clientId"])
    .index("by_brand", ["clientBrandId"])
    .index("by_subBrand", ["subBrandId"]),

  // =====================================================
  // Trello Board Lists — Mapeo estable status Convex/COR → List ID de Trello
  // =====================================================
  trelloBoardLists: defineTable({
    clientBrandId: v.id("clientBrands"),
    trelloBoardId: v.string(),
    status: v.string(), // value interno: nueva, en_proceso, etc.
    name: v.string(), // label visible esperado en Trello
    trelloListId: v.string(),
    syncedAt: v.number(),
  })
    .index("by_brand", ["clientBrandId"])
    .index("by_board", ["trelloBoardId"])
    .index("by_brand_and_status", ["clientBrandId", "status"])
    .index("by_list", ["trelloListId"]),

  // =====================================================
  // Trello Custom Fields — IDs cacheados por board
  // =====================================================
  trelloBoardCustomFields: defineTable({
    clientBrandId: v.id("clientBrands"),
    trelloBoardId: v.string(),
    fieldKey: v.string(), // requestType, brand, priority, deliverablesCount
    name: v.string(),
    type: v.string(), // text, number, list, date, checkbox
    trelloCustomFieldId: v.string(),
    syncedAt: v.number(),
  })
    .index("by_brand", ["clientBrandId"])
    .index("by_board", ["trelloBoardId"])
    .index("by_brand_and_key", ["clientBrandId", "fieldKey"])
    .index("by_customField", ["trelloCustomFieldId"]),

  // =====================================================
  // Trello Cards — Mapping idempotente Convex task/project → Trello card
  // =====================================================
  trelloCards: defineTable({
    taskId: v.id("tasks"),
    projectId: v.id("projects"),
    clientBrandId: v.id("clientBrands"),
    trelloBoardId: v.string(),
    trelloListId: v.optional(v.string()),
    trelloCardId: v.optional(v.string()),
    trelloCardUrl: v.optional(v.string()),
    syncStatus: v.string(), // "pending" | "syncing" | "synced" | "error"
    syncError: v.optional(v.string()),
    createdAt: v.number(),
    syncedAt: v.optional(v.number()),
    archivedAt: v.optional(v.number()),
  })
    .index("by_task", ["taskId"])
    .index("by_project", ["projectId"])
    .index("by_brand", ["clientBrandId"])
    .index("by_card", ["trelloCardId"])
    .index("by_syncStatus", ["syncStatus"]),

  trelloOutboundSyncState: defineTable({
    key: v.string(),
    nextRunAt: v.number(),
    processorLeaseUntil: v.optional(v.number()),
    updatedAt: v.number(),
  }).index("by_key", ["key"]),

  trelloOutboundSyncQueue: defineTable({
    taskId: v.id("tasks"),
    kind: v.union(v.literal("status"), v.literal("fields"), v.literal("brand")),
    previousSubBrandIds: v.optional(v.array(v.id("subBrands"))),
    brandRevision: v.optional(v.number()),
    status: v.string(), // "pending" | "processing" | "retrying" | "synced" | "error"
    nextRunAt: v.number(),
    processingUntil: v.optional(v.number()),
    attempt: v.number(),
    lastError: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_task_kind", ["taskId", "kind"])
    .index("by_status_nextRunAt", ["status", "nextRunAt"])
    .index("by_status_processingUntil", ["status", "processingUntil"]),

  // =====================================================
  // Trello Webhooks — Suscripciones por board/categoría
  // =====================================================
  trelloWebhooks: defineTable({
    clientBrandId: v.id("clientBrands"),
    trelloBoardId: v.string(),
    trelloWebhookId: v.string(),
    callbackURL: v.string(),
    active: v.boolean(),
    createdAt: v.number(),
    updatedAt: v.number(),
    lastEventAt: v.optional(v.number()),
    lastError: v.optional(v.string()),
  })
    .index("by_brand", ["clientBrandId"])
    .index("by_board", ["trelloBoardId"])
    .index("by_webhook", ["trelloWebhookId"])
    .index("by_active", ["active"]),

  // =====================================================
  // Trello Webhook Events — Eventos entrantes idempotentes
  // =====================================================
  trelloWebhookEvents: defineTable({
    trelloActionId: v.string(),
    trelloWebhookId: v.optional(v.string()),
    trelloBoardId: v.optional(v.string()),
    trelloCardId: v.optional(v.string()),
    taskId: v.optional(v.id("tasks")),
    actionType: v.string(),
    sourceIdentifier: v.optional(v.string()),
    payloadJson: v.string(),
    status: v.string(), // "received" | "ignored" | "processed" | "failed" | "needs_review"
    reason: v.optional(v.string()),
    error: v.optional(v.string()),
    receivedAt: v.number(),
    processedAt: v.optional(v.number()),
  })
    .index("by_action", ["trelloActionId"])
    .index("by_webhook", ["trelloWebhookId"])
    .index("by_board", ["trelloBoardId"])
    .index("by_card", ["trelloCardId"])
    .index("by_task", ["taskId"])
    .index("by_status", ["status"])
    .index("by_receivedAt", ["receivedAt"]),

  // =====================================================
  // Trello Inbound Changes — Cambios para auditoría/revisión
  // =====================================================
  trelloInboundChanges: defineTable({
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
    reviewStatus: v.optional(v.string()), // "pending" | "accepted" | "rejected"
    note: v.optional(v.string()),
    createdAt: v.number(),
  })
    .index("by_event", ["eventId"])
    .index("by_task", ["taskId"])
    .index("by_reviewStatus", ["reviewStatus"])
    .index("by_createdAt", ["createdAt"]),
});
