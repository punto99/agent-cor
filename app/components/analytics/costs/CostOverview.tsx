import type { ComponentType, ReactNode } from "react";
import { useQuery } from "convex/react";
import {
  ArrowDownRight,
  ArrowUpRight,
  Bot,
  Boxes,
  Cpu,
  DatabaseZap,
  Info,
  MessageSquareText,
  Users,
  Wallet,
} from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { AnalyticsPeriod } from "@/convex/analytics/calendar";
import { AnalyticsPanel } from "../AnalyticsPanel";
import {
  formatCompact,
  formatDate,
  formatNumber,
  formatPercent,
  formatUsd,
} from "../utils";
import { CostBarList } from "./CostBarList";
import { CostTrendPanel } from "./CostTrendPanel";
import { costSeries, type CostDashboard } from "./costSeries";

const previousLabels: Record<AnalyticsPeriod["periodType"], string> = {
  day: "el día anterior",
  week: "la semana anterior",
  month: "el mes anterior",
  year: "el año anterior",
  all: "",
};

export function CostOverview({
  period,
  today,
}: {
  period: AnalyticsPeriod;
  today: string;
}) {
  const costs = useQuery(api.data.llmUsage.getCostDashboard, {
    ...period,
    today,
  });

  if (costs === undefined) {
    return (
      <div
        className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4"
        aria-busy="true"
      >
        {Array.from({ length: 4 }, (_, index) => (
          <div
            key={index}
            className="h-[118px] animate-pulse rounded-lg border border-border bg-muted/40"
          />
        ))}
      </div>
    );
  }
  if (!costs.canAccess) return null;
  if (!costs.hasData) {
    return (
      <div className="rounded-lg border border-dashed border-border bg-card p-8 text-center">
        <Wallet
          aria-hidden="true"
          className="mx-auto mb-3 size-8 text-muted-foreground"
        />
        <h2 className="text-sm font-semibold text-foreground">
          Todavía no hay consumo registrado
        </h2>
      </div>
    );
  }

  return <CostContent costs={costs} period={period} />;
}

function CostContent({
  costs,
  period,
}: {
  costs: CostDashboard;
  period: AnalyticsPeriod;
}) {
  const { summary } = costs;
  const promptTokens = summary.inputTokens;
  const change =
    summary.previousCostUsd && summary.previousCostUsd > 0
      ? (summary.costUsd - summary.previousCostUsd) / summary.previousCostUsd
      : null;
  const unpriced = summary.unpricedCalls;

  return (
    <>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <CostMetricCard
          title="Gasto estimado"
          value={formatUsd(summary.costUsd)}
          icon={Wallet}
          detail={
            period.periodType === "all" ? (
              "Todo el histórico registrado"
            ) : change === null ? (
              `Sin gasto en ${previousLabels[period.periodType]}`
            ) : (
              <span className="inline-flex items-center gap-1">
                {change >= 0 ? (
                  <ArrowUpRight aria-hidden="true" className="size-3.5" />
                ) : (
                  <ArrowDownRight aria-hidden="true" className="size-3.5" />
                )}
                {change >= 0 ? "+" : "−"}
                {formatPercent(Math.abs(change))} vs{" "}
                {previousLabels[period.periodType]} (
                {formatUsd(summary.previousCostUsd ?? 0)})
              </span>
            )
          }
        />
        <CostMetricCard
          title="Llamadas al modelo"
          value={formatNumber(summary.calls)}
          icon={MessageSquareText}
          detail={`${formatUsd(summary.averageCostPerCallUsd, true)} promedio por llamada`}
        />
        <CostMetricCard
          title="Tokens de entrada"
          value={formatCompact(promptTokens)}
          icon={DatabaseZap}
          detail={`${formatPercent(summary.cacheRate)} leído de caché (${formatCompact(summary.cachedInputTokens)})`}
        />
        <CostMetricCard
          title="Tokens de salida"
          value={formatCompact(summary.outputTokens)}
          icon={Cpu}
          detail={`${formatCompact(summary.reasoningTokens)} de razonamiento`}
        />
      </div>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
        <CostTrendPanel trend={costs.trend} periodType={period.periodType} />
        <AnalyticsPanel
          title="Composición Del Gasto"
          icon={<Boxes className="h-4 w-4 text-primary" />}
        >
          <CostComposition costs={costs} />
        </AnalyticsPanel>
      </div>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <AnalyticsPanel
          title="Gasto Por Modelo"
          icon={<Cpu className="h-4 w-4 text-primary" />}
        >
          <CostBarList
            items={costs.byModel}
            total={summary.costUsd}
            others={costs.othersCount.models}
          />
        </AnalyticsPanel>
        <AnalyticsPanel
          title="Gasto Por Agente"
          icon={<Bot className="h-4 w-4 text-primary" />}
        >
          <CostBarList
            items={costs.byAgent}
            total={summary.costUsd}
            others={costs.othersCount.agents}
          />
        </AnalyticsPanel>
      </div>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
        <AnalyticsPanel
          title="Gasto Por Usuario"
          className="xl:col-span-2"
          icon={<Users className="h-4 w-4 text-primary" />}
        >
          <CostBarList
            items={costs.byUser}
            total={summary.costUsd}
            others={costs.othersCount.users}
          />
          <p className="mt-3 text-xs text-muted-foreground">
            Atribuido al dueño del chat, la evaluación o la acción de QA Visual.
            Los procesos sin usuario (como títulos automáticos) no aparecen
            aquí.
          </p>
        </AnalyticsPanel>
        <AnalyticsPanel title="Proveedor">
          <CostBarList items={costs.byProvider} total={summary.costUsd} />
          <p className="mt-3 text-xs text-muted-foreground">
            OpenAI solo responde cuando Gemini falla o está deshabilitado.
          </p>
        </AnalyticsPanel>
      </div>

      <div className="flex gap-2 text-xs text-muted-foreground">
        <Info aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
        <p>
          Costo estimado con los precios públicos de Google y OpenAI (tier
          Standard, en USD), aplicados por llamada según la fecha. No incluye
          impuestos, créditos ni descuentos de la factura.
          {costs.tracking.liveSince
            ? costs.tracking.backfillDone
              ? ` Registro en vivo desde el ${formatDate(costs.tracking.liveSince)}; lo anterior proviene del histórico de mensajes.`
              : ` Registro en vivo desde el ${formatDate(costs.tracking.liveSince)}. El histórico previo todavía no se cargó (backfill pendiente).`
            : " Datos cargados desde el histórico de mensajes."}
          {unpriced > 0 &&
            ` ${formatNumber(unpriced)} llamadas usaron un modelo sin precio cargado y suman $0.`}
        </p>
      </div>
    </>
  );
}

