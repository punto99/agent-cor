import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useAction, useMutation, useQuery } from "convex/react";
import {
  answerFits,
  checkAnswer,
  orderHash,
  placeChoice,
  rowHash,
  type MappingChoice,
  type Proposal,
} from "@/convex/qaVisual/model/mappingReview";
import type { FunctionArgs } from "convex/server";
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronUp,
  CircleCheck,
  CircleDashed,
  Download,
  EyeOff,
  LoaderCircle,
  MessageSquare,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Square,
  Undo2,
  X,
} from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { campaignError } from "@/app/lib/qa-visual/campaign-model";
import {
  OrderFactTags,
  RowDifferenceTags,
  RowFactTags,
} from "./MappingFactTags";
import { MappingFooterBars } from "./MappingFooterBars";
import { MappingHeaderBar } from "./MappingHeaderBar";
import {
  codeRowFor,
  foldName as fold,
  nameDate,
  nameWords as words,
  rankRows,
} from "@/convex/qaVisual/model/similarity";
import type { FolderInspection, SourceSelection } from "./FolderChecklist";
import { CellChange, ValueChange } from "./ValueChange";
import type { AssistantHandoff } from "./CampaignAssistant";
import { diffSummary, diffText } from "@/app/lib/qa-visual/text-diff";

import {
  choiceEdits,
  columnName,
  downloadCsvFile as download,
  nextSteps,
  rowData,
  rowSize,
  shortDate,
  stem,
  valueOf,
  type Candidate,
  type Choice,
  type Edit,
  type Filter,
  type Kind,
  type Mapping,
  type PieceState,
  type Problem,
  type Ready,
  type Row,
  type Screen,
  type Suggestion,
} from "@/app/lib/qa-visual/mapping-panel-helpers";
import { MappingSummary, Name } from "./MappingSummary";
import { MappingListDetail } from "./MappingListDetail";
import { MappingChangesView } from "./MappingChangesView";

export { MappingSummary };

/**
 * «Mapeo de piezas» (§5.5). Code compares the pieces, the CSV and the matrix and shows every
 * difference. For each one the team can choose the CSV row or the matrix order by hand, ask
 * Gemini to explain it and propose a fix, fix the CSV in Drive and update, approve that
 * two values say the same, or exclude the piece. Every change is verified by code and needs
 * an explicit authorization. Only the internal CSV can be modified; the client's matrix never.
 *
 * Layout: the pieces to solve on the left, the selected one (or the changes to apply) on the
 * right, and a bar with what is ready to apply or exclude.
 */
