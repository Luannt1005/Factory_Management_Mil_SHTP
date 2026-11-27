export const dynamic = 'force-dynamic';
import { NextResponse } from 'next/server';
import { getVisitorDbConnection } from '@/lib/visitor-db';
import { getApplicationStatus, reapplyPersons } from '@/lib/hikcentral/client';
import { fromAssignmentRow } from '@/features/visitor/cards/utils/accessDoor';
import type { AccessAssignmentRow, AccessCheckResponse, AccessReapplyResponse } from '@/types/visitor-access.types';
import { ASSIGNMENT_COLUMNS, accessErrorResponse, authorizeAccessDoor } from '../../_shared';
import { revokeAssignmentRow } from '../../_revoke';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * PATCH /api/visitor_admin/access/assignments/[id]
 * Body: { action: 'revoke' | 'check' | 'reapply' }
 *  - revoke: takes the card off the person in HikCentral and ends its validity (the person is kept and reused for the
 *    next card of this visitor; deleted 7 days later); removed from its access level first when it had one
 *  - check: device-side applying failures reported by HikCentral for this visitor
 *  - reapply: asks HikCentral to push this visitor's card to the doors again (nothing is deleted)
 */
export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
    const auth = await authorizeAccessDoor();
    if ('error' in auth) return auth.error;

    const { id } = await context.params;
    if (!UUID_PATTERN.test(id)) return NextResponse.json({ error: 'Invalid assignment id' }, { status: 400 });

    let action: unknown;
    try {
        action = ((await request.json()) as { action?: unknown }).action;
    } catch {
        return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
    }
    if (action !== 'revoke' && action !== 'check' && action !== 'reapply') {
        return NextResponse.json({ error: 'action must be "revoke", "check" or "reapply"' }, { status: 400 });
    }

    try {
        const pool = await getVisitorDbConnection();
        const { rows } = await pool.query<AccessAssignmentRow>(
            `SELECT ${ASSIGNMENT_COLUMNS} FROM visitor_access_assignments WHERE id = $1`,
            [id]
        );
        const row = rows[0];
        if (!row) return NextResponse.json({ error: 'Assignment not found' }, { status: 404 });

        if (action === 'check') {
            const result: AccessCheckResponse = await getApplicationStatus(row.visitor_name);
            return NextResponse.json(result, { status: 200 });
        }

        if (action === 'reapply') {
            if (row.status !== 'active' || !row.person_id) {
                return NextResponse.json({ error: 'Only an active card can be applied again' }, { status: 409 });
            }
            await reapplyPersons([row.person_id]);
            console.info(`[access-door] re-apply ${row.visitor_code} (person ${row.person_id}, card ${row.card_no}) by ${auth.user}`);
            const result: AccessReapplyResponse = { message: 'Sent to the doors. Wait a minute, then swipe again or press Check.' };
            return NextResponse.json(result, { status: 200 });
        }

        // ---- revoke ----
        if (row.status !== 'active' && row.status !== 'failed') {
            return NextResponse.json({ error: `This assignment is already ${row.status}` }, { status: 409 });
        }
        const updated = await revokeAssignmentRow(pool, row, auth.user);
        return NextResponse.json({ assignment: fromAssignmentRow(updated) }, { status: 200 });
    } catch (err) {
        return accessErrorResponse(err, `PATCH ${String(action)}`);
    }
}
