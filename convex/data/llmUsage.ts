import { getAuthUserId } from "@convex-dev/auth/server";
import { v } from "convex/values";
import type { Doc } from "../_generated/dataModel";
import { query, type QueryCtx } from "../_generated/server";
import {
  addAnalyticsDays,
  analyticsDay,
  analyticsFirstDay,
  analyticsPeriod,
  isAnalyticsDay,
  shiftAnalyticsPeriod,
  type AnalyticsPeriod,
} from "../analytics/calendar";
import { periodTypeValidator } from "../analytics/tables";
import { canUserAccessAnalytics } from "../lib/analyticsAccess";
import { llmAgentLabel } from "../llmUsage/labels";
import { llmModelLabel } from "../llmUsage/pricing";
import { normalizeUsageUserId } from "../llmUsage/record";

type Rollup = Doc<"llmUsageRollups">;
type Dimension = Rollup["dimension"];
type Range =
  | { periodType: Rollup["periodType"]; periodKey: string }
  | { periodType: "day" | "month"; from: string; to: string };
type SeriesRange = { periodType: "day" | "month"; from: string; to: string };

const metricKeys = [
  "calls", "unpricedCalls", "inputTokens", "cachedInputTokens", "outputTokens", "reasoningTokens",
  "inputCostUsd", "cachedCostUsd", "outputCostUsd", "costUsd",
] as const;
type Metrics = Record<(typeof metricKeys)[number], number>;
const emptyMetrics = (): Metrics =>
  Object.fromEntries(metricKeys.map((key) => [key, 0])) as Metrics;

function addMetrics(target: Metrics, row: Metrics) {
  for (const key of metricKeys) target[key] += row[key];
  return target;
}

/** Selector de filas de rollup que cubre el periodo elegido. */
function periodRange({ periodType, periodKey }: AnalyticsPeriod): Range {
  switch (periodType) {
    case "day": return { periodType: "day", periodKey };
    case "week": return { periodType: "day", from: periodKey, to: addAnalyticsDays(periodKey, 7) };
    case "month": return { periodType: "month", periodKey };
    case "year": return { periodType: "year", periodKey };
    case "all": return { periodType: "all", periodKey: "all" };
  }
}

async function readRows(ctx: QueryCtx, dimension: Dimension, range: Range) {
  return await ctx.db.query("llmUsageRollups").withIndex("by_period_dimension", (q) => {
    const base = q.eq("periodType", range.periodType).eq("dimension", dimension);
    return "periodKey" in range
      ? base.eq("periodKey", range.periodKey)
      : base.gte("periodKey", range.from).lt("periodKey", range.to);
  }).collect();
}

async function totals(ctx: QueryCtx, range: Range) {
  return (await readRows(ctx, "total", range)).reduce(addMetrics, emptyMetrics());
}

async function breakdown(ctx: QueryCtx, dimension: Dimension, range: Range, limit: number) {
  const byEntity = new Map<string, Metrics>();
  for (const row of await readRows(ctx, dimension, range)) {
    addMetrics(byEntity.get(row.entityId) ?? byEntity.set(row.entityId, emptyMetrics()).get(row.entityId)!, row);
  }
  const rows = [...byEntity].sort(([, a], [, b]) => b.costUsd - a.costUsd || b.calls - a.calls);
  return { rows: rows.slice(0, limit), others: rows.length - Math.min(rows.length, limit) };
}

function summarize(entityId: string, label: string, metrics: Metrics) {
  return {
    key: entityId,
    label,
    costUsd: metrics.costUsd,
    calls: metrics.calls,
    unpricedCalls: metrics.unpricedCalls,
    tokens: metrics.inputTokens + metrics.outputTokens,
  };
}

