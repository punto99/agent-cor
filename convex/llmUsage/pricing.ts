/**
 * Precios públicos (USD por 1M de tokens, tier Standard) de los modelos que usa la plataforma.
 *
 * Fuentes consultadas el 2026-12-21:
 * - Gemini: https://aistudio.google.com/docs/pricing (3.8 Flash, 3.6 Flash, 3.1 Pro Preview) y
 *   https://cloud.google.com/gemini-enterprise-agent-platform/generative-ai/pricing (3.7 Flash y
 *   3.5 Flash, que ya no figuran en AI Studio). gemini-3-pro-preview se apagó el 2026-03-09 y ya
 *   no figura en ninguna página: se usa su precio de lanzamiento, idéntico al de 3.1 Pro Preview.
 * - OpenAI: https://developers.openai.com/api/docs/pricing
 *
 * Cómo se aplica a cada llamada:
 * - `inputTokens` del SDK ya incluye los cacheados → input normal = inputTokens - cachedInputTokens.
 * - `outputTokens` ya incluye los tokens de razonamiento, que se cobran a tarifa de output.
 * - Si el prompt supera `longContext.threshold`, TODA la llamada se cobra a la tarifa larga.
 * - El caché implícito no cobra almacenamiento; solo se paga la lectura a tarifa `cachedInput`.
 *
 * Si cambia un precio: agregar un nuevo tramo con `from` (fecha UTC) y, para recalcular lo ya
 * guardado, correr `llmUsage/maintenance:rebuild` desde el dashboard de Convex.
 */

export type LlmProvider = "google" | "openai";

type Rates = { input: number; cachedInput: number; output: number };
type PriceWindow = Rates & {
  /** Primer día (UTC, YYYY-MM-DD) en que rige este tramo. */
  from: string;
  longContext?: Rates & { threshold: number };
};
type ModelPricing = { provider: LlmProvider; label: string; windows: PriceWindow[] };

const geminiProPreview: PriceWindow = {
  from: "2025-01-01",
  input: 2, cachedInput: 0.2, output: 12,
  longContext: { threshold: 200_000, input: 4, cachedInput: 0.4, output: 18 },
};
// Flash 3.6 / 3.7 / 3.8: precio introductorio hasta el 31/12/2026, estándar desde el 1/1/2027.
const geminiFlashIntro: PriceWindow[] = [
  { from: "2025-01-01", input: 0.75, cachedInput: 0.075, output: 3.75 },
  { from: "2027-01-01", input: 1.5, cachedInput: 0.15, output: 7.5 },
];

export const llmModelPricing: Record<string, ModelPricing> = {
  "gemini-3-pro-preview": { provider: "google", label: "Gemini 3 Pro Preview", windows: [geminiProPreview] },
  "gemini-3.1-pro-preview": { provider: "google", label: "Gemini 3.1 Pro Preview", windows: [geminiProPreview] },
  "gemini-3.5-flash": {
    provider: "google", label: "Gemini 3.5 Flash",
    windows: [{ from: "2025-01-01", input: 1.5, cachedInput: 0.15, output: 9 }],
  },
  "gemini-3.6-flash": { provider: "google", label: "Gemini 3.6 Flash", windows: geminiFlashIntro },
  "gemini-3.7-flash": { provider: "google", label: "Gemini 3.7 Flash", windows: geminiFlashIntro },
  "gemini-3.8-flash": { provider: "google", label: "Gemini 3.8 Flash", windows: geminiFlashIntro },
  "gemini-helium": {
    provider: "google", label: "Gemini Helium",
    windows: [{ from: "2025-01-01", input: 1.5, cachedInput: 0.075, output: 7.5 }],
  },
  "gpt-5.2": {
    provider: "openai", label: "GPT-5.2",
    windows: [{ from: "2025-01-01", input: 1.75, cachedInput: 0.175, output: 14 }],
  },
  "gpt-5.5": {
    provider: "openai", label: "GPT-5.5",
    windows: [{
      from: "2025-01-01", input: 5, cachedInput: 0.5, output: 30,
      longContext: { threshold: 272_000, input: 10, cachedInput: 1, output: 45 },
    }],
  },
  "gpt-6-luna": {
    provider: "openai", label: "GPT-6 Luna",
    windows: [{
      from: "2025-01-01", input: 0.1, cachedInput: 0.01, output: 0.5,
      longContext: { threshold: 272_000, input: 0.2, cachedInput: 0.02, output: 0.75 },
    }],
  },
};

export function llmModelLabel(model: string) {
  return llmModelPricing[model]?.label ?? model;
}

export type LlmTokenUsage = {
  /** Tokens de entrada totales, incluidos los cacheados. */
  inputTokens: number;
  cachedInputTokens: number;
  /** Tokens de salida totales, incluido el razonamiento. */
  outputTokens: number;
  reasoningTokens: number;
};

export type LlmCost = {
  priced: boolean;
  inputCostUsd: number;
  cachedCostUsd: number;
  outputCostUsd: number;
  costUsd: number;
};

export function computeLlmCost(model: string, occurredAt: number, usage: LlmTokenUsage): LlmCost {
  const pricing = llmModelPricing[model];
  const day = new Date(occurredAt).toISOString().slice(0, 10);
  const window = pricing?.windows.filter((w) => w.from <= day).at(-1);
  if (!window) {
    return { priced: false, inputCostUsd: 0, cachedCostUsd: 0, outputCostUsd: 0, costUsd: 0 };
  }
  const rates = window.longContext && usage.inputTokens > window.longContext.threshold
    ? window.longContext
    : window;
  const cached = Math.min(usage.cachedInputTokens, usage.inputTokens);
  const inputCostUsd = ((usage.inputTokens - cached) * rates.input) / 1e6;
  const cachedCostUsd = (cached * rates.cachedInput) / 1e6;
  const outputCostUsd = (usage.outputTokens * rates.output) / 1e6;
  return {
    priced: true,
    inputCostUsd,
    cachedCostUsd,
    outputCostUsd,
    costUsd: inputCostUsd + cachedCostUsd + outputCostUsd,
  };
}

/**
 * Hasta este cambio, el componente agent guardaba en cada mensaje el modelo configurado en el
 * agente (Gemini) aunque la respuesta viniera del fallback de OpenAI. El proveedor real se ve en
 * `providerMetadata`; el modelo de fallback se deduce de la fecha según el historial de
 * convex/lib/llmFallback.ts.
 */
const openaiFallbackHistory = [
  { until: Date.parse("2026-05-20T16:48:37Z"), model: "gpt-5.2" },
  { until: Date.parse("2026-11-15T15:23:34Z"), model: "gpt-5.5" },
  { until: Number.POSITIVE_INFINITY, model: "gpt-6-luna" },
];

export function historicalOpenAIFallbackModel(occurredAt: number) {
  return openaiFallbackHistory.find(({ until }) => occurredAt < until)!.model;
}

export function providerFromMetadata(
  providerMetadata: Record<string, unknown> | undefined | null,
  fallback: LlmProvider,
): LlmProvider {
  if (providerMetadata?.openai) return "openai";
  if (providerMetadata?.google) return "google";
  return fallback;
}

export function providerFromModel(model: string): LlmProvider {
  return model.startsWith("gpt-") || /^o\d/.test(model) ? "openai" : "google";
}
