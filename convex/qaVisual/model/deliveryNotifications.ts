export function deliveryNotificationEmail(args: {
  from: string;
  to: string;
  baseUrl: string;
  campaignId: string;
  campaignName: string;
  roundNumber: number;
  pieceCount: number;
  agencyLabel: string;
  message?: string;
}) {
  const base = new URL(args.baseUrl);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(base.hostname);
  if (
    (base.protocol !== "https:" && !(local && base.protocol === "http:")) ||
    base.username ||
    base.password
  ) {
    throw new Error(
      "APP_URL/SITE_URL debe usar HTTPS, o HTTP en localhost para pruebas locales.",
    );
  }
  const url = new URL(`/workspace/reviews/${encodeURIComponent(args.campaignId)}`, base);
  const escape = (text: string) =>
    text.replace(
      /[&<>"']/g,
      (c) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[c]!,
    );

  const isFirstRound = args.roundNumber <= 1;
  const heading = isFirstRound
    ? "Nueva campaña para revisar"
    : "Novedades en la campaña";
  const subject = (
    isFirstRound
      ? `Nueva campaña para revisar: ${args.campaignName}`
      : `Novedades en la campaña: ${args.campaignName}`
  )
    .replace(/[\r\n]/g, " ")
    .slice(0, 200);

  const piecesText = `${args.pieceCount} ${args.pieceCount === 1 ? "pieza lista" : "piezas listas"} para revisar`;
  const lines = [
    isFirstRound
      ? `${args.agencyLabel} publicó una nueva campaña para tu revisión.`
      : `${args.agencyLabel} publicó novedades en la campaña para tu revisión.`,
    `Campaña: ${args.campaignName}`,
    `Entrega: Ronda ${args.roundNumber} · ${piecesText}`,
    ...(args.message?.trim() ? [`Mensaje: ${args.message.trim()}`] : []),
  ];

  return {
    from: args.from,
    to: [args.to],
    subject,
    text: [...lines, "", `Revisar piezas: ${url.href}`].join("\n"),
    html: `<div style="font-family:Arial,sans-serif;color:#172b4d;line-height:1.6"><h2>${escape(heading)}</h2>${lines.map((line) => `<p>${escape(line)}</p>`).join("")}<p><a style="display:inline-block;padding:10px 18px;background:#0c66e4;color:#fff;border-radius:6px;text-decoration:none" href="${escape(url.href)}">Revisar piezas</a></p></div>`,
  };
}
