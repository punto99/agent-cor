import { clientConfig } from "../../config/tenant.config";

export function isTrelloEnabledForCorClientId(
  corClientId: number | null | undefined,
): corClientId is number {
  return (
    typeof corClientId === "number" &&
    clientConfig.ui.trelloPublishCorClientIds.includes(corClientId)
  );
}

export function getTrelloDisabledReason(corClientId: number | null | undefined) {
  return typeof corClientId === "number"
    ? `El cliente COR ${corClientId} no está habilitado para Trello.`
    : "La task no tiene cliente COR habilitado para Trello.";
}

export function resolvePanelTrelloState(task: {
  trelloCardId?: string | null;
  trelloSyncStatus?: string | null;
  corClientId?: number | null;
  source?: string | null;
}): "waiting" | "deferred" | "not_applicable" {
  if (task.trelloCardId) return "waiting";
  if (!isTrelloEnabledForCorClientId(task.corClientId)) return "not_applicable";
  if (task.trelloSyncStatus === "error") return "deferred";
  if (task.source !== "external" && task.trelloSyncStatus !== "syncing") return "deferred";
  return "waiting";
}
