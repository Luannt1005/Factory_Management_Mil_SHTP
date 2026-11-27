import type { getVisitorDbConnection } from '@/lib/visitor-db';
import {
    HikCentralError,
    deleteRetiredPerson,
    findPersonIdByCode,
    findPersonsByCard,
    isPersonNotFoundError,
    removePersonFromAccessLevel,
    retirePerson,
} from '@/lib/hikcentral/client';
import type { AccessAssignmentRow } from '@/types/visitor-access.types';
import { ASSIGNMENT_COLUMNS, errorMessage } from './_shared';

type VisitorPool = Awaited<ReturnType<typeof getVisitorDbConnection>>;

/** Retired visitor persons are deleted on the platform once the card has been back this long */
const CLEANUP_AFTER_DAYS = 7;
/** Older revokes were deleted before this change (or by an earlier cleanup): not looked at again */
const CLEANUP_WINDOW_DAYS = 30;
const CLEANUP_BATCH = 5;
const CLEANUP_EVERY_MS = 10 * 60 * 1000;
/** Persons this app creates: personCode = visitor code (E09112610V1, V30092620V1, C…, I…) */
const VISITOR_CODE_PATTERN = /^[A-Z]\d{8}V\d+$/;
let lastCleanup = 0;
/** Visitor codes already found deleted on the platform (not asked again by this server process) */
const cleanedCodes = new Set<string>();

/**
 * The stored person no longer exists on HikCentral (deleted outside this page). Before the record is
 * closed, make sure nothing still gives this visitor access with this card:
 * - the card held by someone else while this assignment is active: inconsistent, refuse;
 * - an active assignment whose visitor code still exists under another person ID (re-created on the
 *   platform): take the card off that person, as a normal revoke would.
 * A failed assignment never gave access, so it is closed without touching the platform.
 */
async function revokeMissingPerson(row: AccessAssignmentRow): Promise<void> {
    if (row.status !== 'active') return;

    const holders = await findPersonsByCard(row.card_no);
    const visitorCode = row.visitor_code.toUpperCase();
    const other = holders.find((h) => h.personCode.toUpperCase() !== visitorCode);
    if (other) {
        throw new HikCentralError(
            'held-by-other',
            `Card ${row.card_no} is held by ${other.personName || other.personCode} (${other.personCode}) on HikCentral. Check the card in Card lookup.`
        );
    }

    const currentId = await findPersonIdByCode(row.visitor_code);
    if (currentId) await retirePerson(currentId);
}

/**
 * Revokes a visitor's card: removes the person from its access level (when it had one), takes the
 * card off the person and ends its validity now (the person is kept, see retirePerson), then marks
 * the record "revoked". A failure is stored as last_error on the record and re-thrown.
 */
export async function revokeAssignmentRow(pool: VisitorPool, row: AccessAssignmentRow, user: string): Promise<AccessAssignmentRow> {
    if (row.person_id) {
        if (row.privilege_group_id) {
            try {
                await removePersonFromAccessLevel(row.privilege_group_id, row.person_id);
            } catch (err) {
                // Without a card the person cannot open any door; only taking the card off must succeed
                console.warn('[access-door] remove from access level failed, taking the card back anyway:', err);
            }
        }
        try {
            try {
                await retirePerson(row.person_id);
            } catch (err) {
                if (!isPersonNotFoundError(err)) throw err;
                console.warn(`[access-door] person ${row.person_id} of ${row.visitor_code} no longer exists on HikCentral; checking card ${row.card_no}`);
                await revokeMissingPerson(row);
            }
        } catch (err) {
            await pool.query(
                'UPDATE visitor_access_assignments SET last_error = $2, updated_at = NOW() WHERE id = $1',
                [row.id, `Revoke failed: ${errorMessage(err)}`]
            );
            throw err;
        }
    }

    const { rows } = await pool.query<AccessAssignmentRow>(
        `UPDATE visitor_access_assignments
         SET status = 'revoked', revoked_by = $2, revoked_at = NOW(), last_error = NULL, updated_at = NOW()
         WHERE id = $1
         RETURNING ${ASSIGNMENT_COLUMNS}`,
        [row.id, user]
    );
    scheduleRetiredCleanup(pool);
    return rows[0];
}

/**
 * Deletes, a few at a time, visitor persons whose card came back 7 to 30 days ago and that got no
 * card since (no active or newer assignment for the visitor code). The platform is checked first:
 * only a person with no card and an ended validity is deleted. Runs at most every 10 minutes, after a revoke.
 */
export async function cleanupRetiredPersons(pool: VisitorPool): Promise<number> {
    const { rows } = await pool.query<{ visitor_code: string }>(
        `SELECT DISTINCT a.visitor_code
         FROM visitor_access_assignments a
         WHERE a.status = 'revoked'
           AND a.revoked_at < NOW() - make_interval(days => $1)
           AND a.revoked_at > NOW() - make_interval(days => $2)
           AND NOT EXISTS (
               SELECT 1 FROM visitor_access_assignments b
               WHERE b.visitor_code = a.visitor_code
                 AND (b.status = 'active' OR b.assigned_at > NOW() - make_interval(days => $1))
           )
         LIMIT 200`,
        [CLEANUP_AFTER_DAYS, CLEANUP_WINDOW_DAYS]
    );
    let deleted = 0;
    let checked = 0;
    for (const { visitor_code } of rows) {
        if (checked >= CLEANUP_BATCH) break;
        if (cleanedCodes.has(visitor_code) || !VISITOR_CODE_PATTERN.test(visitor_code.toUpperCase())) continue;
        const personId = await findPersonIdByCode(visitor_code);
        if (!personId) {
            cleanedCodes.add(visitor_code); // already deleted
            continue;
        }
        checked++;
        if (await deleteRetiredPerson(personId)) {
            deleted++;
            cleanedCodes.add(visitor_code);
            console.info(`[access-door] cleanup: deleted retired visitor person ${personId} (${visitor_code})`);
        }
    }
    return deleted;
}

function scheduleRetiredCleanup(pool: VisitorPool): void {
    if (Date.now() - lastCleanup < CLEANUP_EVERY_MS) return;
    lastCleanup = Date.now();
    cleanupRetiredPersons(pool).catch((err) => console.warn('[access-door] cleanup of retired visitors failed:', err));
}