function CostComposition({ costs }: { costs: CostDashboard }) {
  const { summary } = costs;
  const rows = [...costSeries].map((series) => ({
    ...series,
    cost: summary[series.key],
    tokens:
      series.key === "outputCostUsd"
        ? summary.outputTokens
        : series.key === "inputCostUsd"
          ? Math.max(summary.inputTokens - summary.cachedInputTokens, 0)
          : summary.cachedInputTokens,
  }));

  return (
    <div className="space-y-4">
      <div
        className="flex h-3 gap-0.5 overflow-hidden rounded-full bg-muted"
        role="img"
        aria-label={rows
          .map((row) => `${row.label}: ${formatUsd(row.cost)}`)
          .join(", ")}
      >
        {rows.map(
          (row) =>
            row.cost > 0 && (
              <div
                key={row.key}
                className={row.swatch}
                style={{
                  width: `${(row.cost / Math.max(summary.costUsd, Number.EPSILON)) * 100}%`,
                }}
              />
            ),
        )}
      </div>
      <dl className="space-y-3">
        {rows.map((row) => (
          <div
            key={row.key}
            className="flex items-start justify-between gap-3 text-xs"
          >
            <dt className="flex min-w-0 items-start gap-2">
              <span
                aria-hidden="true"
                className={`mt-0.5 size-2.5 shrink-0 rounded-sm ${row.swatch}`}
              />
              <span className="min-w-0">
                <span className="block text-foreground">{row.label}</span>
                <span className="block text-muted-foreground">
                  {row.description} · {formatCompact(row.tokens)} tokens
                </span>
              </span>
            </dt>
            <dd className="shrink-0 text-right tabular-nums">
              <span className="block font-medium text-foreground">
                {formatUsd(row.cost)}
              </span>
              <span className="block text-muted-foreground">
                {summary.costUsd > 0
                  ? formatPercent(row.cost / summary.costUsd)
                  : "—"}
              </span>
            </dd>
          </div>
        ))}
      </dl>
      <p className="rounded-md border border-border bg-muted/30 p-3 text-xs text-muted-foreground">
        Los tokens leídos de caché cuestan cerca de un 10% del input normal. El
        razonamiento del modelo se cobra como output.
      </p>
    </div>
  );
}

function CostMetricCard({
  title,
  value,
  detail,
  icon: Icon,
}: {
  title: string;
  value: string;
  detail: ReactNode;
  icon: ComponentType<{ className?: string }>;
}) {
  return (
    <div className="rounded-lg border border-border bg-card p-4">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-sm text-muted-foreground">{title}</div>
          <div className="mt-1 truncate text-2xl font-semibold tabular-nums text-foreground">
            {value}
          </div>
        </div>
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
          <Icon className="h-5 w-5" />
        </div>
      </div>
      <div className="mt-3 text-xs text-muted-foreground">{detail}</div>
    </div>
  );
}
