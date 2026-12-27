import type { ReactNode } from "react";
import { WorkspaceProvider } from "@/app/contexts/WorkspaceContext";
import { WorkspaceShell } from "@/app/components/WorkspaceShell";

export default function WorkspaceRouteLayout({
  children,
}: {
  children: ReactNode;
}) {
  return (
    <WorkspaceProvider>
      <WorkspaceShell>{children}</WorkspaceShell>
    </WorkspaceProvider>
  );
}
