/**
 * Dates as the team reads them: day/month/year and a 24-hour time («14/12/2026, 17:23»).
 * `toLocaleString("es-AR")` alone prints a 12-hour time without a. m./p. m. in some browsers.
 */
export function formatDateTime(at: number | Date) {
  return new Date(at).toLocaleString("es-AR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

/** Day/month/year only («14/12/2026»). */
export function formatDate(at: number | Date) {
  return new Date(at).toLocaleDateString("es-AR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });
}
