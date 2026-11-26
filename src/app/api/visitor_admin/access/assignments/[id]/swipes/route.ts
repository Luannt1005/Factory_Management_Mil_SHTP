export const dynamic = 'force-dynamic';
import { NextResponse } from 'next/server';
import { getVisitorDbConnection } from '@/lib/visitor-db';
import { searchDoorEvents } from '@/lib/hikcentral/client';
import { cleanHikText, splitPersonName } from '@/features/visitor/cards/utils/accessDoor';
import type { AccessAssignmentRow, AccessSwipesResponse } from '@/types/visitor-access.types';
import { ASSIGNMENT_COLUMNS, accessErrorResponse, authorizeAccessDoor } from '../../../_shared';
import { assignmentWindow, swipeMatches, toSwipe, uniqueNewestFirst } from '../../../_swipes';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Longest period searched for one card (newest days kept) */
const MAX_WINDOW_MS = 62 * 24 * 60 * 60 * 1000;
/** "Card No. Does Not Exist" when the card is unknown to HikCentral carries no person: found by card number */
const CARD_UNKNOWN_EVENT = 197634;
/** door/events accepts a person name of up to 32 characters (a contained part still matches) */
const NAME_SEARCH_MAX = 32;

/** The visitor's name as HikCentral shows it ("given family"), then as typed; each once */
function hikNameVariants(visitorName: string): string[] {
    const { familyName, givenName } = splitPersonName(visitorName);
    const variants = [familyName === givenName ? familyName : `${givenName} ${familyName}`, visitorName]
        .map((n) => cleanHikText(n, NAME_SEARCH_MAX))
        .filter(Boolean);
    return Array.from(new Set(variants));
}

/**
 * GET /api/visitor_admin/access/assignments/[id]/swipes
 * Every door swipe (granted and refused) of this visitor with each card they held (this one and
 * earlier / later ones of the same visitor code), newest first.
 */
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
    const auth = await authorizeAccessDoor();
    if ('error' in auth) return auth.error;

    const { id } = await context.params;
    if (!UUID_PATTERN.test(id)) return NextResponse.json({ error: 'Invalid assignment id' }, { status: 400 });

    try {
        const pool = await getVisitorDbConnection();
        const { rows } = await pool.query<AccessAssignmentRow>(`SELECT ${ASSIGNMENT_COLUMNS} FROM visitor_access_assignments WHERE id = $1`, [id]);
        const row = rows[0];
        if (!row) return NextResponse.json({ error: 'Assignment not found' }, { status: 404 });

        // Every card this visitor held (a card changed or given again is another assignment); a failed one never held its card
        const { rows: all } = await pool.query<AccessAssignmentRow>(
            `SELECT ${ASSIGNMENT_COLUMNS} FROM visitor_access_assignments WHERE visitor_code = $1 ORDER BY assigned_at`,
            [row.visitor_code]
        );
        const held = all.filter((r) => r.status !== 'failed' || r.id === row.id);
        const spans = held.map((r, i) => {
            const s = assignmentWindow(r);
            // "replaced" has no revoke time: it ended when the next card was given
            const next = held[i + 1];
            if (r.status === 'replaced' && !r.revoked_at && next) s.to = Math.min(s.to, new Date(next.assigned_at).getTime());
            return s;
        });
        let truncated = false;
        const to = Math.max(...spans.map((s) => s.to));
        let from = Math.min(...spans.map((s) => s.from));
        if (to - from > MAX_WINDOW_MS) {
            from = to - MAX_WINDOW_MS;
            truncated = true;
        }
        const range = { from: new Date(from), to: new Date(to) };

        // By name (granted and refused swipes of a known person), then refusals of the card number itself.
        // HikCentral shows and searches names as "given family" ("Mark Chan Tak Cheong" -> "Chan Tak Cheong Mark");
        // the name as typed covers persons created before that split.
        const names = hikNameVariants(row.visitor_name);
        const results = await Promise.all([
            ...names.map((personName) => searchDoorEvents({ ...range, personName, maxPages: 4 })),
            searchDoorEvents({ ...range, eventType: CARD_UNKNOWN_EVENT, maxPages: 4 }),
        ]);
        const swipes = uniqueNewestFirst(
            results.flatMap((r) => r.events).filter((e) => spans.some((s) => swipeMatches(e, s))).map(toSwipe)
        );

        const response: AccessSwipesResponse = {
            from: range.from.toISOString(),
            to: range.to.toISOString(),
            swipes,
            truncated: truncated || results.some((r) => r.truncated),
        };
        return NextResponse.json(response, { status: 200 });
    } catch (err) {
        return accessErrorResponse(err, 'swipes');
    }
}
