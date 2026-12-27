import { v, type Infer } from "convex/values";
import { internal } from "../_generated/api";
import type { Doc } from "../_generated/dataModel";
import { internalMutation, type MutationCtx } from "../_generated/server";
import { analyticsDay } from "../analytics/calendar";
import { computeLlmCost } from "./pricing";
import { llmProviderValidator, llmUsageOriginValidator } from "./tables";

const DRAIN_BATCH_SIZE = 50;
const DRAINER_LEASE_MS = 60_000;

export const llmUsageEventInput = v.object({
  occurredAt: v.number(),
  origin: llmUsageOriginValidator,
  sourceKey: v.optional(v.string()),
  provider: llmProviderValidator,
  model: v.string(),
  responseModel: v.optional(v.string()),
  agentName: v.string(),
  threadId: v.optional(v.string()),
  userId: v.optional(v.string()),
  inputTokens: v.number(),
  cachedInputTokens: v.number(),
  outputTokens: v.number(),
  reasoningTokens: v.number(),
});
export type LlmUsageEventInput = Infer<typeof llmUsageEventInput>;
type LlmUsageEvent = Omit<Doc<"llmUsageEvents">, "_id" | "_creationTime">;

/** Normaliza subjects tipo "userId|session" al Id de usuario de Convex. */
export function normalizeUsageUserId(userId: string | undefined | null): string | undefined {
  if (!userId) return undefined;
  const trimmed = userId.split("|")[0]?.trim();
  return trimmed || undefined;
}

export function priceEvent(input: LlmUsageEventInput, rolledUp = true): LlmUsageEvent {
  const userId = normalizeUsageUserId(input.userId);
  const inputTokens = Math.max(0, input.inputTokens);
  const cachedInputTokens = Math.min(Math.max(0, input.cachedInputTokens), inputTokens);
  const outputTokens = Math.max(0, input.outputTokens);
  const reasoningTokens = Math.max(0, input.reasoningTokens);
  const normalized: LlmUsageEventInput = {
    ...input,
    inputTokens,
    cachedInputTokens,
    outputTokens,
    reasoningTokens,
    ...(userId ? { userId } : { userId: undefined }),
  };
  if (!userId) delete normalized.userId;
  return { ...normalized, ...computeLlmCost(normalized.model, normalized.occurredAt, normalized), rolledUp };
}

const metricKeys = [
  "calls", "unpricedCalls", "inputTokens", "cachedInputTokens", "outputTokens", "reasoningTokens",
  "inputCostUsd", "cachedCostUsd", "outputCostUsd", "costUsd",
] as const;
type Metrics = Record<(typeof metricKeys)[number], number>;
type RollupKey = Pick<Doc<"llmUsageRollups">, "periodType" | "periodKey" | "dimension" | "entityId">;

function eventMetrics(event: LlmUsageEvent, sign: 1 | -1): Metrics {
  return {
    calls: sign,
    unpricedCalls: event.priced ? 0 : sign,
    inputTokens: sign * event.inputTokens,
    cachedInputTokens: sign * event.cachedInputTokens,
    outputTokens: sign * event.outputTokens,
    reasoningTokens: sign * event.reasoningTokens,
    inputCostUsd: sign * event.inputCostUsd,
    cachedCostUsd: sign * event.cachedCostUsd,
    outputCostUsd: sign * event.outputCostUsd,
    costUsd: sign * event.costUsd,
  };
}

function rollupKeys(event: LlmUsageEvent): RollupKey[] {
  const day = analyticsDay(event.occurredAt);
  const periods = [
    { periodType: "day" as const, periodKey: day },
    { periodType: "month" as const, periodKey: `${day.slice(0, 7)}-01` },
    { periodType: "year" as const, periodKey: `${day.slice(0, 4)}-01-01` },
    { periodType: "all" as const, periodKey: "all" },
  ];
  const userId = normalizeUsageUserId(event.userId);
  const entities = [
    { dimension: "total" as const, entityId: "all" },
    { dimension: "model" as const, entityId: event.model },
    { dimension: "agent" as const, entityId: event.agentName },
    { dimension: "provider" as const, entityId: event.provider },
    ...(userId ? [{ dimension: "user" as const, entityId: userId }] : []),
  ];
  return periods.flatMap((period) => entities.map((entity) => ({ ...period, ...entity })));
}

