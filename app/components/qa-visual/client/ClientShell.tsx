"use client";

import type { ReactNode } from "react";
import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { LoadingScreen } from "@/app/components/LoadingScreen";
import { QaWorkspace } from "@/app/components/qa-visual/QaWorkspace";

/**
 * Client portal frame: reuses the exact same WorkspaceLayout (sidebar + top header +
 * TopNavigation tabs) as the rest of external users.
 */
export function ClientShell({ children }: { children: ReactNode }) {
  const access = useQuery(api.qaVisual.clientPortal.campaigns);
  if (access === undefined) return <LoadingScreen />;

  return (
    <QaWorkspace>
      <div className="qa-visual h-full overflow-y-auto">
        <div className="workspace qa-portal min-h-full">
          {access.mode === "preview" && (
            <div className="flex items-center justify-end border-b border-border bg-card px-5 py-2">
              <span
                className="qa-chip tone-progress"
                title="Ves lo mismo que el cliente, sin poder comentar ni decidir"
              >
                Vista previa interna
              </span>
            </div>
          )}
          {access.mode === null ? (
            <div className="qa-portal-empty">
              <b>No tenés revisiones disponibles</b>
              <p>
                Si esperabas ver piezas, pedile a la agencia que te dé acceso a
                la revisión de piezas.
              </p>
            </div>
          ) : (
            children
          )}
        </div>
      </div>
    </QaWorkspace>
  );
}
