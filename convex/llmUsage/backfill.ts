/**
 * Backfill del gasto de LLM anterior al registro en vivo.
 *
 * Correr desde el dashboard de Convex → Functions → llmUsage/backfill:start con `{}`.
 * Es idempotente (cada mensaje/intento se registra una sola vez por `sourceKey`), así que se
 * puede volver a correr sin duplicar. Ver el avance con llmUsage/backfill:status.
 *
 * Fuentes:
 * 1. Mensajes del componente agent con `usage` (chats, evaluador, reviewer, orquestador).
 *    Incluye los pasos con tool calls, que también son llamadas facturadas.
 * 2. Intentos de QA Visual (`qaVisualReviews.attempts`), que guardan tokens de entrada y salida
 *    pero no los cacheados: se cobran como input normal (estimación conservadora) y se atribuyen
 *    al usuario que lanzó el run (`qaVisualRuns.requestedBy`).
 *
 * Solo se toma lo anterior a `liveSince` (primer evento registrado en vivo) para no duplicar.
 */
import { v } from "convex/values";
import { components, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import {
  internalAction, internalMutation, internalQuery, type MutationCtx, type QueryCtx,
} from "../_generated/server";
import type { LlmUsageEventInput } from "./record";
import { insertEvents, llmUsageEventInput, normalizeUsageUserId } from "./record";
import {
  historicalOpenAIFallbackModel, providerFromMetadata, providerFromModel,
} from "./pricing";
import { llmUsageAgentNames } from "./labels";
import { llmUsageJobValidator } from "./tables";

const ACTION_BUDGET_MS = 4 * 60_000;
const EVENT_BATCH = 50;
const QA_VISUAL_PAGE_SIZE = 25;

type JobKey = "job:backfill_agent" | "job:backfill_qa_visual" | "job:rebuild";

export function jobState(ctx: QueryCtx, key: JobKey) {
  return ctx.db.query("llmUsageState").withIndex("by_key", (q) => q.eq("key", key)).unique();
}

export async function startJob(ctx: MutationCtx, key: JobKey, cutoff?: number) {
  const existing = await jobState(ctx, key);
  if (existing?.key === key && existing.status === "running" && Date.now() - existing.updatedAt < 15 * 60_000) {
    throw new Error(`El proceso ${key} ya está corriendo. Revisa llmUsage/backfill:status.`);
  }
  const now = Date.now();
  const state = {
    key, status: "running" as const, startedAt: now, updatedAt: now,
    processed: 0, inserted: 0, skipped: 0, ...(cutoff !== undefined ? { cutoff } : {}),
  };
  if (existing) await ctx.db.replace(existing._id, state);
  else await ctx.db.insert("llmUsageState", state);
}

export async function updateJob(
  ctx: MutationCtx,
  key: JobKey,
  delta: { processed?: number; inserted?: number; skipped?: number },
  finish?: { status: "done" | "failed"; detail?: string },
) {
  const job = await jobState(ctx, key);
  if (!job || job.key === "liveSince" || job.key === "drainer") return;
  await ctx.db.patch(job._id, {
    processed: job.processed + (delta.processed ?? 0),
    inserted: job.inserted + (delta.inserted ?? 0),
    skipped: job.skipped + (delta.skipped ?? 0),
    updatedAt: Date.now(),
    ...(finish ?? {}),
  });
}

export const start = internalMutation({
  args: {},
  handler: async (ctx) => {
    const liveSince = await ctx.db.query("llmUsageState")
      .withIndex("by_key", (q) => q.eq("key", "liveSince")).unique();
    let cutoff: number;
    if (liveSince?.key === "liveSince") {
      cutoff = liveSince.at;
    } else {
      cutoff = Date.now();
      await ctx.db.insert("llmUsageState", { key: "liveSince", at: cutoff });
    }
    await startJob(ctx, "job:backfill_agent", cutoff);
    await startJob(ctx, "job:backfill_qa_visual", cutoff);
    await ctx.scheduler.runAfter(0, internal.llmUsage.backfill.agentMessagesBatch, {
      cutoff, phase: "users", cursor: null, pendingUsers: [], threadCursor: null,
    });
    await ctx.scheduler.runAfter(0, internal.llmUsage.backfill.qaVisualBackfill, {
      cutoff, cursor: null,
    });
    return { cutoff: new Date(cutoff).toISOString() };
  },
});

export const status = internalQuery({
  args: {},
  handler: async (ctx) => {
    const rows = await ctx.db.query("llmUsageState").collect();
    return rows.map(({ _id, _creationTime, ...row }) => ({
      ...row,
      ...("at" in row ? { atIso: new Date(row.at).toISOString() } : {}),
      ...("cutoff" in row && row.cutoff ? { cutoffIso: new Date(row.cutoff).toISOString() } : {}),
    }));
  },
});

export const insertBatch = internalMutation({
  args: { job: llmUsageJobValidator, events: v.array(llmUsageEventInput), processed: v.number() },
  handler: async (ctx, { job, events, processed }) => {
    const { inserted, skipped } = await insertEvents(ctx, events, { applyRollups: true });
    await updateJob(ctx, job, { processed, inserted, skipped });
  },
});

export const finishJob = internalMutation({
  args: { job: llmUsageJobValidator, status: v.union(v.literal("done"), v.literal("failed")), detail: v.optional(v.string()) },
  handler: async (ctx, { job, status, detail }) => {
    await updateJob(ctx, job, {}, { status, ...(detail ? { detail } : {}) });
  },
});

// ==================== Mensajes del componente agent ====================

type AgentMessage = {
  _id: string;
  _creationTime: number;
  userId?: string;
  threadId: string;
  agentName?: string;
  model?: string;
  provider?: string;
  providerMetadata?: Record<string, unknown>;
  usage?: {
    promptTokens: number;
    completionTokens: number;
    reasoningTokens?: number;
    cachedInputTokens?: number;
  };
};

export function eventFromAgentMessage(message: AgentMessage): LlmUsageEventInput | null {
  const { usage, model } = message;
  if (!usage || !model) return null;
  if (usage.promptTokens === 0 && usage.completionTokens === 0) return null;
  const configuredProvider = providerFromModel(model);
  const provider = providerFromMetadata(message.providerMetadata, configuredProvider);
  // Respuestas del fallback de OpenAI quedaron guardadas con el modelo Gemini del agente.
  const billedModel = provider === "openai" && configuredProvider !== "openai"
    ? historicalOpenAIFallbackModel(message._creationTime)
    : model;
  const userId = normalizeUsageUserId(message.userId);
  return {
    occurredAt: Math.floor(message._creationTime),
    origin: "backfill_agent",
    sourceKey: `agent:${message._id}`,
    provider,
    model: billedModel,
    agentName: message.agentName ?? "Sin agente",
    threadId: message.threadId,
    ...(userId ? { userId } : {}),
    inputTokens: usage.promptTokens,
    cachedInputTokens: usage.cachedInputTokens ?? 0,
    outputTokens: usage.completionTokens,
    reasoningTokens: usage.reasoningTokens ?? 0,
  };
}

export const agentMessagesBatch = internalAction({
  args: {
    cutoff: v.number(),
    phase: v.union(v.literal("users"), v.literal("anonymous")),
    cursor: v.union(v.string(), v.null()),
    pendingUsers: v.optional(v.array(v.string())),
    threadCursor: v.optional(v.union(v.string(), v.null())),
  },
  handler: async (ctx, args) => {
    const started = Date.now();
    let phase = args.phase;
    let cursor = args.cursor;
    const pendingUsers = [...(args.pendingUsers ?? [])];
    let threadCursor: string | null = args.threadCursor ?? null;
    const job = "job:backfill_agent" as const;

    const hasBudget = () => Date.now() - started < ACTION_BUDGET_MS;

    try {
      const pending: LlmUsageEventInput[] = [];
      let processed = 0;
      const send = async (events: LlmUsageEventInput[]) => {
        await ctx.runMutation(internal.llmUsage.backfill.insertBatch, { job, events, processed });
        processed = 0;
      };
      const flush = async (force: boolean) => {
        while (pending.length >= EVENT_BATCH) await send(pending.splice(0, EVENT_BATCH));
        if (force && (pending.length || processed)) await send(pending.splice(0));
      };
      const processThread = async (threadId: string) => {
        let messageCursor: string | null = null;
        do {
          const page: { page: AgentMessage[]; isDone: boolean; continueCursor: string } =
            await ctx.runQuery(components.agent.messages.listMessagesByThreadId, {
              threadId,
              order: "asc",
              excludeToolMessages: false,
              paginationOpts: { cursor: messageCursor, numItems: 100 },
            });
          for (const message of page.page) {
            processed++;
            if (message._creationTime >= args.cutoff) continue;
            const event = eventFromAgentMessage(message);
            if (event) pending.push(event);
          }
          await flush(false);
          messageCursor = page.isDone ? null : page.continueCursor;
        } while (messageCursor);
      };
      const processThreadsPage = async (userId: string | undefined, startCursor: string | null) => {
        const threads: { page: Array<{ _id: string }>; isDone: boolean; continueCursor: string } =
          await ctx.runQuery(components.agent.threads.listThreadsByUserId, {
            ...(userId ? { userId } : {}),
            order: "asc",
            paginationOpts: { cursor: startCursor, numItems: 25 },
          });
        for (const thread of threads.page) await processThread(thread._id);
        return threads.isDone ? null : threads.continueCursor;
      };

      while (hasBudget()) {
        if (phase === "users") {
          if (pendingUsers.length === 0) {
            const users: { page: string[]; isDone: boolean; continueCursor: string } =
              await ctx.runQuery(components.agent.users.listUsersWithThreads, {
                paginationOpts: { cursor, numItems: 5 },
              });
            pendingUsers.push(...users.page);
            cursor = users.isDone ? null : users.continueCursor;
            if (pendingUsers.length === 0 && !cursor) {
              phase = "anonymous";
              threadCursor = null;
              continue;
            }
          }
          const currentUser = pendingUsers[0];
          if (currentUser) {
            threadCursor = await processThreadsPage(currentUser, threadCursor);
            if (!threadCursor) {
              pendingUsers.shift();
              if (pendingUsers.length === 0 && !cursor) {
                phase = "anonymous";
              }
            }
          }
        } else {
          // Threads sin userId (p. ej. reviewer interno y QA Visual).
          cursor = await processThreadsPage(undefined, cursor);
          if (!cursor) {
            await flush(true);
            await ctx.runMutation(internal.llmUsage.backfill.finishJob, { job, status: "done" });
            return;
          }
        }
      }
      await flush(true);
      await ctx.scheduler.runAfter(0, internal.llmUsage.backfill.agentMessagesBatch, {
        cutoff: args.cutoff, phase, cursor, pendingUsers, threadCursor,
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      await ctx.runMutation(internal.llmUsage.backfill.finishJob, { job, status: "failed", detail });
      throw error;
    }
  },
});

// ==================== QA Visual ====================

export const qaVisualBatch = internalMutation({
  args: { cutoff: v.number(), cursor: v.union(v.string(), v.null()) },
  handler: async (ctx, { cutoff, cursor }) => {
    const job = "job:backfill_qa_visual" as const;
    const page = await ctx.db.query("qaVisualReviews").paginate({ cursor, numItems: QA_VISUAL_PAGE_SIZE });
    const runUserCache = new Map<Id<"qaVisualRuns">, Id<"users"> | undefined>();
    const events: LlmUsageEventInput[] = [];

    for (const review of page.page) {
      const startedAt = Math.floor(review.startedAt ?? review._creationTime);
      if (startedAt >= cutoff) continue;

      let requestedBy = runUserCache.get(review.runId);
      if (!runUserCache.has(review.runId)) {
        const run = await ctx.db.get(review.runId);
        requestedBy = run?.requestedBy;
        runUserCache.set(review.runId, requestedBy);
      }

      let cumulativeElapsedMs = 0;
      review.attempts.forEach((attempt, index) => {
        cumulativeElapsedMs += Math.max(0, attempt.elapsedMs ?? 0);
        // Si el intento terminó después de `cutoff`, ya lo registró el tracking en vivo.
        if (startedAt + cumulativeElapsedMs >= cutoff) return;
        const inputTokens = attempt.inputTokens ?? 0;
        const outputTokens = attempt.outputTokens ?? 0;
        if (inputTokens === 0 && outputTokens === 0) return;
        events.push({
          occurredAt: startedAt,
          origin: "backfill_qa_visual",
          sourceKey: `qa:${review._id}:${index}`,
          provider: attempt.provider === "openai" ? "openai" : "google",
          model: attempt.model,
          agentName: llmUsageAgentNames.qaVisualReview,
          ...(requestedBy ? { userId: String(requestedBy) } : {}),
          inputTokens,
          cachedInputTokens: 0,
          outputTokens,
          reasoningTokens: 0,
        });
      });
    }

    let inserted = 0;
    let skipped = 0;
    for (let i = 0; i < events.length; i += EVENT_BATCH) {
      const result = await insertEvents(ctx, events.slice(i, i + EVENT_BATCH), { applyRollups: true });
      inserted += result.inserted;
      skipped += result.skipped;
    }
    await updateJob(ctx, job, { processed: page.page.length, inserted, skipped },
      page.isDone ? { status: "done" } : undefined);
    return { isDone: page.isDone, continueCursor: page.continueCursor };
  },
});

/** Action que recorre `qaVisualBatch` en lotes acotados y marca `failed` si ocurre un error. */
export const qaVisualBackfill = internalAction({
  args: { cutoff: v.number(), cursor: v.union(v.string(), v.null()) },
  handler: async (ctx, { cutoff, cursor: initialCursor }) => {
    const started = Date.now();
    const job = "job:backfill_qa_visual" as const;
    let cursor = initialCursor;
    try {
      while (Date.now() - started < ACTION_BUDGET_MS) {
        const result: { isDone: boolean; continueCursor: string } = await ctx.runMutation(
          internal.llmUsage.backfill.qaVisualBatch,
          { cutoff, cursor },
        );
        if (result.isDone) return;
        cursor = result.continueCursor;
      }
      await ctx.scheduler.runAfter(0, internal.llmUsage.backfill.qaVisualBackfill, {
        cutoff, cursor,
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      await ctx.runMutation(internal.llmUsage.backfill.finishJob, { job, status: "failed", detail });
      throw error;
    }
  },
});
