/**
 * Card swipes of visitor card assignments (server only).
 */

import type { HikDoorEvent } from '@/lib/hikcentral/client';
import { doorEventLabel, isGrantedEvent } from '@/features/visitor/cards/utils/doorEvents';
import { cleanHikText, splitPersonName } from '@/features/visitor/cards/utils/accessDoor';
import type { AccessAssignmentRow, AccessSwipe } from '@/types/visitor-access.types';

/** "Card No. Does Not Exist" when the card is unknown to HikCentral carries no person: found by card number */
export const CARD_UNKNOWN_EVENT = 197634;
/** door/events accepts a person name of up to 32 characters (a contained part still matches) */
const NAME_SEARCH_MAX = 32;

/**
 * The visitor's name as HikCentral shows and searches it ("given family": "Mark Chan Tak Cheong" ->
 * "Chan Tak Cheong Mark"), then as typed (persons created before that split); each once.
 */
export function hikNameVariants(visitorName: string): string[] {
    const { familyName, givenName } = splitPersonName(visitorName);
    const variants = [familyName === givenName ? familyName : `${givenName} ${familyName}`, visitorName]
        .map((n) => cleanHikText(n, NAME_SEARCH_MAX))
        .filter(Boolean);
    return Array.from(new Set(variants));
}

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
 * Periods a visitor held each card, from all assignments of one visitor code (oldest first).
 * A failed assignment never held its card (unless it is the one asked about); "replaced" has no
 * revoke time: it ended when the next card was given.
 */
export function heldSpans(all: AccessAssignmentRow[], keepId?: string): AssignmentWindow[] {
    const held = all.filter((r) => r.status !== 'failed' || r.id === keepId);
    return held.map((r, i) => {
        const s = assignmentWindow(r);
        const next = held[i + 1];
        if (r.status === 'replaced' && !r.revoked_at && next) s.to = Math.min(s.to, new Date(next.assigned_at).getTime());
        return s;
    });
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
