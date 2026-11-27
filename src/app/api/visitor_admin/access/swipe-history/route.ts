export const dynamic = 'force-dynamic';
import { NextResponse } from 'next/server';
import { getVisitorDbConnection } from '@/lib/visitor-db';
import { searchDoorEvents, type HikDoorEvent } from '@/lib/hikcentral/client';
import type { AccessAssignmentRow, AccessSwipeHistoryResponse, AccessVisitorSwipe } from '@/types/visitor-access.types';
import { ASSIGNMENT_COLUMNS, accessErrorResponse, authorizeAccessDoor } from '../_shared';
import { CARD_UNKNOWN_EVENT, heldSpans, hikNameVariants, swipeMatches, toSwipe, uniqueNewestFirst, type AssignmentWindow } from '../_swipes';

const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const MAX_DAYS = 31;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Visitors searched by name in one request (two name orders each) */
const MAX_VISITORS = 250;
/** Name searches sent to HikCentral at the same time */
const CONCURRENCY = 6;

/** Runs the tasks with at most `limit` running at once */
async function runLimited<T>(tasks: (() => Promise<T>)[], limit: number): Promise<T[]> {
    const results: T[] = new Array(tasks.length);
    let next = 0;
    const worker = async () => {
        while (next < tasks.length) {
            const i = next++;
            results[i] = await tasks[i]();
        }
    };
    await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, worker));
    return results;
}

/**
 * GET /api/visitor_admin/access/swipe-history?from=YYYY-MM-DD&to=YYYY-MM-DD (factory days, up to 31)
 * Every door swipe (granted and refused) made with visitor cards in the period, newest first.
 * HikCentral cannot list all granted swipes of the plant (tens of thousands a day), so each visitor who
 * held a card in the period is searched by name; "Card No. Does Not Exist" of cards the platform does
 * not know (no person) is searched by card number. Only swipes made while the visitor held the card are kept.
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
        const empty: AccessSwipeHistoryResponse = { from: from.toISOString(), to: from.toISOString(), swipes: [], visitors: 0, truncated: false };
        return NextResponse.json(empty, { status: 200 });
    }

    try {
        const pool = await getVisitorDbConnection();
        // Every assignment of the visitors who held a card at some point of the period
        const { rows } = await pool.query<AccessAssignmentRow>(
            `SELECT ${ASSIGNMENT_COLUMNS} FROM visitor_access_assignments
             WHERE visitor_code IN (
                 SELECT visitor_code FROM visitor_access_assignments
                 WHERE status <> 'failed' AND assigned_at <= $2 AND (revoked_at IS NULL OR revoked_at >= $1)
             )
             ORDER BY visitor_code, assigned_at`,
            [from.toISOString(), to.toISOString()]
        );
        const byVisitor = new Map<string, AccessAssignmentRow[]>();
        for (const r of rows) byVisitor.set(r.visitor_code, [...(byVisitor.get(r.visitor_code) ?? []), r]);
        // Newest card holders first when there are too many
        const visitors = [...byVisitor.values()]
            .sort((a, b) => new Date(b[b.length - 1].assigned_at).getTime() - new Date(a[a.length - 1].assigned_at).getTime())
            .slice(0, MAX_VISITORS);
        let truncated = byVisitor.size > MAX_VISITORS;

        // Spans of every searched visitor, with the row each span belongs to
        const spansOf = new Map<string, { span: AssignmentWindow; row: AccessAssignmentRow }[]>();
        const held: { span: AssignmentWindow; row: AccessAssignmentRow }[] = [];
        for (const list of visitors) {
            const kept = list.filter((r) => r.status !== 'failed');
            const spans = heldSpans(list).map((span, i) => ({ span, row: kept[i] }));
            spansOf.set(list[0].visitor_code, spans);
            held.push(...spans);
        }

        const toVisitorSwipe = (e: HikDoorEvent, row: AccessAssignmentRow): AccessVisitorSwipe => ({
            ...toSwipe(e),
            assignment: {
                id: row.id,
                visitorCode: row.visitor_code,
                visitorName: row.visitor_name,
                company: row.company ?? '',
                cardNo: row.card_no,
                status: row.status,
                personId: row.person_id,
                assignedAt: new Date(row.assigned_at).toISOString(),
                revokedAt: row.revoked_at ? new Date(row.revoked_at).toISOString() : null,
            },
        });
        const swipes: AccessVisitorSwipe[] = [];

        // 1. Each visitor by name, limited to the time they held a card inside the period
        const tasks = visitors.flatMap((list) => {
            const spans = spansOf.get(list[0].visitor_code) ?? [];
            if (spans.length === 0) return [];
            const start = Math.max(from.getTime(), Math.min(...spans.map((s) => s.span.from)));
            const end = Math.min(to.getTime(), Math.max(...spans.map((s) => s.span.to)));
            if (end <= start) return [];
            return hikNameVariants(list[list.length - 1].visitor_name).map((personName) => async () => {
                const result = await searchDoorEvents({ from: new Date(start), to: new Date(end), personName, maxPages: 2 });
                for (const e of result.events) {
                    const match = spans.find((s) => swipeMatches(e, s.span));
                    if (match) swipes.push(toVisitorSwipe(e, match.row));
                }
                return result.truncated;
            });
        });
        const truncatedByName = await runLimited(tasks, CONCURRENCY);
        truncated = truncated || truncatedByName.some(Boolean);

        // 2. Cards the platform does not know at all: by card number, the visitor who held it then wins
        const unknown = await searchDoorEvents({ from, to, eventType: CARD_UNKNOWN_EVENT, maxPages: 10 });
        truncated = truncated || unknown.truncated;
        for (const e of unknown.events) {
            const match = held.find((s) => swipeMatches(e, s.span));
            if (match) swipes.push(toVisitorSwipe(e, match.row));
        }

        const response: AccessSwipeHistoryResponse = {
            from: from.toISOString(),
            to: to.toISOString(),
            swipes: uniqueNewestFirst(swipes),
            visitors: visitors.length,
            truncated,
        };
        return NextResponse.json(response, { status: 200 });
    } catch (err) {
        return accessErrorResponse(err, 'swipe history');
    }
}
