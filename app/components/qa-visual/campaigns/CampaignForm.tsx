import { useEffect, useRef, useState, type FormEvent } from "react";
import { useAction, useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import {
  AlertCircle,
  ArchiveRestore,
  ArrowRight,
  Check,
  FileSpreadsheet,
  FileText,
  Images,
  Info,
  Link2,
  LoaderCircle,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import {
  campaignError,
  type CampaignCardData,
} from "@/app/lib/qa-visual/campaign-model";
import {
  CampaignAssistant,
  type AssistantHandoff,
} from "./CampaignAssistant";
import {
  FolderChecklist,
  type FolderInspection,
  type SourceSelection,
} from "./FolderChecklist";
import { MappingPanel, MappingSummary } from "./MappingPanel";
import { CampaignLinkStep } from "./CampaignLinkStep";
import { CampaignConflictCard } from "./CampaignConflictCard";
import { ClientPicker, chosenClient, type ClientChoice } from "./ClientPicker";

type Step = "link" | "sources" | "pieces";
export type CampaignDraft = FunctionReturnType<
  typeof api.qaVisual.campaigns.drafts
>[number];
const stepNames: Record<Step, string> = {
  link: "Enlace",
  sources: "Fuentes",
  pieces: "Piezas",
};

/** The saved check is gzipped JSON (`folderChecks`). */
async function inflate(data: ArrayBuffer) {
  const stream = new Blob([data])
    .stream()
    .pipeThrough(new DecompressionStream("gzip"));
  return new Response(stream).text();
}

const selectionKey = (url: string, selection: SourceSelection) =>
  JSON.stringify([
    url.trim(),
    selection.excelFileId ?? "",
    selection.csvFileId ?? "",
    selection.copiesFileId ?? "",
    selection.resourcesFolderId ?? "",
    selection.editablesFolderId ?? "",
    selection.deploymentFolderId ?? "",
    selection.copiesFolderId ?? "",
  ]);

export function CampaignForm({
  campaign,
  draft,
  initialStep,
  onClose,
  onCreated,
}: {
  campaign?: CampaignCardData;
  /** A registration that was not finished: it opens on the pieces. */
  draft?: CampaignDraft;
  initialStep?: "sources" | "pieces";
  onClose: () => void;
  onCreated: (name: string) => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const submitting = useRef(false);
  const started = useRef(false);
  const add = useAction(api.qaVisual.campaignRegistration.add);
  const startDraft = useAction(api.qaVisual.campaignRegistration.startDraft);
  const inspect = useAction(api.qaVisual.campaignRegistration.inspect);
  const inspectCampaign = useAction(
    api.qaVisual.campaignRegistration.inspectCampaign,
  );
  const chooseSources = useAction(
    api.qaVisual.campaignRegistration.chooseSources,
  );
  const restoreTrashed = useMutation(api.qaVisual.campaignLifecycle.restore);
  const unarchiveCampaign = useMutation(
    api.qaVisual.campaignLifecycle.unarchive,
  );
  // Every new campaign belongs to a client, chosen in the first step. Drafts saved before
  // this rule get it before being created.
  const needsClient = !campaign && (!draft || !draft.hasClient);
  const clientOptions = useQuery(
    api.qaVisual.campaigns.clientOptions,
    needsClient ? {} : "skip",
  );
  const [clientChoice, setClientChoice] = useState<ClientChoice>({});
  const client = needsClient ? chosenClient(clientChoice, clientOptions) : undefined;
  const clientMissing = needsClient && !client;
  const [url, setUrl] = useState(campaign?.folderUrl ?? draft?.folderUrl ?? "");
  const [selection, setSelection] = useState<SourceSelection>(
    campaign?.sourceSelection ?? draft?.sourceSelection ?? {},
  );
  // Going to the pieces saves the campaign as a draft: from then on every decision is saved.
  const [draftId, setDraftId] = useState<Id<"qaVisualCampaigns"> | undefined>(
    draft?._id,
  );
  const campaignId = campaign?._id ?? draftId;
  // The dialog keeps one size for every step; each step uses the whole body.
  const [step, setStep] = useState<Step>(
    campaign
      ? (initialStep ?? (campaign.mapping.locked ? "pieces" : "sources"))
      : draft
        ? "pieces"
        : "link",
  );
  const steps: Step[] =
    campaign || draft ? ["sources", "pieces"] : ["link", "sources", "pieces"];
  const [inspection, setInspection] = useState<FolderInspection | null>(null);
  const [verified, setVerified] = useState("");
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState<{
    status: "archived" | "trashed";
    campaignId: Id<"qaVisualCampaigns">;
    name: string;
    trashedAt?: number;
  } | null>(null);
  const [pending, setPending] = useState<
    "inspect" | "draft" | "save" | null
  >(null);
  const [mappingBusy, setMappingBusy] = useState(false);
  const [assistantOpen, setAssistantOpen] = useState(false);
  const [assistantHandoff, setAssistantHandoff] =
    useState<AssistantHandoff | null>(null);
  // The CSV was corrected or pieces were excluded: the campaign is already updating.
  const [updating, setUpdating] = useState(false);
  // Drive is being checked in the background while the saved check is shown.
  const [checking, setChecking] = useState(false);
  // Each check or action result invalidates the checks still in flight.
  const requests = useRef(0);
  const shown = useRef(false);
  const saved = campaign ?? draft;
  const storedCheck = useQuery(
    api.qaVisual.folderChecks.latest,
    saved ? { campaignId: saved._id } : "skip",
  );
  const ready = inspection?.ok && verified === selectionKey(url, selection);

  // The last check saved in Convex, until Drive answers (§5.5).
  useEffect(() => {
    if (!storedCheck || shown.current) return;
    const request = requests.current;
    inflate(storedCheck.data)
      .then((text) => {
        if (shown.current || requests.current !== request) return;
        show(JSON.parse(text) as FolderInspection);
      })
      .catch(() => undefined);
    // `show` only sets state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storedCheck]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const trigger = document.activeElement;
    dialog.showModal();
    if (!campaign && !draft) inputRef.current?.focus();
    return () => {
      dialog.close();
      if (trigger instanceof HTMLElement) trigger.focus();
    };
  }, [campaign, draft]);

  useEffect(() => {
    if (saved && !started.current) {
      started.current = true;
      // The saved check (if any) is shown meanwhile; Drive is read in the background.
      void verify(saved.sourceSelection, { background: true });
    }
    // Initial inspection is read-only; later checks are explicit user actions.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [campaign, draft]);

  function show(next: FolderInspection) {
    shown.current = true;
    setInspection(next);
    if ("folder" in next) {
      setSelection(next.selection);
      setVerified(next.ok ? selectionKey(url, next.selection) : "");
    }
  }

  async function verify(
    chosen: SourceSelection = selection,
    { background = false } = {},
  ) {
    if ((!background && submitting.current) || !url.trim()) return;
    if (!background && step === "link" && clientMissing) {
      setError("Elegí el cliente de la campaña.");
      return;
    }
    const request = ++requests.current;
    if (background) setChecking(true);
    else {
      submitting.current = true;
      setPending("inspect");
      setVerified("");
    }
    setStep((current) => (current === "link" ? "sources" : current));
    setError("");
    try {
      const result = campaignId
        ? await inspectCampaign({ campaignId, ...chosen })
        : await inspect({ folderUrl: url.trim(), ...chosen });
      if (request === requests.current) show(result);
    } catch (cause) {
      if (request === requests.current) setError(campaignError(cause));
    } finally {
      if (background) setChecking(false);
      else {
        submitting.current = false;
        setPending(null);
      }
    }
  }

  /** A check returned by an action: newer than any check still in flight. */
  function adoptInspection(next: FolderInspection) {
    requests.current++;
    show(next);
  }

  /**
   * Sources → pieces. A new campaign is saved as a draft here (or its draft gets the
   * current sources), so exclusions, equivalences and choices have where to be saved.
   */
  async function toPieces(replaceTrashed = false) {
    if (!ready || submitting.current) return;
    if (campaign) {
      setStep("pieces");
      return;
    }
    if (!draftId && clientMissing) {
      setError("Elegí el cliente de la campaña.");
      return;
    }
    submitting.current = true;
    setPending("draft");
    setError("");
    setConflict(null);
    try {
      const result = await startDraft({
        folderUrl: url.trim(),
        ...(replaceTrashed ? { replaceTrashed: true } : {}),
        ...(client ? { client } : {}),
        ...selection,
      });
      if ("error" in result) {
        if ("conflict" in result && result.conflict) {
          setConflict(result.conflict);
        } else {
          setError(result.error);
        }
        if (result.inspection) adoptInspection(result.inspection);
        return;
      }
      setDraftId(result.campaignId);
      adoptInspection(result.inspection);
      setStep("pieces");
    } catch (cause) {
      setError(campaignError(cause));
    } finally {
      submitting.current = false;
      setPending(null);
    }
  }

  async function resolveConflictByRestoring() {
    if (!conflict || submitting.current) return;
    submitting.current = true;
    setPending("save");
    setError("");
    try {
      if (conflict.status === "trashed") {
        await restoreTrashed({ campaignId: conflict.campaignId });
      } else {
        await unarchiveCampaign({ campaignId: conflict.campaignId });
      }
      setConflict(null);
      onCreated(conflict.name);
    } catch (cause) {
      setError(campaignError(cause));
    } finally {
      submitting.current = false;
      setPending(null);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (step === "link") {
      await verify();
      return;
    }
    if (step === "sources") {
      await toPieces();
      return;
    }
    if (campaign && updating) {
      onClose();
      return;
    }
    if (
      submitting.current ||
      !ready ||
      (inspection && "folder" in inspection && inspection.mapping?.status === "error")
    )
      return;
    submitting.current = true;
    setPending("save");
    setError("");
    try {
      if (campaign) {
        const result = await chooseSources({
          campaignId: campaign._id,
          ...selection,
        });
        if (result.error) {
          setError(result.error);
          if (result.inspection) {
            adoptInspection(result.inspection);
            setVerified("");
          }
        } else onCreated(campaign.name);
      } else if (draftId) {
        if (clientMissing) {
          setError("Elegí el cliente de la campaña.");
          return;
        }
        const result = await add({
          campaignId: draftId,
          ...(client ? { client } : {}),
          ...selection,
        });
        if ("error" in result) {
          setError(result.error);
          if (result.inspection) {
            adoptInspection(result.inspection);
            setVerified("");
          }
        } else onCreated(result.name);
      }
    } catch (cause) {
      setError(campaignError(cause));
    } finally {
      submitting.current = false;
      setPending(null);
    }
  }

  function goTo(next: Step) {
    if (next === "pieces" && steps.indexOf(step) < steps.indexOf("pieces")) {
      void toPieces();
      return;
    }
    if (next === "link") {
      setVerified("");
      setError("");
      requestAnimationFrame(() => inputRef.current?.focus());
    }
    setStep(next);
  }

  // Pieces without a CSV row or a matrix order: they are not analyzed (§5.5).
  const mapping =
    step === "pieces" && inspection && "folder" in inspection
      ? inspection.mapping
      : undefined;
  const unlinked =
    mapping?.status === "ready" && mapping.unmapped > 0
      ? {
          total: mapping.unmapped,
          rows: mapping.problems.filter(
            (p) => p.status === "csv_missing" || p.status === "csv_duplicate",
          ).length,
          orders: mapping.problems.filter(
            (p) =>
              p.status === "matrix_missing" || p.status === "matrix_ambiguous",
          ).length,
        }
      : undefined;

  return (
    <dialog
      ref={dialogRef}
      className="qc-dialog"
      aria-labelledby="qa-campaign-form-title"
      aria-describedby="qa-campaign-form-description"
      onCancel={(event) => {
        event.preventDefault();
        if (!submitting.current) onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget && !submitting.current)
          onClose();
      }}
    >
      <form onSubmit={submit}>
        <div className="qc-dialog-header">
          <div>
            <h2 id="qa-campaign-form-title">
              {campaign?.mapping.locked
                ? "Resolver el mapeo de piezas"
                : campaign
                  ? "Elegir fuentes"
                  : draft
                    ? `Continuar ${draft.name}`
                    : "Agregar campaña"}
            </h2>
            <p id="qa-campaign-form-description">
              {campaign?.mapping.locked ? (
                `Hay piezas de ${campaign.name} que no se pueden vincular con el CSV o la matriz. Corregilas o excluilas para abrir el editor.`
              ) : campaign ? (
                `Elegí las carpetas, la matriz y el CSV de ${campaign.name}.`
              ) : step === "sources" ? (
                "Revisá qué encontró QA Visual en la carpeta y elegí la matriz y el CSV si hay más de uno."
              ) : step === "pieces" ? (
                "Cada pieza tiene que tener su fila en el CSV y su pedido en la matriz para poder analizarla."
              ) : (
                "Elegí el cliente y pegá el enlace de la carpeta de Google Drive de la campaña."
              )}
            </p>
          </div>
          <button
            type="button"
            className="qc-icon-button"
            onClick={onClose}
            disabled={Boolean(pending)}
            aria-label="Cerrar diálogo"
          >
            <X size={18} aria-hidden />
          </button>
        </div>
        <div className="qc-stepper-bar">
          <ol className="qc-stepper" aria-label="Pasos">
            {steps.map((name, index) => {
              const at = steps.indexOf(step);
              const state =
                index < at ? "done" : index === at ? "current" : "next";
              // Going back is always possible; going to the pieces needs valid sources.
              const reachable =
                index < at || (name === "pieces" && at < index && ready);
              return (
                <li
                  key={name}
                  className={state}
                  aria-current={state === "current" ? "step" : undefined}
                >
                  <button
                    type="button"
                    disabled={!reachable || Boolean(pending) || mappingBusy}
                    onClick={() => goTo(name)}
                  >
                    <span className="qc-step-num">
                      {state === "done" ? (
                        <Check size={12} aria-hidden />
                      ) : (
                        index + 1
                      )}
                    </span>
                    {stepNames[name]}
                  </button>
                </li>
              );
            })}
          </ol>
          {step !== "link" && inspection && "folder" in inspection && (
            <button
              type="button"
              className={`qc-button small ${assistantOpen ? "primary" : "secondary"} qc-assistant-toggle`}
              aria-expanded={assistantOpen}
              onClick={() => setAssistantOpen((prev) => !prev)}
            >
              <Sparkles size={14} aria-hidden />
              {assistantOpen ? "Ocultar asistente" : "Asistente"}
            </button>
          )}
        </div>
        <div
          className={`qc-dialog-split${assistantOpen && step !== "link" && inspection && "folder" in inspection ? " with-assistant" : ""}`}
        >
        <div className={`qc-dialog-body${step === "pieces" ? " fill" : ""}`}>
          {step === "link" && (
            <CampaignLinkStep
              clientOptions={clientOptions}
              clientChoice={clientChoice}
              onClientChange={(next) => {
                setClientChoice(next);
                setError("");
              }}
              url={url}
              inputRef={inputRef}
              readOnly={Boolean(campaign) || Boolean(pending)}
              disabled={Boolean(pending)}
              onUrlChange={(nextUrl) => {
                setUrl(nextUrl);
                setDraftId(undefined);
                setInspection(null);
                setSelection({});
                setVerified("");
                setError("");
              }}
            />
          )}

          {draft && !draft.hasClient && step !== "link" && (
            <div className="qc-client-step">
              <ClientPicker
                options={clientOptions}
                value={clientChoice}
                onChange={(next) => {
                  setClientChoice(next);
                  setError("");
                }}
                disabled={Boolean(pending)}
              />
            </div>
          )}

          {step !== "link" &&
            (pending === "inspect" || checking) &&
            !inspection && (
              <p className="qc-loading" role="status">
                <LoaderCircle size={16} className="qc-spin" aria-hidden />
                Verificando carpeta…
              </p>
            )}

          {step === "sources" && (
            <>
              {(pending === "inspect" || checking) && inspection && (
                <p className="qc-loading" role="status">
                  <LoaderCircle size={16} className="qc-spin" aria-hidden />
                  {checking && pending !== "inspect"
                    ? "Comprobando cambios en Drive…"
                    : "Verificando carpeta…"}
                </p>
              )}
              {inspection &&
                ("folder" in inspection ? (
                  <>
                    <FolderChecklist
                      inspection={inspection}
                      selection={selection}
                      disabled={Boolean(pending)}
                      onSelect={(chosen) => {
                        setSelection(chosen);
                        setUpdating(false);
                        void verify(chosen);
                      }}
                    />
                    {inspection.mapping && (
                      <MappingSummary
                        mapping={inspection.mapping}
                        canContinue={Boolean(ready)}
                        onOpen={() => void toPieces()}
                      />
                    )}
                  </>
                ) : (
                  <div className="qc-callout danger" role="alert">
                    <Info size={16} aria-hidden />
                    <p>{inspection.error}</p>
                  </div>
                ))}
              {inspection && !ready && !pending && (
                <div className="qc-callout info">
                  <Info size={16} aria-hidden />
                  <p>
                    {campaign
                      ? "No se cambiaron las fuentes."
                      : "Todavía no se puede seguir."}{" "}
                    Cuando corrijas la carpeta en Drive, volvé a verificar.
                  </p>
                </div>
              )}
            </>
          )}

          {step === "pieces" &&
            inspection &&
            ("folder" in inspection && inspection.mapping && campaignId ? (
              <MappingPanel
                mapping={inspection.mapping}
                deploymentSummary={inspection.deploymentSummary}
                campaignId={campaignId}
                draft={!campaign}
                selection={selection}
                disabled={Boolean(pending)}
                loading={pending === "inspect" || checking}
                onBusy={setMappingBusy}
                onRefresh={() => void verify()}
                onAskAssistant={(handoff) => {
                  setAssistantHandoff(handoff);
                  setAssistantOpen(true);
                }}
                onChanged={(next) => {
                  if (campaign) setUpdating(true);
                  if (next) adoptInspection(next);
                  else void verify();
                }}
              />
            ) : (
              <div className="qc-callout info">
                <Info size={16} aria-hidden />
                <div>
                  <strong>No se puede revisar el mapeo todavía</strong>
                  <p>
                    {!("folder" in inspection)
                      ? inspection.error
                      : inspection.mapping
                        ? "Volvé a las fuentes y tocá «Siguiente: piezas»."
                        : (() => {
                            const missing: string[] = [];
                            if (!inspection.selection.excelFileId)
                              missing.push("elegir la matriz Excel");
                            if (!inspection.selection.csvFileId)
                              missing.push("elegir el CSV de producción");
                            if (inspection.images === 0)
                              missing.push(
                                "una carpeta de piezas con imágenes PNG o JPEG",
                              );
                            return missing.length
                              ? `Falta ${missing.join(", ")}.`
                              : "Hacen falta la matriz, el CSV y la carpeta de piezas con imágenes.";
                          })()}
                  </p>
                  <button
                    type="button"
                    className="qc-link-button"
                    disabled={Boolean(pending)}
                    onClick={() => setStep("sources")}
                  >
                    Revisar las fuentes
                  </button>
                </div>
              </div>
            ))}
          {step === "pieces" &&
            inspection &&
            "folder" in inspection &&
            inspection.mapping &&
            !inspection.ok &&
            !pending && (
              <div className="qc-callout warning">
                <Info size={16} aria-hidden />
                <p>
                  Falta resolver alguna fuente.{" "}
                  <button
                    type="button"
                    className="qc-link-button"
                    onClick={() => setStep("sources")}
                  >
                    Ir a Fuentes
                  </button>
                </p>
              </div>
            )}

          {conflict && (
            <CampaignConflictCard
              conflict={conflict}
              disabled={Boolean(pending)}
              onRestore={() => void resolveConflictByRestoring()}
              onReplaceTrashed={() => void toPieces(true)}
            />
          )}

          {error && (
            <p className="qc-error" role="alert">
              {error}
            </p>
          )}
        </div>
        {assistantOpen &&
          step !== "link" &&
          inspection &&
          "folder" in inspection && (
            <CampaignAssistant
              inspection={inspection}
              step={step}
              handoff={assistantHandoff}
              onHandoffConsumed={() => setAssistantHandoff(null)}
              onClose={() => setAssistantOpen(false)}
            />
          )}
        </div>
        {unlinked && (
          <div className="qc-unlinked" role="status">
            <AlertCircle size={15} aria-hidden />
            <p>
              <b>
                {unlinked.total}{" "}
                {unlinked.total === 1
                  ? "pieza queda fuera del análisis"
                  : "piezas quedan fuera del análisis"}
              </b>
              {unlinked.rows > 0 && ` · ${unlinked.rows} sin fila en el CSV`}
              {unlinked.orders > 0 &&
                ` · ${unlinked.orders} sin pedido en la matriz`}
              .{" "}
              {campaign?.mapping.locked
                ? "El editor se abre cuando todas las piezas estén vinculadas o excluidas."
                : campaign
                  ? "No se analizan hasta que las vincules o las excluyas."
                  : "Podés crear la campaña igual, pero no se analizan y el editor no se abre hasta que todas estén vinculadas o excluidas."}
            </p>
          </div>
        )}
        <div className="qc-dialog-footer">
          <div className="qc-footer-start">
            {steps.indexOf(step) > 0 && (
              <button
                type="button"
                className="qc-button ghost"
                disabled={Boolean(pending) || mappingBusy}
                onClick={() => goTo(steps[steps.indexOf(step) - 1])}
              >
                Volver
              </button>
            )}
            {draftId && !campaign && (
              <span className="qc-saved">
                <Check size={13} aria-hidden />
                Se guarda a medida que avanzás
              </span>
            )}
          </div>
          <div className="qc-dialog-actions">
            <button
              type="button"
              className="qc-button ghost"
              onClick={onClose}
              disabled={Boolean(pending)}
            >
              {draftId && !campaign ? "Cerrar" : "Cancelar"}
            </button>
            {step === "sources" && inspection && !ready && (
              <button
                type="button"
                className="qc-button secondary"
                disabled={Boolean(pending)}
                onClick={() => void verify()}
              >
                <RefreshCw size={14} aria-hidden />
                Verificar de nuevo
              </button>
            )}
            <button
              type="submit"
              className="qc-button primary"
              disabled={
                Boolean(pending) ||
                mappingBusy ||
                (checking && step === "pieces") ||
                !url.trim() ||
                (step === "link" && clientMissing) ||
                (step === "sources" && !ready) ||
                (step === "pieces" &&
                  !(campaign && updating) &&
                  (!ready ||
                    (inspection &&
                      "folder" in inspection &&
                      inspection.mapping?.status === "error")))
              }
            >
              {pending && (
                <LoaderCircle size={14} className="qc-spin" aria-hidden />
              )}
              {pending === "save"
                ? campaign
                  ? "Guardando…"
                  : "Creando…"
                : pending === "draft"
                  ? "Guardando…"
                  : pending === "inspect"
                    ? "Verificando…"
                    : step === "link"
                      ? "Verificar carpeta"
                      : step === "sources"
                        ? "Siguiente: piezas"
                        : campaign && updating
                          ? "Listo"
                          : campaign
                            ? "Guardar e importar"
                            : "Crear campaña"}
              {!pending && step === "sources" && (
                <ArrowRight size={14} aria-hidden />
              )}
            </button>
          </div>
        </div>
      </form>
    </dialog>
  );
}
