"use client";

import { useEffect, useRef, useState } from "react";
import { useQuery } from "convex/react";
import { useSearchParams } from "next/navigation";
import { api } from "@/convex/_generated/api";
import { useWorkspaceTabState } from "@/app/contexts/WorkspaceContext";
import {
  analyticsDay,
  analyticsFirstDay,
  analyticsPeriod,
  analyticsPeriodTypes,
  isAnalyticsDay,
  type AnalyticsPeriodType,
} from "@/convex/analytics/calendar";

export const analyticsTabs = ["operacion", "gasto"] as const;
export type AnalyticsTab = (typeof analyticsTabs)[number];

export function useAnalyticsDashboard() {
  const searchParams = useSearchParams();
  const [savedState, setSavedState] = useWorkspaceTabState("analytics");
  const didSyncInitialUrlRef = useRef(false);

  const urlTab = analyticsTabs.find((value) => value === searchParams.get("tab"));
  const urlPeriodType = analyticsPeriodTypes.find(
    (type) => type === searchParams.get("period"),
  );
  const urlDate = searchParams.get("date");

  const hasExplicitUrlParams = Boolean(urlTab || urlPeriodType || urlDate);
  const tab: AnalyticsTab = urlTab ?? (hasExplicitUrlParams ? "operacion" : savedState.tab);
  const [today, setToday] = useState(() => analyticsDay(Date.now()));
  const periodType: AnalyticsPeriodType =
    urlPeriodType ?? (hasExplicitUrlParams ? "all" : savedState.periodType);
  const date = urlDate ?? (hasExplicitUrlParams ? null : savedState.date);

  // Sync restored tab state to the URL on initial mount when entering /workspace/analytics
  // without explicit query params, or persist explicit query params into tab state.
  useEffect(() => {
    if (didSyncInitialUrlRef.current) return;
    didSyncInitialUrlRef.current = true;

    if (hasExplicitUrlParams) {
      setSavedState({ tab, periodType, date });
      return;
    }

    if (
      savedState.tab !== "operacion" ||
      savedState.periodType !== "all" ||
      savedState.date
    ) {
      const url = new URL(window.location.href);
      if (savedState.tab !== "operacion") url.searchParams.set("tab", savedState.tab);
      if (savedState.periodType !== "all") {
        url.searchParams.set("period", savedState.periodType);
        if (savedState.date) url.searchParams.set("date", savedState.date);
      }
      window.history.replaceState(null, "", url);
    }
  }, [hasExplicitUrlParams, tab, periodType, date, savedState, setSavedState]);
  const selectedDay =
    date && isAnalyticsDay(date) && date <= today ? date : today;
  const anchor =
    selectedDay < analyticsFirstDay ? analyticsFirstDay : selectedDay;
  const period = analyticsPeriod(periodType, anchor);
  const analyticsAccess = useQuery(api.data.analytics.viewerCanAccessAnalytics);
  const viewerId = analyticsAccess?.canAccess
    ? analyticsAccess.userId
    : undefined;
  const periodAnalytics = useQuery(
    api.data.analytics.getPeriodDashboard,
    analyticsAccess?.canAccess && tab === "operacion" ? { ...period, today } : "skip",
  );
  const loadingBackfill =
    periodAnalytics?.canAccess === true && !periodAnalytics.ready;
  const legacyAnalytics = useQuery(
    api.data.analytics.getDashboard,
    loadingBackfill ? {} : "skip",
  );
  const currentAnalytics =
    periodAnalytics?.canAccess && periodAnalytics.ready
      ? periodAnalytics
      : undefined;
  const [lastPeriod, setLastPeriod] = useState<{
    analytics: NonNullable<typeof currentAnalytics>;
    periodType: AnalyticsPeriodType;
    viewerId: string;
  }>();
  const previousPeriod =
    periodAnalytics === undefined &&
    viewerId &&
    lastPeriod?.viewerId === viewerId
      ? lastPeriod
      : undefined;
  const analytics =
    currentAnalytics ?? previousPeriod?.analytics ?? legacyAnalytics;
  const displayedPeriodType = previousPeriod?.periodType ?? periodType;

  useEffect(() => {
    if (currentAnalytics && viewerId) {
      setLastPeriod({ analytics: currentAnalytics, periodType, viewerId });
    }
  }, [currentAnalytics, periodType, viewerId]);

  useEffect(() => {
    const refreshDay = () => setToday(analyticsDay(Date.now()));
    const timer = window.setInterval(refreshDay, 30_000);
    window.addEventListener("focus", refreshDay);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", refreshDay);
    };
  }, []);

  function selectTab(next: AnalyticsTab) {
    setSavedState({ tab: next });
    const url = new URL(window.location.href);
    if (next === "operacion") url.searchParams.delete("tab");
    else url.searchParams.set("tab", next);
    window.history.replaceState(null, "", url);
  }

  function selectPeriod(type: AnalyticsPeriodType, day: string) {
    if (!isAnalyticsDay(day) || day < analyticsFirstDay || day > today) return;
    setSavedState({ periodType: type, date: type === "all" ? null : day });
    const url = new URL(window.location.href);
    if (type === "all") {
      url.searchParams.delete("period");
      url.searchParams.delete("date");
    } else {
      url.searchParams.set("period", type);
      url.searchParams.set("date", day);
    }
    window.history.replaceState(null, "", url);
  }

  return {
    analyticsAccess,
    tab,
    selectTab,
    analytics,
    displayedPeriodType,
    loadingBackfill,
    isUpdatingPeriod: Boolean(previousPeriod),
    period,
    anchor,
    today,
    selectPeriod,
  };
}
