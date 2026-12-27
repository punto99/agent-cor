import { defineTable } from "convex/server";
import { v } from "convex/values";

export const llmProviderValidator = v.union(v.literal("google"), v.literal("openai"));
export const llmUsageOriginValidator = v.union(
  v.literal("live"),
  v.literal("backfill_agent"),
  v.literal("backfill_qa_visual"),
);
export const llmRollupPeriodValidator = v.union(
  v.literal("day"),
  v.literal("month"),
  v.literal("year"),
  v.literal("all"),
);
export const llmRollupDimensionValidator = v.union(
  v.literal("total"), v.literal("model"), v.literal("agent"), v.literal("user"), v.literal("provider"),
);

export const llmUsageJobValidator = v.union(
  v.literal("job:backfill_agent"), v.literal("job:backfill_qa_visual"), v.literal("job:rebuild"),
);

/** Contadores que se suman por evento; se repiten en el evento y en cada rollup. */
export const llmUsageMetrics = {
  calls: v.number(),
  unpricedCalls: v.number(),
  inputTokens: v.number(),
  cachedInputTokens: v.number(),
  outputTokens: v.number(),
  reasoningTokens: v.number(),
  inputCostUsd: v.number(),
  cachedCostUsd: v.number(),
  outputCostUsd: v.number(),
  costUsd: v.number(),
};

export const llmUsageTables = {
  /** Una fila por llamada al LLM (un "step" del AI SDK). Es la fuente de verdad del gasto. */
  llmUsageEvents: defineTable({
    occurredAt: v.number(),
    origin: llmUsageOriginValidator,
    /** Clave de idempotencia del backfill (id del mensaje del agente o del intento de QA Visual). */
    sourceKey: v.optional(v.string()),
    provider: llmProviderValidator,
    /** Modelo facturado (el que se pidió al proveedor). */
    model: v.string(),
    /** Modelo que informó la respuesta, si difiere (p. ej. alias que redirige a otra versión). */
    responseModel: v.optional(v.string()),
    agentName: v.string(),
    threadId: v.optional(v.string()),
    userId: v.optional(v.string()),
    priced: v.boolean(),
    inputTokens: v.number(),
    cachedInputTokens: v.number(),
    outputTokens: v.number(),
    reasoningTokens: v.number(),
    inputCostUsd: v.number(),
    cachedCostUsd: v.number(),
    outputCostUsd: v.number(),
    costUsd: v.number(),
    /** false mientras espera que el drainer serializado lo sume a llmUsageRollups. */
    rolledUp: v.optional(v.boolean()),
  })
    .index("by_source_key", ["sourceKey"])
    .index("by_occurred_at", ["occurredAt"])
    .index("by_rolled_up", ["rolledUp"]),

  /**
   * Agregados por día, mes, año e histórico (zona America/Guayaquil, igual que el resto de
   * analíticas). Semana = suma de 7 días; día, mes, año e histórico leen su rollup directo.
   */
  llmUsageRollups: defineTable({
    periodType: llmRollupPeriodValidator,
    periodKey: v.string(),
    dimension: llmRollupDimensionValidator,
    entityId: v.string(),
    ...llmUsageMetrics,
  }).index("by_period_dimension", ["periodType", "dimension", "periodKey", "entityId"]),

  llmUsageState: defineTable(v.union(
    /** Momento en que empezó el registro en vivo; el backfill solo toma lo anterior. */
    v.object({ key: v.literal("liveSince"), at: v.number() }),
    /** Lease del drainer serializado de rollups para evitar conflictos OCC bajo concurrencia. */
    v.object({ key: v.literal("drainer"), running: v.boolean(), leaseUntil: v.number() }),
    v.object({
      key: llmUsageJobValidator,
      status: v.union(v.literal("running"), v.literal("done"), v.literal("failed")),
      startedAt: v.number(),
      updatedAt: v.number(),
      cutoff: v.optional(v.number()),
      processed: v.number(),
      inserted: v.number(),
      skipped: v.number(),
      detail: v.optional(v.string()),
    }),
  )).index("by_key", ["key"]),
};
