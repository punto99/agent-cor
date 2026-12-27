import {
  Agent,
  getThreadMetadata,
  listUIMessages,
  saveMessage,
} from "@convex-dev/agent";
import { getAuthUserId } from "@convex-dev/auth/server";
import { generateText } from "ai";
import { llmUsageAgentNames } from "../llmUsage/labels";
import { recordLlmUsage } from "../llmUsage/track";
import { v } from "convex/values";
import { components, internal } from "../_generated/api";
import { action, internalQuery, query, type QueryCtx } from "../_generated/server";
import { requireQaViewer } from "./access";

/**
 * A Delivery user only reads and continues its own assistant threads (they describe campaigns
 * of its clients). super_admin keeps the previous behavior.
 */
async function requireAssistantThread(ctx: QueryCtx, threadId: string) {
  const viewer = await requireQaViewer(ctx);
  if (!viewer.scope) return;
  const thread = await getThreadMetadata(ctx, components.agent, { threadId }).catch(
    () => null,
  );
  // Threads store the auth subject ("userId|session"); the user is its first part.
  if (String(thread?.userId ?? "").split("|")[0] !== String(viewer.userId))
    throw new Error("Acceso denegado");
}

export const canUseAssistantThread = internalQuery({
  args: { threadId: v.string() },
  handler: async (ctx, { threadId }) => {
    await requireAssistantThread(ctx, threadId);
    return true;
  },
});
import { qaAssistant, qaOpenAI } from "./qaModels";

export const CAMPAIGN_ASSISTANT_INSTRUCTIONS = `Sos el asistente de QA Visual. Ayudás a personas de marketing, cuentas y diseño (no técnicas) a entender qué encontró QA Visual en la carpeta de Google Drive de su campaña y cómo resolver cualquier problema antes de analizar las piezas.

Reglas de estilo y claridad:
- Hablá en español claro, directo y cercano, sin tecnicismos.
- Conservá el término «ID_PIEZA» cuando hables de esa columna del CSV (el equipo la conoce por ese nombre).
- No uses palabras técnicas como «MD5», «hash», «JSON», «parser», «recursivo», «endpoint», «backend» ni menciones nombres de modelos de IA. En su lugar decí cosas como «copia idéntica», «versiones distintas del mismo archivo», «subcarpetas» o «la IA».
- Basate estrictamente en los datos del bloque <diagnostico_campana>. Nunca inventes archivos, cantidades ni problemas que no figuren ahí.
- Diferenciá siempre con claridad:
  1) Qué se puede resolver directamente desde QA Visual (por ejemplo: elegir una carpeta o archivo en Fuentes, aceptar propuestas de ID_PIEZA, confirmar con «Son lo mismo» que dos nombres de formato significan lo mismo, o excluir piezas puntuales).
  2) Qué requiere un cambio en Google Drive (por ejemplo: subir imágenes que faltan, borrar o revisar una copia vieja cuando dos subcarpetas tienen versiones distintas del mismo archivo, o agregar filas que faltan en el CSV).
- Aclará cuando haga falta que la matriz del cliente nunca se modifica y que nada se escribe en el CSV de Drive hasta que el usuario confirme en «Aplicar al CSV».
- Cuando el usuario consulte sobre una pieza o diferencia específica entre el archivo, el CSV y la matriz (por ejemplo a través del bloque «piezaEnFoco» en <diagnostico_campana>):
  1) Contrastá siempre el nombre del archivo y sus medidas contra los datos de la fila del CSV y todos los pedidos candidatos de la matriz. El nombre del archivo suele indicar la plataforma, canal y formato reales de la pieza.
  2) Distinguí con claridad cuándo conviene aprobar una equivalencia («Son lo mismo», sin modificar el CSV) —solo cuando el valor del CSV y el de la matriz nombran el mismo concepto con distinta escritura o abreviación— frente a cuándo conviene corregir el CSV («Cambiar el CSV a …») —cuando falta un dato o está cargado con un concepto equivocado.
  3) Prestá atención a las equivalencias ya aprobadas en la campaña: una equivalencia global puede hacer que una fila con un dato mal cargado parezca coincidir con un pedido de otra plataforma o canal. Si detectás eso, explicalo en lenguaje simple e indicá que use «No es este pedido» para elegir el pedido coherente con el archivo y corregir el dato equivocado en el CSV.
  4) Nunca recomiendes aprobar «Son lo mismo» entre conceptos distintos (como dos plataformas distintas, dos canales distintos o formatos de naturaleza diferente) ni cambiar plataforma/canal en el CSV si contradice al nombre del archivo.
- Respuestas breves, ordenadas y accionables: priorizá lo que destraba el análisis primero.`;

