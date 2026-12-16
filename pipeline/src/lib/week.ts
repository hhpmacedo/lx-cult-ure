/**
 * Edition window and ISO week helpers.
 * All date math is done in UTC on YYYY-MM-DD strings to avoid timezone drift.
 */

export interface EditionWindow {
  weekId: string; // e.g. 2026-W50 (ISO week of the run date)
  weekStart: string; // first day covered (the run date)
  weekEnd: string; // last day covered (run date + 6)
}

export function toIsoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function addDays(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return toIsoDate(d);
}

/** ISO 8601 week number and week-year for a YYYY-MM-DD date. */
export function isoWeek(isoDate: string): { year: number; week: number } {
  const d = new Date(`${isoDate}T00:00:00Z`);
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const year = d.getUTCFullYear();
  const yearStart = Date.UTC(year, 0, 1);
  const week = Math.ceil(((d.getTime() - yearStart) / 86400000 + 1) / 7);
  return { year, week };
}

/**
 * The edition covers the 7 days starting on the run date, so nothing in it
 * is already in the past when it reaches readers. The slug stays the ISO
 * week of the run date, so a re-run in the same week overwrites the same file.
 */
export function getEditionWindow(now: Date = new Date()): EditionWindow {
  const weekStart = toIsoDate(now);
  const { year, week } = isoWeek(weekStart);
  return {
    weekId: `${year}-W${String(week).padStart(2, '0')}`,
    weekStart,
    weekEnd: addDays(weekStart, 6),
  };
}