/** Buckets del gráfico: días para día/semana/mes, meses para año e histórico. */
async function trend(ctx: QueryCtx, period: AnalyticsPeriod, today: string) {
  const { periodType, periodKey } = period;
  let range: SeriesRange;
  if (periodType === "day") {
    range = { periodType: "day", from: addAnalyticsDays(periodKey, -13), to: addAnalyticsDays(periodKey, 1) };
  } else if (periodType === "month") {
    range = { periodType: "day", from: periodKey, to: shiftAnalyticsPeriod(period, 1) };
  } else if (periodType === "year") {
    range = { periodType: "month", from: periodKey, to: shiftAnalyticsPeriod(period, 1) };
  } else if (periodType === "all") {
    range = { periodType: "month", from: analyticsPeriod("month", analyticsFirstDay).periodKey,
      to: shiftAnalyticsPeriod(analyticsPeriod("month", today), 1) };
  } else {
    range = { periodType: "day", from: periodKey, to: addAnalyticsDays(periodKey, 7) };
  }
  const rows = await readRows(ctx, "total", range);
  const byKey = new Map(rows.map((row) => [row.periodKey, row]));
  const keys: string[] = [];
  const unit = range.periodType;
  for (let key = range.from; key < range.to; key = unit === "day"
    ? addAnalyticsDays(key, 1)
    : shiftAnalyticsPeriod({ periodType: "month", periodKey: key }, 1)) {
    keys.push(key);
  }
  // En histórico, arrancar en el primer mes con gasto.
  const first = periodType === "all" ? keys.findIndex((key) => byKey.has(key)) : 0;
  return {
    unit,
    items: keys.slice(Math.max(first, 0)).map((key) => {
      const row = byKey.get(key);
      return {
        periodKey: key,
        costUsd: row?.costUsd ?? 0,
        inputCostUsd: row?.inputCostUsd ?? 0,
        cachedCostUsd: row?.cachedCostUsd ?? 0,
        outputCostUsd: row?.outputCostUsd ?? 0,
        calls: row?.calls ?? 0,
        tokens: (row?.inputTokens ?? 0) + (row?.outputTokens ?? 0),
      };
    }),
  };
}

const providerLabels: Record<string, string> = { google: "Google Gemini", openai: "OpenAI (fallback)" };

export const getCostDashboard = query({
  args: { periodType: periodTypeValidator, periodKey: v.string(), today: v.string() },
  handler: async (ctx, { periodType, periodKey, today }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId || !(await canUserAccessAnalytics(ctx, userId))) {
      return { canAccess: false as const };
    }
    if (!isAnalyticsDay(today) || (periodType === "all"
      ? periodKey !== "all"
      : !isAnalyticsDay(periodKey) || periodKey > today
        || analyticsPeriod(periodType, periodKey).periodKey !== periodKey)) {
      throw new Error("Periodo de analíticas inválido.");
    }

    const period = { periodType, periodKey };
    const range = periodRange(period);
    const previous = periodType === "all"
      ? null
      : periodRange({ periodType, periodKey: shiftAnalyticsPeriod(period, -1) });

    const [current, previousTotals, models, agents, users, providers, chart, states] = await Promise.all([
      totals(ctx, range),
      previous ? totals(ctx, previous) : null,
      breakdown(ctx, "model", range, 8),
      breakdown(ctx, "agent", range, 8),
      breakdown(ctx, "user", range, 10),
      breakdown(ctx, "provider", range, 4),
      trend(ctx, period, today),
      ctx.db.query("llmUsageState").collect(),
    ]);

    const userRows = await Promise.all(users.rows.map(async ([entityId, metrics]) => {
      const normalized = normalizeUsageUserId(entityId);
      const id = normalized ? ctx.db.normalizeId("users", normalized) : null;
      const user = id ? await ctx.db.get(id) : null;
      return summarize(entityId, user?.name || user?.email || "Usuario sin nombre", metrics);
    }));
    const liveSince = states.find((state) => state.key === "liveSince");
    const backfill = states.filter((state) => state.key.startsWith("job:backfill"));
    const hasData = (await ctx.db.query("llmUsageRollups").first()) !== null;

    return {
      canAccess: true as const,
      hasData,
      summary: {
        ...current,
        previousCostUsd: previousTotals?.costUsd ?? null,
        averageCostPerCallUsd: current.calls ? current.costUsd / current.calls : 0,
        cacheRate: current.inputTokens ? current.cachedInputTokens / current.inputTokens : 0,
      },
      trend: chart,
      byModel: models.rows.map(([id, m]) => summarize(id, llmModelLabel(id), m)),
      byAgent: agents.rows.map(([id, m]) => summarize(id, llmAgentLabel(id), m)),
      byUser: userRows,
      byProvider: providers.rows.map(([id, m]) => summarize(id, providerLabels[id] ?? id, m)),
      othersCount: { models: models.others, agents: agents.others, users: users.others },
      tracking: {
        liveSince: liveSince?.key === "liveSince" ? analyticsDay(liveSince.at) : null,
        backfillDone: backfill.length > 0 && backfill.every((job) => "status" in job && job.status === "done"),
      },
    };
  },
});
