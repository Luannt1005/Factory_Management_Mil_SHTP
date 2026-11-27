/**
 * Access Door API Service (Visitor Cards studio)
 * Orgchart_TTI_onprem
 *
 * Assigns HikCentral door access to visitors through /api/visitor_admin/access/*.
 */

import type {
    AccessAssignment,
    AccessAssignmentResponse,
    AccessAssignmentsResponse,
    AccessCheckResponse,
    AccessOptionsResponse,
    AccessReapplyResponse,
    AccessSettings,
    AccessSettingsResponse,
    AccessSwipeHistoryResponse,
    AccessSwipesResponse,
    AssignCardPayload,
    CardLookupResponse,
    CardReleaseResponse,
} from '@/types/visitor-access.types';

const BASE = '/api/visitor_admin/access';

export class AccessDoorApiError extends Error {
    status: number;
    constructor(message: string, status: number) {
        super(message);
        this.status = status;
        this.name = 'AccessDoorApiError';
    }
}

async function handleResponse<T>(res: Response, defaultMessage: string): Promise<T> {
    if (!res.ok) {
        let message = defaultMessage;
        try {
            const data = await res.json();
            message = data.error || data.message || defaultMessage;
        } catch {
            // keep default message
        }
        throw new AccessDoorApiError(message, res.status);
    }
    return res.json() as Promise<T>;
}

export const accessDoorApi = {
    async getOptions(): Promise<AccessOptionsResponse> {
        const res = await fetch(`${BASE}/options`, { cache: 'no-store' });
        return handleResponse<AccessOptionsResponse>(res, 'Failed to reach HikCentral');
    },

    async getSettings(): Promise<AccessSettings> {
        const res = await fetch(`${BASE}/settings`, { cache: 'no-store' });
        return (await handleResponse<AccessSettingsResponse>(res, 'Failed to load access settings')).settings;
    },

    async saveSettings(settings: AccessSettings): Promise<AccessSettings> {
        const res = await fetch(`${BASE}/settings`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(settings),
        });
        return (await handleResponse<AccessSettingsResponse>(res, 'Failed to save access settings')).settings;
    },

    async listAssignments(scope: 'active' | 'all', search = ''): Promise<AccessAssignment[]> {
        const query = new URLSearchParams({ scope });
        if (search.trim()) query.set('search', search.trim());
        const res = await fetch(`${BASE}/assignments?${query.toString()}`, { cache: 'no-store' });
        return (await handleResponse<AccessAssignmentsResponse>(res, 'Failed to load card assignments')).assignments;
    },

    /** One page of Cards in use (sorted by card number) or History (newest first), with the total */
    async listAssignmentsPage(scope: 'active' | 'all', search: string, page: number, pageSize: number): Promise<Required<AccessAssignmentsResponse>> {
        const query = new URLSearchParams({ scope, page: String(page), pageSize: String(pageSize) });
        if (search.trim()) query.set('search', search.trim());
        const res = await fetch(`${BASE}/assignments?${query.toString()}`, { cache: 'no-store' });
        const data = await handleResponse<AccessAssignmentsResponse>(res, 'Failed to load card assignments');
        return { assignments: data.assignments, total: data.total ?? data.assignments.length, page: data.page ?? page, pageSize: data.pageSize ?? pageSize };
    },

    /** The assignment, plus a warning when something needs attention */
    async assign(payload: AssignCardPayload): Promise<AccessAssignmentResponse> {
        const res = await fetch(`${BASE}/assignments`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
        });
        return handleResponse<AccessAssignmentResponse>(res, 'Failed to assign the card');
    },

    async revoke(id: string): Promise<AccessAssignment> {
        const res = await fetch(`${BASE}/assignments/${encodeURIComponent(id)}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'revoke' }),
        });
        return (await handleResponse<AccessAssignmentResponse>(res, 'Failed to revoke the card')).assignment;
    },

    /** Who holds a card (HikCentral person, employee or visitor) and its Access Door history */
    async lookupCard(cardNo: string): Promise<CardLookupResponse> {
        const res = await fetch(`${BASE}/card-lookup?cardNo=${encodeURIComponent(cardNo.trim())}`, { cache: 'no-store' });
        return handleResponse<CardLookupResponse>(res, 'Failed to look up the card');
    },

    /** Releases a card from its holder (visitor: revoked; employee: only the card is removed) */
    async releaseCard(cardNo: string, personId: string): Promise<CardReleaseResponse> {
        const res = await fetch(`${BASE}/card-lookup`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ cardNo, personId }),
        });
        return handleResponse<CardReleaseResponse>(res, 'Failed to remove the card');
    },

    /** Pushes an active card to the doors again (nothing is deleted) */
    async reapply(id: string): Promise<AccessReapplyResponse> {
        const res = await fetch(`${BASE}/assignments/${encodeURIComponent(id)}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'reapply' }),
        });
        return handleResponse<AccessReapplyResponse>(res, 'Failed to apply the card again');
    },

    async check(id: string): Promise<AccessCheckResponse> {
        const res = await fetch(`${BASE}/assignments/${encodeURIComponent(id)}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'check' }),
        });
        return handleResponse<AccessCheckResponse>(res, 'Failed to check the applying status');
    },

    /** Every door swipe of this card while the visitor held it (newest first) */
    async swipes(id: string): Promise<AccessSwipesResponse> {
        const res = await fetch(`${BASE}/assignments/${encodeURIComponent(id)}/swipes`, { cache: 'no-store' });
        return handleResponse<AccessSwipesResponse>(res, 'Failed to load the swipes from HikCentral');
    },

    /** Every swipe (granted and refused) of visitor cards between two factory days (YYYY-MM-DD, up to 31 days) */
    async swipeHistory(from: string, to: string): Promise<AccessSwipeHistoryResponse> {
        const query = new URLSearchParams({ from, to });
        const res = await fetch(`${BASE}/swipe-history?${query.toString()}`, { cache: 'no-store' });
        return handleResponse<AccessSwipeHistoryResponse>(res, 'Failed to load the swipe history from HikCentral');
    },
};