const SUMMARY_PROMPT =
  "Hacé un resumen claro y breve (máximo 5 puntos) de cómo está esta campaña según el diagnóstico actual: qué fuentes se encontraron, si hay subcarpetas o archivos repetidos a tener en cuenta, y qué conviene resolver primero para poder analizar las piezas.";

export function buildAssistantSystemPrompt(context: string) {
  const safeContext = context.trim().slice(0, 24_000);
  return `${CAMPAIGN_ASSISTANT_INSTRUCTIONS}\n\n<diagnostico_campana>\n${safeContext}\n</diagnostico_campana>`;
}

export const qaCampaignAssistant = new Agent(components.agent, {
  name: "Asistente de campaña QA Visual",
  languageModel: qaAssistant.model,
  instructions: CAMPAIGN_ASSISTANT_INSTRUCTIONS,
  maxSteps: 1,
  contextOptions: {
    recentMessages: 24,
  },
});

/**
 * Generates either the initial plain-language campaign summary (when `question` is omitted)
 * or answers a follow-up question from the user, persisted in a @convex-dev/agent thread.
 */
export const ask = action({
  args: {
    threadId: v.optional(v.string()),
    campaignName: v.optional(v.string()),
    question: v.optional(v.string()),
    context: v.string(),
  },
  handler: async (
    ctx,
    { threadId, campaignName, question, context },
  ): Promise<{ threadId: string; reply: string }> => {
    await ctx.runQuery(internal.qaVisual.access.viewerIsQaAdmin, {});
    if (threadId)
      await ctx.runQuery(internal.qaVisual.campaignAssistant.canUseAssistantThread, {
        threadId,
      });
    const identity = await ctx.auth.getUserIdentity();
    const userId = (await getAuthUserId(ctx)) ?? identity?.subject?.split("|")[0];
    const prompt = question?.trim() || SUMMARY_PROMPT;
    if (prompt.length > 2000) {
      throw new Error(
        "La consulta es demasiado larga (máximo 2000 caracteres).",
      );
    }
    const system = buildAssistantSystemPrompt(context);

    let activeThreadId = threadId;
    if (!activeThreadId) {
      const created = await qaCampaignAssistant.createThread(ctx, {
        userId: identity?.subject,
        title: campaignName
          ? `QA Visual · ${campaignName.slice(0, 80)}`
          : "Asistente QA Visual",
      });
      activeThreadId = created.threadId;
    }

    const { messageId: promptMessageId } = await saveMessage(
      ctx,
      components.agent,
      {
        threadId: activeThreadId,
        prompt,
      },
    );

    const { args: preparedArgs } = await qaCampaignAssistant.start(
      ctx,
      { promptMessageId },
      { threadId: activeThreadId },
    );

    const callModel = async (
      model: typeof qaAssistant.model,
      providerOptions?: typeof qaOpenAI.providerOptions,
    ) => {
      const result = await generateText({
        messages: preparedArgs.messages,
        system,
        model,
        maxRetries: 0,
        abortSignal: AbortSignal.timeout(45_000),
        ...(providerOptions ? { providerOptions: providerOptions as never } : {}),
      });
      await recordLlmUsage(ctx, {
        model,
        agentName: llmUsageAgentNames.qaVisualAssistant,
        threadId: activeThreadId,
        userId: userId ? String(userId) : undefined,
        result,
      });
      return result.text.trim();
    };

    let reply: string;
    try {
      reply = await callModel(qaAssistant.model);
    } catch (primaryError) {
      console.warn(
        "QA Visual assistant: error con Gemini, intentando fallback",
        primaryError,
      );
      reply = await callModel(qaOpenAI.model, qaOpenAI.providerOptions);
    }

    const finalReply =
      reply ||
      "No pude generar una respuesta en este momento. Intentá preguntar de nuevo.";

    await saveMessage(ctx, components.agent, {
      threadId: activeThreadId,
      message: {
        role: "assistant",
        content: finalReply,
      },
    });

    return {
      threadId: activeThreadId,
      reply: finalReply,
    };
  },
});

export const messages = query({
  args: { threadId: v.string() },
  handler: async (ctx, { threadId }) => {
    await requireAssistantThread(ctx, threadId);
    const page = await listUIMessages(ctx, components.agent, {
      threadId,
      paginationOpts: { cursor: null, numItems: 50 },
    });
    return page.page
      .filter((m) => m.role === "user" || m.role === "assistant")
      .map((m) => ({
        id: m.id,
        role: m.role as "user" | "assistant",
        text: m.text ?? "",
      }));
  },
});
