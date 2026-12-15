import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  type Comment,
  type Piece,
  type PieceStatus,
  type ReviewFeed,
} from "@/app/lib/qa-visual/review-model";
import { buildPieceReview } from "@/app/lib/qa-visual/piece-review";
import { focusCommentElement } from "@/app/lib/qa-visual/comment-navigation";
import {
  useCanvasAnnotations,
  type Tool,
  type Mark,
} from "./use-canvas-annotations";
import { usePieceReview } from "./use-piece-review";
import { uploadRecording, type Recording } from "./use-voice-recorder";
import type { QaInventory } from "@/app/lib/qa-visual/source";
import type { PieceFilterKey } from "@/app/lib/qa-visual/piece-filters";
import type { ReviewLocation } from "@/app/lib/qa-visual/review-location";
import type { Anchor } from "@/convex/qaVisual/model/collaboration";
import type { Id } from "@/convex/_generated/dataModel";
type LeftTab = "Archivos" | "Resumen" | "Recursos";
type RightTab = "Comentarios" | "Detalles" | "Copy" | "Versiones" | "Historial";

export function useReviewSession(
  pieces: Piece[],
  inventory: QaInventory,
  feed: ReviewFeed,
  reviewer: string,
  campaignId: string,
  initialLocation: ReviewLocation,
) {
  // The server supplies the URL selection so hydration starts on the same piece.
  const [link] = useState(() => {
    const piece = pieces.find(
      (p) => initialLocation.piece && p.pieceId === initialLocation.piece,
    );
    const selected = piece ?? pieces[0];
    const requestedVersion = initialLocation.version;
    const version =
      (!initialLocation.piece || piece) &&
      requestedVersion !== undefined &&
      Number.isSafeInteger(requestedVersion) &&
      requestedVersion > 0 &&
      requestedVersion <= selected.versions
        ? requestedVersion
        : undefined;
    return {
      activeId: selected.id,
      version,
      thread: piece ? initialLocation.thread : undefined,
    };
  });
  const [activeId, setActiveId] = useState(link.activeId);
  const [selectedVersion, setVersion] = useState(link.version);
  const currentPiece = pieces.find((p) => p.id === activeId) ?? pieces[0];
  const version = selectedVersion ?? currentPiece.currentVersion ?? 1;
  const persisted = usePieceReview(currentPiece.pieceId, version);
  const data = persisted.data;
  const [leftTab, setLeftTab] = useState<LeftTab>("Archivos");
  const [rightTab, setRightTab] = useState<RightTab>("Comentarios");
  const [selected, setSelected] = useState<Comment["id"] | null>(null);
  const [commentFocus, setCommentFocus] = useState<{
    id: Comment["id"];
    highlight: boolean;
  } | null>(null);
  const [filter, setFilter] = useState("all"),
    [query, setQuery] = useState(""),
    [filters, setFilters] = useState<PieceFilterKey[]>([]);
  const [draft, setDraft] = useState("");
  const [replyTo, setReplyToState] = useState<Comment["id"] | null>(null);
  // In client threads a reply answers the client unless the reviewer marks it as a private note.
  const [replyVisibility, setReplyVisibility] = useState<"internal" | "client">("client");
  const setReplyTo = (id: Comment["id"] | null) => {
    setReplyToState(id);
    setReplyVisibility("client");
  };
  const [pendingPin, setPendingPin] = useState<{ x: number; y: number } | null>(
    null,
  );
  const [pendingMark, setPendingMark] = useState<Mark | null>(null);
  const [zoom, setZoom] = useState(100),
    [tool, setTool] = useState<Tool>("select"),
    [showPins, setShowPins] = useState(true);
  const [leftOpen, setLeftOpen] = useState(true),
    [rightOpen, setRightOpen] = useState(true),
    [toast, setToast] = useState("");
  const [modal, setModalState] = useState<"share" | "approval" | "help" | null>(
    null,
  );
  const [decisionMode, setDecisionModeState] = useState<"approve" | "changes">("approve");
  const [changeRequest, setChangeRequest] = useState("");
  const [exception, setException] = useState("");
  const [exceptionReason, setExceptionReason] = useState<
    "acceptedFinding" | "falsePositive" | "notApplicable" | "other"
  >("other");
  const setDecisionMode = (mode: typeof decisionMode) => {
    setDecisionModeState(mode);
    persisted.setError("");
  };
  const setModal = (next: typeof modal) => {
    setModalState(next);
    if (next === "approval") {
      setDecisionModeState("approve");
      persisted.setError("");
    }
  };
  const { drawing, pan, setPan, onPointerDown, onPointerMove, onPointerUp } =
    useCanvasAnnotations(
      currentPiece.id,
      version,
      tool,
      (point) => {
        if (!data || persisted.busy) return;
        setPendingMark(null);
        setPendingPin(point);
        setShowPins(true);
      },
      (mark) => {
        if (!data || persisted.busy) return;
        setPendingMark(mark);
        setPendingPin(mark.points.at(-1)!);
        setShowPins(true);
      },
      zoom > 100,
    );
  const inputRef = useRef<HTMLTextAreaElement>(null),
    artboardRef = useRef<HTMLDivElement>(null),
    pinToolRef = useRef<HTMLButtonElement>(null);
  const selectedKey = `${currentPiece.id}:${version}`;
  const selectionRef = useRef(selectedKey);
  selectionRef.current = selectedKey;
  const {
    piece,
    comments,
    pieceComments,
    visibleComments,
    results,
    statuses,
    currentStatus,
    approvals,
    latestDecision,
    aiReview,
    humanReview,
    requiresException,
    filteredPieces,
    pieceMarks,
  } = buildPieceReview({
    pieces,
    currentPiece,
    version,
    data,
    feed,
    campaignId,
    filter,
    query,
    filters,
  });
  const activePieces = pieces;
  if (pendingMark) pieceMarks.push(pendingMark);

  useLayoutEffect(() => {
    if (!commentFocus) return;
    const element = document.getElementById(`comment-${commentFocus.id}`);
    if (element) {
      const animation = focusCommentElement(element, commentFocus.highlight);
      return () => animation?.cancel();
    }
  }, [commentFocus]);
  const linkedThread = useRef(link.thread ?? null);
  useEffect(() => {
    const thread = linkedThread.current;
    if (!thread || !data) return;
    linkedThread.current = null;
    if (data.threads.some((t) => t._id === thread)) {
      setSelected(thread);
      setRightTab("Comentarios");
      setRightOpen(true);
      setCommentFocus({ id: thread, highlight: true });
    }
  }, [data]);
  useEffect(() => {
    if (typeof window === "undefined" || !currentPiece.pieceId) return;
    const url = new URL(window.location.href);
    url.searchParams.set("pieza", currentPiece.pieceId);
    if (selectedVersion) url.searchParams.set("v", String(selectedVersion));
    else url.searchParams.delete("v");
    const thread = comments.find((c) => c.id === selected)?.threadId;
    if (thread) url.searchParams.set("hilo", thread);
    else url.searchParams.delete("hilo");
    window.history.replaceState(window.history.state, "", url);
  }, [currentPiece.pieceId, selectedVersion, selected, comments]);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(""), 3500);
    return () => clearTimeout(timer);
  }, [toast]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setModal(null);
        setTool("select");
        setPendingPin(null);
        setPendingMark(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const resetSelection = () => {
    setCommentFocus(null);
    setSelected(null);
    setPendingPin(null);
    setPendingMark(null);
    setPan({ x: 0, y: 0 });
    setReplyTo(null);
    setDraft("");
    setException("");
    setChangeRequest("");
    setDecisionModeState("approve");
    persisted.setError("");
  };
  const choosePiece = (id: string) => {
    resetSelection();
    setActiveId(id);
    setVersion(undefined);
    setZoom(100);
  };
  const changeVersion = (v: number) => {
    resetSelection();
    setVersion(v === currentPiece.currentVersion ? undefined : v);
  };
  const selectComment = (
    id: Comment["id"],
    options?: { highlight?: boolean },
  ) => {
    setSelected(id);
    setFilter("all");
    setRightTab("Comentarios");
    setRightOpen(true);
    setCommentFocus({ id, highlight: Boolean(options?.highlight) });
  };
  const target = (comment: Comment) =>
    comment.threadId
      ? { threadId: comment.threadId }
      : comment.finding
        ? { finding: comment.finding }
        : null;
  const toggleResolved = async (id: Comment["id"]) => {
    const comment = comments.find((c) => c.id === id),
      ref = comment && target(comment);
    if (data && comment && ref)
      await persisted.save(() =>
        persisted.resolve({
          pieceVersionId: data.versionId,
          ...ref,
          resolved: !comment.resolved,
        }),
      );
  };
  const addComment = async (
    text: string,
    anchor: Anchor,
    response?: Comment["id"] | null,
  ) => {
    if (!data || !text.trim()) return false;
    const comment = response
      ? comments.find((c) => c.id === response)
      : undefined;
    const ref = comment && target(comment),
      requestId = crypto.randomUUID();
    if (response && !ref) return false;
    const saved = await persisted.save(() =>
      ref
        ? persisted.reply({
            pieceVersionId: data.versionId,
            ...ref,
            body: text,
            requestId,
            ...(comment?.audience === "client" ? { visibility: replyVisibility } : {}),
          })
        : persisted.create({
            pieceVersionId: data.versionId,
            anchor,
            body: text,
            requestId,
          }),
    );
    if (!saved) return false;
    if (selectionRef.current === selectedKey) {
      setSelected(saved.value);
      setFilter("all");
      setRightTab("Comentarios");
      setToast("Comentario guardado en esta versión");
    }
    return true;
  };
  const publish = async () => {
    if (
      (await addComment(draft, { kind: "general" }, replyTo)) &&
      selectionRef.current === selectedKey
    ) {
      setDraft("");
      setReplyTo(null);
    }
  };
  /** Voice reply (§23.7): uploads the recording and attaches it to the reply. */
  const publishVoice = async (recording: Recording) => {
    if (!data || !replyTo) return false;
    const comment = comments.find((c) => c.id === replyTo);
    const ref = comment && target(comment);
    if (!ref) return false;
    const saved = await persisted.save(async () => {
      const audio = await uploadRecording(() => persisted.uploadUrl({}), recording);
      return persisted.reply({
        pieceVersionId: data.versionId,
        ...ref,
        body: draft,
        requestId: crypto.randomUUID(),
        audio: { storageId: audio.storageId as Id<"_storage">, durationMs: audio.durationMs },
        ...(comment?.audience === "client" ? { visibility: replyVisibility } : {}),
      });
    });
    if (!saved) return false;
    setDraft("");
    setReplyTo(null);
    setToast("Audio guardado en la conversación");
    return true;
  };
  const cancelImageComment = () => {
    setPendingPin(null);
    setPendingMark(null);
    setTool("select");
    pinToolRef.current?.focus({ preventScroll: true });
  };
  const publishImageComment = async (text: string) => {
    if (!pendingPin) return;
    let anchor: Anchor = {
      kind: "point",
      x: pendingPin.x / 100,
      y: pendingPin.y / 100,
    };
    if (pendingMark?.type === "draw")
      anchor = {
        kind: "path",
        points: pendingMark.points.map((p) => ({ x: p.x / 100, y: p.y / 100 })),
      };
    if (pendingMark?.type === "rectangle") {
      const [a, b] = pendingMark.points;
      anchor = {
        kind: "rect",
        x: Math.min(a.x, b.x) / 100,
        y: Math.min(a.y, b.y) / 100,
        width: Math.abs(a.x - b.x) / 100,
        height: Math.abs(a.y - b.y) / 100,
      };
    }
    if (
      (await addComment(text, anchor)) &&
      selectionRef.current === selectedKey
    ) {
      setShowPins(true);
      cancelImageComment();
    }
  };
  const setDecision = async (status: PieceStatus) => {
    if (!data) return;
    const decision =
      status === "Aprobada"
        ? "approved"
        : status === "Cambios solicitados"
          ? "changesRequested"
          : "revoked";
    const note = changeRequest.trim();
    if (decision === "changesRequested" && !note) {
      persisted.setError(
        "Escribí un comentario que explique qué cambios solicitás para esta versión.",
      );
      return;
    }
    const saved = await persisted.save(() =>
      persisted.decide({
        pieceVersionId: data.versionId,
        decision,
        expectedCurrentDecisionId: data.currentDecisionId,
        expectedInputHash: data.inputHash,
        expectedReviewId: data.review?._id ?? null,
        ...(decision === "approved" && requiresException
          ? { exception: { reason: exceptionReason, note: exception } }
          : {}),
        ...(decision === "changesRequested" ? { note } : {}),
      }),
    );
    if (saved && selectionRef.current === selectedKey) {
      setModal(null);
      setException("");
      setChangeRequest("");
      if (decision === "changesRequested") {
        setFilter("all");
        setRightTab("Comentarios");
        setRightOpen(true);
        setToast("Cambios solicitados y comentario guardado");
      } else {
        setToast("Decisión humana guardada");
      }
    }
  };
  const openAiReview = () => {
    setFilter("agent");
    setRightTab("Comentarios");
    setRightOpen(true);
    setShowPins(true);
    const finding =
      pieceComments.find((c) => c.kind === "agent" && !c.resolved) ??
      pieceComments.find((c) => c.kind === "agent");
    if (finding) selectComment(finding.id);
  };
  const download = () => {
    const a = document.createElement("a");
    a.href = piece.originalImage ?? piece.image;
    a.download = piece.filename;
    a.click();
  };
  const editComment = async (id: string, body: string) =>
    Boolean(
      await persisted.save(() =>
        persisted.edit({ commentId: id as Id<"qaVisualComments">, body }),
      ),
    );
  const removeComment = async (id: string) => {
    await persisted.save(() =>
      persisted.remove({ commentId: id as Id<"qaVisualComments"> }),
    );
  };
  const linkOffer = async (row: string, ordinal: string, note: string) => {
    if (!currentPiece.pieceId) return;
    const saved = await persisted.save(() =>
      persisted.linkOffer({
        campaignId: campaignId as Id<"qaVisualCampaigns">,
        pieceId: currentPiece.pieceId!,
        row,
        ordinal,
        note,
      }),
    );
    if (saved) setToast("Vínculo guardado. Se está actualizando el pedido.");
  };
  return {
    activeId: currentPiece.id,
    activePieces,
    results,
    reviewer,
    aiReview,
    approvals,
    artboardRef,
    cancelImageComment,
    changeVersion,
    choosePiece,
    comments,
    currentStatus,
    download,
    draft,
    drawing,
    decisionMode,
    setDecisionMode,
    changeRequest,
    setChangeRequest,
    exception,
    exceptionReason,
    setExceptionReason,
    filter,
    filteredPieces,
    humanReview,
    inputRef,
    inventory,
    latestDecision,
    leftOpen,
    leftTab,
    modal,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    openAiReview,
    pan,
    pendingPin,
    pendingMark,
    piece,
    pieceComments,
    pieceMarks,
    pieces,
    pinToolRef,
    publish,
    publishImageComment,
    query,
    replyTo,
    replyVisibility,
    setReplyVisibility,
    publishVoice,
    requiresException,
    rightOpen,
    rightTab,
    selectComment,
    selected,
    setDecision,
    setDraft,
    setException,
    setFilter,
    setLeftOpen,
    setLeftTab,
    setModal,
    setPan,
    setPendingPin,
    setQuery,
    setReplyTo,
    setRightOpen,
    setRightTab,
    setSelected,
    setShowPins,
    setFilters,
    setToast,
    setTool,
    setZoom,
    showPins,
    filters,
    statuses,
    toast,
    toggleResolved,
    tool,
    version,
    visibleComments,
    zoom,
    detail: data,
    saving: persisted.busy,
    saveError: persisted.error,
    canReview: Boolean(data),
    editComment,
    removeComment,
    linkOffer,
  };
}
export type ReviewSession = ReturnType<typeof useReviewSession>;
