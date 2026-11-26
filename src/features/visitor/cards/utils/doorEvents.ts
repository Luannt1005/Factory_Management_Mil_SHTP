/**
 * HikCentral access events of card swipes (pure module, shared by the API routes and the UI).
 * Codes: OpenAPI Developer Guide V3.1.0, "Event Types" (resource type "door").
 */

/** Successful swipe */
export const ACCESS_GRANTED_BY_CARD = 198914;

const EVENT_LABELS: Record<number, string> = {
    198914: 'Access Granted by Card',
    198915: 'Access Granted by Card and PIN',
    200516: 'Access Granted via Combined Authentication',
    197634: 'Card No. Does Not Exist',
    197635: 'No Access Level Assigned',
    197633: 'Card No. Expired',
    197384: 'Invalid Time Period',
    197383: 'Anti-Passback Violation',
    197382: 'Access Denied by Card and PIN',
    198146: 'Multi-Door Interlocking',
    199429: 'Max. Card Access Failed Attempts',
    200477: 'Access Denied: First Person Not Authorized',
    200513: 'Access Denied (Door Remained Locked or Inactive)',
    200514: 'Access Denied: Scheduled Sleep Mode',
    200518: 'Authentication Mode Mismatch',
    261952: 'Verifying Card Encryption Information Failed',
};

const GRANTED = new Set([198914, 198915, 200516]);

/**
 * Card failures searched for the "Swipe errors" view: HikCentral needs one search per event type
 * when no person name is given.
 */
export const SWIPE_ERROR_EVENT_TYPES: readonly number[] = [197634, 197635, 197633, 197384, 197383, 199429, 200513, 200514, 200518, 261952];

/** What each failure usually means for a visitor card, and what to do */
export const SWIPE_ERROR_HINTS: Record<number, string> = {
    197634: 'The card is not on this door yet (still applying or failed). Press Re-apply, wait a minute, swipe again.',
    197635: 'The card is on the door but its department / access level does not include this door.',
    197633: 'The card validity has ended. Assign it again with a later end time.',
    197384: 'Swiped outside the allowed time of the access schedule.',
    197383: 'Anti-passback: the previous entry / exit was not recorded at this door.',
};

export function doorEventLabel(eventType: number): string {
    return EVENT_LABELS[eventType] ?? `Event ${eventType}`;
}

export function isGrantedEvent(eventType: number): boolean {
    return GRANTED.has(eventType);
}
