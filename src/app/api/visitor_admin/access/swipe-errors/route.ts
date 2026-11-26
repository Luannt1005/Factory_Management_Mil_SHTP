export const dynamic = 'force-dynamic';
import { NextResponse } from 'next/server';
import { getVisitorDbConnection } from '@/lib/visitor-db';
import { searchDoorEvents, type HikDoorEvent } from '@/lib/hikcentral/client';
import { SWIPE_ERROR_EVENT_TYPES } from '@/features/visitor/cards/utils/doorEvents';
import type { AccessAssignmentRow, AccessSwipeError, AccessSwipeErrorsResponse } from '@/types/visitor-access.types';
import { ASSIGNMENT_COLUMNS, accessErrorResponse, authorizeAccessDoor } from '../_shared';
import { assignmentWindow, swipeMatches, toSwipe, uniqueNewestFirst, type AssignmentWindow } from '../_swipes';

const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const MAX_DAYS = 31;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * GET /api/visitor_admin/access/swipe-errors?from=YYYY-MM-DD&to=YYYY-MM-DD (factory days, up to 31)
 * Refused door swipes of visitor cards: every card failure of the period is searched, then only the
 * swipes made with a card while a visitor held it (or by that visitor's HikCentral person) are kept.
 */
export async function GET(request: Request) {
    const auth = await authorizeAccessDoor();
    if ('error' in auth) return auth.error;

    const params = new URL(request.url).searchParams;
    const fromDay = params.get('from') || '';
    const toDay = params.get('to') || fromDay;
    if (!DAY_PATTERN.test(fromDay) || !DAY_PATTERN.test(toDay) || toDay < fromDay) {
        return NextResponse.json({ error: 'from / to must be dates (YYYY-MM-DD), from before to' }, { status: 400 });
    }
    const from = new Date(`${fromDay}T00:00:00+07:00`);
    const to = new Date(Math.min(new Date(`${toDay}T23:59:59+07:00`).getTime(), Date.now()));
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || (to.getTime() - from.getTime()) / DAY_MS > MAX_DAYS) {
        return NextResponse.json({ error: `Choose up to ${MAX_DAYS} days` }, { status: 400 });
    }
    if (to <= from) {
        const empty: AccessSwipeErrorsResponse = { from: from.toISOString(), to: from.toISOString(), errors: [], scanned: 0, truncated: false };
        return NextResponse.json(empty, { status: 200 });
    }

    try {
        const pool = await getVisitorDbConnection();
        // Cards held by visitors at some point of the period
        const { rows } = await pool.query<AccessAssignmentRow>(
            `SELECT ${ASSIGNMENT_COLUMNS} FROM visitor_access_assignments
             WHERE assigned_at <= $2 AND (revoked_at IS NULL OR revoked_at >= $1)`,
            [from.toISOString(), to.toISOString()]
        );
        const windows = rows.map((row) => ({ row, w: assignmentWindow(row) }));
        const byCard = new Map<string, { row: AccessAssignmentRow; w: AssignmentWindow }[]>();
        const byPerson = new Map<string, { row: AccessAssignmentRow; w: AssignmentWindow }[]>();
        for (const item of windows) {
            byCard.set(item.row.card_no, [...(byCard.get(item.row.card_no) ?? []), item]);
            if (item.row.person_id) byPerson.set(item.row.person_id, [...(byPerson.get(item.row.person_id) ?? []), item]);
        }

        // One search per failure type (HikCentral needs a type when no name is given)
        let truncated = false;
        const failures: HikDoorEvent[] = [];
        for (const eventType of SWIPE_ERROR_EVENT_TYPES) {
            const result = await searchDoorEvents({ from, to, eventType, maxPages: 10 });
            failures.push(...result.events);
            truncated = truncated || result.truncated;
        }

        const errors: AccessSwipeError[] = [];
        for (const e of failures) {
            // The visitor who really held the card wins over an assignment that failed in HikCentral; then the newest
            const candidates = [...(byCard.get(e.cardNo) ?? []), ...(byPerson.get(e.personId) ?? [])].sort(
                (x, y) => Number(x.row.status === 'failed') - Number(y.row.status === 'failed') || y.w.from - x.w.from
            );
            const match = candidates.find((c) => swipeMatches(e, c.w));
            if (!match) continue;
            const r = match.row;
            errors.push({
                ...toSwipe(e),
                assignment: {
                    id: r.id,
                    visitorCode: r.visitor_code,
                    visitorName: r.visitor_name,
                    company: r.company ?? '',
                    cardNo: r.card_no,
                    status: r.status,
                    personId: r.person_id,
                    assignedAt: new Date(r.assigned_at).toISOString(),
                    revokedAt: r.revoked_at ? new Date(r.revoked_at).toISOString() : null,
                },
            });
        }

        const response: AccessSwipeErrorsResponse = {
            from: from.toISOString(),
            to: to.toISOString(),
            errors: uniqueNewestFirst(errors),
            scanned: failures.length,
            truncated,
        };
        return NextResponse.json(response, { status: 200 });
    } catch (err) {
        return accessErrorResponse(err, 'swipe errors');
    }
}
