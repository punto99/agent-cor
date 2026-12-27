"use client";

import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { usePathname, useRouter } from "next/navigation";
import { useMutation, usePaginatedQuery, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type {
  ControlPanelPublicationTab,
  ControlPanelView,
} from "@/app/components/control-panel/types";
import type {
  InternalUser,
  InternalUserStatus,
} from "@/app/lib/internalUsers";
import type { AnalyticsPeriodType } from "@/convex/analytics/calendar";

export interface WorkspaceThread {
  _id: string;
  threadId: string;
  title?: string;
  updatedAt: number;
}

export type WorkspaceThreadsStatus =
  | "LoadingFirstPage"
  | "CanLoadMore"
  | "LoadingMore"
  | "Exhausted";

export interface ControlPanelTabState {
  statusFilter: string | undefined;
  clientSearch: string;
  selectedClientId: string | null;
  selectedBrandId: string | null;
  viewMode: ControlPanelView;
  publicationTab: ControlPanelPublicationTab;
  expandedProjectIds: Set<string>;
  isUnpublishedSectionOpen: boolean;
  visibleUnpublishedLimit: number;
  visiblePublishedProjectLimit: number;
}

export interface UsersTabState {
  search: string;
  userStatus: InternalUserStatus;
  selectedUserId: InternalUser["_id"] | null;
}

export interface ExternalUsersTabState {
  search: string;
  selectedUserId: string | null;
  categorySearch: string;
  showAssignedOnly: boolean;
}

export interface ClientsTabState {
  search: string;
}

export interface QaVisualTabState {
  tab: "active" | "archived" | "trashed";
}

export interface AnalyticsTabState {
  tab: "operacion" | "gasto";
  periodType: AnalyticsPeriodType;
  date: string | null;
}

export interface RequestsTabState {
  search: string;
  client: string;
  brand: string;
  subBrand: string;
}

export interface WorkspaceTabStates {
  controlPanel: ControlPanelTabState;
  users: UsersTabState;
  externalUsers: ExternalUsersTabState;
  clients: ClientsTabState;
  qaVisual: QaVisualTabState;
  analytics: AnalyticsTabState;
  requests: RequestsTabState;
}

export type TabStateUpdater<T> = Partial<T> | ((prev: T) => T);

const INITIAL_TAB_STATES: WorkspaceTabStates = {
  controlPanel: {
    statusFilter: undefined,
    clientSearch: "",
    selectedClientId: null,
    selectedBrandId: null,
    viewMode: "board",
    publicationTab: "all",
    expandedProjectIds: new Set<string>(),
    isUnpublishedSectionOpen: true,
    visibleUnpublishedLimit: 10,
    visiblePublishedProjectLimit: 10,
  },
  users: {
    search: "",
    userStatus: "active",
    selectedUserId: null,
  },
  externalUsers: {
    search: "",
    selectedUserId: null,
    categorySearch: "",
    showAssignedOnly: false,
  },
  clients: {
    search: "",
  },
  qaVisual: {
    tab: "active",
  },
  analytics: {
    tab: "operacion",
    periodType: "all",
    date: null,
  },
  requests: {
    search: "",
    client: "",
    brand: "",
    subBrand: "",
  },
};

interface WorkspaceContextValue {
  threads: WorkspaceThread[];
  threadsStatus: WorkspaceThreadsStatus;
  loadMoreThreads: (numItems: number) => void;
  currentThreadId: string | null;
  setCurrentThreadId: (threadId: string | null) => void;
  setExtraThread: (thread: WorkspaceThread | null) => void;
  handleSelectThread: (threadId: string) => void;
  handleNewThread: () => Promise<void>;
  tabStates: WorkspaceTabStates;
  updateTabState: <K extends keyof WorkspaceTabStates>(
    key: K,
    updater: TabStateUpdater<WorkspaceTabStates[K]>,
  ) => void;
}

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null);

export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const access = useQuery(api.data.userAccess.viewerAccessProfile);
  const canUseChat =
    access?.isAuthenticated === true && access.canUseChat === true;

  const {
    results: rawThreads,
    status: threadsStatus,
    loadMore: loadMoreThreads,
  } = usePaginatedQuery(
    api.messaging.threads.getMyThreads,
    canUseChat ? {} : "skip",
    { initialNumItems: 20 },
  );

  const [currentThreadId, setCurrentThreadId] = useState<string | null>(null);
  const [extraThread, setExtraThread] = useState<WorkspaceThread | null>(null);
  const [tabStates, setTabStates] =
    useState<WorkspaceTabStates>(INITIAL_TAB_STATES);

  const createThread = useMutation(api.messaging.threads.createThread);
  const hasMessages = useQuery(
    api.messaging.threads.hasThreadMessages,
    canUseChat && currentThreadId ? { threadId: currentThreadId } : "skip",
  );

  const threads = useMemo(() => {
    if (
      extraThread &&
      !rawThreads.some((thread) => thread.threadId === extraThread.threadId)
    ) {
      return [extraThread, ...rawThreads];
    }
    return rawThreads;
  }, [extraThread, rawThreads]);

  const handleSelectThread = useCallback(
    (threadId: string) => {
      setCurrentThreadId(threadId);
      if (pathname !== "/workspace") {
        router.push("/workspace");
      }
    },
    [pathname, router],
  );

  const handleNewThread = useCallback(async () => {
    if (hasMessages === false && currentThreadId) {
      if (pathname !== "/workspace") {
        router.push("/workspace");
      }
      return;
    }

    const newThreadId = await createThread({
      title: `Nuevo chat • ${new Date().toLocaleString()}`,
    });
    setCurrentThreadId(newThreadId);
    if (pathname !== "/workspace") {
      router.push("/workspace");
    }
  }, [createThread, currentThreadId, hasMessages, pathname, router]);

  const updateTabState = useCallback(
    <K extends keyof WorkspaceTabStates>(
      key: K,
      updater: TabStateUpdater<WorkspaceTabStates[K]>,
    ) => {
      setTabStates((prev) => {
        const current = prev[key];
        const next =
          typeof updater === "function"
            ? updater(current)
            : { ...current, ...updater };
        if (next === current) return prev;
        return { ...prev, [key]: next };
      });
    },
    [],
  );

  const value = useMemo<WorkspaceContextValue>(
    () => ({
      threads,
      threadsStatus,
      loadMoreThreads,
      currentThreadId,
      setCurrentThreadId,
      setExtraThread,
      handleSelectThread,
      handleNewThread,
      tabStates,
      updateTabState,
    }),
    [
      threads,
      threadsStatus,
      loadMoreThreads,
      currentThreadId,
      handleSelectThread,
      handleNewThread,
      tabStates,
      updateTabState,
    ],
  );

  return (
    <WorkspaceContext.Provider value={value}>
      {children}
    </WorkspaceContext.Provider>
  );
}

export function useWorkspace() {
  const ctx = useContext(WorkspaceContext);
  if (!ctx) {
    throw new Error("useWorkspace must be used within WorkspaceProvider");
  }
  return ctx;
}

export function useWorkspaceTabState<K extends keyof WorkspaceTabStates>(
  key: K,
): [
  WorkspaceTabStates[K],
  (updater: TabStateUpdater<WorkspaceTabStates[K]>) => void,
] {
  const { tabStates, updateTabState } = useWorkspace();
  const setState = useCallback(
    (updater: TabStateUpdater<WorkspaceTabStates[K]>) => {
      updateTabState(key, updater);
    },
    [key, updateTabState],
  );
  return [tabStates[key], setState];
}
