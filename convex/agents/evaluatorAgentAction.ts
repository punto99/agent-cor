"use node";

// convex/evaluatorAgentAction.ts
// Agente evaluador para comparar producto final con requerimiento original
// IMPORTANTE: Este archivo usa Node.js runtime (512MB) en vez de Convex runtime (64MB)
import { notifyAnalytics } from "../analytics/notify";
import { Agent, createTool, listMessages, saveMessage } from "@convex-dev/agent";
import { components, internal } from "../_generated/api";
import { google } from "@ai-sdk/google";
import { z } from "zod";
import { v } from "convex/values";
import { internalAction } from "../_generated/server";
import { agentConfig, getEvaluatorAgentInstructions } from "../lib/serverConfig";
import { 
  extractErrorMessage,
  geminiConfig,
  openaiConfig,
  withLLMFallback,
} from "../lib/llmFallback";
import { prepareEvaluatorArgsForGemini } from "./evaluatorFilePreparation";
import { recordLlmUsage } from "../llmUsage/track";

// Usar modelo flash que es más eficiente en memoria
const languageModel = google("gemini-3.7-flash");

// Tool para obtener la información de la task del thread
const getTaskInfoTool = createTool({
  description: `Obtener la información del requerimiento original (task/brief) asociado a este thread.
  Usar esta herramienta para conocer qué solicitó el usuario originalmente.`,
  args: z.object({
    taskId: z.string().optional().describe("ID de la task (opcional, se busca en el contexto si no se proporciona)"),
  }),
  handler: async (ctx, args): Promise<string> => {
    const threadId = ctx.threadId;
    
    console.log(`[EvaluatorTool] Buscando task. ThreadId: ${threadId}, TaskId arg: ${args.taskId}`);
    
    // Primero intentar obtener el taskId de los mensajes recientes
    // OPTIMIZACIÓN: Solo cargar 10 mensajes en vez de 20 para reducir memoria
    const messagesResult = await listMessages(ctx, components.agent, {
      threadId: threadId || "",
      paginationOpts: { cursor: null, numItems: 10 },
    });
    
    let taskIdToUse = args.taskId;
    
    // Buscar el taskId en el texto de los mensajes (formato: "Task ID: xxx")
    if (!taskIdToUse) {
      for (const msg of messagesResult.page) {
        const msgAny = msg as any;
        // Buscar en el contenido del mensaje
        if (msgAny.message?.content && Array.isArray(msgAny.message.content)) {
          for (const part of msgAny.message.content) {
            if (part.type === "text" && part.text) {
              const match = part.text.match(/Task ID:\s*([a-z0-9]+)/i);
              if (match) {
                taskIdToUse = match[1];
                console.log(`[EvaluatorTool] TaskId encontrado en texto: ${taskIdToUse}`);
                break;
              }
            }
          }
        }
        if (taskIdToUse) break;
      }
    }
    
    if (!taskIdToUse) {
      return "Error: No se pudo identificar el taskId. Por favor verifica que el mensaje incluya la información de la task.";
    }
    
    // Buscar la task por ID
    const task = await ctx.runQuery(internal.data.tasks.getTaskByIdInternal, {
      taskId: taskIdToUse,
    });
    
    if (!task) {
      return "No se encontró ningún requerimiento/task con ese ID.";
    }
    
    console.log(`[EvaluatorTool] Task encontrada: ${task._id}`);
    
    return `INFORMACIÓN DEL REQUERIMIENTO ORIGINAL:

ID: ${task._id}
Título: ${task.title}
Estado actual: ${task.status}
Prioridad: ${task.priority ?? 1}
Fecha límite: ${task.deadline || "No especificado"}

Descripción del Brief:
${task.description || "Sin descripción"}

Archivos de referencia adjuntos: Se verificarán en el thread original
Thread ID original: ${task.threadId}`;
  },
});

