const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

function toMs(value: string | number | Date): number {
  if (typeof value === 'number') return value;
  return new Date(value).getTime();
}

/** "just now", "8 s ago", "3 min ago", "2 h ago", "4 d ago"; a date after a week. */
export function ago(value: string | number | Date | null | undefined, now: number = Date.now()): string {
  if (value === null || value === undefined) return 'never';
  const at = toMs(value);
  if (Number.isNaN(at)) return 'unknown';
  const diff = Math.max(0, now - at);
  if (diff < 5 * SECOND) return 'just now';
  if (diff < MINUTE) return `${Math.floor(diff / SECOND)} s ago`;
  if (diff < HOUR) return `${Math.floor(diff / MINUTE)} min ago`;
  if (diff < DAY) return `${Math.floor(diff / HOUR)} h ago`;
  if (diff < 7 * DAY) return `${Math.floor(diff / DAY)} d ago`;
  return new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

/** "14:32" (today) for "Picture from 14:32". */
export function clockTime(value: string | number | Date): string {
  return new Date(toMs(value)).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}

/** Full local date and time, for tooltips. */
export function dateTime(value: string | number | Date): string {
  return new Date(toMs(value)).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'medium' });
}

/** "3.4 px"; "<0.1 px" for tiny values; "–" when unknown. */
export function fmtPx(value: number | null | undefined, digits = 1): string {
  if (value === null || value === undefined || Number.isNaN(value)) return '–';
  const rounded = value.toFixed(digits);
  if (value !== 0 && Number(rounded) === 0) return `<${(1 / 10 ** digits).toFixed(digits)} px`;
  return `${rounded} px`;
}

/** Signed offset: "+2.1 px", "−2.7 px" (true minus sign). */
export function fmtSignedPx(value: number | null | undefined, digits = 1): string {
  if (value === null || value === undefined || Number.isNaN(value)) return '–';
  const abs = Math.abs(value).toFixed(digits);
  if (Number(abs) === 0) return `0 px`;
  return `${value < 0 ? '−' : '+'}${abs} px`;
}

/** 0.953 -> "95%". */
export function fmtPct(fraction: number | null | undefined, digits = 0): string {
  if (fraction === null || fraction === undefined || Number.isNaN(fraction)) return '–';
  return `${(fraction * 100).toFixed(digits)}%`;
}

/** Seconds as "0.8 s", "42 s", "3 min 5 s", "1 h 2 min". */
export function fmtDuration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || Number.isNaN(seconds)) return '–';
  if (seconds < 10) return `${Number(seconds.toFixed(1))} s`;
  if (seconds < 60) return `${Math.round(seconds)} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    const rest = Math.round(seconds % 60);
    return rest ? `${minutes} min ${rest} s` : `${minutes} min`;
  }
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours} h ${rest} min` : `${hours} h`;
}

/** "1 camera", "3 cameras". */
export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}
