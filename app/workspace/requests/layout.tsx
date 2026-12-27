"use client";

import { useEffect } from "react";
import { useQuery } from "convex/react";
import { useRouter } from "next/navigation";
import { api } from "@/convex/_generated/api";
import { WorkspaceContentLoader } from "@/app/components/LoadingScreen";

export default function RequestsLayout({ children }: { children: React.ReactNode }) {
  const profile = useQuery(api.data.userAccess.viewerAccessProfile);
  const router = useRouter();

  useEffect(() => {
    if (profile && (profile.kind !== "external" || !profile.canAccessExternalRequests)) {
      router.replace(profile.isAuthenticated ? "/workspace" : "/login");
    }
  }, [profile, router]);

  if (profile?.kind !== "external" || !profile.canAccessExternalRequests) {
    return <WorkspaceContentLoader />;
  }

  return (
    <div className="flex h-full flex-col overflow-hidden bg-background text-foreground">
      {children}
    </div>
  );
}
