import { useMemo } from "react";
import { AxisBottom, AxisLeft } from "@visx/axis";
import { Group } from "@visx/group";
import { scaleBand, scaleLinear } from "@visx/scale";
import { EmptyState } from "../AnalyticsPanel";
import { formatUsd } from "../utils";
import { costSeries, type CostTrendPoint } from "./costSeries";

const SEGMENT_GAP = 2;

export function CostTrendChart({
  items,
  width,
  height,
  formatLabel,
  formatDetailLabel,
  minTickWidth,
  onTooltip,
  onTooltipHide,
}: {
  items: CostTrendPoint[];
  width: number;
  height: number;
  formatLabel: (key: string) => string;
  formatDetailLabel: (key: string) => string;
  minTickWidth: number;
  onTooltip: (args: { datum: CostTrendPoint; left: number; top: number }) => void;
  onTooltipHide: () => void;
}) {
  const margin = { top: 12, right: 12, bottom: 32, left: 56 };
  const innerWidth = Math.max(width - margin.left - margin.right, 0);
  const innerHeight = Math.max(height - margin.top - margin.bottom, 0);
  const maxCost = Math.max(...items.map((item) => item.costUsd), 0);
  const xScale = useMemo(
    () => scaleBand<string>({
      domain: items.map((item) => item.periodKey),
      padding: 0.28,
      range: [0, innerWidth],
    }),
    [innerWidth, items],
  );
  const yScale = useMemo(
    () => scaleLinear<number>({
      domain: [0, maxCost > 0 ? maxCost : 1],
      nice: true,
      range: [innerHeight, 0],
    }),
    [innerHeight, maxCost],
  );
  const yTicks = yScale.ticks(4);
  const tickStride = Math.ceil(minTickWidth / Math.max(xScale.step(), 1));
  const tickValues = tickStride > 1
    ? items.filter((_, index) => (items.length - 1 - index) % tickStride === 0).map((item) => item.periodKey)
    : undefined;

  if (items.length === 0 || maxCost <= 0) {
    return <EmptyState />;
  }

  return (
    <svg height={height} width={width}>
      <Group left={margin.left} top={margin.top}>
        {yTicks.map((tick) => (
          <line
            key={tick}
            x1={0}
            x2={innerWidth}
            y1={yScale(tick)}
            y2={yScale(tick)}
            stroke="hsl(var(--border))"
            strokeDasharray="3 4"
            strokeOpacity={0.75}
          />
        ))}
        <AxisLeft
          hideAxisLine
          hideTicks
          scale={yScale}
          tickValues={yTicks}
          tickFormat={(value) => formatUsd(Number(value))}
          tickLabelProps={() => ({
            fill: "hsl(var(--muted-foreground))",
            fontSize: 11,
            textAnchor: "end",
            dy: "0.32em",
            dx: "-0.35em",
          })}
        />
        <AxisBottom
          hideAxisLine
          hideTicks
          scale={xScale}
          top={innerHeight}
          tickFormat={formatLabel}
          tickValues={tickValues}
          tickLabelProps={() => ({
            fill: "hsl(var(--muted-foreground))",
            fontSize: 11,
            textAnchor: "middle",
            dy: "0.7em",
          })}
        />

        {items.map((item) => {
          const bandX = xScale(item.periodKey) ?? 0;
          const bandWidth = xScale.bandwidth();
          const barWidth = Math.min(bandWidth, 72);
          const barX = bandX + (bandWidth - barWidth) / 2;
          const totalHeight = item.costUsd > 0 ? Math.max(innerHeight - yScale(item.costUsd), 3) : 0;
          const barTop = innerHeight - totalHeight;
          const showTooltip = () =>
            onTooltip({
              datum: item,
              left: margin.left + barX + barWidth / 2,
              top: margin.top + barTop - 8,
            });
          let base = innerHeight;
          const segments = costSeries.map((series) => {
            const value = item[series.key];
            const segmentHeight = item.costUsd > 0 ? totalHeight * (value / item.costUsd) : 0;
            const y = base - segmentHeight;
            base = y;
            return { series, y, height: segmentHeight };
          }).filter((segment) => segment.height > 0);

          return (
            <g
              key={item.periodKey}
              tabIndex={0}
              role="img"
              aria-label={`${formatDetailLabel(item.periodKey)}: ${formatUsd(item.costUsd)} en ${item.calls} llamadas`}
              onBlur={onTooltipHide}
              onFocus={showTooltip}
              onMouseLeave={onTooltipHide}
              onMouseMove={showTooltip}
            >
              {/* Zona de hover más grande que la barra, también en periodos sin gasto. */}
              <rect x={barX} y={0} width={barWidth} height={innerHeight} fill="transparent" />
              {segments.map(({ series, y, height: segmentHeight }, index) => {
                // 2px de separación entre segmentos cuando hay espacio; solo la punta va redondeada.
                const gap = totalHeight >= segments.length * 4 && index > 0 ? SEGMENT_GAP : 0;
                const clampedHeight = Math.min(Math.max(segmentHeight - gap, 0.5), innerHeight - y);
                return (
                  <path
                    key={series.key}
                    d={barPath(barX, y, barWidth, clampedHeight, index === segments.length - 1 ? 4 : 0)}
                    className={series.fill}
                  />
                );
              })}
            </g>
          );
        })}
      </Group>
    </svg>
  );
}

function barPath(x: number, y: number, width: number, height: number, radius: number) {
  const r = Math.min(radius, width / 2, height);
  return [
    `M${x},${y + height}`,
    `V${y + r}`,
    r ? `Q${x},${y} ${x + r},${y}` : "",
    `H${x + width - r}`,
    r ? `Q${x + width},${y} ${x + width},${y + r}` : "",
    `V${y + height}`,
    "Z",
  ].join("");
}