export function MappingPanel({
  mapping,
  deploymentSummary,
  campaignId,
  draft,
  selection,
  disabled,
  loading = false,
  onBusy,
  onRefresh,
  onAskAssistant,
  onChanged,
}: {
  mapping: Mapping;
  deploymentSummary?: Extract<
    FolderInspection,
    { folder: unknown }
  >["deploymentSummary"];
  campaignId: Id<"qaVisualCampaigns">;
  /** The campaign is being registered: nothing is imported until it is created. */
  draft: boolean;
  selection: SourceSelection;
  disabled: boolean;
  /** The folder is being inspected again. */
  loading?: boolean;
  onBusy: (busy: boolean) => void;
  /** Read-only re-check of Drive (does not mark the campaign as already updating). */
  onRefresh?: () => void;
  /** Opens the campaign assistant chat with focused context for a specific piece/cell. */
  onAskAssistant?: (handoff: AssistantHandoff) => void;
  /** The CSV, the exclusions or the equivalences changed: verify again. */
  onChanged: (inspection?: FolderInspection) => void;
}) {
  const where = { campaignId };
  const startReview = useMutation(api.qaVisual.mappingReviews.start);
  const stopReview = useMutation(api.qaVisual.mappingReviews.stop);
  const check = useAction(api.qaVisual.campaignRegistration.checkCsvFix);
  const apply = useAction(api.qaVisual.campaignRegistration.applyCsvFix);
  const approve = useAction(
    api.qaVisual.campaignRegistration.approveEquivalence,
  );
  const exclude = useMutation(api.qaVisual.overrides.excludePieces);
  const include = useMutation(api.qaVisual.overrides.includePiece);
  const revoke = useMutation(api.qaVisual.equivalences.revoke);
  const exclusions = useQuery(api.qaVisual.overrides.exclusions, {
    campaignId,
  });
  // Gemini's saved answers, one per piece; each is shown while the piece's data is the same.
  const answers = useQuery(api.qaVisual.mappingReviews.proposals, {
    campaignId,
  });
  const equivalences = useQuery(api.qaVisual.equivalences.list, {
    campaignId,
  });
  const saveChoices = useMutation(
    api.qaVisual.mappingChoices.save,
  ).withOptimisticUpdate((store, args) => {
    const key = { campaignId: args.campaignId };
    const current = store.getQuery(api.qaVisual.mappingChoices.get, key);
    if (!current) return;
    const next = new Map(current.map((c) => [c.piece, c]));
    for (const choice of args.choices)
      if (
        choice.csvLine !== undefined ||
        choice.order !== undefined ||
        choice.dismissed !== undefined
      )
        next.set(choice.piece, choice);
      else next.delete(choice.piece);
    store.setQuery(api.qaVisual.mappingChoices.get, key, [...next.values()]);
  });
  const [pending, setPending] = useState<
    | "check"
    | "apply"
    | "exclude"
    | "approve"
    | "refresh"
    | "start"
    | "stop"
    | null
  >(null);
  const [checked, setChecked] = useState<{
    key: string;
    errors?: string[];
    warnings?: string[];
    next?: string[];
  }>();
  const [authorized, setAuthorized] = useState(false);
  const [chosen, setChosen] = useState<string[]>([]);
  const [reason, setReason] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [fixed, setFixed] = useState<{ name: string; content: string }>();
  const [screen, setScreen] = useState<Screen>("summary");
  const [picked, setFilter] = useState<Filter>("all");
  // The piece of the table whose decision is open, under its row.
  const [open, setOpen] = useState<{ piece: string; cell: string }>();
  const [query, setQuery] = useState("");
  // Search and «Ver todas» of the rows offered to one piece.
  const [picker, setPicker] = useState({ piece: "", text: "", all: false });
  // Rows of the table, to keep the open one in view.
  const tableRows = useRef(new Map<string, HTMLTableRowElement>());
  useEffect(() => {
    if (screen === "table" && open)
      tableRows.current.get(open.piece)?.scrollIntoView({ block: "nearest" });
  }, [screen, open]);
  // The panel of a cell floats over the table, under its cell (or above it, if it does not
  // fit below): the rows keep their place.
  const gridWrap = useRef<HTMLDivElement>(null);
  const cellPop = useRef<HTMLDivElement>(null);
  const [popAt, setPopAt] = useState<{ top: number; left: number }>();
  const openKey = open ? `${open.piece}|${open.cell}` : "";
  useLayoutEffect(() => {
    const wrap = gridWrap.current;
    const pop = cellPop.current;
    if (!open || !wrap || !pop) {
      setPopAt((prev) => (prev === undefined ? prev : undefined));
      return;
    }
    const anchor =
      wrap.querySelector<HTMLElement>(
        `[data-cell-key="${CSS.escape(`${open.piece}|${open.cell}`)}"]`,
      ) ?? tableRows.current.get(open.piece);
    if (!anchor) return;
    const a = anchor.getBoundingClientRect();
    const w = wrap.getBoundingClientRect();
    const height = pop.offsetHeight;
    const below = a.bottom - w.top + wrap.scrollTop + 4;
    const above = a.top - w.top + wrap.scrollTop - height - 4;
    const top = Math.round(
      a.bottom + height + 8 > w.bottom && above >= wrap.scrollTop
        ? above
        : below,
    );
    const left = Math.round(
      Math.max(
        8,
        Math.min(
          a.left - w.left + wrap.scrollLeft,
          wrap.scrollLeft + wrap.clientWidth - pop.offsetWidth - 8,
        ),
      ),
    );
    setPopAt((prev) =>
      prev && prev.top === top && prev.left === left ? prev : { top, left },
    );
  }, [openKey, screen, picked, query, picker.all, picker.text]);
  // On a short screen the panel may fall below the visible part of the table: bring it into
  // view, so its buttons («Aprobar») are not hidden.
  useEffect(() => {
    if (!openKey) return;
    const id = requestAnimationFrame(() => {
      cellPop.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
    });
    return () => cancelAnimationFrame(id);
  }, [openKey]);
  // A click outside the panel, or Escape, closes it.
  useEffect(() => {
    if (!open) return;
    const outside = (event: MouseEvent) => {
      const target = event.target as Element | null;
      if (
        !target ||
        cellPop.current?.contains(target) ||
        target.closest("[data-cell], .qc-grid-row, .qc-mapping-bars")
      )
        return;
      setOpen(undefined);
    };
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setOpen(undefined);
      }
    };
    document.addEventListener("mousedown", outside);
    document.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("mousedown", outside);
      document.removeEventListener("keydown", escape, true);
    };
  }, [open]);
  const ready = mapping.status === "ready" ? mapping : undefined;
  // Drop pieces marked for exclusion once they are no longer unmapped.
  useEffect(() => {
    if (!ready) return;
    const active = new Set(ready.problems.map((p) => p.piece));
    setChosen((prev) =>
      prev.every((p) => active.has(p))
        ? prev
        : prev.filter((p) => active.has(p)),
    );
  }, [ready]);
  // Runs, answers and choices belong to the campaign and its sources, not to a Drive version
  // of the CSV: each answer and each choice is checked against the current rows.
  const hasCsv = Boolean(ready && selection.csvFileId);
  const review = useQuery(
    api.qaVisual.mappingReviews.current,
    hasCsv ? { campaignId, selection } : "skip",
  );
  const reviewing = review?.status === "running" ? review : undefined;
  const saved = useQuery(
    api.qaVisual.mappingChoices.get,
    hasCsv ? { campaignId } : "skip",
  );
  const loadingReview =
    hasCsv &&
    (review === undefined || saved === undefined || answers === undefined);
  const busy = disabled || Boolean(pending) || loadingReview;
  const locked = busy || Boolean(reviewing);
  const mappingBusy = Boolean(pending) || Boolean(reviewing) || loadingReview;
  useEffect(() => {
    onBusy(mappingBusy);
  }, [mappingBusy, onBusy]);
  const { choices, suggestions, staleChoices } = useMemo(() => {
    const problems = new Map(ready?.problems.map((p) => [p.piece, p]));
    const freeRows = ready?.freeRows ?? [];
    const free = new Map(freeRows.map((r) => [r.csvLine, r]));
    // The saved choices, each where its row is now; a choice whose row or order changed is
    // stale: the piece shows why and waits for a new choice.
    const choices: Record<string, Choice> = Object.create(null);
    const staleChoices = new Map<string, string>();
    const suggestions = new Map<string, Suggestion>();
    const taken = new Map<number, string>();
    for (const { piece, dismissed: _, ...choice } of saved ?? []) {
      const problem = problems.get(piece);
      // Empty entries come from the automatic choices of Gemini, which no longer exist.
      if (
        !problem ||
        (choice.csvLine === undefined && choice.order === undefined)
      )
        continue;
      const place = placeChoice(choice, problem, freeRows);
      if (place.status === "gone") continue;
      const line = place.status === "ok" ? place.csvLine : undefined;
      if (place.status === "stale" || (line !== undefined && taken.has(line))) {
        staleChoices.set(
          piece,
          place.status === "stale"
            ? place.reason
            : `La fila que elegiste ya está elegida para otra pieza. Elegila de nuevo.`,
        );
        continue;
      }
      const { rowHash: _r, orderHash: _o, scope, ...rest } = choice;
      choices[piece] = {
        ...rest,
        // «Every campaign of the client» no longer exists: such a choice is for the campaign.
        ...(scope ? { scope: scope === "piece" ? "piece" : "campaign" } : {}),
        ...(line !== undefined ? { csvLine: line } : {}),
      };
      if (line !== undefined) taken.set(line, piece);
    }
    // Two free rows with the same data: the team chooses, not Gemini nor the panel.
    const twins = (line: number) => {
      const row = free.get(line);
      return row
        ? freeRows.filter(
            (r) =>
              r.csvLine !== line &&
              !taken.has(r.csvLine) &&
              rowData(r) === rowData(row),
          )
        : [];
    };
    // Gemini's answers, each compared with the rows it saw: current or outdated. They are
    // proposals: nothing is marked to apply until the team accepts them.
    for (const { model: _, deps, ...answer } of answers ?? []) {
      const problem = problems.get(answer.piece);
      // An answer about the row of a piece that now has its row (or the reverse) was about a
      // problem already solved: it is not shown, not even as outdated.
      if (!problem || !answerFits(deps, problem.status)) continue;
      const state = checkAnswer(
        { deps, csvLine: answer.csvLine, order: answer.order },
        problem,
        freeRows,
      );
      if (!state.current) {
        suggestions.set(answer.piece, {
          ...answer,
          csvLine: undefined,
          order: undefined,
          rejected: undefined,
          hasEdits: false,
          outdated: state.reason,
        });
        continue;
      }
      const proposal: Suggestion = {
        ...answer,
        ...(state.csvLine !== undefined ? { csvLine: state.csvLine } : {}),
      };
      suggestions.set(proposal.piece, proposal);
      if (!proposal.hasEdits || proposal.csvLine === undefined) continue;
      const owner = taken.get(proposal.csvLine);
      if (owner && owner !== proposal.piece) {
        suggestions.set(proposal.piece, {
          ...proposal,
          csvLine: undefined,
          hasEdits: false,
          rejected: `La fila de la línea ${proposal.csvLine} ya está elegida para otra pieza. Elegí la fila a mano.`,
          rejectedKind: "taken",
          rejectedLines: [proposal.csvLine],
        });
        continue;
      }
      const same = twins(proposal.csvLine);
      if (same.length)
        suggestions.set(proposal.piece, {
          ...proposal,
          csvLine: undefined,
          hasEdits: false,
          rejected: `Las líneas ${[proposal.csvLine, ...same.map((r) => r.csvLine)].join(" y ")} tienen los mismos datos: elegí vos cuál es la de esta pieza.`,
          rejectedKind: "repeated",
          rejectedLines: [proposal.csvLine, ...same.map((r) => r.csvLine)],
        });
    }
    for (const { piece, error } of review?.failed ?? [])
      if (!suggestions.has(piece) || suggestions.get(piece)?.outdated)
        suggestions.set(piece, {
          piece,
          source: "code",
          explanation: error,
          hasEdits: false,
          failed: true,
        });
    // Rows the code finds by the name, without the AI: only where the name leaves no doubt,
    // and only as proposals. A row two pieces would take is left to the team.
    const repeatedLines = new Set(
      ready?.problems.flatMap((p) =>
        p.status === "csv_duplicate" ? (p.csvLines ?? []) : [],
      ),
    );
    const proposed = new Set(
      [...suggestions.values()].flatMap((s) =>
        s.hasEdits && s.csvLine !== undefined ? [s.csvLine] : [],
      ),
    );
    const available = freeRows.filter(
      (r) =>
        !taken.has(r.csvLine) &&
        !proposed.has(r.csvLine) &&
        !repeatedLines.has(r.csvLine),
    );
    const byCode = new Map<string, Row>();
    for (const problem of ready?.problems ?? []) {
      const current = suggestions.get(problem.piece);
      const chosen = choices[problem.piece]?.csvLine;
      if (
        problem.status !== "csv_missing" ||
        (choices[problem.piece] && chosen === undefined) ||
        // A usable answer of the AI comes first; one without a row («no está claro») does not
        // stop the code when another choice left a single row with the piece's name.
        (current && !current.outdated && !current.failed && current.hasEdits)
      )
        continue;
      // A piece already marked keeps knowing that its row is the one the code found.
      // It is judged among all the free rows, as if nothing were chosen yet.
      const row = codeRowFor(
        { name: problem.piece, width: problem.width, height: problem.height },
        chosen !== undefined
          ? freeRows.filter((r) => !repeatedLines.has(r.csvLine))
          : available,
        rowSize,
        (r) => valueOf(r.values, "SLOT_FECHA"),
      );
      if (row && (chosen === undefined || row.csvLine === chosen))
        byCode.set(problem.piece, row);
    }
    const lineCount = new Map<number, number>();
    for (const row of byCode.values())
      lineCount.set(row.csvLine, (lineCount.get(row.csvLine) ?? 0) + 1);
    for (const [piece, row] of byCode) {
      if (lineCount.get(row.csvLine) !== 1) continue;
      const day = nameDate(piece);
      suggestions.set(piece, {
        piece,
        source: "code",
        explanation:
          `El ID_PIEZA de la línea ${row.csvLine} tiene todas las palabras del nombre de la pieza` +
          (day && freeRows.some((r) => r !== row && r.id === row.id)
            ? ` y su SLOT_FECHA es el de la pieza (${day}).`
            : "."),
        csvLine: row.csvLine,
        hasEdits: true,
      });
    }
    return { choices, suggestions, staleChoices };
  }, [ready, review, saved, answers]);
  // Choosing «Son lo mismo» makes the open panel taller («Vale para», «Aprobar»): keep it whole in
  // view instead of leaving its buttons below the visible part of the table.
  const openChoiceKey = open ? JSON.stringify(choices[open.piece] ?? null) : "";
  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() =>
      cellPop.current?.scrollIntoView({ block: "nearest", inline: "nearest" }),
    );
    return () => cancelAnimationFrame(frame);
  }, [open, openChoiceKey]);
  const scheduled = useMemo(() => new Set(reviewing?.scheduled), [reviewing]);
  // The free rows most similar to each piece without a row, as the table offers them.
  const similarRows = useMemo(
    () =>
      new Map(
        (ready?.problems ?? [])
          .filter((p) => p.status === "csv_missing")
          .map((p) => [
            p.piece,
            rankRows(
              { name: p.piece, width: p.width, height: p.height },
              ready!.freeRows,
              rowSize,
            ).slice(0, 8),
          ]),
      ),
    [ready],
  );
  const edits = useMemo(
    () =>
      ready
        ? choiceEdits(
            ready.problems,
            choices,
            ready.freeRows,
            suggestions,
            new Set(chosen),
          )
        : [],
    [ready, choices, suggestions, chosen],
  );
  const editsKey = JSON.stringify(edits);
  const verified =
    checked?.key === editsKey && !checked.errors?.length ? checked : undefined;
  const takenLines = new Map(
    Object.entries(choices).flatMap(([piece, c]) =>
      c.csvLine !== undefined ? [[c.csvLine, piece] as const] : [],
    ),
  );

  async function run<T>(
    kind: NonNullable<typeof pending>,
    task: () => Promise<T>,
  ) {
    setPending(kind);
    setError("");
    setNotice("");
    try {
      return await task();
    } catch (cause) {
      setError(campaignError(cause));
    } finally {
      setPending(null);
    }
  }

  const saveManual = (changes: MappingChoice[]) => {
    if (!hasCsv || !changes.length) return;
    void saveChoices({ campaignId, choices: changes }).catch((cause) =>
      setError(campaignError(cause)),
    );
    setChecked(undefined);
    setAuthorized(false);
    setFixed(undefined);
  };
  /** A choice keeps the hash of its row or order: it follows the row if lines move. */
  const anchored = (
    piece: string,
    choice: Choice | undefined,
  ): MappingChoice => {
    if (choice?.csvLine !== undefined) {
      const row = ready?.freeRows.find((r) => r.csvLine === choice.csvLine);
      return {
        piece,
        ...choice,
        ...(row ? { rowHash: rowHash(row.values) } : {}),
      };
    }
    if (choice?.order !== undefined) {
      const order = ready?.problems
        .find((p) => p.piece === piece)
        ?.candidates?.find((c) => c.row === choice.order);
      return {
        piece,
        ...choice,
        ...(order ? { orderHash: orderHash(order) } : {}),
      };
    }
    return { piece };
  };
  const autoMarked = useRef(new Set<string>());
  const proposalKey = (piece: string, proposal: Choice) =>
    `${piece}|${proposal.csvLine ?? ""}|${proposal.order ?? ""}`;
  const rememberProposal = (piece: string) => {
    const proposal = proposalOf(piece);
    if (proposal) autoMarked.current.add(proposalKey(piece, proposal));
  };
  const choose = (piece: string, choice: Choice | undefined) => {
    if (!choice) rememberProposal(piece);
    saveManual([anchored(piece, choice)]);
  };
  /** The change the AI or the code proposes for a piece, when it can be marked as it is. */
  const proposalOf = (piece: string): Choice | undefined => {
    const s = suggestions.get(piece);
    if (!s || s.failed || s.outdated || s.rejected || !s.hasEdits) return;
    if (s.csvLine !== undefined) return { csvLine: s.csvLine };
    if (s.order) return { order: s.order, mode: "csv" };
  };
  /** Marks the proposals of Gemini for these pieces; a row already chosen is skipped. */
  const acceptProposals = (pieces: string[]) => {
    const used = new Set(takenLines.keys());
    const marked = pieces.flatMap((piece) => {
      const proposal = proposalOf(piece);
      if (!proposal || choices[piece]) return [];
      if (proposal.csvLine !== undefined) {
        if (used.has(proposal.csvLine)) return [];
        used.add(proposal.csvLine);
      }
      autoMarked.current.add(proposalKey(piece, proposal));
      return [anchored(piece, proposal)];
    });
    saveManual(marked);
  };
  /** «Descartar»: no change stays marked. */
  const dismissChoices = () => {
    for (const piece of Object.keys(choices)) rememberProposal(piece);
    saveManual(Object.keys(choices).map((piece) => ({ piece })));
  };
  /** After applying: the choices of the corrected pieces are done. */
  const discardChoices = (pieces: string[]) =>
    saveManual([...new Set(pieces)].map((piece) => ({ piece })));

  // Auto-mark valid AI proposals so the user can go straight to «Revisar y aplicar»,
  // while still being able to uncheck or edit any row beforehand.
  useEffect(() => {
    if (!ready || !hasCsv || loadingReview) return;
    const toMark: string[] = [];
    for (const problem of ready.problems) {
      const piece = problem.piece;
      if (choices[piece]) continue;
      const suggestion = suggestions.get(piece);
      if (!suggestion || suggestion.source !== "ai") continue;
      const proposal = proposalOf(piece);
      if (!proposal) continue;
      const key = proposalKey(piece, proposal);
      if (autoMarked.current.has(key)) continue;
      autoMarked.current.add(key);
      toMark.push(piece);
    }
    if (toMark.length) acceptProposals(toMark);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, hasCsv, loadingReview, answers, saved]);

  // Pieces without a current answer of the AI (new, changed, outdated or failed) nor a row
  // the code found by the name.
  const isUnreviewed = (piece: string) => {
    // A piece whose row or order is already chosen does not need the AI.
    if (choices[piece]) return false;
    const answer = suggestions.get(piece);
    if (!answer || answer.outdated || answer.failed) return true;
    return answer.source !== "ai" && !answer.hasEdits;
  };
  /** Who proposes the change of a piece, for its labels. */
  const proposer = (piece: string) =>
    suggestions.get(piece)?.source === "code" ? "code" : "ai";
  /** Gemini reviews only these pieces, and only when asked: it is never automatic. */
  const askGemini = (pieces: string[]) =>
    run("start", async () => {
      if (!ready || !hasCsv || !pieces.length) return;
      const missing = pieces.filter(isUnreviewed);
      const targets = missing.length ? missing : pieces;
      for (const piece of targets) {
        for (const key of [...autoMarked.current]) {
          if (key.startsWith(`${piece}|`)) autoMarked.current.delete(key);
        }
      }
      await startReview({
        campaignId,
        selection,
        pieces: targets,
      });
      setChecked(undefined);
      setAuthorized(false);
      setFixed(undefined);
    });

  const verifyEdits = () =>
    run("check", async () => {
      if (!ready) return;
      const result = await check({
        ...where,
        ...selection,
        csvHash: ready.csv.contentHash ?? "",
        edits,
      });
      if (result.error) return setError(result.error);
      setChecked({ key: editsKey, ...result });
    });

  const authorize = () =>
    run("apply", async () => {
      if (!ready) return;
      const model = review?.model;
      const result = await apply({
        ...where,
        ...selection,
        csvHash: ready.csv.contentHash ?? "",
        edits,
        ...(model ? { model } : {}),
      });
      if (result.error) {
        setError(result.error);
        if (result.download) setFixed(result.download);
        return;
      }
      discardChoices(edits.flatMap((edit) => (edit.piece ? [edit.piece] : [])));
      setFixed(undefined);
      setScreen("summary");
      setOpen(undefined);
      setNotice(
        `Se aplicaron ${result.applied} ${result.applied === 1 ? "cambio" : "cambios"} en «${ready.csv.name}». Drive guarda la versión anterior.` +
          (draft
            ? ""
            : " La campaña se está actualizando con el CSV corregido."),
      );
      onChanged(result.inspection);
    });

  const approveSame = (problem: Problem, choice: Choice) =>
    run("approve", async () => {
      const order = problem.candidates?.find((c) => c.row === choice.order);
      if (!order) return;
      const result = await approve({
        campaignId,
        ...selection,
        piece: problem.piece,
        order: order.row,
        scope: choice.scope ?? "campaign",
        equivalences: order.differences,
      });
      if (result.error) return setError(result.error);
      choose(problem.piece, undefined);
      setOpen(undefined);
      setNotice(
        `Equivalencia aprobada ${choice.scope === "piece" ? "solo para esta pieza" : "para toda esta campaña"}. El CSV no se modificó.${draft ? "" : " La campaña se está actualizando."}`,
      );
      onChanged(result.inspection);
    });

  // Reads Drive again. Choices and answers stay while their rows are the same.
  const refresh = () =>
    run("refresh", async () => {
      setChecked(undefined);
      setAuthorized(false);
      setFixed(undefined);
      (onRefresh ?? onChanged)();
    });

  const excludeChosen = () =>
    run("exclude", async () => {
      const { excluded } = await exclude({
        campaignId,
        fileNames: chosen,
        note: reason,
      });
      discardChoices(chosen);
      setChosen([]);
      setReason("");
      setNotice(
        `${excluded} ${excluded === 1 ? "pieza excluida" : "piezas excluidas"} del análisis.${draft ? "" : " La campaña se está actualizando."}`,
      );
      onChanged();
    });

  if (!ready)
    return (
      <section className="qc-mapping" aria-label="Mapeo de piezas">
        <div className="qc-callout danger" role="alert">
          <AlertCircle size={16} aria-hidden />
          <div>
            <strong>No se pudo revisar el mapeo de piezas</strong>
            <p>{mapping.status === "error" ? mapping.error : ""}</p>
          </div>
        </div>
      </section>
    );

  const complete = ready.unmapped === 0;
  // Pieces with a current answer of the AI: not the ones the code or the team resolved.
  const reviewedCount = ready.problems.filter((p) => {
    const answer = suggestions.get(p.piece);
    return answer?.source === "ai" && !answer.outdated;
  }).length;
  const byPiece = new Map(ready.problems.map((p) => [p.piece, p]));
  // Pieces in the order of the groups: the table and «Siguiente» follow it.
  const ordered = ready.groups.flatMap((g) =>
    g.pieces.filter((piece) => byPiece.has(piece)),
  );
  const stateOf = (piece: string): PieceState => {
    const choice = choices[piece];
    if (chosen.includes(piece)) return "exclude";
    if (
      choice?.csvLine !== undefined ||
      (choice?.order && choice.mode === "csv")
    )
      return "chosen";
    if (choice?.mode === "same") return "approve";
    return "pending";
  };
  const pendingCount = ordered.filter((p) => stateOf(p) === "pending").length;
  const needle = fold(query.trim());
  const matches = (piece: string) => !needle || fold(piece).includes(needle);
  const duplicateLines = new Set(
    ready.problems.flatMap((p) =>
      p.status === "csv_duplicate" ? (p.csvLines ?? []) : [],
    ),
  );
  const freeAt = (line: number | undefined) =>
    line === undefined
      ? undefined
      : ready.freeRows.find((r) => r.csvLine === line);
  /** The row a piece without a row would take: chosen, or proposed by the AI. */
  const targetRow = (piece: string) =>
    freeAt(choices[piece]?.csvLine ?? proposalOf(piece)?.csvLine);
  /**
   * The free rows clearly like a piece share their ID (and how similar they are): nothing in
   * the name tells them apart, so the team chooses. Code knows it without the AI.
   */
  const tiedRows = (piece: string) => {
    // Rows that repeat the exact name of another piece are that piece's to choose.
    const free = (similarRows.get(piece) ?? []).filter(({ row }) => {
      const owner = takenLines.get(row.csvLine);
      return (!owner || owner === piece) && !duplicateLines.has(row.csvLine);
    });
    const best = free[0];
    // Only rows clearly like the piece: most of the words of the name and the same size.
    const problem = byPiece.get(piece);
    if (!best || best.score < 0.8 || (problem?.width && !best.sized)) return [];
    const ties = free.filter(
      (item) =>
        fold(item.row.id) === fold(best.row.id) && item.score === best.score,
    );
    return ties.length > 1 ? ties.map(({ row }) => row.csvLine) : [];
  };
  const kindOf = (piece: string): Kind => {
    const problem = byPiece.get(piece)!;
    if (problem.status === "csv_duplicate") return "repeated";
    if (problem.status === "matrix_missing") return "matrix";
    if (problem.status === "matrix_ambiguous") return "ambiguous";
    if (targetRow(piece)) return "rename";
    const answer = suggestions.get(piece);
    if (answer?.rejectedKind) return answer.rejectedKind;
    if (tiedRows(piece).length) return "repeated";
    return answer?.source === "ai" && !answer.outdated ? "norow" : "nomatch";
  };
  /** The differences with the matrix of the row a piece will take, before it takes it. */
  const futureDifferences = (piece: string) => {
    if (byPiece.get(piece)?.status !== "csv_missing") return undefined;
    const target = targetRow(piece);
    // Without a row yet, repeated rows that all differ in the same way also tell it.
    const rows = target
      ? [target]
      : repeatedLines(piece).flatMap((line) => {
          const row = freeAt(line);
          return row ? [row] : [];
        });
    const [first] = rows;
    const matrix = first?.matrix;
    if (
      matrix?.status !== "missing" ||
      !matrix.differences?.length ||
      rows.some(
        (row) =>
          JSON.stringify(row.matrix?.differences) !==
          JSON.stringify(matrix.differences),
      )
    )
      return undefined;
    return matrix.differences;
  };
  const kindsOf = (piece: string): Kind[] => {
    const kind = kindOf(piece);
    const kinds = new Set<Kind>([kind]);
    if (byPiece.get(piece)?.status === "csv_missing") {
      kinds.add("nomatch");
      // A row found among rows with the same ID: the CSV still repeats it.
      if (repeatedLines(piece).length > 1) kinds.add("repeated");
      if (futureDifferences(piece)) kinds.add("matrix");
    }
    return [...kinds];
  };
  /** The CSV lines a piece is about, when it has more than one possible row. */
  const repeatedLines = (piece: string) => {
    const problem = byPiece.get(piece)!;
    if (problem.status === "csv_duplicate") return problem.csvLines ?? [];
    return suggestions.get(piece)?.rejectedKind === "repeated"
      ? (suggestions.get(piece)?.rejectedLines ?? [])
      : tiedRows(piece);
  };
  // A filter whose problem is gone (solved, or applied to the CSV) shows every piece again
  // instead of an empty table.
  const filter: Filter =
    picked !== "all" && !ordered.some((p) => kindsOf(p).includes(picked))
      ? "all"
      : picked;
  const inFilter = (piece: string) =>
    filter === "all" || kindsOf(piece).includes(filter);
  const visible = ordered.filter((p) => inFilter(p) && matches(p));
  const others = [
    {
      kind: "orphans" as const,
      label: "Filas del CSV sin pieza",
      count: ready.orphanRows.length,
    },
    {
      kind: "equivalences" as const,
      label: "Equivalencias aprobadas",
      count: equivalences?.items.length ?? 0,
    },
    {
      kind: "exclusions" as const,
      label: "Piezas excluidas",
      count: exclusions?.length ?? 0,
    },
  ].filter((item) => item.count > 0);
  const percent = (n: number) =>
    `${ready.total ? (n / ready.total) * 100 : 0}%`;
  /** Proposals of Gemini that can be marked and are not marked yet. */
  const openProposals = (pieces: string[]) =>
    pieces.filter((piece) => !choices[piece] && proposalOf(piece));
  const showTable = (next: Filter, piece?: string) => {
    setFilter(next);
    setQuery("");
    // From a finding about the matrix, the cell of the matrix; otherwise the piece's cell.
    const problem = piece ? byPiece.get(piece) : undefined;
    const cell =
      problem && next === "matrix"
        ? ((shownOrder(problem)?.differences ??
            futureDifferences(problem.piece))?.[0]?.column ??
          primaryCell(problem))
        : problem
          ? primaryCell(problem)
          : "id";
    setOpen(piece ? { piece, cell } : undefined);
    setScreen("table");
  };

  const toggleChosen = (piece: string, on: boolean) =>
    setChosen((list) =>
      on ? [...list, piece] : list.filter((p) => p !== piece),
    );

  const rowFacts = (problem: Problem, row: Row) => (
    <RowFactTags problem={problem} row={row} />
  );
  const orderFacts = (problem: Problem, order: Candidate) => (
    <OrderFactTags problem={problem} order={order} />
  );

  /** Rows with the same value in every column shown. */
  function sameRows(rows: Row[]) {
    return rows.every((row) => rowData(row) === rowData(rows[0]));
  }

  const rowDifferences = (row: Row, group: Row[]) => (
    <RowDifferenceTags row={row} group={group} />
  );

  /** Pieces whose order differs from the matrix in the same values as `order`. */
  function sameDifference(order: Candidate) {
    const key = (d: Candidate["differences"][number]) =>
      [d.column, fold(d.csvValue), fold(d.matrixValue)].join("|");
    const wanted = order.differences.map(key);
    return ready!.problems.filter(
      (p) =>
        p.status === "matrix_missing" &&
        p.candidates?.some((c) => {
          const own = new Set(c.differences.map(key));
          return wanted.every((k) => own.has(k));
        }),
    ).length;
  }

  /** The cell whose panel opens from the whole row: where the problem of the piece is. */
  function primaryCell(problem: Problem) {
    if (problem.status === "matrix_missing")
      return shownOrder(problem)?.differences[0]?.column ?? "orders";
    if (problem.status === "matrix_ambiguous") return "orders";
    return "id";
  }
  const isOpenCell = (piece: string, cell: string) =>
    open?.piece === piece && open.cell === cell;
  const toggleCell = (piece: string, cell: string) =>
    setOpen(isOpenCell(piece, cell) ? undefined : { piece, cell });
  const done = () => {
    setOpen(undefined);
    setPicker({ piece: "", text: "", all: false });
  };

  function askAssistantAbout(problem: Problem, column?: string) {
    if (!onAskAssistant) return;
    const piece = problem.piece;
    const order = shownOrder(problem);
    const suggestion = suggestions.get(piece);
    const csvValues = Object.fromEntries(
      (problem.csv ?? []).map((v) => [columnName[v.column] ?? v.column, v.value]),
    );
    const diff = column
      ? (order?.differences ?? futureDifferences(piece))?.find(
          (d) => d.column === column,
        )
      : undefined;
    const focusContext: Record<string, unknown> = {
      archivo: piece,
      ...(problem.width && problem.height
        ? { medidasImagen: `${problem.width}x${problem.height}` }
        : {}),
      estadoProblema: problem.status,
      ...(problem.csvLines?.length ? { filasCsv: problem.csvLines } : {}),
      datosCsv: csvValues,
      ...(order
        ? {
            pedidoComparadoActualmente: {
              filaMatriz: order.row,
              valores: Object.fromEntries(
                order.values.map((v) => [
                  columnName[v.column] ?? v.column,
                  v.value,
                ]),
              ),
              ...(order.width && order.height
                ? { medidas: `${order.width}x${order.height}` }
                : {}),
              diferencias: order.differences.map((d) => ({
                columna: columnName[d.column] ?? d.column,
                csv: d.csvValue || "(vacío)",
                matriz: d.matrixValue || "(vacío)",
              })),
            },
          }
        : {}),
      ...(problem.candidates?.length
        ? {
            todosLosPedidosCandidatosDeLaMatriz: problem.candidates
              .slice(0, 8)
              .map((c) => ({
                filaMatriz: c.row,
                valores: Object.fromEntries(
                  c.values.map((v) => [
                    columnName[v.column] ?? v.column,
                    v.value,
                  ]),
                ),
                ...(c.width && c.height
                  ? { medidas: `${c.width}x${c.height}` }
                  : {}),
                diferencias: c.differences.map((d) => ({
                  columna: columnName[d.column] ?? d.column,
                  csv: d.csvValue || "(vacío)",
                  matriz: d.matrixValue || "(vacío)",
                })),
              })),
          }
        : {}),
      ...(equivalences?.items.length
        ? {
            equivalenciasActivasEnLaCampana: equivalences.items.map((e) => ({
              columna: columnName[e.column] ?? e.column,
              csv: e.csvValue,
              matriz: e.matrixValue,
              alcance: e.piece ? `solo pieza ${e.piece}` : "toda la campaña",
            })),
          }
        : {}),
      ...(suggestion
        ? {
            recomendacionActualDeLaIa: {
              origen: suggestion.source,
              filaMatrizSugerida: suggestion.order,
              filaCsvSugerida: suggestion.csvLine,
              accionRecomendada:
                suggestion.recommendedMode === "same"
                  ? "Aprobar equivalencia («Son lo mismo»)"
                  : suggestion.hasEdits
                    ? "Cambiar el CSV"
                    : "Sin edición propuesta",
              explicacion: suggestion.explanation,
            },
          }
        : {}),
    };
    const prompt = diff
      ? `Explicame en detalle qué conviene hacer con la pieza «${stem(piece)}» (${columnName[diff.column] ?? diff.column}: «${diff.csvValue || "(vacío)"}» en el CSV vs «${diff.matrixValue}» en la matriz). ¿Conviene aprobar «Son lo mismo», cambiar el CSV o elegir otro pedido de la matriz?`
      : `Explicame en detalle qué problema tiene la pieza «${stem(piece)}» y cuál es la mejor acción para resolverla.`;
    onAskAssistant({
      id: Date.now(),
      prompt,
      focusContext,
    });
  }

  /**
   * The small panel of one cell: a title that says what is wrong, only what fixes that cell,
   * and, on the right, the AI and «Excluir». Nothing else.
   */
  function cellPanel(
    problem: Problem,
    title: ReactNode,
    body: ReactNode,
    column?: string,
  ) {
    const piece = problem.piece;
    const state = stateOf(piece);
    const suggestion = suggestions.get(piece);
    const warning = staleChoices.get(piece)
      ? staleChoices.get(piece)
      : suggestion?.failed
        ? `La IA no pudo revisarla: ${suggestion.explanation}`
        : suggestion?.outdated
          ? `${suggestion.outdated} Volvé a revisarla con IA.`
          : suggestion?.rejected;
    return (
      <div className="qc-cellpanel">
        <div className="qc-cellpanel-head">
          <strong>{title}</strong>
          <span className="qc-cellpanel-tools">
            {onAskAssistant && state !== "exclude" && (
              <button
                type="button"
                className="qc-button ghost small"
                disabled={busy}
                title="Abrir el chat del asistente con el contexto de esta pieza"
                onClick={() => askAssistantAbout(problem, column)}
              >
                <MessageSquare size={13} aria-hidden />
                Consultar en chat
              </button>
            )}
            {!reviewing && hasCsv && state !== "exclude" && (
              <button
                type="button"
                className="qc-button ghost small"
                disabled={busy}
                title="La IA propone cómo resolverla. No cambia nada."
                onClick={() => void askGemini([piece])}
              >
                <Sparkles size={13} aria-hidden />
                {scheduled.has(piece) && !suggestion
                  ? "IA revisando…"
                  : suggestion?.source === "ai" && !suggestion.outdated
                    ? "Volver a revisar con IA"
                    : "Revisar con IA"}
              </button>
            )}
            <button
              type="button"
              className="qc-button ghost small"
              disabled={busy}
              onClick={() => toggleChosen(piece, state !== "exclude")}
            >
              <EyeOff size={13} aria-hidden />
              {state === "exclude" ? "No excluir" : "Excluir"}
            </button>
            <button
              type="button"
              className="qc-cellpanel-close"
              aria-label="Cerrar"
              onClick={done}
            >
              <X size={15} aria-hidden />
            </button>
          </span>
        </div>
        {warning && <p className="qc-cellpanel-warn">{warning}</p>}
        {state === "exclude" ? (
          <p className="qc-cellpanel-text">
            Marcada para excluir del análisis. Escribí el motivo en la barra de
            abajo y tocá «Excluir del análisis».
          </p>
        ) : (
          body
        )}
      </div>
    );
  }

  /** One CSV row to choose: line, what it says and, among similar rows, how it differs. */
  function rowOption(problem: Problem, row: Row, group?: Row[]) {
    const owner = takenLines.get(row.csvLine);
    const used = owner && owner !== problem.piece;
    return (
      <li key={row.csvLine}>
        <span className="qc-cellpanel-row">
          <b>Línea {row.csvLine}</b>
          {rowFacts(problem, row)}
          {group ? (
            rowDifferences(row, group)
          ) : (
            <code className="qc-option-id">
              <Name
                text={row.id || "(sin ID)"}
                other={new Set(words(stem(problem.piece)))}
              />
            </code>
          )}
        </span>
        <button
          type="button"
          className="qc-button secondary small"
          disabled={busy || Boolean(used)}
          title={used ? `Elegida para ${owner}` : undefined}
          onClick={() => {
            choose(problem.piece, { csvLine: row.csvLine });
            done();
          }}
        >
          {used ? "En uso" : "Usar esta"}
        </button>
      </li>
    );
  }

  /** Search among the free rows of the CSV, the most similar to the piece first. */
  function rowPicker(problem: Problem, except: number[] = []) {
    const own = picker.piece === problem.piece;
    const search = fold((own ? picker.text : "").trim());
    const rows = rankRows(
      { name: problem.piece, width: problem.width, height: problem.height },
      ready!.freeRows,
      rowSize,
    )
      .map(({ row }) => row)
      .filter((row) => !except.includes(row.csvLine))
      .filter(
        (row) =>
          !search ||
          fold(
            [`${row.csvLine}`, row.id, ...row.values.map((v) => v.value)].join(
              " ",
            ),
          ).includes(search),
      )
      .slice(0, 6);
    return (
      <div className="qc-cellpanel-picker">
        <label className="qc-search">
          <Search size={14} aria-hidden />
          <input
            type="search"
            value={own ? picker.text : ""}
            placeholder="Buscar por nombre, línea o formato"
            aria-label="Buscar una fila del CSV"
            onChange={(event) =>
              setPicker({
                piece: problem.piece,
                text: event.target.value,
                all: true,
              })
            }
          />
        </label>
        <ul className="qc-cellpanel-rows">
          {rows.map((row) => rowOption(problem, row))}
          {!rows.length && (
            <li className="qc-cellpanel-text">
              {ready!.freeRows.length
                ? "Ninguna fila coincide con la búsqueda."
                : "No quedan filas libres en el CSV."}
            </li>
          )}
        </ul>
      </div>
    );
  }
  const pickerLink = (problem: Problem, label: string) => {
    const shown = picker.piece === problem.piece && picker.all;
    return (
      <button
        type="button"
        className="qc-link-button"
        onClick={() =>
          setPicker({ piece: problem.piece, text: "", all: !shown })
        }
      >
        {shown ? "Ocultar las otras filas" : label}
      </button>
    );
  };

  /** ID_PIEZA: which row of the CSV is the piece's. */
  function idPanel(problem: Problem) {
    const piece = problem.piece;
    const choice = choices[piece] ?? {};
    const kind = kindOf(piece);
    const suggestion = suggestions.get(piece);
    const listing = picker.piece === piece && picker.all;
    const lines =
      problem.status === "csv_duplicate"
        ? (problem.csvLines ?? [])
        : kind === "repeated"
          ? repeatedLines(piece)
          : [];
    const repeated = lines.flatMap((line) => {
      const row = rowAt(line);
      return row ? [row] : [];
    });
    if (problem.status === "csv_duplicate" && choice.csvLine !== undefined)
      return cellPanel(
        problem,
        `Queda la línea ${choice.csvLine}`,
        <>
          <p className="qc-cellpanel-text">
            A las otras filas con este nombre (
            {lines.filter((l) => l !== choice.csvLine).join(", ")}) se les quita
            el ID_PIEZA; el resto de sus datos no cambia.
          </p>
          <div className="qc-cellpanel-actions">
            <button
              type="button"
              className="qc-button ghost small"
              disabled={busy}
              onClick={() => choose(piece, undefined)}
            >
              Elegir otra
            </button>
          </div>
        </>,
      );
    if (repeated.length > 1)
      return cellPanel(
        problem,
        "¿Cuál de estas filas es la de esta pieza?",
        <>
          <p className="qc-cellpanel-text">
            {sameRows(repeated)
              ? `Las líneas ${lines.join(" y ")} tienen el mismo ID_PIEZA y los mismos datos.`
              : `Las líneas ${lines.join(" y ")} tienen el mismo ID_PIEZA. Cambian en lo que ves al lado de cada una.`}{" "}
            {problem.status === "csv_duplicate"
              ? "A las otras se les quita el ID."
              : "Su ID_PIEZA se corrige para que coincida con la pieza."}
          </p>
          <ul className="qc-cellpanel-rows">
            {repeated.map((row) => rowOption(problem, row, repeated))}
          </ul>
          {problem.status === "csv_missing" && (
            <div className="qc-cellpanel-actions">
              {pickerLink(problem, "Ninguna: elegir otra fila")}
            </div>
          )}
          {listing && rowPicker(problem, lines)}
        </>,
      );
    const target = targetRow(piece);
    if (target) {
      const marked = choice.csvLine === target.csvLine;
      return cellPanel(
        problem,
        `Línea ${target.csvLine} del CSV`,
        <>
          <p className="qc-cellpanel-text">
            {marked
              ? "Marcada para aplicar: su ID_PIEZA se corrige para que coincida con la pieza."
              : proposer(piece) === "code"
                ? "Encontrada por el nombre. Si la usás, su ID_PIEZA se corrige para que coincida con la pieza."
                : "La IA propone esta fila. Si la usás, su ID_PIEZA se corrige para que coincida con la pieza."}
            {!marked && !suggestion?.failed && suggestion?.explanation
              ? ` ${suggestion.explanation}`
              : ""}
          </p>
          <div className="qc-cellpanel-actions">
            {marked ? (
              <button
                type="button"
                className="qc-button ghost small"
                disabled={busy}
                onClick={() => choose(piece, undefined)}
              >
                Desmarcar
              </button>
            ) : (
              <button
                type="button"
                className="qc-button primary small"
                disabled={busy}
                onClick={() => {
                  choose(piece, { csvLine: target.csvLine });
                  done();
                }}
              >
                <Check size={14} aria-hidden />
                Usar esta fila
              </button>
            )}
            {pickerLink(problem, "No es esta: elegir otra fila")}
          </div>
          {listing && rowPicker(problem, [target.csvLine])}
        </>,
      );
    }
    const [title, text] =
      kind === "norow"
        ? [
            "No hay fila en el CSV para esta pieza",
            "La IA no encontró ninguna. Agregala al CSV en Drive y tocá «Actualizar», excluila, o elegí una fila:",
          ]
        : kind === "taken"
          ? ["Su fila ya es de otra pieza", "Elegí otra fila para esta pieza:"]
          : [
              "Ningún ID_PIEZA es igual al nombre de esta pieza",
              "Pedile a la IA que busque su fila, o elegila vos. Estas son las más parecidas:",
            ];
    return cellPanel(
      problem,
      title,
      <>
        <p className="qc-cellpanel-text">{text}</p>
        {rowPicker(problem)}
      </>,
    );
  }

  /** A column that differs from the matrix: they say the same, or the CSV takes its value. */
  function matrixPanel(problem: Problem, column: string) {
    const piece = problem.piece;
    const order = shownOrder(problem);
    const difference = (order?.differences ?? futureDifferences(piece))?.find(
      (d) => d.column === column,
    );
    if (!difference) return null;
    const title = `${columnName[column] ?? column}: «${difference.csvValue || "(vacío)"}» en el CSV, «${difference.matrixValue}» en la matriz`;
    if (!order)
      return cellPanel(
        problem,
        title,
        <>
          <p className="qc-cellpanel-text">
            Esta pieza todavía no tiene su fila. Elegila en la columna ID_PIEZA;
            después vas a poder decidir si son lo mismo o cambiar el CSV.
          </p>
          <div className="qc-cellpanel-actions">
            <button
              type="button"
              className="qc-button secondary small"
              onClick={() => setOpen({ piece, cell: "id" })}
            >
              Elegir la fila
              <ArrowRight size={14} aria-hidden />
            </button>
          </div>
        </>,
      );
    const choice = choices[piece] ?? {};
    const suggestion = suggestions.get(piece);
    const aiProposed = Boolean(
      suggestion &&
      !suggestion.outdated &&
      !suggestion.rejected &&
      !suggestion.failed &&
      suggestion.source === "ai" &&
      suggestion.order === order.row,
    );
    const mode = choice.order === order.row ? choice.mode : undefined;
    const scope = choice.scope ?? "campaign";
    const shared = sameDifference(order);
    const others = order.differences.filter((d) => d.column !== column);
    const candidates = problem.candidates ?? [];
    const listing = picker.piece === piece && picker.all;
    const canEquate = order.differences.every(
      (d) => d.csvValue.trim() && d.matrixValue.trim(),
    );
    const recommendedMode =
      suggestion?.recommendedMode === "same" && canEquate ? "same" : "csv";
    const recommendSame = aiProposed && recommendedMode === "same";
    const recommendCsv = aiProposed && recommendedMode === "csv";
    return cellPanel(
      problem,
      title,
      <>
        {aiProposed && suggestion && (
          <div className="qc-cellpanel-ai">
            <div className="qc-cellpanel-ai-head">
              <span className="qc-cellpanel-ai-title">
                <Sparkles size={13} aria-hidden />
                {recommendSame
                  ? `Propuesta de la IA: aprobar «Son lo mismo» («${difference.csvValue}» = «${difference.matrixValue}»)`
                  : `Propuesta de la IA: cambiar «${difference.csvValue || "(vacío)"}» por «${difference.matrixValue}» en el CSV`}
              </span>
              {onAskAssistant && (
                <button
                  type="button"
                  className="qc-link-button qc-cellpanel-ai-chat"
                  onClick={() => askAssistantAbout(problem, column)}
                >
                  <MessageSquare size={12} aria-hidden />
                  Profundizar en chat
                </button>
              )}
            </div>
            {suggestion.explanation && (
              <p className="qc-cellpanel-ai-why">{suggestion.explanation}</p>
            )}
          </div>
        )}
        <div className="qc-cellpanel-choices" role="radiogroup">
          <button
            type="button"
            role="radio"
            aria-checked={mode === "same"}
            className={recommendSame ? "is-ai-proposal" : undefined}
            disabled={busy || !canEquate}
            onClick={() =>
              choose(piece, { order: order.row, mode: "same", scope })
            }
          >
            <span className="qc-choice-head">
              <b>Son lo mismo</b>
              {recommendSame && (
                <span className="qc-choice-badge">Propuesta de la IA</span>
              )}
            </span>
            <small>
              {canEquate
                ? "El CSV no se cambia."
                : "No se puede aprobar cuando falta el dato en el CSV."}
            </small>
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={mode === "csv"}
            className={recommendCsv ? "is-ai-proposal" : undefined}
            disabled={busy}
            onClick={() =>
              choose(
                piece,
                mode === "csv"
                  ? { order: order.row }
                  : { order: order.row, mode: "csv" },
              )
            }
          >
            <span className="qc-choice-head">
              <b>Cambiar el CSV a «{difference.matrixValue}»</b>
              {recommendCsv && (
                <span className="qc-choice-badge">Propuesta de la IA</span>
              )}
            </span>
            <small>
              {mode === "csv"
                ? "Marcado: se escribe cuando apliques."
                : recommendCsv
                  ? "Es la opción que se marca si tocás el casillero o «Marcar propuestas»."
                  : "Se escribe cuando apliques."}
            </small>
          </button>
        </div>
        {mode === "same" && (
          <div className="qc-cellpanel-actions">
            <span className="qc-cellpanel-label">Vale para</span>
            <div
              className="qc-segmented"
              role="radiogroup"
              aria-label="Para qué piezas"
            >
              {(
                [
                  [
                    "campaign",
                    shared > 1
                      ? `Toda esta campaña (${shared} piezas)`
                      : "Toda esta campaña",
                  ],
                  ["piece", "Solo esta pieza"],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={scope === value}
                  disabled={locked}
                  onClick={() => choose(piece, { ...choice, scope: value })}
                >
                  {label}
                </button>
              ))}
            </div>
            <button
              type="button"
              className="qc-button primary small"
              disabled={locked}
              onClick={() => void approveSame(problem, choice)}
            >
              {pending === "approve" ? (
                <LoaderCircle size={14} className="qc-spin" aria-hidden />
              ) : (
                <Check size={14} aria-hidden />
              )}
              Aprobar
            </button>
          </div>
        )}
        <p className="qc-cellpanel-foot">
          Comparado con el pedido de la fila {order.row} de la matriz
          {order.row === suggestion?.order && suggestion.source === "ai"
            ? ", el que propone la IA"
            : ""}
          {others.length
            ? `. También difiere en ${others
                .map((d) => columnName[d.column] ?? d.column)
                .join(" y ")}: la decisión vale para todas.`
            : "."}{" "}
          {candidates.length > 1 && (
            <button
              type="button"
              className="qc-link-button"
              onClick={() => setPicker({ piece, text: "", all: !listing })}
            >
              {listing ? "Ocultar los otros pedidos" : "No es este pedido"}
            </button>
          )}
        </p>
        {listing && (
          <ul className="qc-cellpanel-rows">
            {candidates
              .filter((c) => c !== order)
              .map((candidate) => (
                <li key={candidate.row}>
                  <span className="qc-cellpanel-row">
                    <b>Fila {candidate.row}</b>
                    {orderFacts(problem, candidate)}
                    <span className="qc-cellpanel-text">
                      {candidate.differences.length
                        ? `Distinto en ${candidate.differences
                            .map((d) => columnName[d.column] ?? d.column)
                            .join(" y ")}`
                        : "Igual a la fila del CSV"}
                    </span>
                  </span>
                  <button
                    type="button"
                    className="qc-button secondary small"
                    disabled={busy}
                    onClick={() => {
                      choose(piece, { order: candidate.row });
                      setPicker({ piece: "", text: "", all: false });
                      const nextColumn = candidate.differences[0]?.column;
                      if (nextColumn) setOpen({ piece, cell: nextColumn });
                      else done();
                    }}
                  >
                    Elegir
                  </button>
                </li>
              ))}
          </ul>
        )}
      </>,
      column,
    );
  }

  /** More than one order: what tells them apart is missing in the CSV. */
  function ordersPanel(problem: Problem) {
    const candidates = problem.candidates ?? [];
    return cellPanel(
      problem,
      problem.status === "matrix_ambiguous"
        ? "Coincide con más de un pedido de la matriz"
        : "Ningún pedido de la matriz se parece a esta fila",
      <>
        <p className="qc-cellpanel-text">
          {problem.status === "matrix_ambiguous"
            ? "Estos pedidos dicen lo mismo y no se distinguen por medidas ni por fecha. Completá en el CSV las medidas o la fecha de esta pieza en Drive y tocá «Actualizar», o excluila."
            : "Revisá la fila en Drive y tocá «Actualizar», o excluí la pieza."}
        </p>
        {candidates.length > 0 && (
          <ul className="qc-cellpanel-rows">
            {candidates.map((candidate) => (
              <li key={candidate.row}>
                <span className="qc-cellpanel-row">
                  <b>Fila {candidate.row}</b>
                  {orderFacts(problem, candidate)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </>,
    );
  }

  function cellDetail(problem: Problem, cell: string) {
    if (cell === "id") return idPanel(problem);
    if (cell === "orders") return ordersPanel(problem);
    const panel = matrixPanel(problem, cell);
    if (panel) return panel;
    const fallbackColumn = differencesOf(problem)?.[0]?.column;
    if (fallbackColumn && fallbackColumn !== cell) {
      return matrixPanel(problem, fallbackColumn);
    }
    return problem.status === "csv_missing" ? idPanel(problem) : null;
  }

  function changesDetail() {
    return (
      <MappingChangesView
        csvName={ready!.csv.name}
        csvCanEdit={ready!.csv.canEdit}
        edits={edits}
        editsKey={editsKey}
        checked={checked}
        verified={verified}
        authorized={authorized}
        locked={locked}
        pending={pending}
        fixed={fixed}
        proposer={proposer}
        onViewPiece={(piece) => showTable("all", piece)}
        onToggleAuthorized={setAuthorized}
        onVerify={() => void verifyEdits()}
        onAuthorize={() => void authorize()}
        onDismiss={() => {
          dismissChoices();
          setChecked(undefined);
          setAuthorized(false);
          setScreen("table");
        }}
      />
    );
  }

  function listDetail(kind: "orphans" | "equivalences" | "exclusions") {
    return (
      <MappingListDetail
        kind={kind}
        orphanRows={ready!.orphanRows}
        equivalences={equivalences?.items ?? []}
        exclusions={exclusions ?? []}
        locked={locked}
        onRevokeEquivalence={(equivalenceId) =>
          void run("approve", async () => {
            await revoke({ campaignId, equivalenceId });
            setNotice(
              `Se quitó la equivalencia.${draft ? "" : " La campaña se está actualizando."}`,
            );
            onChanged();
          })
        }
        onIncludeExclusion={(row) =>
          void run("exclude", async () => {
            await include({ overrideId: row.id });
            setNotice(
              `«${row.name}» vuelve a analizarse.${draft ? "" : " La campaña se está actualizando."}`,
            );
            onChanged();
          })
        }
      />
    );
  }

  const rowAt = (line: number | undefined) =>
    line === undefined
      ? undefined
      : ready.freeRows.find((r) => r.csvLine === line);
  /** The order shown for a piece without its order: chosen, Gemini's or the closest. */
  const shownOrder = (problem: Problem) => {
    if (problem.status !== "matrix_missing") return undefined;
    const candidates = problem.candidates ?? [];
    const choice = choices[problem.piece];
    const suggestion = suggestions.get(problem.piece);
    return (
      candidates.find((c) => c.row === choice?.order) ??
      candidates.find((c) => c.row === suggestion?.order) ??
      candidates[0]
    );
  };
  /** The CSV row a piece would use: the chosen one or the one Gemini proposes. */
  const shownRow = (problem: Problem) => {
    const choice = choices[problem.piece];
    if (problem.status === "csv_missing")
      return rowAt(choice?.csvLine ?? proposalOf(problem.piece)?.csvLine);
    if (problem.status === "csv_duplicate") {
      const rows = (problem.csvLines ?? []).flatMap((line) => {
        const row = rowAt(line);
        return row ? [row] : [];
      });
      return (
        rows.find((r) => r.csvLine === choice?.csvLine) ??
        (rows.length && sameRows(rows) ? rows[0] : undefined)
      );
    }
    return undefined;
  };
  /** The line of the CSV a piece is shown at: its row, or the row it would take. */
  const lineOf = (problem: Problem) => {
    if (problem.status === "csv_missing") {
      const lines = repeatedLines(problem.piece);
      return (
        shownRow(problem)?.csvLine ??
        (lines.length ? Math.min(...lines) : undefined)
      );
    }
    const chosenLine = choices[problem.piece]?.csvLine;
    const lines = problem.csvLines ?? [];
    return chosenLine !== undefined && lines.includes(chosenLine)
      ? chosenLine
      : lines.length
        ? Math.min(...lines)
        : undefined;
  };
  // The table follows the CSV: by line, and the pieces without a row at the end.
  const sorted = visible
    .map((piece, i) => ({ piece, i, line: lineOf(byPiece.get(piece)!) }))
    .sort((a, b) => (a.line ?? Infinity) - (b.line ?? Infinity) || a.i - b.i)
    .map(({ piece }) => piece);
  const valuesOf = (problem: Problem) => {
    if (
      problem.status === "matrix_missing" ||
      problem.status === "matrix_ambiguous"
    )
      return problem.csv;
    const row = shownRow(problem);
    if (row) return row.values;
    // Repeated rows with the same data: what they say is known.
    const rows = repeatedLines(problem.piece).flatMap((line) => {
      const found = rowAt(line);
      return found ? [found] : [];
    });
    return rows.length && sameRows(rows) ? rows[0].values : undefined;
  };
  const identityColumns = Object.keys(columnName).filter(
    (c) => c !== "ID_PIEZA",
  );
  // The columns of the table: FORMATO_TIPO always; the other identity columns when one of the
  // pieces shown differs from the matrix there.
  /** The differences with the matrix of a piece: of its row, or of the row it will take. */
  const differencesOf = (problem: Problem) =>
    shownOrder(problem)?.differences ?? futureDifferences(problem.piece);
  const tableColumns = identityColumns.filter(
    (column) =>
      column === "FORMATO_TIPO" ||
      visible.some((piece) =>
        differencesOf(byPiece.get(piece)!)?.some((d) => d.column === column),
      ),
  );

  const quoted = (items: string[]) =>
    items
      .map((item) => `«${item}»`)
      .join(", ")
      .replace(/, ([^,]+)$/, " y $1");
  /** «agregar «OFFLINE_» y «_HOY»»: how the ID of a row changes to the piece's name. */
  const idChange = (piece: string) => {
    const row = targetRow(piece);
    const summary = row && diffSummary(diffText(row.id, stem(piece)), 6);
    if (!summary) return undefined;
    return [
      summary.added.length ? `agregar ${quoted(summary.added)}` : "",
      summary.removed.length ? `quitar ${quoted(summary.removed)}` : "",
    ]
      .filter(Boolean)
      .join(" y ");
  };
  /** «Formato: «POST» en el CSV, «Post Estático» en la matriz». */
  const differenceText = (differences: Candidate["differences"]) =>
    differences
      .map(
        (d) =>
          `${columnName[d.column] ?? d.column}: «${d.csvValue || "(vacío)"}» en el CSV, «${d.matrixValue}» en la matriz`,
      )
      .join(" · ");
  /** Pieces grouped by a text, the largest groups first. */
  function groupBy(
    pieces: string[],
    keyOf: (piece: string) => string | undefined,
  ) {
    const groups = new Map<string, string[]>();
    const rest: string[] = [];
    for (const piece of pieces) {
      const key = keyOf(piece);
      if (key === undefined) rest.push(piece);
      else groups.set(key, [...(groups.get(key) ?? []), piece]);
    }
    return {
      groups: [...groups.entries()]
        .map(([label, list]) => ({ label, pieces: list }))
        .sort((a, b) => b.pieces.length - a.pieces.length),
      rest,
    };
  }

  const kindName: Record<Kind, string> = {
    rename: "Nombre distinto",
    repeated: "Filas repetidas",
    taken: "Fila ya usada",
    norow: "Sin fila en el CSV",
    nomatch: "Sin coincidencia de nombre",
    matrix: "Distinto que la matriz",
    ambiguous: "Varios pedidos",
  };
  const kindOrder: Kind[] = [
    "nomatch",
    "rename",
    "repeated",
    "taken",
    "norow",
    "matrix",
    "ambiguous",
  ];
  const plural = (n: number, one: string, many: string) =>
    `${n} ${n === 1 ? one : many}`;
  const piecesOf = (kind: Kind) =>
    ordered.filter((piece) => kindsOf(piece).includes(kind));

  /** A short line under a finding, with what it groups and its own buttons. */
  function findingLine(
    key: string,
    count: number | undefined,
    text: string,
    buttons: ReactNode,
  ) {
    return (
      <li key={key}>
        {count !== undefined && (
          <b className="qc-finding-line-count">{count}</b>
        )}
        <span>{text}</span>
        {buttons}
      </li>
    );
  }

  /** The finding of one kind: how many, what happens, what to do. */
  function finding(kind: Kind) {
    const pieces = piecesOf(kind);
    if (!pieces.length) return null;
    const n = pieces.length;
    const marked = pieces.filter((p) => stateOf(p) === "chosen");
    const proposals = openProposals(pieces);
    // In «no coincide con la matriz», the AI only helps the pieces that already have a row.
    const missing = pieces.filter(
      (p) =>
        isUnreviewed(p) &&
        !(scheduled.has(p) && !suggestions.has(p)) &&
        (kind !== "matrix" || byPiece.get(p)?.status !== "csv_missing"),
    );
    const running = pieces.filter(
      (p) =>
        scheduled.has(p) &&
        (!suggestions.has(p) || suggestions.get(p)?.outdated),
    );
    const view = (piece?: string) => (
      <button
        type="button"
        className="qc-link-button"
        onClick={() => showTable(kind, piece)}
      >
        Ver
      </button>
    );
    const ai = (label: string) =>
      hasCsv && !reviewing && missing.length > 0 ? (
        <button
          type="button"
          className="qc-button secondary small"
          disabled={busy}
          title="La IA propone cómo resolverlas. No cambia nada."
          onClick={() => void askGemini(missing)}
        >
          <Sparkles size={14} aria-hidden />
          {label} ({missing.length})
        </button>
      ) : null;
    const solve = (label: string, primary: boolean) => (
      <button
        type="button"
        className={`qc-button small ${primary ? "primary" : "ghost"}`}
        onClick={() => showTable(kind)}
      >
        {label}
        <ArrowRight size={14} aria-hidden />
      </button>
    );
    let title = "";
    let detail = "";
    let lines: ReactNode[] = [];
    let actions: ReactNode[] = [];
    if (kind === "rename") {
      const byChange = groupBy(pieces, idChange);
      title = `${plural(n, "nombre está escrito", "nombres están escritos")} distinto en el CSV`;
      detail =
        byChange.groups.length === 1 && !byChange.rest.length
          ? `La fila existe, pero hay que ${byChange.groups[0].label} en su ID_PIEZA para que coincida con la pieza.`
          : "La fila existe, pero su ID_PIEZA no es igual al nombre de la pieza. Se corrige el ID en el CSV.";
      lines =
        byChange.groups.length > 1
          ? byChange.groups.map((group) => {
              const open = openProposals(group.pieces);
              return findingLine(
                group.label,
                group.pieces.length,
                `Hay que ${group.label}`,
                <>
                  {view(group.pieces[0])}
                  {open.length > 0 && (
                    <button
                      type="button"
                      className="qc-button secondary small"
                      disabled={busy}
                      onClick={() => acceptProposals(open)}
                    >
                      Aceptar {open.length}
                    </button>
                  )}
                </>,
              );
            })
          : [];
      if (byChange.groups.length > 1 && byChange.rest.length)
        lines.push(
          findingLine(
            "rest",
            byChange.rest.length,
            "Con otros cambios en el ID",
            view(byChange.rest[0]),
          ),
        );
      actions = [
        proposals.length > 0 && (
          <button
            key="accept"
            type="button"
            className="qc-button primary small"
            disabled={busy}
            title="Las marca para aplicar. Nada se escribe en el CSV hasta que confirmes."
            onClick={() => acceptProposals(proposals)}
          >
            <Check size={14} aria-hidden />
            Aceptar{" "}
            {proposals.length === 1
              ? "la propuesta"
              : `las ${proposals.length}`}
          </button>
        ),
        <span key="solve">{solve("Ver en la tabla", false)}</span>,
      ];
    } else if (kind === "repeated") {
      title = `${plural(n, "pieza tiene", "piezas tienen")} filas repetidas en el CSV`;
      detail =
        "Hay más de una fila con el mismo ID_PIEZA, así que no se sabe cuál es la de cada pieza. Elegí la fila de cada una; a las otras se les quita el ID.";
      lines = pieces.slice(0, 4).map((piece) =>
        findingLine(
          piece,
          repeatedLines(piece).length,
          `filas (líneas ${repeatedLines(piece)
            .join(", ")
            .replace(/, (\d+)$/, " y $1")}) · ${stem(piece)}`,
          view(piece),
        ),
      );
      if (n > 4)
        lines.push(
          <li key="more" className="qc-finding-more">
            y {plural(n - 4, "pieza más", "piezas más")}
          </li>,
        );
      actions = [<span key="solve">{solve("Elegir las filas", true)}</span>];
    } else if (kind === "taken") {
      title = `${plural(n, "pieza apunta", "piezas apuntan")} a una fila que ya es de otra pieza`;
      detail =
        "La IA propuso una fila que ya elegiste para otra pieza. Elegí otra fila o revisá cuál de las dos piezas es la correcta.";
      actions = [<span key="solve">{solve("Resolver", true)}</span>];
    } else if (kind === "norow") {
      title = `${plural(n, "pieza no tiene", "piezas no tienen")} ninguna fila en el CSV`;
      detail =
        "La IA no encontró ninguna fila para estas piezas. Agregalas al CSV en Drive y tocá «Actualizar», elegí una fila a mano o excluilas del análisis.";
      lines = pieces
        .slice(0, 4)
        .map((piece) =>
          findingLine(piece, undefined, stem(piece), view(piece)),
        );
      if (n > 4)
        lines.push(
          <li key="more" className="qc-finding-more">
            y {plural(n - 4, "pieza más", "piezas más")}
          </li>,
        );
      actions = [<span key="solve">{solve("Resolver", true)}</span>];
    } else if (kind === "nomatch") {
      const unknown = pieces.filter((p) => kindOf(p) === "nomatch").length;
      title = `${plural(n, "pieza no coincide", "piezas no coinciden")} con ningún nombre del CSV`;
      detail = `Ningún ID_PIEZA es igual al nombre del archivo. Debajo, cada problema que se encontró en ellas.${
        unknown
          ? running.length
            ? ` La IA está buscando la fila de ${running.length}.`
            : ` A ${plural(unknown, "pieza", "piezas")} todavía no se le buscó la fila: buscala con IA o elegila a mano.`
          : ""
      }`;
      actions = [
        <span key="ai">{ai("Buscar con IA")}</span>,
        <span key="solve">{solve("Ver en la tabla", !missing.length)}</span>,
      ];
    } else if (kind === "matrix") {
      const later = pieces.filter(
        (p) => byPiece.get(p)?.status === "csv_missing",
      );
      const byDifference = groupBy(pieces, (piece) => {
        const differences = differencesOf(byPiece.get(piece)!);
        return differences?.length ? differenceText(differences) : undefined;
      });
      title = `${plural(n, "pieza no coincide", "piezas no coinciden")} con la matriz`;
      detail =
        "Su fila del CSV no coincide con el pedido de la matriz. Podés corregir el CSV o aprobar la equivalencia; la matriz no se modifica." +
        (later.length
          ? ` ${later.length === n ? "Se deciden" : `${later.length} se deciden`} cuando cada pieza tenga su fila: primero hay que resolver su nombre.`
          : "");
      lines = byDifference.groups.map((group) =>
        findingLine(
          group.label,
          group.pieces.length,
          group.label,
          view(group.pieces[0]),
        ),
      );
      if (byDifference.rest.length)
        lines.push(
          findingLine(
            "rest",
            byDifference.rest.length,
            "Sin un pedido parecido en la matriz",
            view(byDifference.rest[0]),
          ),
        );
      actions = [
        <span key="ai">{ai("Revisar con IA")}</span>,
        <span key="solve">
          {solve(
            later.length === n ? "Ver en la tabla" : "Decidir",
            later.length < n,
          )}
        </span>,
      ];
    } else {
      title = `${plural(n, "pieza coincide", "piezas coinciden")} con más de un pedido de la matriz`;
      detail =
        "Los pedidos no se distinguen por medidas ni por fecha. Completá esos datos en el CSV en Drive y tocá «Actualizar», o excluí la pieza.";
      actions = [<span key="solve">{solve("Ver en la tabla", true)}</span>];
    }
    const progress = [
      marked.length
        ? plural(marked.length, "marcada para aplicar", "marcadas para aplicar")
        : "",
      kind === "rename" && proposals.length
        ? plural(
            proposals.length,
            "propuesta por aceptar",
            "propuestas por aceptar",
          )
        : "",
      running.length && kind !== "nomatch"
        ? `La IA está revisando ${running.length}`
        : "",
    ].filter(Boolean);
    return (
      <li key={kind} className="qc-finding blocking">
        <span
          className={`qc-finding-count ${kind === "rename" ? "primary" : kind === "norow" ? "danger" : "warn"}`}
        >
          {n}
        </span>
        <div className="qc-finding-body">
          <div className="qc-finding-title-row">
            <strong>{title}</strong>
            <span className="qc-finding-badge blocking">Bloqueante</span>
          </div>
          <p>{detail}</p>
          {progress.length > 0 && (
            <p className="qc-finding-progress">{progress.join(" · ")}</p>
          )}
          {lines.length > 0 && <ul className="qc-finding-patterns">{lines}</ul>}
        </div>
        <div className="qc-finding-actions">{actions}</div>
      </li>
    );
  }

  /** Lists that are not findings. The orphan rows are a finding of their own when there are pieces. */
  function othersLinks(withOrphans = true) {
    const shown = others.filter(
      (item) => withOrphans || item.kind !== "orphans",
    );
    if (!shown.length) return null;
    return (
      <div className="qc-findings-others">
        {shown.map((item) => (
          <button
            key={item.kind}
            type="button"
            className="qc-link-button"
            onClick={() => setScreen(item.kind)}
          >
            {item.label} <b>{item.count}</b>
          </button>
        ))}
      </div>
    );
  }

  /** «Hallazgos»: what was found, by what has to be done, and how to do it. */
  function findingsScreen() {
    if (!ordered.length)
      return (
        <div className="qc-mapping-empty">
          <span className="qc-check-icon ok">
            <Check size={16} aria-hidden />
          </span>
          <strong>Las {ready!.total} piezas están listas</strong>
          <p>
            Cada pieza tiene su fila en el CSV y su pedido en la matriz
            {ready!.excluded
              ? `, o está excluida del análisis (${ready!.excluded})`
              : ""}
            .
          </p>
          {othersLinks()}
        </div>
      );
    const kinds = kindOrder.filter((kind) => piecesOf(kind).length);
    const orphans = ready!.orphanRows.length;
    const withoutRow = ordered.filter(
      (p) => byPiece.get(p)?.status === "csv_missing",
    ).length;
    const missing = ordered.filter(
      (p) => isUnreviewed(p) && !(scheduled.has(p) && !suggestions.has(p)),
    );
    // «La IA revisó…» only when the AI answered for every piece: rows found by the name or
    // chosen by hand are not the AI's review.
    const reviewedAll =
      missing.length === 0 &&
      ordered.every((p) => {
        const answer = suggestions.get(p);
        return answer?.source === "ai" && !answer.outdated;
      });
    return (
      <div className="qc-findings">
        <header className="qc-findings-head">
          <div>
            <h3>
              {reviewedAll
                ? `La IA revisó las ${plural(ordered.length, "pieza", "piezas")} y encontró ${plural(kinds.length, "problema", "problemas")}`
                : `Encontramos ${plural(kinds.length, "problema", "problemas")} en ${plural(ordered.length, "pieza", "piezas")}`}
            </h3>
            <p>
              Cada pieza tiene que encontrar su fila del CSV y, después, esa
              fila tiene que coincidir con un pedido de la matriz.{" "}
              {edits.length > 0
                ? `Hay ${plural(edits.length, "cambio marcado", "cambios marcados")} que todavía no se escribieron en el CSV.`
                : "Nada se escribe en el CSV hasta que lo confirmes."}{" "}
              Elegí por dónde empezar.
            </p>
          </div>
          {hasCsv && !reviewing && missing.length > 0 && (
            <button
              type="button"
              className="qc-button secondary small"
              disabled={busy}
              title="La IA propone cómo resolverlas. No cambia nada."
              onClick={() => void askGemini(missing)}
            >
              <Sparkles size={14} aria-hidden />
              Revisar todo con IA ({missing.length})
            </button>
          )}
        </header>
        <ul className="qc-findings-list">
          {kinds.map(finding)}
          {deploymentSummary &&
            deploymentSummary.conflictingDuplicates.length > 0 && (
              <li className="qc-finding warning">
                <span className="qc-finding-count warn">
                  {deploymentSummary.conflictingDuplicates.length}
                </span>
                <div className="qc-finding-body">
                  <div className="qc-finding-title-row">
                    <strong>
                      {plural(
                        deploymentSummary.conflictingDuplicates.length,
                        "pieza duplicada con contenido distinto en Drive",
                        "piezas duplicadas con contenido distinto en Drive",
                      )}
                    </strong>
                    <span className="qc-finding-badge warning">
                      Advertencia · No bloquea
                    </span>
                  </div>
                  <p>
                    Tienen el mismo nombre en más de una subcarpeta, pero son
                    imágenes distintas. Para el mapeo se toma la más reciente.
                  </p>
                  <ul className="qc-finding-lines">
                    {deploymentSummary.conflictingDuplicates
                      .slice(0, 5)
                      .map((dup) => (
                        <li key={dup.name}>
                          <span>
                            <b>{stem(dup.name)}</b>:{" "}
                            {dup.files
                              .map((f, idx) =>
                                idx === 0 ? `${f.path} (más reciente)` : f.path,
                              )
                              .join(" y ")}
                          </span>
                        </li>
                      ))}
                    {deploymentSummary.conflictingDuplicates.length > 5 && (
                      <li className="qc-finding-more">
                        y{" "}
                        {plural(
                          deploymentSummary.conflictingDuplicates.length - 5,
                          "pieza más",
                          "piezas más",
                        )}
                      </li>
                    )}
                  </ul>
                </div>
              </li>
            )}
          {deploymentSummary &&
            deploymentSummary.identicalDuplicates.length > 0 && (
              <li className="qc-finding info">
                <span className="qc-finding-count">
                  {deploymentSummary.identicalDuplicates.length}
                </span>
                <div className="qc-finding-body">
                  <div className="qc-finding-title-row">
                    <strong>
                      {plural(
                        deploymentSummary.identicalDuplicates.length,
                        "pieza duplicada idéntica en Drive",
                        "piezas duplicadas idénticas en Drive",
                      )}
                    </strong>
                    <span className="qc-finding-badge info">
                      Informativo · No bloquea
                    </span>
                  </div>
                  <p>
                    Están en más de una subcarpeta con el mismo nombre y la
                    misma imagen. Se analizan una sola vez.
                  </p>
                  <details className="qc-finding-details">
                    <summary>
                      {deploymentSummary.identicalDuplicates.length === 1
                        ? "Ver la pieza"
                        : `Ver las ${deploymentSummary.identicalDuplicates.length} piezas`}
                    </summary>
                    <ul className="qc-finding-lines">
                      {deploymentSummary.identicalDuplicates
                        .slice(0, 10)
                        .map((dup) => (
                          <li key={dup.name}>
                            <span>
                              <b>{stem(dup.name)}</b>: {dup.paths.join(" y ")}
                            </span>
                          </li>
                        ))}
                      {deploymentSummary.identicalDuplicates.length > 10 && (
                        <li className="qc-finding-more">
                          y{" "}
                          {plural(
                            deploymentSummary.identicalDuplicates.length - 10,
                            "pieza más",
                            "piezas más",
                          )}
                        </li>
                      )}
                    </ul>
                  </details>
                </div>
              </li>
            )}
          {orphans > 0 && (
            <li className="qc-finding info">
              <span className="qc-finding-count">{orphans}</span>
              <div className="qc-finding-body">
                <div className="qc-finding-title-row">
                  <strong>
                    {plural(
                      orphans,
                      "fila del CSV no corresponde a ninguna pieza",
                      "filas del CSV no corresponden a ninguna pieza",
                    )}
                  </strong>
                  <span className="qc-finding-badge info">
                    Informativo · No bloquea
                  </span>
                </div>
                <p>
                  {withoutRow
                    ? "Pueden corresponder a piezas con el nombre distinto en Drive, o a filas de más en el CSV."
                    : "Puede faltar la pieza en Drive o sobrar la fila en el CSV."}
                </p>
              </div>
              <div className="qc-finding-actions">
                <button
                  type="button"
                  className="qc-button ghost small"
                  onClick={() => setScreen("orphans")}
                >
                  Ver las filas
                  <ArrowRight size={14} aria-hidden />
                </button>
              </div>
            </li>
          )}
        </ul>
        <div className="qc-findings-foot">
          <p className="qc-mapping-note">
            ¿Lo corregiste directamente en el CSV de Drive? Tocá «Actualizar» y
            los hallazgos se vuelven a calcular.
          </p>
          {othersLinks(false)}
        </div>
      </div>
    );
  }

  function stateChip(problem: Problem) {
    const piece = problem.piece;
    const state = stateOf(piece);
    const suggestion = suggestions.get(piece);
    if (state === "exclude")
      return (
        <span className="qc-tag">
          <EyeOff size={11} aria-hidden /> Para excluir
        </span>
      );
    if (state === "chosen")
      return (
        <span className="qc-tag ok">
          <CircleCheck size={11} aria-hidden /> Marcada para aplicar
        </span>
      );
    if (state === "approve")
      return <span className="qc-tag primary">Falta aprobar</span>;
    if (scheduled.has(piece) && (!suggestion || suggestion.outdated))
      return (
        <span className="qc-tag ai">
          <LoaderCircle size={11} className="qc-spin" aria-hidden /> IA
          revisando
        </span>
      );
    if (staleChoices.has(piece))
      return <span className="qc-tag warn">Elegir de nuevo</span>;
    if (proposalOf(piece))
      return proposer(piece) === "code" ? (
        <span className="qc-tag ai">
          <Search size={11} aria-hidden /> Encontrada por nombre
        </span>
      ) : (
        <span className="qc-tag ai">
          <Sparkles size={11} aria-hidden /> Propuesta de la IA
        </span>
      );
    if (suggestion?.failed)
      return <span className="qc-tag danger">La IA no pudo</span>;
    if (suggestion?.outdated)
      return <span className="qc-tag warn">IA: desactualizada</span>;
    const kind = kindOf(piece);
    if (kind === "repeated" || kind === "taken")
      return <span className="qc-tag warn">Elegir la fila</span>;
    if (kind === "norow")
      return <span className="qc-tag danger">Sin fila</span>;
    return (
      <span className="qc-tag">
        <CircleDashed size={11} aria-hidden /> Pendiente
      </span>
    );
  }

  /** The ID_PIEZA cell: what changes in it, or why the piece is in the table. */
  /** A cell that opens its own small panel to fix it. */
  const cellProps = (piece: string, cell: string) => ({
    "data-cell": "",
    "data-cell-key": `${piece}|${cell}`,
    "data-open": isOpenCell(piece, cell) ? "" : undefined,
    title: "Tocá para corregir",
    onClick: (event: { stopPropagation: () => void }) => {
      event.stopPropagation();
      if (isOpenCell(piece, cell)) done();
      else {
        setPicker({ piece: "", text: "", all: false });
        setOpen({ piece, cell });
      }
    },
  });

  function idCell(problem: Problem) {
    const piece = problem.piece;
    const state = stateOf(piece);
    const name = (
      <code>
        <Name text={stem(piece)} />
      </code>
    );
    if (problem.status === "csv_missing") {
      const row = shownRow(problem);
      if (row)
        return (
          <td
            {...cellProps(piece, "id")}
            className={`qc-cell-id ${state === "chosen" ? "change" : "proposal"}`}
          >
            <CellChange before={row.id} after={stem(piece)} mono />
            <span className="qc-cell-why">
              {state === "chosen"
                ? "Se corrige para que coincida con la pieza."
                : proposer(piece) === "code"
                  ? "Encontrada por el nombre: se propone corregirlo para que coincida con la pieza."
                  : "La IA propone corregirlo para que coincida con la pieza."}
            </span>
          </td>
        );
      const kind = kindOf(piece);
      const suggestion = suggestions.get(piece);
      const [tag, tone, why] =
        kind === "repeated"
          ? [
              "Filas repetidas en el CSV",
              "warn",
              `Las líneas ${repeatedLines(piece).join(", ")} tienen el mismo ID_PIEZA${suggestion?.rejectedKind === "repeated" ? " y los mismos datos" : ""}: elegí cuál es la de esta pieza.`,
            ]
          : kind === "taken"
            ? [
                "Su fila ya es de otra pieza",
                "warn",
                suggestion?.rejected ?? "Elegí otra fila.",
              ]
            : kind === "norow"
              ? [
                  "No hay fila en el CSV",
                  "danger",
                  "La IA no encontró ninguna fila para esta pieza. Agregala en Drive, elegila a mano o excluí la pieza.",
                ]
              : [
                  "Sin coincidencia en el CSV",
                  "",
                  suggestion?.failed
                    ? "La IA no pudo revisarla. Volvé a intentarlo o elegí la fila a mano."
                    : "Ningún ID_PIEZA es igual a su nombre. Buscala con IA o elegí la fila a mano.",
                ];
      return (
        <td {...cellProps(piece, "id")} className="qc-cell-id">
          {name}
          <span className="qc-cell-why">
            <span className={`qc-tag ${tone}`}>{tag}</span> {why}
          </span>
        </td>
      );
    }
    if (problem.status === "csv_duplicate") {
      const kept = choices[piece]?.csvLine;
      return (
        <td
          {...cellProps(piece, "id")}
          className={`qc-cell-id${kept !== undefined ? " change" : ""}`}
        >
          {name}
          <span className="qc-cell-why">
            <span className="qc-tag warn">
              Repetido en {problem.csvLines?.length ?? 0} filas
            </span>{" "}
            {kept !== undefined
              ? `Queda solo en la línea ${kept}.`
              : "Elegí cuál es la de esta pieza."}
          </span>
        </td>
      );
    }
    return <td className="qc-cell-id">{name}</td>;
  }

  /** An identity cell: equal, different from the matrix, or changed to the matrix value. */
  function identityCell(problem: Problem, column: string) {
    const order = shownOrder(problem);
    const future = futureDifferences(problem.piece);
    const difference = (order?.differences ?? future)?.find(
      (d) => d.column === column,
    );
    const value = valueOf(valuesOf(problem), column);
    if (!difference)
      return (
        <td key={column}>
          {value || <span className="qc-cell-empty">—</span>}
        </td>
      );
    const choice = choices[problem.piece];
    const suggestion = suggestions.get(problem.piece);
    const aiProposed = Boolean(
      order &&
      suggestion &&
      !suggestion.outdated &&
      !suggestion.rejected &&
      !suggestion.failed &&
      suggestion.source === "ai" &&
      suggestion.order === order.row,
    );
    if (order && choice?.order === order.row && choice.mode === "csv")
      return (
        <td
          key={column}
          className="change"
          {...cellProps(problem.piece, column)}
        >
          <CellChange
            before={difference.csvValue}
            after={difference.matrixValue}
          />
          {aiProposed && (
            <span className="qc-cell-why">
              Propuesta de la IA · fila {order.row} de la matriz
            </span>
          )}
        </td>
      );
    if (aiProposed && order)
      return (
        <td
          key={column}
          className="proposal"
          {...cellProps(problem.piece, column)}
        >
          <CellChange
            before={difference.csvValue}
            after={difference.matrixValue}
          />
          <span className="qc-cell-why">
            Propuesta de la IA · fila {order.row} de la matriz
          </span>
        </td>
      );
    return (
      <td
        key={column}
        className="differs"
        {...cellProps(problem.piece, column)}
      >
        <span>{difference.csvValue || "(vacío)"}</span>
        <span className="qc-cell-why">
          No coincide: la matriz dice «{difference.matrixValue}»
          {!order && ". Se decide después de aplicar el nombre."}
        </span>
      </td>
    );
  }

  /** The table of the CSV: one row per piece to solve; its decision opens under it. */
  function tableScreen() {
    const counts = kindOrder.map((kind) => ({
      kind,
      count: piecesOf(kind).length,
    }));
    const missing = visible.filter(isUnreviewed);
    const proposals = openProposals(visible);
    return (
      <div className="qc-grid-screen">
        <div className="qc-grid-tools">
          <div className="qc-chips" role="group" aria-label="Mostrar">
            <button
              type="button"
              aria-pressed={filter === "all"}
              onClick={() => setFilter("all")}
            >
              Todas <b>{ordered.length}</b>
            </button>
            {counts.map(({ kind, count }) =>
              count ? (
                <button
                  key={kind}
                  type="button"
                  aria-pressed={filter === kind}
                  onClick={() => setFilter(kind)}
                >
                  {kindName[kind]} <b>{count}</b>
                </button>
              ) : null,
            )}
          </div>
          <label className="qc-search">
            <Search size={14} aria-hidden />
            <input
              type="search"
              value={query}
              placeholder="Buscar pieza"
              aria-label="Buscar pieza"
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
          <span className="qc-grid-actions">
            {proposals.length > 0 && (
              <button
                type="button"
                className="qc-button secondary small"
                disabled={busy}
                onClick={() => acceptProposals(proposals)}
              >
                <Check size={14} aria-hidden />
                Marcar{" "}
                {proposals.length === 1
                  ? "la propuesta"
                  : `las ${proposals.length} propuestas`}
              </button>
            )}
            {hasCsv && !reviewing && missing.length > 0 && (
              <button
                type="button"
                className="qc-button secondary small"
                disabled={busy}
                onClick={() => void askGemini(missing)}
              >
                <Sparkles size={14} aria-hidden />
                Revisar {missing.length} con IA
              </button>
            )}
          </span>
        </div>
        <p className="qc-grid-legend">
          <span>
            <i className="proposal" aria-hidden /> Propuesta, sin marcar
          </span>
          <span>
            <i className="change" aria-hidden /> Marcada para aplicar
          </span>
          <span>
            <i className="differs" aria-hidden /> No coincide con la matriz
          </span>
          <span>
            Nada se escribe en el CSV hasta que confirmes en «Aplicar al CSV».
          </span>
        </p>
        <div className="qc-grid-wrap" ref={gridWrap}>
          <table className="qc-grid">
            <thead>
              <tr>
                <th scope="col" className="qc-grid-check">
                  <span className="qc-sr-only">Marcar para aplicar</span>
                </th>
                <th scope="col">Fila CSV</th>
                <th scope="col">ID_PIEZA</th>
                {tableColumns.map((column) => (
                  <th key={column} scope="col">
                    {columnName[column]}
                  </th>
                ))}
                <th scope="col">Medida</th>
                <th scope="col">Fecha</th>
                <th scope="col">Estado</th>
              </tr>
            </thead>
            <tbody>
              {sorted.map((piece) => {
                const problem = byPiece.get(piece)!;
                const state = stateOf(piece);
                const proposal = proposalOf(piece);
                const isOpen = open?.piece === piece;
                const values = valuesOf(problem);
                const width = valueOf(values, "ANCHO_PX");
                const height = valueOf(values, "ALTO_PX");
                const date = shortDate(valueOf(values, "SLOT_FECHA"));
                const lines =
                  problem.status === "csv_missing"
                    ? (shownRow(problem)?.csvLine ??
                      (repeatedLines(piece).join(", ") || undefined))
                    : problem.csvLines?.join(", ");
                const toggle = () =>
                  isOpen
                    ? done()
                    : toggleCell(
                        piece,
                        // Filtered by the matrix, the cell of the matrix.
                        (filter === "matrix" &&
                          differencesOf(problem)?.[0]?.column) ||
                          primaryCell(problem),
                      );
                return (
                  <Fragment key={piece}>
                    <tr
                      ref={(node) => {
                        if (node) tableRows.current.set(piece, node);
                        else tableRows.current.delete(piece);
                      }}
                      className={`qc-grid-row${isOpen ? " open" : ""}`}
                      onClick={toggle}
                    >
                      <td
                        className="qc-grid-check"
                        onClick={(event) => event.stopPropagation()}
                      >
                        <input
                          type="checkbox"
                          aria-label={`Marcar para aplicar: ${piece}`}
                          title={
                            state === "chosen"
                              ? "Desmarcar"
                              : proposal
                                ? suggestions.get(piece)?.source === "code"
                                  ? "Marcar la fila encontrada por nombre para aplicar"
                                  : "Marcar la propuesta de la IA para aplicar"
                                : "Primero decidí qué hacer con esta pieza"
                          }
                          checked={state === "chosen"}
                          disabled={
                            busy ||
                            state === "exclude" ||
                            (state !== "chosen" && !proposal)
                          }
                          onChange={(event) =>
                            event.target.checked
                              ? acceptProposals([piece])
                              : choose(piece, undefined)
                          }
                        />
                      </td>
                      <td className="qc-grid-line">
                        {lines ?? <span className="qc-cell-empty">—</span>}
                      </td>
                      {idCell(problem)}
                      {tableColumns.map((column) =>
                        identityCell(problem, column),
                      )}
                      <td className="qc-grid-nowrap">
                        {width && height ? (
                          `${width}×${height}`
                        ) : problem.width && problem.height ? (
                          `${problem.width}×${problem.height}`
                        ) : (
                          <span className="qc-cell-empty">—</span>
                        )}
                      </td>
                      <td>
                        {date || <span className="qc-cell-empty">—</span>}
                      </td>
                      <td className="qc-grid-state">
                        {stateChip(problem)}
                        <button
                          type="button"
                          className="qc-link-button"
                          aria-expanded={isOpen}
                          onClick={(event) => {
                            event.stopPropagation();
                            toggle();
                          }}
                        >
                          {isOpen
                            ? "Cerrar"
                            : state === "pending"
                              ? "Decidir"
                              : "Ver"}
                          {isOpen ? (
                            <ChevronUp size={13} aria-hidden />
                          ) : (
                            <ChevronDown size={13} aria-hidden />
                          )}
                        </button>
                      </td>
                    </tr>
                  </Fragment>
                );
              })}
            </tbody>
          </table>
          {open && sorted.includes(open.piece) && (
            <div
              ref={cellPop}
              className="qc-cellpop"
              role="dialog"
              aria-label="Corregir la celda"
              style={
                popAt
                  ? { top: popAt.top, left: popAt.left }
                  : { top: 0, left: 0, visibility: "hidden" }
              }
            >
              {cellDetail(byPiece.get(open.piece)!, open.cell)}
            </div>
          )}
          {!visible.length && (
            <p className="qc-mapping-note qc-mapping-nomatch">
              {query
                ? `Ninguna pieza coincide con «${query}».`
                : "No hay piezas con este problema."}
            </p>
          )}
        </div>
      </div>
    );
  }

  const steps = [
    { id: "summary" as const, label: "Hallazgos", enabled: true },
    {
      id: "table" as const,
      label: "Ver detalle por pieza",
      enabled: ordered.length > 0,
    },
    {
      id: "changes" as const,
      label: "Aplicar al CSV",
      enabled: edits.length > 0,
    },
  ];
  const stepOf =
    screen === "table" || screen === "changes" ? screen : "summary";

  const extraDuplicateFiles = (
    deploymentSummary?.conflictingDuplicates ?? []
  ).reduce((n, d) => n + Math.max(0, d.files.length - 1), 0);

  return (
    <section className="qc-mapping" aria-labelledby="qc-mapping-title">
      <MappingHeaderBar
        complete={complete}
        linked={ready.linked}
        total={ready.total}
        extraDuplicateFiles={extraDuplicateFiles}
        excluded={ready.excluded}
        pendingCount={pendingCount}
        editsCount={edits.length}
        linkedPercent={percent(ready.linked)}
        excludedPercent={percent(ready.excluded)}
        loading={loading}
        reviewing={
          reviewing
            ? { done: reviewing.done, total: reviewing.total }
            : undefined
        }
        reviewedCount={reviewedCount}
        problemsCount={ready.problems.length}
        failedCount={review?.failed.length ?? 0}
        busy={busy}
        locked={locked}
        refreshing={pending === "refresh"}
        steps={steps}
        activeStep={stepOf}
        notice={notice}
        error={error}
        onStopReview={() => {
          if (reviewing)
            void run("stop", () => stopReview({ runId: reviewing.id }));
        }}
        onRefresh={() => void refresh()}
        onSelectStep={(step) => setScreen(step)}
      />

      <div className="qc-mapping-screen">
        {screen !== "summary" && screen !== "table" && (
          <button
            type="button"
            className="qc-link-button qc-mapping-back"
            onClick={() =>
              setScreen(
                screen === "changes" && ordered.length ? "table" : "summary",
              )
            }
          >
            <ArrowLeft size={13} aria-hidden />
            {screen === "changes" && ordered.length
              ? "Volver a la tabla"
              : "Volver a los hallazgos"}
          </button>
        )}
        {screen === "changes"
          ? changesDetail()
          : screen === "orphans" ||
              screen === "equivalences" ||
              screen === "exclusions"
            ? listDetail(screen)
            : screen === "table" && ordered.length
              ? tableScreen()
              : findingsScreen()}
      </div>

      <MappingFooterBars
        chosenCount={chosen.length}
        reason={reason}
        editsCount={edits.length}
        csvName={ready.csv.name}
        busy={busy}
        locked={locked}
        excluding={pending === "exclude"}
        onChangesScreen={screen === "changes"}
        onReasonChange={setReason}
        onClearChosen={() => setChosen([])}
        onExcludeChosen={() => void excludeChosen()}
        onDiscardEdits={() => {
          dismissChoices();
          setChecked(undefined);
          setAuthorized(false);
          if (screen === "changes") setScreen("table");
        }}
        onReviewEdits={() => setScreen("changes")}
      />
    </section>
  );
}
