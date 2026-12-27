import { Suspense } from "react";
import { AnalyticsDashboard } from "@/app/components/analytics/AnalyticsDashboard";
import { WorkspaceContentLoader } from "@/app/components/LoadingScreen";

export default function AnalyticsPage() {
  return (
    <Suspense fallback={<WorkspaceContentLoader />}>
      <AnalyticsDashboard />
    </Suspense>
  );
}
