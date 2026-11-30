/** Small pure formatting helpers shared by shell components. */

export function formatBytes(bytes: number | undefined): string {
  if (bytes === undefined || bytes === null || isNaN(bytes) || bytes < 0) return '—';
  if (bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / Math.pow(1024, i);
  return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${units[i]}`;
}

export function formatDate(date: Date | string | undefined): string {
  if (!date) return '—';
  const d = typeof date === 'string' ? new Date(date) : date;
  if (isNaN(d.getTime())) return '—';
  return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

/** HH:MM:SS, always with hours (CLAUDE.md's time format). Negative and non-finite read as 0. */
export function formatHms(seconds: number): string {
  const s = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const hours = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = Math.floor(s % 60);
  return `${hours.toString().padStart(2, '0')}:${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
}

/**
 * HH:MM:SS.mm, hundredths of a second after the hours-always HH:MM:SS: CLAUDE.md's format where
 * precision under a second matters. Rounded to the hundredth.
 */
export function formatHmsHundredths(seconds: number): string {
  const cs = Math.round(Math.max(0, Number.isFinite(seconds) ? seconds : 0) * 100);
  return `${formatHms(Math.floor(cs / 100))}.${(cs % 100).toString().padStart(2, '0')}`;
}

/**
 * How long a span is, in HH:MM:SS. Taken between the whole seconds its ends
 * show as, so it always agrees with the range printed beside it:
 * 00:02:56 - 00:04:59 is 00:02:03 even when the ends are 176.7 s and 299.2 s.
 */
export function formatSpanLength(start: number, end: number): string {
  return formatHms(Math.floor(Math.max(0, end)) - Math.floor(Math.max(0, start)));
}
