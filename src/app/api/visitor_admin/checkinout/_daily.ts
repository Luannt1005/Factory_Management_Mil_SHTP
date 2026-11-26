/**
 * Daily check-in / check-out (one row per visitor per day) - server only.
 *
 * A visit can run for many days: every day the visitor is checked in and out once.
 * "VisitorCheckInOut" keeps one row per visitor (the card and the latest status) and is
 * still written as before, so older readers keep working.
 *
 * A day left open is closed at 23:59 of that day ("auto check-out"). It is done lazily,
 * by the first request that touches check-in data after midnight: no scheduler needed,
 * and safe with several PM2 workers (UPDATE ... WHERE check_out_time IS NULL runs once per row).
 */

import type { Pool } from 'pg';

type Db = Pick<Pool, 'query'>;

/** Time written as check-out when the visitor did not check out that day */
export const AUTO_CHECKOUT_TIME = '23:59:00';
export const AUTO_CHECKOUT_ACTION = 'AUTO_CHECK_OUT';
const SYSTEM_USER = 'System';

const CREATE_SQL = `
    CREATE TABLE IF NOT EXISTS visitor_checkinout_days (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        visitor_code VARCHAR(100) NOT NULL,
        request_id VARCHAR(100) NOT NULL,
        request_code VARCHAR(100),
        visitor_index INT NOT NULL DEFAULT 0,
        visitor_name VARCHAR(255),
        visit_date DATE NOT NULL,
        check_in_time TIMESTAMP,
        check_out_time TIMESTAMP,
        auto_checked_out BOOLEAN NOT NULL DEFAULT FALSE,
        check_in_by VARCHAR(255),
        check_out_by VARCHAR(255),
        created_at TIMESTAMP NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
        CONSTRAINT visitor_checkinout_days_visitor_day_key UNIQUE (visitor_code, visit_date)
    );
    CREATE INDEX IF NOT EXISTS visitor_checkinout_days_open_idx ON visitor_checkinout_days (visit_date) WHERE check_out_time IS NULL;
    CREATE TABLE IF NOT EXISTS checkinout_action_history (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        request_id VARCHAR(100) NOT NULL,
        request_code VARCHAR(100),
        visitor_index INT DEFAULT 0,
        visitor_code VARCHAR(100),
        visitor_name VARCHAR(255),
        action VARCHAR(50) NOT NULL,
        card_number VARCHAR(100),
        performed_by VARCHAR(255) NOT NULL,
        performed_by_name VARCHAR(255),
        details JSONB,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );
`;

let ready: Promise<void> | null = null;

/** Creates the table once per process. Another worker creating it at the same moment is not an error. */
export function ensureDailyTable(db: Db): Promise<void> {
    if (!ready) {
        ready = db.query(CREATE_SQL).then(
            () => undefined,
            (err: { code?: string }) => {
                // 23505 / 42P07: created by another worker in the same instant
                if (err?.code === '23505' || err?.code === '42P07') return;
                ready = null;
                throw err;
            }
        );
    }
    return ready;
}

/**
 * Closes every day before today that has a check-in but no check-out: check-out = 23:59 of that day.
 * Logs AUTO_CHECK_OUT in the history and moves the visitor row to CHECKED_OUT when it still shows that day.
 * Returns how many days were closed.
 */
export async function closeStaleDays(db: Db): Promise<number> {
    await ensureDailyTable(db);
    const { rows } = await db.query<{ n: number }>(`
        WITH closed AS (
            UPDATE visitor_checkinout_days d
            SET check_out_time = d.visit_date + TIME '${AUTO_CHECKOUT_TIME}',
                auto_checked_out = TRUE,
                check_out_by = '${SYSTEM_USER}',
                updated_at = NOW()
            WHERE d.check_out_time IS NULL AND d.check_in_time IS NOT NULL AND d.visit_date < CURRENT_DATE
            RETURNING d.visitor_code, d.request_id, d.request_code, d.visitor_index, d.visitor_name, d.visit_date, d.check_out_time
        ),
        logged AS (
            INSERT INTO checkinout_action_history
                (request_id, request_code, visitor_index, visitor_code, visitor_name, action, card_number, performed_by, performed_by_name, details, created_at)
            SELECT c.request_id, COALESCE(c.request_code, c.request_id), c.visitor_index, c.visitor_code, c.visitor_name, '${AUTO_CHECKOUT_ACTION}',
                   (SELECT v."cardNumber" FROM "VisitorCheckInOut" v WHERE UPPER(v."visitorCode") = c.visitor_code LIMIT 1),
                   '${SYSTEM_USER}', '${SYSTEM_USER}',
                   json_build_object('action', '${AUTO_CHECKOUT_ACTION}', 'visitDate', c.visit_date, 'note', 'Not checked out, closed at 23:59')::jsonb,
                   c.check_out_time
            FROM closed c
            RETURNING 1
        ),
        synced AS (
            UPDATE "VisitorCheckInOut" v
            SET status = 'CHECKED_OUT', "checkOutTime" = c.check_out_time, "updatedAt" = NOW()
            FROM closed c
            WHERE UPPER(v."visitorCode") = c.visitor_code AND v.status = 'CHECKED_IN' AND v."checkInTime"::date = c.visit_date
            RETURNING 1
        )
        SELECT (SELECT COUNT(*) FROM closed)::int AS n, (SELECT COUNT(*) FROM logged)::int AS logged, (SELECT COUNT(*) FROM synced)::int AS synced
    `);
    return rows[0]?.n ?? 0;
}

/** Same as closeStaleDays, but a failure only logs: reading pages must not break because of it */
export async function closeStaleDaysSafe(db: Db): Promise<void> {
    try {
        await closeStaleDays(db);
    } catch (err) {
        console.error('Auto check-out (23:59) failed:', err);
    }
}

/** YYYY-MM-DD or null */
export function parseDayParam(value: string | null): string | null {
    return value && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)) ? value : null;
}
