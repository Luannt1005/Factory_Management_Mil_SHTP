export const dynamic = 'force-dynamic';
import { NextResponse } from 'next/server';
import { getVisitorDbConnection } from '@/lib/visitor-db';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/authOptions';
import { hasPageAccess } from '@/lib/auth-server';
import type { CheckInOutDayRecord, CheckInOutDaysResponse } from '@/types/checkinout.types';
import { closeStaleDaysSafe } from '../_daily';

const MAX_DAYS = 400;

/**
 * GET /api/visitor_admin/checkinout/days?visitorCode=E03112601V1
 * Every day the visitor checked in / out, newest first. A check-in made before daily
 * records existed (only on the visitor row) is listed for its own day when no daily row covers it.
 */
export async function GET(request: Request) {
    try {
        const session = await getServerSession(authOptions);
        if (!session || !session.user) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }
        if (!(await hasPageAccess('/visitoradmin/checkinout')) && !(await hasPageAccess('/visitoradmin'))) {
            return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
        }

        const visitorCode = (new URL(request.url).searchParams.get('visitorCode') || '').trim().slice(0, 100);
        if (!visitorCode) {
            return NextResponse.json({ error: 'visitorCode is required' }, { status: 400 });
        }

        const visitorPool = await getVisitorDbConnection();
        await closeStaleDaysSafe(visitorPool);

        const { rows } = await visitorPool.query<CheckInOutDayRecord>(`
            SELECT to_char(d.visit_date, 'YYYY-MM-DD') AS "visitDate",
                   d.check_in_time AS "checkInTime",
                   d.check_out_time AS "checkOutTime",
                   d.auto_checked_out AS "autoCheckedOut",
                   d.check_in_by AS "checkInBy",
                   d.check_out_by AS "checkOutBy",
                   'daily' AS source
            FROM visitor_checkinout_days d
            WHERE d.visitor_code = UPPER($1)
            UNION ALL
            SELECT to_char(COALESCE(c."checkInTime", c."checkOutTime")::date, 'YYYY-MM-DD'),
                   c."checkInTime", c."checkOutTime", FALSE, NULL, NULL, 'legacy'
            FROM "VisitorCheckInOut" c
            WHERE UPPER(c."visitorCode") = UPPER($1)
              AND COALESCE(c."checkInTime", c."checkOutTime") IS NOT NULL
              AND NOT EXISTS (
                  SELECT 1 FROM visitor_checkinout_days d2
                  WHERE d2.visitor_code = UPPER($1) AND d2.visit_date = COALESCE(c."checkInTime", c."checkOutTime")::date
              )
            ORDER BY 1 DESC
            LIMIT ${MAX_DAYS}
        `, [visitorCode]);

        const response: CheckInOutDaysResponse = { visitorCode: visitorCode.toUpperCase(), days: rows };
        return NextResponse.json(response, { status: 200 });
    } catch (error) {
        console.error('Fetch visitor check-in days error:', error);
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}
