"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useAction } from "convex/react";
import ReactMarkdown from "react-markdown";
import {
  LoaderCircle,
  MessageSquare,
  RefreshCw,
  Send,
  Sparkles,
  X,
} from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { FolderInspection } from "./FolderChecklist";

type ValidInspection = Extract<FolderInspection, { folder: unknown }>;
type ChatMessage = {
  id: string;
  role: "user" | "assistant";
  text: string;
};

export type AssistantHandoff = {
  id: number;
  prompt: string;
  focusContext: Record<string, unknown>;
};

export function buildCampaignAssistantContext(
  inspection: ValidInspection,
  step: "sources" | "pieces",
  focusContext?: Record<string, unknown>,
) {
  const summary = inspection.deploymentSummary;
  const mapping = inspection.mapping;

  let mappingContext: Record<string, unknown> | undefined;
  if (mapping?.status === "error") {
    mappingContext = { estado: "error", detalle: mapping.error };
  } else if (mapping?.status === "ready") {
    const byStatus: Record<string, number> = {};
    const formatDiffs = new Map<string, number>();
    const samplesByStatus: Record<string, string[]> = {};
    for (const p of mapping.problems) {
      byStatus[p.status] = (byStatus[p.status] ?? 0) + 1;
      const list = (samplesByStatus[p.status] ??= []);
      if (list.length < 5) list.push(p.piece);
      const firstCand = p.candidates?.[0];
      if (firstCand) {
        for (const d of firstCand.differences) {
          const key = `${d.column}: "${d.csvValue || "(vacío)"}" en CSV vs "${d.matrixValue || "(vacío)"}" en matriz`;
          formatDiffs.set(key, (formatDiffs.get(key) ?? 0) + 1);
        }
      }
    }
    mappingContext = {
      estado: "listo",
      csvUsado: mapping.csv.name,
      puedeEditarCsvEnDrive: mapping.csv.canEdit,
      totalPiezas: mapping.total,
      vinculadas: mapping.linked,
      excluidas: mapping.excluded,
      piezasConProblemas: mapping.problems.length,
      problemasPorTipo: byStatus,
      ejemplosPorTipo: samplesByStatus,
      diferenciasFrecuentesCsvVsMatriz: [...formatDiffs.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 10)
        .map(([diferencia, cantidadPiezas]) => ({ diferencia, cantidadPiezas })),
      filasLibresEnCsv: mapping.freeRows.length,
    };
  }

  return JSON.stringify({
    campana: inspection.folder.name,
    pasoActual: step === "sources" ? "Fuentes" : "Piezas y mapeo",
    listoParaContinuar: inspection.ok,
    verificaciones: inspection.checks.map((c) => ({
      seccion: c.key,
      estado: c.status,
      titulo: c.title,
      detalle: c.detail,
    })),
    matricesDisponibles: inspection.matrices.map((m) => m.name),
    csvsDisponibles: inspection.csvs.map((c) => c.name),
    totalImagenesUnicas: inspection.images,
    subcarpetasDePiezas: summary?.subfolders ?? [],
    copiasIdenticasEntreSubcarpetas: {
      cantidad: summary?.identicalDuplicates.length ?? 0,
      ejemplos: (summary?.identicalDuplicates ?? []).slice(0, 10),
    },
    archivosRepetidosConContenidoDistinto: (
      summary?.conflictingDuplicates ?? []
    ).slice(0, 15),
    mapeo: mappingContext ?? { estado: "pendiente" },
    ...(focusContext ? { piezaEnFoco: focusContext } : {}),
  });
}

function quickQuestionsFor(
  inspection: ValidInspection,
  step: "sources" | "pieces",
) {
  const questions: string[] = [];
  const conflicts = inspection.deploymentSummary?.conflictingDuplicates.length ?? 0;
  if (conflicts > 0) {
    questions.push("¿Qué pasa con los archivos repetidos con contenido distinto?");
  }
  if (inspection.csvs.length > 1) {
    questions.push("¿Por qué aparecen varios CSV y cuál conviene usar?");
  }
  if (step === "pieces" && inspection.mapping?.status === "ready") {
    if (inspection.mapping.problems.length > 0) {
      questions.push("¿Qué tengo que resolver primero paso a paso?");
    }
    questions.push("¿Se modifica la matriz del cliente si corrijo algo acá?");
  } else {
    questions.push("¿Qué falta para poder pasar a revisar las piezas?");
  }
  questions.push("¿Qué conviene arreglar en Drive y qué puedo resolver acá?");
  return questions.slice(0, 3);
}

