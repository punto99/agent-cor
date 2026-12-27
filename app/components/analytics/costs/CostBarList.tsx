import { EmptyState } from "../AnalyticsPanel";
import { formatCompact, formatNumber, formatPercent, formatUsd } from "../utils";
import type { CostListItem } from "./costSeries";

/** Ranking por gasto: barra relativa al mayor, monto y participación sobre el total del periodo. */
export function CostBarList({
  items,
  total,
  others = 0,
}: {
  items: CostListItem[];
  total: number;
  others?: number;
}) {
  const max = Math.max(...items.map((item) => item.costUsd), 0);
  if (items.length === 0) return <EmptyState />;

  return (
    <div className="space-y-3">
      {items.map((item) => {
        const width = max > 0 && item.costUsd > 0 ? Math.max((item.costUsd / max) * 100, 2) : 0;
        return (
          <div key={item.key}>
            <div className="mb-1 flex items-baseline justify-between gap-3 text-xs">
              <span className="truncate text-foreground" title={item.label}>{item.label}</span>
              <span className="shrink-0 tabular-nums">
                <span className="font-medium text-foreground">{formatUsd(item.costUsd)}</span>
                {total > 0 && (
                  <span className="ml-1.5 text-muted-foreground">{formatPercent(item.costUsd / total)}</span>
                )}
              </span>
            </div>
            <div className="h-2 overflow-hidden rounded-full bg-muted">
              <div className="h-full rounded-full bg-primary" style={{ width: `${width}%` }} />
            </div>
            <div className="mt-1 text-[11px] text-muted-foreground">
              {formatNumber(item.calls)} {item.calls === 1 ? "llamada" : "llamadas"} · {formatCompact(item.tokens)} tokens
              {item.unpricedCalls > 0 && ` · ${formatNumber(item.unpricedCalls)} sin precio`}
            </div>
          </div>
        );
      })}
      {others > 0 && (
        <p className="text-xs text-muted-foreground">
          y {others} más con menor gasto.
        </p>
      )}
    </div>
  );
}
