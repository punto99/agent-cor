// convex/chat.ts
// Funciones para manejar conversaciones con el sistema multi-agente
// NOTA: generateResponseAsync fue movido a chatGenerate.ts ("use node" — Node.js runtime 512MB)
import { v } from "convex/values";
import { mutation, query } from "../_generated/server";
import { components, internal } from "../_generated/api";
import { saveMessage, listUIMessages, getFile, syncStreams, vStreamArgs } from "@convex-dev/agent";
import { paginationOptsValidator } from "convex/server";
import { getAuthUserId } from "@convex-dev/auth/server";
import { canUseTaskWorkspace } from "../lib/workspaceAccess";
import { assertChatFileSizes, assertChatOriginalCount } from "../../config/chatUploads";

// NOTA: La creación de threads ahora se hace a través de convex/threads.ts
// que usa autenticación y crea correctamente el thread del Agent + chatThreads

// Obtener el último thread de CHAT del usuario (no incluye threads de evaluación)
export const getLatestThread = query({
  args: {},
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) return null;

    const chatThread = await ctx.db
      .query("chatThreads")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .order("desc")
      .first();
    
    if (chatThread) {
      return chatThread.threadId;
    }
    
    return null;
  },
});

// Enviar un mensaje y generar respuesta asíncrona
export const sendMessage = mutation({
  args: {
    threadId: v.string(),
    prompt: v.string(),
    fileId: v.optional(v.string()), // Mantener para compatibilidad
    fileIds: v.optional(v.array(v.string())), // Nuevo: múltiples archivos
    // Solo archivos originales elegidos por el usuario. fileIds también puede
    // contener imágenes auxiliares extraídas de documentos para contexto del LLM.
    attachmentFileIds: v.optional(v.array(v.string())),
    clientMessageId: v.optional(v.string()),
  },
  handler: async (
    ctx,
    { threadId, prompt, fileId, fileIds, attachmentFileIds, clientMessageId },
  ) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) {
      throw new Error("Not authenticated");
    }
    // Delivery users and external piece reviewers do not use the brief chat.
    if (!(await canUseTaskWorkspace(ctx, userId))) {
      throw new Error("Tu usuario no tiene acceso al chat de briefs.");
    }

    const chatThread = await ctx.db
      .query("chatThreads")
      .withIndex("by_thread", (q) => q.eq("threadId", threadId))
      .first();

    if (!chatThread || chatThread.userId !== userId) {
      throw new Error("Thread not found or access denied");
    }

    if (clientMessageId) {
      if (clientMessageId.length > 128) throw new Error("Identificador de envío inválido.");
      const receipt = chatThread.clientMessageReceipts?.find(row => row.clientMessageId === clientMessageId);
      if (receipt) return { messageId: receipt.messageId };
    }

    console.log(`[Chat] 📤 Guardando mensaje en thread ${threadId}`);
    
    // Crear contenido del mensaje
    const content: any[] = [];
    
    // Combinar fileId y fileIds para compatibilidad
    const allFileIds: string[] = [];
    const resolvedFiles = new Map<
      string,
      {
        fileId: string;
        storageId: string;
        filename: string;
        mimeType: string;
        size: number;
      }
    >();
    let hasAudioInput = false;
    allFileIds.push(...new Set([...(fileId ? [fileId] : []), ...(fileIds ?? [])]));
    
    // Procesar todos los archivos
    for (const fId of allFileIds) {
      try {
        const fileData = await getFile(ctx, components.agent, fId);
        
        const { imagePart, filePart, file } = fileData;
        const mimeType =
          ((filePart as any)?.mimeType as string | undefined) ||
          ((filePart as any)?.mediaType as string | undefined) ||
          ((file as any)?.mimeType as string | undefined) ||
          "";
        const lowerFilename = (file?.filename || "").toLowerCase();
        const isAudioByMime = mimeType.toLowerCase().startsWith("audio/");
        const isAudioByExtension = /\.(mp3|wav|wave|ogg|webm|m4a|aac|flac|mp4)$/i.test(lowerFilename);
        if (isAudioByMime || isAudioByExtension) {
          hasAudioInput = true;
        }

        // Verificar si es un archivo Word (Gemini no lo soporta)
        // Usamos la extensión del filename para detectar archivos Word
        const filename = file?.filename || '';
        const isWordDocument = filename.toLowerCase().endsWith('.docx') || 
          filename.toLowerCase().endsWith('.doc');
        
        // Preferir imagePart si es una imagen
        if (imagePart) {
          // LOG: Estimar tamaño de la imagen si tiene data inline
          if ((imagePart as any).image?.source?.data) {
            const dataLength = (imagePart as any).image.source.data.length;
            console.log(`[Chat] 🖼️ Agregando imagePart - tamaño data: ${(dataLength / 1024).toFixed(1)}KB`);
          } else {
            console.log(`[Chat] 🖼️ Agregando imagePart (referencia URL)`);
          }
          content.push(imagePart);
        } else if (filePart && !isWordDocument) {
          // Solo agregar filePart si NO es Word (Gemini no soporta Word)
          console.log(`[Chat] 📄 Agregando filePart`);
          content.push(filePart);
        } else if (isWordDocument) {
          // Para Word, el contenido ya fue extraído y las imágenes guardadas por separado
          // No enviamos el archivo original porque Gemini no lo soporta
          console.log(`[Chat] 📝 Archivo Word detectado - omitiendo (contenido extraído en frontend)`);
        }

        const metadata = await ctx.db.system.get("_storage", file.storageId as any);
        if (!metadata) throw new Error("El archivo ya no está disponible en storage.");
        resolvedFiles.set(fId, {
          fileId: fId,
          storageId: String(file.storageId),
          filename: file.filename || `archivo_${fId}`,
          mimeType: mimeType || "application/octet-stream",
          size: metadata.size,
        });
      } catch (error) {
        console.error(`[Chat] Error obteniendo archivo ${fId}:`, error);
        throw new Error(`No se pudo recuperar el archivo subido ${fId}.`);
      }
    }

    const requestedAttachmentIds = attachmentFileIds
      ? Array.from(new Set(attachmentFileIds))
      : Array.from(resolvedFiles.values())
          .filter((candidate) =>
            !Array.from(resolvedFiles.values()).some(
              (possibleOriginal) =>
                possibleOriginal.fileId !== candidate.fileId &&
                candidate.filename.startsWith(`${possibleOriginal.filename}-img-`),
            ),
          )
          .map((file) => file.fileId);

    for (const attachmentFileId of requestedAttachmentIds) {
      if (!allFileIds.includes(attachmentFileId)) {
        throw new Error(
          `El archivo adjunto ${attachmentFileId} no pertenece a este mensaje.`,
        );
      }
      if (!resolvedFiles.has(attachmentFileId)) {
        throw new Error(`No se pudo validar el archivo adjunto ${attachmentFileId}.`);
      }
    }

    // Word images contribute to bytes, but do not consume original-attachment slots.
    // Derive originals independently so an omitted/partial attachmentFileIds cannot
    // bypass the count check.
    const files = [...resolvedFiles.values()];
    const originals = files.filter(candidate =>
      !candidate.mimeType.startsWith("image/") || !files.some(parent =>
        /\.docx?$/i.test(parent.filename) && candidate.filename.startsWith(`${parent.filename}-img-`),
      ),
    );
    assertChatOriginalCount(Math.max(requestedAttachmentIds.length, originals.length));
    assertChatFileSizes(files);
    
    // Agregar texto si existe
    if (prompt.trim()) {
      content.push({ type: "text", text: prompt });
    }
    
    // Si no hay contenido, lanzar error
    if (content.length === 0) {
      throw new Error("El mensaje debe contener texto o archivo");
    }
    
    // Guardar el mensaje del usuario
    const { messageId } = await saveMessage(ctx, components.agent, {
      threadId,
      message: { 
        role: "user", 
        content
      },
      metadata:
        allFileIds.length > 0
          ? {
              fileIds: allFileIds,
              ...(hasAudioInput ? { hasAudioInput: true } : {}),
            }
          : undefined,
    });
    
    console.log(`[Chat] ✅ Mensaje guardado: ${messageId}`);

    if (requestedAttachmentIds.length > 0) {
      const registration = await ctx.runMutation(
        internal.data.tasks.registerThreadUploadedFiles,
        {
          threadId,
          messageId,
          files: requestedAttachmentIds.map((attachmentFileId) =>
            resolvedFiles.get(attachmentFileId)!,
          ),
        },
      );
      if (registration.total !== requestedAttachmentIds.length) {
        throw new Error(
          "No se pudieron registrar todos los archivos del mensaje.",
        );
      }
      console.log(
        `[Chat] ✅ ${registration.total} archivo(s) vinculados al borrador ${registration.draftId}`,
      );
    }
    
    // Disparar generación de respuesta asíncrona
    if (clientMessageId) {
      await ctx.db.patch(chatThread._id, {
        clientMessageReceipts: [
          ...(chatThread.clientMessageReceipts ?? []),
          { clientMessageId, messageId },
        ].slice(-100),
      });
    }
    await ctx.scheduler.runAfter(0, internal.messaging.chatGenerate.generateResponseAsync, {
      threadId,
      promptMessageId: messageId,
      hasAudioInput,
    });
    
    return { messageId };
  },
});

