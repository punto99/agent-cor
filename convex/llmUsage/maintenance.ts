/**
 * Recalcula costos y rollups desde llmUsageEvents con la tabla de precios vigente en pricing.ts.
 * Usar después de corregir o agregar un precio: dashboard de Convex → llmUsage/maintenance:rebuild
 * con `{ "confirm": "REBUILD_LLM_USAGE" }`. Ver el avance con llmUsage/backfill:status.
 */
import { v } from "convex/values";
import { internal } from "../_generated/api";
import { internalAction, internalMutation } from "../_generated/server";
import { applyToRollups, priceEvent } from "./record";
import { startJob, updateJob } from "./backfill";

const ACTION_BUDGET_MS = 4 * 60_000;
const CLEAR_BATCH_SIZE = 250;
const REPLAY_BATCH_SIZE = 50;

export const rebuild = internalMutation({
  args: { confirm: v.string() },
  handler: async (ctx, { confirm }) => {
    if (confirm !== "REBUILD_LLM_USAGE") {
      throw new Error('Confirmación inválida. Usa { "confirm": "REBUILD_LLM_USAGE" }.');
    }
    await startJob(ctx, "job:rebuild");
    await ctx.scheduler.runAfter(0, internal.llmUsage.maintenance.runRebuild, {
      phase: "clear",
      cursor: null,
    });
  },
});

export const clearRollups = internalMutation({
  args: {},
  handler: async (ctx) => {
    const rows = await ctx.db.query("llmUsageRollups").take(CLEAR_BATCH_SIZE);
    for (const row of rows) await ctx.db.delete(row._id);
    return { isDone: rows.length < CLEAR_BATCH_SIZE };
  },
});

export const replayEvents = internalMutation({
  args: { cursor: v.union(v.string(), v.null()) },
  handler: async (ctx, { cursor }) => {
    const page = await ctx.db.query("llmUsageEvents").paginate({ cursor, numItems: REPLAY_BATCH_SIZE });
    let repriced = 0;
    const events = [];
    for (const {
      _id, _creationTime, priced, inputCostUsd, cachedCostUsd, outputCostUsd, costUsd, rolledUp,
      ...input
    } of page.page) {
      const event = priceEvent(input, true);
      const changed =
        event.priced !== priced ||
        event.inputCostUsd !== inputCostUsd ||
        event.cachedCostUsd !== cachedCostUsd ||
        event.outputCostUsd !== outputCostUsd ||
        event.costUsd !== costUsd ||
        event.cachedInputTokens !== input.cachedInputTokens ||
        event.userId !== input.userId ||
        rolledUp !== true;
      if (changed) {
        await ctx.db.patch(_id, event);
        repriced++;
      }
      events.push(event);
    }
    await applyToRollups(ctx, events);
    await updateJob(ctx, "job:rebuild", { processed: page.page.length, inserted: repriced },
      page.isDone ? { status: "done" } : undefined);
    return { isDone: page.isDone, continueCursor: page.continueCursor };
  },
});

/** Orquesta `clearRollups` → `replayEvents` con manejo de errores y límite de tiempo por action. */
export const runRebuild = internalAction({
  args: {
    phase: v.union(v.literal("clear"), v.literal("replay")),
    cursor: v.union(v.string(), v.null()),
  },
  handler: async (ctx, args) => {
    const started = Date.now();
    const job = "job:rebuild" as const;
    let phase = args.phase;
    let cursor = args.cursor;
    try {
      while (Date.now() - started < ACTION_BUDGET_MS) {
        if (phase === "clear") {
          const result: { isDone: boolean } = await ctx.runMutation(
            internal.llmUsage.maintenance.clearRollups,
            {},
          );
          if (result.isDone) {
            phase = "replay";
            cursor = null;
          }
        } else {
          const result: { isDone: boolean; continueCursor: string } = await ctx.runMutation(
            internal.llmUsage.maintenance.replayEvents,
            { cursor },
          );
          if (result.isDone) {
            // Procesar cualquier evento en vivo que haya entrado mientras corría el rebuild.
            await ctx.scheduler.runAfter(0, internal.llmUsage.record.drainRollups, {});
            return;
          }
          cursor = result.continueCursor;
        }
      }
      await ctx.scheduler.runAfter(0, internal.llmUsage.maintenance.runRebuild, {
        phase,
        cursor,
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      await ctx.runMutation(internal.llmUsage.backfill.finishJob, { job, status: "failed", detail });
      throw error;
    }
  },
});
