"use client";

import boardStyles from "../../components/board/BoardLayout.module.css";
import { Suspense, useCallback, useMemo, useRef, useState, useEffect } from "react";
import { useMutation, useQuery } from "convex/react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { api } from "@/convex/_generated/api";
import { useWorkspaceTabState } from "../../contexts/WorkspaceContext";
import { InternalTasksBoard } from "../../components/control-panel/InternalTasksBoard";
import { isTaskInCOR } from "../../components/control-panel/internalBoard";
import { ControlPanelHeader } from "../../components/control-panel/ControlPanelHeader";
import { ControlPanelSidebar } from "../../components/control-panel/ControlPanelSidebar";
import { ControlPanelTaskSections } from "../../components/control-panel/ControlPanelTaskSections";
import { ControlPanelToast } from "../../components/control-panel/ControlPanelToast";
import { TaskDetailDialog } from "../../components/control-panel/TaskDetailDialog";
import type {
  ControlPanelClient,
  ControlPanelPublicationTab,
  ControlPanelToastState,
  ControlPanelView,
  FullTask,
} from "../../components/control-panel/types";
import { getTaskUpdatedAt } from "../../components/control-panel/utils";
import { WorkspaceContentLoader } from "../../components/LoadingScreen";

const PANEL_PROJECT_PAGE_SIZE = 10;
const PANEL_TASK_PAGE_SIZE = 10;

export default function ControlPanelPage() {
  const access = useQuery(api.data.userAccess.viewerAccessProfile);
  const router = useRouter();
  // Delivery users (and external piece reviewers) do not use the control panel.
  const restricted = access?.kind === "internal" && access.canAccessControlPanel === false;
  useEffect(() => {
    if (restricted) router.replace("/workspace/qa-visual");
  }, [restricted, router]);
  if (restricted) return <WorkspaceContentLoader />;
  return <Suspense fallback={<WorkspaceContentLoader />}><ControlPanelContent /></Suspense>;
}

