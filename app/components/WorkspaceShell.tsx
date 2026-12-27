"use client";

import type { ReactNode } from "react";
import { usePathname } from "next/navigation";
import { WorkspaceLayout } from "@/app/components/WorkspaceLayout";
import { useWorkspace } from "@/app/contexts/WorkspaceContext";

export function WorkspaceShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const {
    threads,
    threadsStatus,
    loadMoreThreads,
    currentThreadId,
    handleSelectThread,
    handleNewThread,
  } = useWorkspace();

  return (
    <WorkspaceLayout
      sidebarDefaultOpen={pathname === "/workspace"}
      currentThreadId={currentThreadId}
      onSelectThread={handleSelectThread}
      onNewThread={handleNewThread}
      threads={threads}
      threadsStatus={threadsStatus}
      loadMoreThreads={loadMoreThreads}
    >
      {children}
    </WorkspaceLayout>
  );
}
