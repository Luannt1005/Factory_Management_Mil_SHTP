/**
 * Daily check-in helpers (pure functions).
 */

import type { CheckInOutDayRecord } from '@/types/checkinout.types';

/** Longest list of days shown for one visit */
export const MAX_LISTED_DAYS = 400;

/** YYYY-MM-DD of a date in the browser's time zone */
export function localDayKey(date: Date = new Date()): string {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

/** The day whose check-in status is shown: today, kept inside the chosen date range */
export function statusDayFor(range: { from?: string | null; to?: string | null }, today: string = localDayKey()): string {
    if (range.to && today > range.to) return range.to;
    if (range.from && today < range.from) return range.from;
    return today;
}

/** YYYY-MM-DD from a date or timestamp string (time part ignored), or null */
function toDayKey(value?: string | null): string | null {
    if (!value) return null;
    const plain = /^(\d{4}-\d{2}-\d{2})/.exec(value);
    if (plain && value.length === 10) return plain[1];
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : localDayKey(d);
}

export interface VisitDayRow {
    visitDate: string;
    record: CheckInOutDayRecord | null;
}

/**
 * Every registered day from the first day up to today (newest first), each with its record or null
 * (did not come). Records outside the registered days are kept too.
 */
export function buildVisitDayRows(
    startDate: string | null | undefined,
    endDate: string | null | undefined,
    records: CheckInOutDayRecord[],
    today: string = localDayKey()
): VisitDayRow[] {
    const byDay = new Map(records.map((r) => [r.visitDate, r]));
    const days = new Set(records.map((r) => r.visitDate));
    const start = toDayKey(startDate);
    const end = toDayKey(endDate) ?? start;
    if (start && end) {
        // Newest first, so a very long visit keeps its latest days
        const last = end < today ? end : today;
        const cursor = new Date(`${last}T00:00:00`);
        for (let i = 0; i < MAX_LISTED_DAYS; i++) {
            const key = localDayKey(cursor);
            if (key < start) break;
            days.add(key);
            cursor.setDate(cursor.getDate() - 1);
        }
    }
    return [...days]
        .sort((a, b) => (a < b ? 1 : a > b ? -1 : 0))
        .slice(0, MAX_LISTED_DAYS)
        .map((visitDate) => ({ visitDate, record: byDay.get(visitDate) ?? null }));
}