function ControlPanelContent() {
  const params = useSearchParams();
  const pathname = usePathname();
  const taskId = params.get("taskId");
  const router = useRouter();
  const [tabState, setTabState] = useWorkspaceTabState("controlPanel");
  const {
    statusFilter,
    clientSearch,
    selectedClientId,
    selectedBrandId,
    viewMode,
    publicationTab,
    expandedProjectIds,
    isUnpublishedSectionOpen,
    visibleUnpublishedLimit,
    visiblePublishedProjectLimit,
  } = tabState;

  const setStatusFilter = useCallback(
    (value: string | undefined) => setTabState({ statusFilter: value }),
    [setTabState],
  );
  const setClientSearch = useCallback(
    (value: string) => setTabState({ clientSearch: value }),
    [setTabState],
  );
  const setSelectedClientId = useCallback(
    (value: string | null) =>
      setTabState((prev) =>
        prev.selectedClientId === value
          ? prev
          : { ...prev, selectedClientId: value, selectedBrandId: null },
      ),
    [setTabState],
  );
  const setSelectedBrandId = useCallback(
    (value: string | null) => setTabState({ selectedBrandId: value }),
    [setTabState],
  );
  const setViewMode = useCallback(
    (value: ControlPanelView) => setTabState({ viewMode: value }),
    [setTabState],
  );
  const setPublicationTab = useCallback(
    (value: ControlPanelPublicationTab) => setTabState({ publicationTab: value }),
    [setTabState],
  );
  const setExpandedProjectIds = useCallback(
    (updater: (current: Set<string>) => Set<string>) =>
      setTabState((prev) => ({
        ...prev,
        expandedProjectIds: updater(prev.expandedProjectIds),
      })),
    [setTabState],
  );
  const setIsUnpublishedSectionOpen = useCallback(
    (value: boolean | ((current: boolean) => boolean)) =>
      setTabState((prev) => ({
        ...prev,
        isUnpublishedSectionOpen:
          typeof value === "function"
            ? value(prev.isUnpublishedSectionOpen)
            : value,
      })),
    [setTabState],
  );
  const setVisibleUnpublishedLimit = useCallback(
    (value: number | ((current: number) => number)) =>
      setTabState((prev) => ({
        ...prev,
        visibleUnpublishedLimit:
          typeof value === "function"
            ? value(prev.visibleUnpublishedLimit)
            : value,
      })),
    [setTabState],
  );
  const setVisiblePublishedProjectLimit = useCallback(
    (value: number | ((current: number) => number)) =>
      setTabState((prev) => ({
        ...prev,
        visiblePublishedProjectLimit:
          typeof value === "function"
            ? value(prev.visiblePublishedProjectLimit)
            : value,
      })),
    [setTabState],
  );

  const openTask = (task: FullTask) => {
    const next = new URLSearchParams(params.toString());
    next.set("taskId", String(task._id));
    router.push(`${pathname}?${next}`, { scroll: false });
  };
  const closeTask = () => {
    const next = new URLSearchParams(params.toString());
    next.delete("taskId");
    next.delete("tab");
    router.replace(`${pathname}${next.size ? `?${next}` : ""}`, { scroll: false });
  };
  const [toast, setToast] = useState<ControlPanelToastState | null>(null);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 5000);
    return () => clearTimeout(timer);
  }, [toast]);

  const accessProfile = useQuery(api.data.userAccess.viewerAccessProfile);
  const preferences = useQuery(api.data.preferences.getUserPreferences) as
    | { controlPanelView?: ControlPanelView }
    | null
    | undefined;
  const setControlPanelView = useMutation(
    api.data.preferences.setControlPanelView,
  );

  useEffect(() => {
    if (accessProfile?.kind === "external") {
      router.replace("/workspace");
    }
  }, [accessProfile?.kind, router]);

  useEffect(() => {
    if (preferences === undefined) return;
    // Default to board, including legacy list preferences while that option is hidden.
    setViewMode(preferences?.controlPanelView === "cards" ? "cards" : "board");
  }, [preferences?.controlPanelView, preferences]);

  const handlePublishResult = (result: {
    success: boolean;
    message: string;
  }) => {
    setToast({
      type: result.success ? "success" : "error",
      message: result.message,
    });
  };

  const panelClients = useQuery(api.data.controlPanel.listMyClientProjects, {
    status: statusFilter,
  }) as ControlPanelClient[] | undefined;

  const taskFromPanel = useMemo(
    () =>
      taskId
        ? panelClients
            ?.flatMap((entry) => entry.projects)
            .flatMap((group) => group.tasks)
            .find((task) => String(task._id) === taskId)
        : undefined,
    [panelClients, taskId],
  );
  // Only fetch a single task when the URL points to one filtered out of `panelClients`.
  const needsFallbackTask = Boolean(
    taskId && panelClients !== undefined && !taskFromPanel,
  );
  const fallbackTask = useQuery(
    api.data.controlPanel.getMyControlPanelTask,
    needsFallbackTask && taskId ? { taskId } : "skip",
  ) as FullTask | null | undefined;
  const selectedTask = taskFromPanel ?? fallbackTask ?? undefined;
  const isLoadingSelectedTask =
    panelClients === undefined ||
    (needsFallbackTask && fallbackTask === undefined);

  const visibleClients = useMemo(() => {
    if (!panelClients) return [];
    const search = clientSearch.trim().toLowerCase();
    if (!search) return panelClients;
    return panelClients.filter(
      (entry) =>
        entry.client.name.toLowerCase().includes(search) ||
        entry.client.nomenclature?.toLowerCase().includes(search),
    );
  }, [panelClients, clientSearch]);

  const selectedClient = useMemo(() => {
    if (visibleClients.length === 0) return null;
    return (
      visibleClients.find(
        (entry) => String(entry.client._id) === selectedClientId,
      ) ?? visibleClients[0]
    );
  }, [visibleClients, selectedClientId]);

  const filteredProjects = useMemo(() => {
    if (!selectedClient) return [];
    const projects = selectedBrandId
      ? selectedClient.projects
          .map(({ project, tasks }) => ({
            project,
            tasks: tasks.filter(
              (task) => String(task.clientBrandId) === selectedBrandId,
            ),
          }))
          .filter(({ tasks }) => tasks.length > 0)
      : selectedClient.projects;

    return projects.map(({ project, tasks }) => ({
      project,
      tasks: [...tasks].sort((a, b) => b._creationTime - a._creationTime),
    }));
  }, [selectedClient, selectedBrandId]);

  const unpublishedTasks = useMemo(
    () =>
      filteredProjects
        .flatMap(({ tasks }) => tasks)
        .filter((task) => !isTaskInCOR(task))
        .sort((a, b) => getTaskUpdatedAt(b) - getTaskUpdatedAt(a)),
    [filteredProjects],
  );

  const publishedProjectGroups = useMemo(
    () =>
      filteredProjects
        .map(({ project, tasks }) => ({
          project,
          tasks: tasks.filter((task) => isTaskInCOR(task)),
        }))
        .filter(({ tasks }) => tasks.length > 0),
    [filteredProjects],
  );

  const publishedTaskCount = useMemo(
    () =>
      publishedProjectGroups.reduce(
        (total, projectGroup) => total + projectGroup.tasks.length,
        0,
      ),
    [publishedProjectGroups],
  );

  const visibleUnpublishedTasks = useMemo(
    () => unpublishedTasks.slice(0, visibleUnpublishedLimit),
    [unpublishedTasks, visibleUnpublishedLimit],
  );

  const visiblePublishedProjectGroups = useMemo(
    () => publishedProjectGroups.slice(0, visiblePublishedProjectLimit),
    [publishedProjectGroups, visiblePublishedProjectLimit],
  );

  const filteredTaskCount = useMemo(
    () =>
      filteredProjects.reduce(
        (total, projectGroup) => total + projectGroup.tasks.length,
        0,
      ),
    [filteredProjects],
  );

  const showUnpublishedSection =
    publicationTab !== "cor" && unpublishedTasks.length > 0;
  const showPublishedSection =
    publicationTab !== "unpublished" && publishedProjectGroups.length > 0;
  const hasVisibleTasksForTab = showUnpublishedSection || showPublishedSection;

  const didMountFiltersRef = useRef(false);
  useEffect(() => {
    if (!didMountFiltersRef.current) {
      didMountFiltersRef.current = true;
      return;
    }
    setVisibleUnpublishedLimit(PANEL_TASK_PAGE_SIZE);
    setVisiblePublishedProjectLimit(PANEL_PROJECT_PAGE_SIZE);
  }, [
    selectedClientId,
    selectedBrandId,
    statusFilter,
    publicationTab,
    setVisibleUnpublishedLimit,
    setVisiblePublishedProjectLimit,
  ]);

  useEffect(() => {
    if (panelClients === undefined) return;
    setExpandedProjectIds((current) => {
      const next = new Set<string>();
      for (const { project } of publishedProjectGroups) {
        const projectId = String(project._id);
        if (current.has(projectId) || next.size === 0) {
          next.add(projectId);
        }
      }
      return next;
    });
  }, [panelClients, publishedProjectGroups, setExpandedProjectIds]);

  useEffect(() => {
    if (panelClients === undefined) return;
    if (panelClients.length === 0) {
      setSelectedClientId(null);
      return;
    }

    const hasSelected = panelClients.some(
      (entry) => String(entry.client._id) === selectedClientId,
    );
    if (!hasSelected) setSelectedClientId(String(panelClients[0].client._id));
  }, [panelClients, selectedClientId, setSelectedClientId]);

  useEffect(() => {
    if (!selectedClient || !selectedBrandId) return;
    const brandStillVisible = selectedClient.brands.some(
      (brand) => String(brand._id) === selectedBrandId,
    );
    if (!brandStillVisible) setSelectedBrandId(null);
  }, [selectedClient, selectedBrandId, setSelectedBrandId]);

  const handleViewModeChange = async (nextViewMode: ControlPanelView) => {
    if (nextViewMode === viewMode) return;
    setViewMode(nextViewMode);
    try {
      await setControlPanelView({ view: nextViewMode });
    } catch (error) {
      console.error("Error saving control panel view:", error);
    }
  };

  const toggleProjectExpanded = (projectId: string) => {
    setExpandedProjectIds((current) => {
      const next = new Set(current);
      if (next.has(projectId)) {
        next.delete(projectId);
      } else {
        next.add(projectId);
      }
      return next;
    });
  };

  if (accessProfile === undefined) {
    return <WorkspaceContentLoader />;
  }

  if (accessProfile.kind === "external") {
    return <WorkspaceContentLoader />;
  }

  return (
    <div className="relative h-full">
      <div className="h-full flex flex-col bg-background">
        <div className="flex-1 min-h-0 grid grid-cols-[220px_minmax(0,1fr)] bg-background">
          <ControlPanelSidebar
            panelClients={panelClients}
            visibleClients={visibleClients}
            selectedClient={selectedClient}
            clientSearch={clientSearch}
            onClientSearchChange={setClientSearch}
            onSelectClient={setSelectedClientId}
          />

          <section data-board-theme={viewMode === "board" ? "" : undefined} className={`${viewMode === "board" ? boardStyles.page : ""} min-h-0 min-w-0 overflow-hidden`}>
            {!panelClients ? (
              <div className="flex items-center justify-center h-full">
                <div className="animate-pulse text-muted-foreground">
                  Cargando panel...
                </div>
              </div>
            ) : !selectedClient ? (
              <div className="flex flex-col items-center justify-center h-full text-center">
                <h3 className="text-lg font-medium text-foreground mb-2">
                  No hay tareas aún
                </h3>
                <p className="text-sm text-muted-foreground max-w-xs">
                  Las tareas aparecerán aquí cuando exista trabajo para tus
                  clientes autorizados.
                </p>
              </div>
            ) : (
              <div className="flex h-full min-h-0 flex-col p-4">
                <div className={viewMode === "board" ? boardStyles.controls : undefined}><ControlPanelHeader
                  selectedClient={selectedClient}
                  selectedBrandId={selectedBrandId}
                  statusFilter={statusFilter}
                  viewMode={viewMode}
                  publicationTab={publicationTab}
                  filteredTaskCount={filteredTaskCount}
                  publishedTaskCount={publishedTaskCount}
                  unpublishedTaskCount={unpublishedTasks.length}
                  onSelectedBrandChange={setSelectedBrandId}
                  onStatusFilterChange={setStatusFilter}
                  onViewModeChange={handleViewModeChange}
                  onPublicationTabChange={setPublicationTab}
                /></div>

                {viewMode === "board" ? <InternalTasksBoard projects={filteredProjects} publicationTab={publicationTab} onSelectTask={openTask} /> : <div className="min-h-0 overflow-y-auto"><ControlPanelTaskSections
                  filteredProjectsLength={filteredProjects.length}
                  hasVisibleTasksForTab={hasVisibleTasksForTab}
                  showUnpublishedSection={showUnpublishedSection}
                  showPublishedSection={showPublishedSection}
                  viewMode={viewMode}
                  unpublishedTasks={visibleUnpublishedTasks}
                  unpublishedTotalCount={unpublishedTasks.length}
                  hasMoreUnpublishedTasks={
                    visibleUnpublishedTasks.length < unpublishedTasks.length
                  }
                  onLoadMoreUnpublishedTasks={() =>
                    setVisibleUnpublishedLimit(
                      (limit) => limit + PANEL_TASK_PAGE_SIZE,
                    )
                  }
                  publishedProjectGroups={visiblePublishedProjectGroups}
                  publishedProjectTotalCount={publishedProjectGroups.length}
                  publishedTaskCount={publishedTaskCount}
                  hasMorePublishedProjects={
                    visiblePublishedProjectGroups.length <
                    publishedProjectGroups.length
                  }
                  onLoadMorePublishedProjects={() =>
                    setVisiblePublishedProjectLimit(
                      (limit) => limit + PANEL_PROJECT_PAGE_SIZE,
                    )
                  }
                  isUnpublishedSectionOpen={isUnpublishedSectionOpen}
                  expandedProjectIds={expandedProjectIds}
                  onToggleUnpublishedSection={() =>
                    setIsUnpublishedSectionOpen((open) => !open)
                  }
                  onToggleProjectExpanded={toggleProjectExpanded}
                  onSelectTask={openTask}
                /></div>}
              </div>
            )}
          </section>
        </div>
      </div>

      {taskId && !selectedTask && (
        <div role="status" className="absolute bottom-6 right-6 z-50 max-w-sm rounded-xl border border-border bg-card p-4 text-sm shadow-lg">
          <p>{isLoadingSelectedTask ? "Cargando tarea…" : "Esta tarea no está disponible o no tenés permiso para verla."}</p>
          <button type="button" onClick={closeTask} className="mt-2 text-primary hover:underline">Volver al panel</button>
        </div>
      )}
      {selectedTask && (
        <TaskDetailDialog
          key={selectedTask._id}
          task={selectedTask}
          onClose={closeTask}
          onPublishResult={handlePublishResult}
        />
      )}

      {toast && (
        <ControlPanelToast toast={toast} onClose={() => setToast(null)} />
      )}
    </div>
  );
}
