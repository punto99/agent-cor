import { ParentSize } from "@visx/responsive";
import { useTooltip } from "@visx/tooltip";
import { CalendarDays, CircleDollarSign } from "lucide-react";
import type { AnalyticsPeriodType } from "@/convex/analytics/calendar";
import { AnalyticsPanel } from "../AnalyticsPanel";
import {
  formatCompact,
  formatMonthYear,
  formatNumber,
  formatShortDate,
  formatShortMonth,
  formatUsd,
} from "../utils";
import { CostTrendChart } from "./CostTrendChart";
import { costSeries, type CostDashboard, type CostTrendPoint } from "./costSeries";

const tooltipWidth = 200;
const longDate = new Intl.DateTimeFormat("es-EC", {
  weekday: "short",
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});

export function CostTrendPanel({
  trend,
  periodType,
}: {
  trend: CostDashboard["trend"];
  periodType: AnalyticsPeriodType;
}) {
  const monthly = trend.unit === "month";
  const multipleYears = monthly
    && trend.items[0]?.periodKey.slice(0, 4) !== trend.items.at(-1)?.periodKey.slice(0, 4);
  const formatLabel = (key: string) => monthly
    ? multipleYears ? `${formatShortMonth(key)} ${key.slice(2, 4)}` : formatShortMonth(key)
    : formatShortDate(key);
  const formatDetailLabel = (key: string) => monthly
    ? formatMonthYear(key)
    : longDate.format(new Date(`${key}T00:00:00Z`));
  const title = monthly ? "Gasto mensual" : "Gasto diario";
  const subtitle = periodType === "day"
    ? "Últimos 14 días hasta la fecha elegida"
    : periodType === "all"
      ? "Desde el primer mes con consumo"
      : undefined;
  const {
    tooltipData, tooltipLeft = 0, tooltipTop = 0, tooltipOpen, showTooltip, hideTooltip,
  } = useTooltip<CostTrendPoint>();

  return (
    <AnalyticsPanel
      title={title}
      className="xl:col-span-2"
      icon={<CircleDollarSign className="h-4 w-4 text-primary" />}
    >
      {subtitle && <p className="-mt-2 mb-3 pl-6 text-xs text-muted-foreground">{subtitle}</p>}
      <div className="relative h-60">
        <ParentSize>
          {({ width }) => width > 0 ? (
            <CostTrendChart
              items={trend.items}
              width={width}
              height={240}
              formatLabel={formatLabel}
              formatDetailLabel={formatDetailLabel}
              minTickWidth={monthly ? (multipleYears ? 56 : 32) : 40}
              onTooltip={({ datum, left, top }) => showTooltip({
                tooltipData: datum,
                tooltipLeft: Math.max(0, Math.min(left - tooltipWidth / 2, width - tooltipWidth)),
                tooltipTop: top,
              })}
              onTooltipHide={hideTooltip}
            />
          ) : null}
        </ParentSize>

        {tooltipOpen && tooltipData && (
          <div
            role="tooltip"
            style={{ left: tooltipLeft, top: Math.max(tooltipTop, 96), width: tooltipWidth }}
            className="pointer-events-none absolute z-20 max-w-full -translate-y-full overflow-hidden rounded-lg border border-border bg-popover text-xs leading-tight text-popover-foreground shadow-lg"
          >
            <div className="flex items-center gap-1.5 border-b border-border bg-muted/40 px-2.5 py-1.5">
              <CalendarDays aria-hidden="true" className="size-3 shrink-0 text-primary" />
              <div className="font-semibold">{formatDetailLabel(tooltipData.periodKey)}</div>
            </div>
            <dl className="space-y-0.5 px-2.5 py-1">
              {[...costSeries].reverse().map(({ key, label, swatch }) => (
                <div key={key} className="flex items-center justify-between gap-3">
                  <dt className="flex items-center gap-1.5 text-muted-foreground">
                    <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${swatch}`} />
                    {label}
                  </dt>
                  <dd className="font-medium tabular-nums">{formatUsd(tooltipData[key])}</dd>
                </div>
              ))}
              <div className="flex items-center justify-between gap-3 pt-0.5 text-muted-foreground">
                <dt>Llamadas · tokens</dt>
                <dd className="tabular-nums">
                  {formatNumber(tooltipData.calls)} · {formatCompact(tooltipData.tokens)}
                </dd>
              </div>
            </dl>
            <div className="flex items-center justify-between gap-1.5 border-t border-border bg-primary/5 px-2.5 py-1.5 font-semibold">
              <span>Total</span>
              <span className="tabular-nums">{formatUsd(tooltipData.costUsd)}</span>
            </div>
          </div>
        )}
      </div>
      <ul className="mt-2 flex flex-wrap justify-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
        {costSeries.map(({ key, label, description, swatch }) => (
          <li key={key} className="flex items-center gap-1.5" title={description}>
            <span aria-hidden="true" className={`size-2.5 rounded-sm ${swatch}`} />
            {label}
          </li>
        ))}
      </ul>
    </AnalyticsPanel>
  );
}