/** Suma (o resta) eventos en los rollups, agrupando primero para escribir cada fila una vez. */
export async function applyToRollups(ctx: MutationCtx, events: LlmUsageEvent[], sign: 1 | -1 = 1) {
  const deltas = new Map<string, { key: RollupKey; metrics: Metrics }>();
  for (const event of events) {
    const metrics = eventMetrics(event, sign);
    for (const key of rollupKeys(event)) {
      const id = `${key.periodType}|${key.periodKey}|${key.dimension}|${key.entityId}`;
      const existing = deltas.get(id);
      if (!existing) {
        deltas.set(id, { key, metrics: { ...metrics } });
        continue;
      }
      for (const metric of metricKeys) existing.metrics[metric] += metrics[metric];
    }
  }
  for (const { key, metrics } of deltas.values()) {
    const row = await ctx.db.query("llmUsageRollups").withIndex("by_period_dimension", (q) =>
      q.eq("periodType", key.periodType).eq("dimension", key.dimension)
        .eq("periodKey", key.periodKey).eq("entityId", key.entityId)).unique();
    if (!row) {
      if (metrics.calls > 0) await ctx.db.insert("llmUsageRollups", { ...key, ...metrics });
      continue;
    }
    const next = Object.fromEntries(
      metricKeys.map((metric) => [metric, row[metric] + metrics[metric]]),
    ) as Metrics;
    if (next.calls <= 0) await ctx.db.delete(row._id);
    else await ctx.db.patch(row._id, next);
  }
}

export async function insertEvents(
  ctx: MutationCtx,
  inputs: LlmUsageEventInput[],
  options: { applyRollups?: boolean } = {},
) {
  const applyRollups = options.applyRollups ?? true;
  const events: LlmUsageEvent[] = [];
  let skipped = 0;
  for (const input of inputs) {
    if (input.sourceKey) {
      const duplicate = await ctx.db.query("llmUsageEvents")
        .withIndex("by_source_key", (q) => q.eq("sourceKey", input.sourceKey)).first();
      if (duplicate) {
        skipped++;
        continue;
      }
    }
    const event = priceEvent(input, applyRollups);
    await ctx.db.insert("llmUsageEvents", event);
    events.push(event);
  }
  if (applyRollups && events.length > 0) {
    await applyToRollups(ctx, events);
  }
  return { inserted: events.length, skipped };
}

async function scheduleDrainIfIdle(ctx: MutationCtx) {
  const now = Date.now();
  const state = await ctx.db.query("llmUsageState")
    .withIndex("by_key", (q) => q.eq("key", "drainer")).unique();
  if (state?.key === "drainer" && state.running && state.leaseUntil > now) return;
  await ctx.scheduler.runAfter(0, internal.llmUsage.record.drainRollups, {});
}

/**
 * Registra eventos en vivo solo en el ledger (append-only, sin tocar filas calientes de rollups)
 * y despierta el drainer serializado para evitar conflictos OCC bajo ráfagas paralelas.
 */
export const recordLive = internalMutation({
  args: { events: v.array(llmUsageEventInput) },
  handler: async (ctx, { events }) => {
    if (events.length === 0) return;
    const liveSince = await ctx.db.query("llmUsageState")
      .withIndex("by_key", (q) => q.eq("key", "liveSince")).unique();
    if (!liveSince) {
      const at = Math.min(...events.map((event) => event.occurredAt));
      await ctx.db.insert("llmUsageState", { key: "liveSince", at });
    }
    const { inserted } = await insertEvents(ctx, events, { applyRollups: false });
    if (inserted > 0) {
      await scheduleDrainIfIdle(ctx);
    }
  },
});

/**
 * Drainer serializado: aplica en lotes acotados los eventos con `rolledUp: false` a
 * `llmUsageRollups`. Si un rebuild está corriendo, cede el paso sin duplicar trabajo.
 */
export const drainRollups = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    const rebuild = await ctx.db.query("llmUsageState")
      .withIndex("by_key", (q) => q.eq("key", "job:rebuild")).unique();
    if (rebuild?.key === "job:rebuild" && rebuild.status === "running" && now - rebuild.updatedAt < 15 * 60_000) {
      return;
    }

    const pending = await ctx.db.query("llmUsageEvents")
      .withIndex("by_rolled_up", (q) => q.eq("rolledUp", false))
      .take(DRAIN_BATCH_SIZE);

    const state = await ctx.db.query("llmUsageState")
      .withIndex("by_key", (q) => q.eq("key", "drainer")).unique();

    if (pending.length === 0) {
      if (state?.key === "drainer" && state.running) {
        await ctx.db.patch(state._id, { running: false, leaseUntil: 0 });
      }
      return;
    }

    const lease = { running: true, leaseUntil: now + DRAINER_LEASE_MS };
    if (state?.key === "drainer") {
      await ctx.db.patch(state._id, lease);
    } else {
      await ctx.db.insert("llmUsageState", { key: "drainer", ...lease });
    }

    await applyToRollups(ctx, pending);
    for (const row of pending) {
      await ctx.db.patch(row._id, { rolledUp: true });
    }

    if (pending.length === DRAIN_BATCH_SIZE) {
      await ctx.scheduler.runAfter(0, internal.llmUsage.record.drainRollups, {});
      return;
    }

    const latestState = await ctx.db.query("llmUsageState")
      .withIndex("by_key", (q) => q.eq("key", "drainer")).unique();
    if (latestState?.key === "drainer") {
      await ctx.db.patch(latestState._id, { running: false, leaseUntil: 0 });
    }
  },
});
