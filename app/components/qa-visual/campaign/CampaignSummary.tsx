import {
  ArrowUpRight,
  BadgeCheck,
  Check,
  Eye,
  FileImage,
  Layers,
  MessageSquare,
  ScanLine,
  ShieldCheck,
} from "lucide-react";
import type {
  Comment,
  Piece,
  PieceStatus,
  ReviewFeed,
} from "@/app/lib/qa-visual/review-model";
import { getAiReviewState } from "@/app/lib/qa-visual/review-state";
import { hasFinalApproval } from "@/app/lib/qa-visual/piece-filters";

export function CampaignSummary({
  items,
  comments,
  statuses,
  results,
  campaignName,
  onSelectPiece,
}: {
  items: Piece[];
  results: ReviewFeed["results"];
  campaignName?: string;
  comments: Comment[];
  statuses: Record<string, PieceStatus>;
  onSelectPiece: (id: string) => void;
}) {
  const approved = items.filter(
    (p) =>
      (statuses[`${p.id}-${p.currentVersion ?? 1}`] ?? p.status) === "Aprobada",
  ).length;
  const finalApproved = items.filter((p) => hasFinalApproval(p.client)).length;
  const unresolved =
    items.reduce((total, p) => total + (p.openThreads ?? 0), 0) +
    comments.filter(
      (c) =>
        !c.resolved &&
        c.kind === "agent" &&
        !c.threadId &&
        !c.historical &&
        items.some(
          (p) => p.id === c.pieceId && (p.currentVersion ?? 1) === c.version,
        ),
    ).length;
  const aiValidated = items.filter(
    (p) => results[p.id]?.[p.currentVersion ?? 1] === "validated",
  ).length;
  const aiWithFindings = items.filter(
    (p) => results[p.id]?.[p.currentVersion ?? 1] === "findings",
  ).length;
  const distinct = (values: (string | undefined)[]) => [
    ...new Set(
      values.map((v) => v?.trim()).filter((v): v is string => Boolean(v)),
    ),
  ];
  const summarize = (values: string[]) =>
    values.length <= 4
      ? values.join(" · ")
      : `${values.slice(0, 4).join(" · ")} (+${values.length - 4})`;
  const platforms = distinct(items.map((p) => p.platform));
  const channels = distinct(items.map((p) => p.channel));
  const phases = distinct(items.map((p) => p.phase));
  const formats = distinct(
    items.map((p) => p.formatName || p.format.split(" · ")[0]),
  );
  return (
    <div className="campaign-tab-content">
      <span className="section-eyebrow">VISTA GENERAL</span>
      <h3>{campaignName || "Campaña"}</h3>
      <p className="campaign-description">Todas las piezas de esta campaña.</p>
      <div className="overview-stat-grid">
        <div>
          <FileImage size={16} />
          <strong>{items.length}</strong>
          <span>Archivos originales</span>
        </div>
        <div>
          <ShieldCheck size={16} />
          <strong>
            {approved} / {items.length}
          </strong>
          <span>Aprobadas por el equipo</span>
        </div>
        <div className="overview-final">
          <BadgeCheck size={16} />
          <strong>
            {finalApproved} / {items.length}
          </strong>
          <span>Aprobación final del cliente</span>
        </div>
        <div>
          <Layers size={16} />
          <strong>
            {items.filter((p) => p.format.startsWith("Post")).length} +{" "}
            {items.filter((p) => p.format.startsWith("Story")).length}
          </strong>
          <span>Posts y Stories</span>
        </div>
        <div>
          <MessageSquare size={16} />
          <strong>{unresolved}</strong>
          <span>Comentarios abiertos</span>
        </div>
        <div>
          <ScanLine size={16} />
          <strong>
            {aiValidated} / {items.length}
          </strong>
          <span>Validadas por IA</span>
        </div>
        <div>
          <Eye size={16} />
          <strong>{aiWithFindings}</strong>
          <span>IA con hallazgos</span>
        </div>
      </div>
      <h4>CONTEXTO DE LA CAMPAÑA</h4>
      <dl className="campaign-context">
        <div>
          <dt>Campaña</dt>
          <dd>{campaignName || "Campaña"}</dd>
        </div>
        <div>
          <dt>Piezas</dt>
          <dd>{items.length}</dd>
        </div>
        <div>
          <dt>Formatos</dt>
          <dd>{formats.length ? summarize(formats) : "—"}</dd>
        </div>
        {phases.length > 0 && (
          <div>
            <dt>Fases</dt>
            <dd>{summarize(phases)}</dd>
          </div>
        )}
        {channels.length > 0 && (
          <div>
            <dt>Canales</dt>
            <dd>{summarize(channels)}</dd>
          </div>
        )}
        {platforms.length > 0 && (
          <div>
            <dt>Medios</dt>
            <dd>{summarize(platforms)}</dd>
          </div>
        )}
      </dl>
      <h4>REVISIÓN POR PIEZA</h4>
      <div className="overview-piece-list">
        {items.map((piece) => (
          <button key={piece.id} onClick={() => onSelectPiece(piece.id)}>
            <span
              className={`overview-piece-icon ${(statuses[`${piece.id}-${piece.currentVersion ?? 1}`] ?? piece.status) === "Aprobada" ? "ok" : "warn"}`}
            >
              {(statuses[`${piece.id}-${piece.currentVersion ?? 1}`] ??
                piece.status) === "Aprobada" ? (
                <Check size={13} />
              ) : (
                <Eye size={13} />
              )}
            </span>
            <span>
              <strong>{piece.name}</strong>
              <small>
                {piece.formatName} · IA:{" "}
                {
                  getAiReviewState(
                    results[piece.id]?.[piece.currentVersion ?? 1],
                    comments.filter(
                      (c) =>
                        c.pieceId === piece.id &&
                        c.version === (piece.currentVersion ?? 1),
                    ),
                  ).shortLabel
                }
              </small>
              <small>
                Humana:{" "}
                {statuses[`${piece.id}-${piece.currentVersion ?? 1}`] ??
                  piece.status}
              </small>
            </span>
            <ArrowUpRight size={12} />
          </button>
        ))}
      </div>
      <div className="info-note">
        <ShieldCheck size={16} />
        <span>
          Resumen de toda la campaña. Los comentarios y decisiones pertenecen a
          cada pieza y versión.
        </span>
      </div>
    </div>
  );
}
