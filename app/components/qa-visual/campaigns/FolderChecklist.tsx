import { useState } from "react";
import {
  AlertCircle,
  Check,
  FolderOpen,
  Info,
  X,
} from "lucide-react";
import type { FunctionReturnType } from "convex/server";
import type { api } from "@/convex/_generated/api";

export type FolderInspection = FunctionReturnType<
  typeof api.qaVisual.campaignRegistration.inspect
>;
export type SourceSelection = {
  excelFileId?: string;
  csvFileId?: string;
  copiesFileId?: string;
  resourcesFolderId?: string;
  editablesFolderId?: string;
  deploymentFolderId?: string;
  copiesFolderId?: string;
};

type Role = "RECURSOS" | "EDITABLES" | "DESPLIEGUE" | "COPIES";
const roles: Record<
  Role,
  {
    folderKey:
      | "resourcesFolderId"
      | "editablesFolderId"
      | "deploymentFolderId"
      | "copiesFolderId";
    fileKey?: "excelFileId" | "csvFileId" | "copiesFileId";
    label: string;
    names: string;
    optional?: boolean;
  }
> = {
  RECURSOS: {
    folderKey: "resourcesFolderId",
    fileKey: "excelFileId",
    label: "Carpeta de la matriz Excel",
    names: "RECURSOS",
  },
  EDITABLES: {
    folderKey: "editablesFolderId",
    fileKey: "csvFileId",
    label: "Carpeta del CSV de producción",
    names: "EDITABLES",
  },
  DESPLIEGUE: {
    folderKey: "deploymentFolderId",
    label: "Carpeta de las piezas",
    names: "DESPLIEGUE o VISUALES",
  },
  COPIES: {
    folderKey: "copiesFolderId",
    fileKey: "copiesFileId",
    label: "Carpeta de Copies (opcional)",
    names: "COPIES",
    optional: true,
  },
};
const isRole = (key: string): key is Role => key in roles;

export function FolderChecklist({
  inspection,
  selection,
  disabled,
  onSelect,
}: {
  inspection: Extract<FolderInspection, { folder: unknown }>;
  selection: SourceSelection;
  disabled: boolean;
  onSelect: (selection: SourceSelection) => void;
}) {
  const [changing, setChanging] = useState<Role[]>([]);
  const order = [
    "folder",
    "RECURSOS",
    "EDITABLES",
    "DESPLIEGUE",
    "COPIES",
    "duplicates",
    "ignored",
  ];

  function chooseFolder(role: Role, folderId: string) {
    const { folderKey, fileKey } = roles[role];
    const next = { ...selection };
    if (folderId) next[folderKey] = folderId;
    else delete next[folderKey];
    // Files are chosen again inside the new folder.
    if (fileKey) delete next[fileKey];
    onSelect(next);
  }

  return (
    <ul className="qc-checklist" aria-label="Resultado de la verificación">
      {[...inspection.checks]
        .sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key))
        .map((check) => {
          const Icon =
            check.status === "ok"
              ? Check
              : check.status === "missing"
                ? X
                : check.status === "choose"
                  ? AlertCircle
                  : Info;
          const role = isRole(check.key) ? check.key : null;
          const source = role ? roles[role].fileKey : undefined;
          const candidates =
            source === "excelFileId"
              ? inspection.matrices
              : source === "csvFileId"
                ? inspection.csvs
                : source === "copiesFileId"
                  ? (inspection.copiesDocs ?? [])
                  : [];
          const showFolder =
            role &&
            (!["ok", "info"].includes(check.status) ||
              Boolean(selection[roles[role].folderKey]) ||
              changing.includes(role));
          return (
            <li key={check.key} className="qc-check">
              <span className={`qc-check-icon ${check.status}`}>
                <Icon size={14} aria-hidden />
              </span>
              <div className="qc-check-text">
                <strong>{check.title}</strong>
                {check.detail && <p>{check.detail}</p>}
              </div>
              {role && (
                <div className="qc-check-controls">
                  {showFolder && (
                    <label className="qc-control">
                      <span>Carpeta</span>
                      <select
                        aria-label={roles[role].label}
                        value={selection[roles[role].folderKey] ?? ""}
                        disabled={disabled}
                        onChange={(event) =>
                          chooseFolder(role, event.target.value)
                        }
                      >
                        <option value="">
                          Buscar por nombre ({roles[role].names})
                        </option>
                        {inspection.folders.map((folder) => (
                          <option key={folder.id} value={folder.id}>
                            {folder.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  {source &&
                    (candidates.length > 1 || check.status === "choose") &&
                    candidates.length > 0 && (
                      <label className="qc-control">
                        <span>
                          {source === "excelFileId"
                            ? "Matriz"
                            : source === "csvFileId"
                              ? "CSV"
                              : "Copies"}{" "}
                          · {candidates.length}{" "}
                          {candidates.length === 1 ? "archivo" : "archivos"}
                        </span>
                        <select
                          aria-label={
                            source === "excelFileId"
                              ? "Matriz del cliente"
                              : source === "csvFileId"
                                ? "CSV de producción"
                                : "Documento de copies"
                          }
                          value={selection[source] ?? ""}
                          disabled={disabled}
                          onChange={(event) => {
                            const next = { ...selection };
                            if (event.target.value)
                              next[source] = event.target.value;
                            else delete next[source];
                            onSelect(next);
                          }}
                        >
                          <option
                            value=""
                            disabled={source !== "copiesFileId"}
                          >
                            {source === "copiesFileId"
                              ? "Sin documento (opcional)"
                              : `Elegí ${source === "excelFileId" ? "una matriz" : "un CSV"}…`}
                          </option>
                          {candidates.map((file) => (
                            <option key={file.id} value={file.id}>
                              {file.name}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                  {!showFolder && (
                    <button
                      type="button"
                      className="qc-link-button"
                      disabled={disabled}
                      onClick={() => setChanging([...changing, role])}
                    >
                      <FolderOpen size={12} aria-hidden />
                      Usar otra carpeta
                    </button>
                  )}
                </div>
              )}
            </li>
          );
        })}
    </ul>
  );
}
