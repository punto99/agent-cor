import type { FunctionReturnType } from "convex/server";
import type { api } from "@/convex/_generated/api";

export type CostDashboard = Extract<
  FunctionReturnType<typeof api.data.llmUsage.getCostDashboard>,
  { canAccess: true }
>;
export type CostTrendPoint = CostDashboard["trend"]["items"][number];
export type CostListItem = CostDashboard["byModel"][number];

/**
 * Orden de apilado (de la base hacia arriba) y colores validados para claro/oscuro
 * (contraste ≥ 3:1 y separación para daltonismo). El texto nunca usa estos colores.
 */
export const costSeries = [
  {
    key: "outputCostUsd",
    label: "Output",
    description: "Respuesta y razonamiento",
    swatch: "bg-[#353be3] dark:bg-[#6d72ee]",
    fill: "fill-[#353be3] dark:fill-[#6d72ee]",
  },
  {
    key: "inputCostUsd",
    label: "Input",
    description: "Prompt sin caché",
    swatch: "bg-[#e18b09] dark:bg-[#d28e05]",
    fill: "fill-[#e18b09] dark:fill-[#d28e05]",
  },
  {
    key: "cachedCostUsd",
    label: "Caché",
    description: "Prompt leído de caché",
    swatch: "bg-[#00b894] dark:bg-[#00a888]",
    fill: "fill-[#00b894] dark:fill-[#00a888]",
  },
] as const;