// Tool para obtener las imágenes de referencia del requerimiento original
const getOriginalReferenceImagesTool = createTool({
  description: `Obtener información sobre las imágenes de referencia del requerimiento original.
  Esta herramienta solo cuenta las imágenes, no las carga en memoria.`,
  args: z.object({
    briefThreadId: z.string().optional().describe("ID del thread del brief original (opcional)"),
  }),
  handler: async (ctx, args): Promise<string> => {
    const threadId = ctx.threadId;
    
    console.log(`[EvaluatorTool] Buscando imágenes de referencia`);
    
    // Primero obtener el briefThreadId de los mensajes del thread actual
    // OPTIMIZACIÓN: Solo cargar 5 mensajes para buscar el ID
    const currentMessages = await listMessages(ctx, components.agent, {
      threadId: threadId || "",
      paginationOpts: { cursor: null, numItems: 5 },
    });
    
    let briefThreadId = args.briefThreadId;
    
    // Buscar el briefThreadId en el texto de los mensajes
    if (!briefThreadId) {
      for (const msg of currentMessages.page) {
        const msgAny = msg as any;
        if (msgAny.message?.content && Array.isArray(msgAny.message.content)) {
          for (const part of msgAny.message.content) {
            if (part.type === "text" && part.text) {
              const match = part.text.match(/Brief Thread ID:\s*([a-z0-9]+)/i);
              if (match) {
                briefThreadId = match[1];
                console.log(`[EvaluatorTool] BriefThreadId encontrado: ${briefThreadId}`);
                break;
              }
            }
          }
        }
        if (briefThreadId) break;
      }
    }
    
    if (!briefThreadId) {
      return "Error: No se pudo identificar el thread del brief original.";
    }
    
    // OPTIMIZACIÓN: Obtener solo los primeros 10 mensajes del thread original
    // para contar imágenes sin cargar todo en memoria
    const messagesResult = await listMessages(ctx, components.agent, {
      threadId: briefThreadId,
      paginationOpts: { cursor: null, numItems: 10 },
    });
    
    let imageCount = 0;
    
    for (const msg of messagesResult.page) {
      const msgAny = msg as any;
      // Contar imágenes sin almacenar su contenido
      if (msgAny.message?.content && Array.isArray(msgAny.message.content)) {
        for (const part of msgAny.message.content) {
          if (part.type === "image" || part.type === "file") {
            imageCount++;
          }
        }
      }
    }
    
    if (imageCount === 0) {
      return "No se encontraron imágenes de referencia en el requerimiento original.";
    }
    
    return `Se encontraron ${imageCount} archivo(s) de referencia del requerimiento original.
Nota: Las imágenes del producto final a evaluar deben ser enviadas directamente en el mensaje.`;
  },
});

// ==================== AGENTE EVALUADOR ====================

export const evaluatorAgent = new Agent(components.agent, {
  name: agentConfig.evaluator.name,
  instructions: getEvaluatorAgentInstructions(),
  
  languageModel,
  
  tools: {
    getTaskInfo: getTaskInfoTool,
    getOriginalReferenceImages: getOriginalReferenceImagesTool,
  },
  
  maxSteps: 8,
});