// Listar mensajes de un thread (con soporte para streaming deltas)
export const listThreadMessages = query({
  args: {
    threadId: v.string(),
    paginationOpts: paginationOptsValidator,
    streamArgs: vStreamArgs,
  },
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) {
      return {
        page: [],
        isDone: true,
        continueCursor: "",
        streams: undefined,
      };
    }

    const chatThread = await ctx.db
      .query("chatThreads")
      .withIndex("by_thread", (q) => q.eq("threadId", args.threadId))
      .first();

    if (!chatThread || chatThread.userId !== userId) {
      return {
        page: [],
        isDone: true,
        continueCursor: "",
        streams: undefined,
      };
    }

    // Obtener mensajes regulares (no-streaming)
    const paginated = await listUIMessages(ctx, components.agent, args);
    const clientIds = new Map((chatThread.clientMessageReceipts ?? []).map(row => [row.messageId, row.clientMessageId]));

    // Sincronizar deltas de streaming activos para este thread
    const streams = await syncStreams(ctx, components.agent, args);

    return {
      ...paginated,
      page: paginated.page.map(message => clientIds.has(message.id)
        ? { ...message, clientMessageId: clientIds.get(message.id) } : message),
      streams,
    };
  },
});

// Listar todos los threads de chat del usuario (para historial)
export const listChatThreads = query({
  args: {},
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) return [];

    const threads = await ctx.db
      .query("chatThreads")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .order("desc")
      .collect();
    
    return threads;
  },
});

// Obtener el thread de chat asociado a un threadId específico
export const getChatThreadInfo = query({
  args: {
    threadId: v.string(),
  },
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) return null;

    const chatThread = await ctx.db
      .query("chatThreads")
      .withIndex("by_thread", (q) => q.eq("threadId", args.threadId))
      .first();

    if (!chatThread || chatThread.userId !== userId) {
      return null;
    }
    
    return chatThread;
  },
});
