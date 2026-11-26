/**
 * Card swipes of visitor card assignments (server only).
 */

import type { HikDoorEvent } from '@/lib/hikcentral/client';
import { doorEventLabel, isGrantedEvent } from '@/features/visitor/cards/utils/doorEvents';
import type { AccessAssignmentRow, AccessSwipe } from '@/types/visitor-access.types';

/** Small clock differences between the app server and the doors */
const CLOCK_SLACK_MS = 2 * 60 * 1000;

export interface AssignmentWindow {
    row: Pick<AccessAssignmentRow, 'card_no' | 'person_id' | 'assigned_at' | 'revoked_at'>;
    from: number;
    to: number;
}

/** Time the card was with the visitor: from the assignment to the revoke (or now) */
export function assignmentWindow(row: AssignmentWindow['row'], now = Date.now()): AssignmentWindow {
    const from = new Date(row.assigned_at).getTime() - CLOCK_SLACK_MS;
    const to = row.revoked_at ? new Date(row.revoked_at).getTime() + CLOCK_SLACK_MS : now;
    return { row, from, to: Math.min(to, now) };
}

/**
 * A swipe belongs to an assignment when it happened while the visitor held the card, with that card
 * number or by that HikCentral person (the platform's own person filter is ignored by door/events).
 */
export function swipeMatches(e: HikDoorEvent, w: AssignmentWindow): boolean {
    const t = new Date(e.eventTime).getTime();
    if (Number.isNaN(t) || t < w.from || t > w.to) return false;
    if (e.cardNo && e.cardNo === w.row.card_no) return true;
    return !!w.row.person_id && e.personId === w.row.person_id;
}

export function toSwipe(e: HikDoorEvent): AccessSwipe {
    return {
        eventId: e.eventId,
        eventType: e.eventType,
        eventTime: e.eventTime,
        ok: isGrantedEvent(e.eventType),
        label: doorEventLabel(e.eventType),
        doorName: e.doorName,
        readerName: e.readerName,
        cardNo: e.cardNo,
        personName: e.personName,
    };
}

/** Newest first, each event once */
export function uniqueNewestFirst<T extends { eventId: string; eventTime: string }>(items: T[]): T[] {
    const seen = new Set<string>();
    return items
        .filter((e) => {
            const key = e.eventId || `${e.eventTime}`;
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
        })
        .sort((a, b) => new Date(b.eventTime).getTime() - new Date(a.eventTime).getTime());
}
