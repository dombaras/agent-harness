/* Formatting helpers for the operator console (F-136).
 *
 * Pure and locale-pinned so the UI can be tested headlessly: timestamps,
 * durations and cost amounts never depend on product i18n.
 */

const DEFAULT_LOCALE = "en-US";

export function formatDateTime(
  value: string | number | undefined | null,
  locale: string = DEFAULT_LOCALE,
  options: Intl.DateTimeFormatOptions = {},
): string | null {
  if (value === undefined || value === null || value === "") return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: options.timeStyle ?? "short",
    ...options,
  }).format(date);
}

/** Human duration for a recorded test run: ms → s → m. */
export function formatDuration(ms: number | undefined): string | null {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return null;
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes}m ${seconds % 60}s`;
}

/** Elapsed time for factory items, already in the units the panel prints. */
export function formatElapsed(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor((Number.isFinite(ms) ? ms : 0) / 1000));
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const totalMinutes = Math.floor(totalSeconds / 60);
  if (totalMinutes < 60) return `${totalMinutes}m`;
  const totalHours = Math.floor(totalMinutes / 60);
  if (totalHours < 48) return `${totalHours}h`;
  return `${Math.floor(totalHours / 24)}d`;
}

/** Currency with a graceful fallback when the ISO code is not recognized. */
export function formatCostAmount(amount: number, currency: string, locale: string = DEFAULT_LOCALE): string {
  try {
    return new Intl.NumberFormat(locale, { style: "currency", currency }).format(amount);
  } catch {
    return `${amount} ${currency}`;
  }
}