// Action para generar evaluación - CON FALLBACK: Gemini -> OpenAI
export const generateEvaluationAsync = internalAction({
  args: {
    threadId: v.string(),
    promptMessageId: v.string(),
    visibleThreadId: v.optional(v.string()),
    visiblePromptMessageId: v.optional(v.string()),
    evaluationId: v.optional(v.id("taskEvaluations")),
    contextFileIds: v.optional(v.array(v.string())),
  },
  handler: async (ctx, { threadId, promptMessageId, visibleThreadId, visiblePromptMessageId, evaluationId, contextFileIds }): Promise<
    | {
        text: string;
        promptMessageId: string;
        provider: "gemini" | "openai";
      }
    | {
        text: "";
        promptMessageId: string;
        skipped: true;
      }
  > => {
    const startTime = Date.now();
    console.log("\n========================================");
    console.log("[Evaluator] 🚀 INICIO DE EVALUACIÓN");
    console.log(`[Evaluator] ThreadId: ${threadId}`);
    console.log("========================================\n");

    let failPendingMessage: ((reason: string) => Promise<void>) | undefined;

    try {
      const { generateText } = await import("ai");

      if (evaluationId) {
        const claim = await ctx.runMutation(
          internal.data.evaluation.claimTaskEvaluationRun,
          { evaluationId },
        );
        if (!claim.shouldRun) {
          console.log(
            `[Evaluator] Evaluación ${evaluationId} cancelada o finalizada; se omite el job`,
          );
          return {
            text: "",
            promptMessageId,
            skipped: true,
          };
        }
      }

      // Preparar contexto
      const {
        args: preparedArgs,
        save,
        fail,
        getSavedMessages,
        updateModel,
        userId: evaluationUserId,
      } = await evaluatorAgent.start(ctx, { promptMessageId }, { threadId });
      failPendingMessage = fail;

      // Verificar configuración de proveedores
      const geminiEnabled: boolean = await ctx.runQuery(internal.data.llmConfig.isProviderEnabled, { provider: "gemini" });
      const openaiEnabled: boolean = await ctx.runQuery(internal.data.llmConfig.isProviderEnabled, { provider: "openai" });

      // Ejecutar con fallback automático Gemini → OpenAI
      const { result, provider: usedProvider } = await withLLMFallback({
        agentName: "evaluatorAgent",
        threadId,
        geminiEnabled,
        openaiEnabled,
        primaryFn: async (signal) => {
          let geminiPreparedArgs = preparedArgs;
          if (contextFileIds && contextFileIds.length > 0) {
            if (evaluationId) {
              await ctx.runMutation(
                internal.data.evaluation.updateTaskEvaluationProgress,
                { evaluationId, stage: "preparing_files" },
              );
            }
            geminiPreparedArgs = await prepareEvaluatorArgsForGemini(
              ctx,
              preparedArgs,
              contextFileIds,
            );
          }
          if (evaluationId) {
            await ctx.runMutation(
              internal.data.evaluation.updateTaskEvaluationProgress,
              { evaluationId, stage: "generating_gemini" },
            );
          }
          return await generateText({
            ...geminiPreparedArgs,
            model: geminiConfig.model,
            providerOptions: geminiConfig.providerOptions as any,
            maxRetries: 0,
            abortSignal: signal,
          });
        },
        fallbackFn: async (signal) => {
          if (evaluationId) {
            await ctx.runMutation(
              internal.data.evaluation.updateTaskEvaluationProgress,
              { evaluationId, stage: "generating_openai" },
            );
          }
          return await generateText({
            ...preparedArgs,
            model: openaiConfig.model,
            maxRetries: 0,
            abortSignal: signal,
          });
        },
        logError: async (log) => {
          await ctx.runMutation(internal.data.llmConfig.logLLMError, log);
        },
        onBothFailed: "Los servicios de evaluación están temporalmente no disponibles. Por favor, intenta de nuevo más tarde.",
      });

      // Guardar resultado
      if (evaluationId) {
        await ctx.runMutation(
          internal.data.evaluation.updateTaskEvaluationProgress,
          { evaluationId, stage: "saving_result" },
        );
      }
      // Guardar en el mensaje el modelo que realmente respondió (el agente asume Gemini).
      const usedModel = usedProvider === "openai" ? openaiConfig.model : geminiConfig.model;
      updateModel(usedModel);
      for (const step of result.steps) {
        await save({ step });
      }
      const savedSourceKeys = getSavedMessages()
        .filter((message: any) => Boolean(message.usage))
        .map((message: any) => `agent:${message._id}`);
      await recordLlmUsage(ctx, {
        model: usedModel,
        agentName: evaluatorAgent.options.name ?? "Evaluador",
        threadId,
        userId: evaluationUserId,
        sourceKeys: savedSourceKeys,
        result,
      });

      const resultMessage = [...getSavedMessages()]
        .reverse()
        .find((message: any) => {
          if (message.tool || message.message?.role !== "assistant") return false;
          return typeof message.text === "string" && message.text.trim().length > 0;
        });
      const resultText = result.text.trim() || resultMessage?.text?.trim() || "";

      if (!resultText) {
        throw new Error("El evaluador terminó sin generar una respuesta visible.");
      }

      if (evaluationId) {
        let visibleResultMessageId: string | undefined;
        if (visibleThreadId) {
          const savedVisibleMessage = await saveMessage(ctx, components.agent, {
            threadId: visibleThreadId,
            promptMessageId: visiblePromptMessageId,
            agentName: agentConfig.evaluator.name,
            message: {
              role: "assistant",
              content: resultText,
            },
          });
          visibleResultMessageId = savedVisibleMessage.messageId;
        }

        await ctx.runMutation(internal.data.evaluation.completeTaskEvaluation, {
          evaluationId,
          resultText,
          resultMessageId: visibleResultMessageId ?? resultMessage?._id,
          agentResultMessageId: resultMessage?._id,
          resultProvider: usedProvider,
        });
        await notifyAnalytics(ctx, [evaluationId]);
      }

      const totalTime = Date.now() - startTime;
      console.log(`[Evaluator] ✅ Evaluación completada con ${usedProvider} en ${totalTime}ms`);

      return {
        text: result.text,
        promptMessageId,
        provider: usedProvider,
      };
    } catch (error) {
      const errorMessage = extractErrorMessage(error);

      if (failPendingMessage) {
        try {
          await failPendingMessage(errorMessage);
        } catch (failMessageError) {
          console.error(
            "[Evaluator] No se pudo finalizar el mensaje pending:",
            failMessageError,
          );
        }
      }

      if (evaluationId) {
        try {
          await ctx.runMutation(internal.data.evaluation.failTaskEvaluation, {
            evaluationId,
            error: errorMessage,
          });
          await notifyAnalytics(ctx, [evaluationId]);
        } catch (failEvaluationError) {
          console.error(
            "[Evaluator] No se pudo marcar la evaluación como fallida:",
            failEvaluationError,
          );
        }
      }

      if (visibleThreadId) {
        try {
          await saveMessage(ctx, components.agent, {
            threadId: visibleThreadId,
            promptMessageId: visiblePromptMessageId,
            agentName: agentConfig.evaluator.name,
            message: {
              role: "assistant",
              content:
                "⚠️ No se pudo completar la evaluación. Puedes reintentarla con los mismos archivos.",
            },
          });
        } catch (saveVisibleError) {
          console.error(
            "[Evaluator] No se pudo guardar el error en el thread visible:",
            saveVisibleError,
          );
        }
      }
      throw error;
    }
  },
});
