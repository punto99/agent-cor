import { agentConfig } from "../lib/serverConfig";

/**
 * Nombres con los que se agrupa el gasto de las llamadas que no pasan por un Agent del
 * componente (los agentes usan su propio `name` de convex/lib/serverConfig.ts).
 */
export const llmUsageAgentNames = {
  threadTitle: "Títulos de conversación",
  externalBriefReview: "Supervisor de brief externo",
  qaVisualReview: "QA Visual · Revisión de piezas",
  qaVisualCsvRepair: "QA Visual · Revisión de mapeo",
  qaVisualCopies: "QA Visual · Copies de Drive",
  qaVisualAssistant: "QA Visual · Asistente de campaña",
} as const;

const agentDisplayLabels: Record<string, string> = {
  [agentConfig.brief.name]: "Brief Interno",
  [agentConfig.externalBrief.name]: "Brief Clientes Externos",
};

/** Etiqueta visible en el panel de Gasto Por Agente (sin modificar lo guardado en rollups). */
export function llmAgentLabel(agentName: string): string {
  return agentDisplayLabels[agentName] ?? agentName;
}