export function CampaignAssistant({
  inspection,
  step,
  handoff,
  onHandoffConsumed,
  onClose,
}: {
  inspection: ValidInspection;
  step: "sources" | "pieces";
  handoff?: AssistantHandoff | null;
  onHandoffConsumed?: () => void;
  onClose: () => void;
}) {
  const ask = useAction(api.qaVisual.campaignAssistant.ask);
  const [threadId, setThreadId] = useState<string | undefined>();
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [activeFocus, setActiveFocus] = useState<
    Record<string, unknown> | undefined
  >();
  const scrollRef = useRef<HTMLDivElement>(null);
  const initializedFolder = useRef<string | undefined>(undefined);
  const consumedHandoffId = useRef<number | undefined>(undefined);
  const threadIdRef = useRef<string | undefined>(undefined);
  threadIdRef.current = threadId;

  const contextJson = useMemo(
    () => buildCampaignAssistantContext(inspection, step, activeFocus),
    [inspection, step, activeFocus],
  );
  const suggestions = useMemo(
    () => quickQuestionsFor(inspection, step),
    [inspection, step],
  );

  async function send(
    question?: string,
    resetThread = false,
    focusOverride?: Record<string, unknown>,
  ) {
    if (busy) return;
    const trimmed = question?.trim();
    if (question !== undefined && !trimmed) return;
    setBusy(true);
    setError("");
    if (trimmed) {
      setMessages((prev) => [
        ...prev,
        { id: `u-${Date.now()}`, role: "user", text: trimmed },
      ]);
      setInput("");
    }
    const nextContext =
      focusOverride !== undefined
        ? buildCampaignAssistantContext(inspection, step, focusOverride)
        : contextJson;
    try {
      const result = await ask({
        threadId: resetThread ? undefined : threadIdRef.current,
        campaignName: inspection.folder.name,
        question: trimmed,
        context: nextContext,
      });
      setThreadId(result.threadId);
      setMessages((prev) => [
        ...(resetThread ? [] : prev),
        { id: `a-${Date.now()}`, role: "assistant", text: result.reply },
      ]);
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : "No se pudo consultar al asistente. Intentá de nuevo.",
      );
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (initializedFolder.current === inspection.folder.id) return;
    initializedFolder.current = inspection.folder.id;
    setThreadId(undefined);
    setMessages([]);
    if (handoff && consumedHandoffId.current !== handoff.id) {
      consumedHandoffId.current = handoff.id;
      setActiveFocus(handoff.focusContext);
      onHandoffConsumed?.();
      void send(handoff.prompt, true, handoff.focusContext);
      return;
    }
    setActiveFocus(undefined);
    void send(undefined, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inspection.folder.id]);

  useEffect(() => {
    if (!handoff || consumedHandoffId.current === handoff.id || busy) return;
    consumedHandoffId.current = handoff.id;
    setActiveFocus(handoff.focusContext);
    onHandoffConsumed?.();
    void send(handoff.prompt, false, handoff.focusContext);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handoff, busy]);

  useEffect(() => {
    scrollRef.current?.scrollTo({
      top: scrollRef.current.scrollHeight,
      behavior: "smooth",
    });
  }, [messages, busy]);

  return (
    <aside className="qc-assistant" aria-label="Asistente de campaña">
      <header className="qc-assistant-head">
        <div className="qc-assistant-title">
          <Sparkles size={15} aria-hidden />
          <div>
            <strong>Asistente de campaña</strong>
            <span>Te explica qué encontró QA Visual y cómo resolverlo</span>
          </div>
        </div>
        <div className="qc-assistant-head-actions">
          <button
            type="button"
            className="qc-icon-button"
            title="Actualizar resumen con los cambios actuales"
            aria-label="Actualizar resumen"
            disabled={busy}
            onClick={() => void send(undefined, true)}
          >
            <RefreshCw size={14} aria-hidden />
          </button>
          <button
            type="button"
            className="qc-icon-button"
            title="Cerrar asistente"
            aria-label="Cerrar asistente"
            onClick={onClose}
          >
            <X size={15} aria-hidden />
          </button>
        </div>
      </header>

      <div className="qc-assistant-body" ref={scrollRef}>
        {messages.length === 0 && busy && (
          <p className="qc-assistant-loading" role="status">
            <LoaderCircle size={15} className="qc-spin" aria-hidden />
            Analizando el estado de esta campaña…
          </p>
        )}
        {messages.map((msg) => (
          <div key={msg.id} className={`qc-assistant-msg ${msg.role}`}>
            <span className="qc-assistant-role">
              {msg.role === "assistant" ? (
                <>
                  <Sparkles size={11} aria-hidden /> Asistente
                </>
              ) : (
                <>
                  <MessageSquare size={11} aria-hidden /> Vos
                </>
              )}
            </span>
            <div className="qc-assistant-text">
              {msg.role === "assistant" ? (
                <ReactMarkdown skipHtml>{msg.text}</ReactMarkdown>
              ) : (
                msg.text
              )}
            </div>
          </div>
        ))}
        {messages.length > 0 && busy && (
          <p className="qc-assistant-loading" role="status">
            <LoaderCircle size={14} className="qc-spin" aria-hidden />
            Pensando respuesta…
          </p>
        )}
        {error && (
          <p className="qc-assistant-error" role="alert">
            {error}
          </p>
        )}
      </div>

      {suggestions.length > 0 && (
        <div className="qc-assistant-chips" aria-label="Preguntas sugeridas">
          {suggestions.map((q) => (
            <button
              key={q}
              type="button"
              className="qc-assistant-chip"
              disabled={busy}
              onClick={() => void send(q)}
            >
              {q}
            </button>
          ))}
        </div>
      )}

      <div className="qc-assistant-compose">
        <textarea
          rows={2}
          value={input}
          disabled={busy}
          maxLength={2000}
          placeholder="Preguntá sobre esta campaña (ej. qué pasa con un archivo o cómo resolver el ID_PIEZA)…"
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void send(input);
            }
          }}
        />
        <button
          type="button"
          className="qc-button primary small"
          disabled={busy || !input.trim()}
          aria-label="Enviar consulta"
          onClick={() => void send(input)}
        >
          <Send size={14} aria-hidden />
        </button>
      </div>
    </aside>
  );
}
