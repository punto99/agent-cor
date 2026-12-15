"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import {
  BarChart3,
  MessageSquare,
  LayoutDashboard,
  UserCog,
  UserPlus,
  Building2,
  ScanLine,
  Images,
} from "lucide-react";

/**
 * Navegación superior con tabs: Chat y Panel de Control.
 * Se muestra debajo del header en el WorkspaceLayout.
 */
export function TopNavigation() {
  const pathname = usePathname();
  const accessProfile = useQuery(api.data.userAccess.viewerAccessProfile);
  const analyticsAccess = useQuery(api.data.analytics.viewerCanAccessAnalytics);
  const internalUserAdminAccess = useQuery(
    api.data.internalUserAdmin.viewerCanAccessInternalUserAdmin,
  );
  const externalUserAdminAccess = useQuery(
    api.data.externalUserAdmin.viewerCanAccessExternalUserAdmin,
  );
  const isExternalUser = accessProfile?.kind === "external";
  // External users with pieceReview / pieceApproval also get the "Revisión de piezas" tab.
  const isPieceReviewer = isExternalUser && Boolean(accessProfile?.pieceRole);
  // Internal Delivery users lose the brief chat; everyone else (including external piece reviewers) keeps it.
  const canUseChat = accessProfile?.canUseChat !== false;

  const tabs = [
    {
      label: "Chat",
      href: "/workspace",
      icon: MessageSquare,
      isActive: pathname === "/workspace",
    },
    {
      label: "Panel de Control",
      href: "/workspace/control-panel",
      icon: LayoutDashboard,
      isActive: pathname === "/workspace/control-panel",
    },
    {
      label: "Mis tareas",
      href: "/workspace/requests",
      icon: LayoutDashboard,
      isActive: pathname.startsWith("/workspace/requests"),
    },
    {
      label: "Revisión de piezas",
      href: "/workspace/reviews",
      icon: Images,
      isActive: pathname.startsWith("/workspace/reviews"),
    },
    {
      label: "Usuarios",
      href: "/workspace/users",
      icon: UserCog,
      isActive: pathname === "/workspace/users",
    },
    {
      label: "Externos",
      href: "/workspace/external-users",
      icon: UserPlus,
      isActive: pathname === "/workspace/external-users",
    },
    {
      label: "Clientes",
      href: "/workspace/clients",
      icon: Building2,
      isActive: pathname === "/workspace/clients",
    },

    {
      label: "QA Visual",
      href: "/workspace/qa-visual",
      icon: ScanLine,
      isActive: pathname === "/workspace/qa-visual" || pathname.startsWith("/workspace/qa-visual/"),
    },
    {
      label: "Analíticas",
      href: "/workspace/analytics",
      icon: BarChart3,
      isActive: pathname === "/workspace/analytics",
    },
  ].filter((tab) => {
    if (tab.href === "/workspace") return canUseChat;
    if (tab.href === "/workspace/reviews") return isPieceReviewer;
    if (tab.href === "/workspace/qa-visual") {
      return accessProfile?.canAccessQaVisual === true;
    }
    if (tab.href === "/workspace/requests")
      return (
        isExternalUser && accessProfile?.canAccessExternalRequests === true
      );
    if (isExternalUser && tab.href === "/workspace/control-panel") return false;
    if (tab.href === "/workspace/control-panel")
      return accessProfile?.canAccessControlPanel !== false;
    if (tab.href === "/workspace/analytics") {
      return analyticsAccess?.canAccess === true;
    }
    if (tab.href === "/workspace/users") {
      return internalUserAdminAccess?.canAccess === true;
    }
    if (tab.href === "/workspace/external-users") {
      return externalUserAdminAccess?.canAccess === true;
    }
    if (tab.href === "/workspace/clients") {
      return internalUserAdminAccess?.canAccess === true;
    }
    return true;
  });

  return (
    <nav className="border-b border-border bg-card flex-shrink-0">
      <div className="flex items-center gap-1 px-4">
        {tabs.map((tab) => {
          const Icon = tab.icon;
          return (
            <Link
              key={tab.href}
              href={tab.href}
              className={`
                ${tab.href === "/workspace" || tab.href === "/workspace/requests" || tab.href === "/workspace/reviews" ? "flex" : "hidden md:flex"}
                relative items-center gap-2 px-4 py-3 text-sm font-medium transition-colors
                ${
                  tab.isActive
                    ? "text-primary"
                    : "text-muted-foreground hover:text-foreground"
                }
              `}
            >
              <Icon className="h-4 w-4" />
              {tab.label}
              {/* Active indicator */}
              {tab.isActive && (
                <span className="absolute bottom-0 left-0 right-0 h-0.5 bg-primary rounded-t-full" />
              )}
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
