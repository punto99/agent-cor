import type { KeyboardEvent } from "react";
import { Activity, Wallet } from "lucide-react";
import { analyticsTabs, type AnalyticsTab } from "./useAnalyticsDashboard";

const tabConfig: Record<AnalyticsTab, { label: string; icon: typeof Activity }> = {
  operacion: { label: "Operación", icon: Activity },
  gasto: { label: "Gasto de IA", icon: Wallet },
};

export function AnalyticsTabs({
  tab,
  onSelect,
}: {
  tab: AnalyticsTab;
  onSelect: (tab: AnalyticsTab) => void;
}) {
  function handleKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
    event.preventDefault();
    const index = analyticsTabs.indexOf(tab);
    const next = analyticsTabs[(index + (event.key === "ArrowRight" ? 1 : -1) + analyticsTabs.length) % analyticsTabs.length];
    onSelect(next);
    document.getElementById(`analytics-tab-${next}`)?.focus();
  }

  return (
    <div role="tablist" aria-label="Secciones de analíticas" className="flex gap-1 border-b border-border">
      {analyticsTabs.map((value) => {
        const { label, icon: Icon } = tabConfig[value];
        const selected = tab === value;
        return (
          <button
            key={value}
            id={`analytics-tab-${value}`}
            type="button"
            role="tab"
            aria-selected={selected}
            aria-controls={`analytics-panel-${value}`}
            tabIndex={selected ? 0 : -1}
            onClick={() => onSelect(value)}
            onKeyDown={handleKeyDown}
            className={`-mb-px flex items-center gap-2 border-b-2 px-3 py-2 text-sm font-medium transition-colors ${
              selected
                ? "border-primary text-foreground"
                : "border-transparent text-muted-foreground hover:text-foreground"
            }`}
          >
            <Icon aria-hidden="true" className="size-4" />
            {label}
          </button>
        );
      })}
    </div>
  );
}
