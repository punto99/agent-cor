"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { analyticsPeriod } from "@/convex/analytics/calendar";
import { WorkspaceContentLoader } from "../LoadingScreen";
import { AnalyticsOverview } from "./AnalyticsOverview";
import { AnalyticsPeriodPicker } from "./AnalyticsPeriodPicker";
import { AnalyticsTabs } from "./AnalyticsTabs";
import { CostOverview } from "./costs/CostOverview";
import { useAnalyticsDashboard } from "./useAnalyticsDashboard";

export function AnalyticsDashboard() {
  const router = useRouter();
  const {
    analyticsAccess,
    tab,
    selectTab,
    analytics,
    displayedPeriodType,
    loadingBackfill,
    isUpdatingPeriod,
    period,
    anchor,
    today,
    selectPeriod,
  } = useAnalyticsDashboard();

  useEffect(() => {
    if (analyticsAccess && !analyticsAccess.canAccess) {
      router.replace("/workspace");
    }
  }, [analyticsAccess, router]);

  const costsTab = tab === "gasto";
  if (
    analyticsAccess === undefined ||
    !analyticsAccess.canAccess ||
    (!costsTab && (analytics === undefined || !analytics.canAccess))
  ) {
    return <WorkspaceContentLoader />;
  }
  // El gasto no depende de la carga inicial de analíticas operativas.
  const periodLocked = !costsTab && loadingBackfill;

  return (
    <div className="h-full overflow-y-auto bg-background">
        <div className="p-6 space-y-6 max-w-7xl">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="min-w-0 grow basis-64">
              <h1 className="text-2xl font-semibold text-foreground">
                Analíticas
              </h1>
              <p
                className="mt-1 truncate text-sm text-muted-foreground"
                role="status"
              >
                {costsTab
                  ? "Gasto estimado en modelos de IA por periodo, modelo, agente y usuario."
                  : isUpdatingPeriod
                    ? "Actualizando periodo…"
                    : "Vista operativa de proyectos, tasks, COR y evaluaciones."}
              </p>
            </div>
            <AnalyticsPeriodPicker
              period={periodLocked ? analyticsPeriod("all", today) : period}
              anchor={anchor}
              today={today}
              disabled={periodLocked}
              onSelect={selectPeriod}
            />
          </div>
          <AnalyticsTabs tab={tab} onSelect={selectTab} />
          {periodLocked && (
            <p
              id="analytics-period-status"
              className="text-xs text-muted-foreground"
            >
              Estás viendo Histórico. La carga inicial de analíticas habilitará
              los demás periodos.
            </p>
          )}

          {costsTab ? (
            <div
              role="tabpanel"
              id="analytics-panel-gasto"
              aria-labelledby="analytics-tab-gasto"
              className="space-y-6"
            >
              <CostOverview period={period} today={today} />
            </div>
          ) : analytics?.canAccess ? (
            <div
              role="tabpanel"
              id="analytics-panel-operacion"
              aria-labelledby="analytics-tab-operacion"
              className="space-y-6"
            >
              <AnalyticsOverview
                analytics={analytics}
                periodType={displayedPeriodType}
                loadingBackfill={loadingBackfill}
                onSelectYear={(yearStart) => selectPeriod("year", yearStart)}
              />
            </div>
          ) : null}
        </div>
      </div>
  );
}
