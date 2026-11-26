/**
 * Check-In / Check-Out Domain & API Types
 * Orgchart_TTI_onprem
 */

import type { DateRangeValue } from '@/types/date-range.types';
import type { Visitor, VisitorCheckInOutStatus, VisitorRequestData } from './visitor.types';

export type { VisitorCheckInOutStatus };

export type CheckInOutAction = 
    | 'CHECK_IN' 
    | 'CHECK_OUT' 
    | 'RESET' 
    | 'UPDATE_CARD' 
    | 'REVERSE' 
    | 'INPUT_CARD'
    | 'ISSUE_CARD'
    /** Visitor admins only: the card goes back to "printed, not issued" */
    | 'REVERSE_ISSUE_CARD'
    /** Logged by the system: a day left open is closed at 23:59 */
    | 'AUTO_CHECK_OUT';

export interface CheckInOutActionPayload {
    action: CheckInOutAction;
    requestId: string;
    requestCode?: string;
    visitorIndex: number;
    visitorName: string;
    visitorCode: string;
    cardNumber?: string | null;
}

export interface CheckInOutActionResponse {
    message: string;
    /** ISSUE_CARD / REVERSE_ISSUE_CARD only (null after a reverse) */
    cardIssuedAt?: string | null;
    cardNumber?: string | null;
}

export interface CheckInOutVisitorRecord extends Visitor {
    /** Check-out of the shown day was written by the system at 23:59 */
    autoCheckedOut?: boolean;
    /** Days this visitor has checked in (whole visit) */
    checkInDays?: number;
    submitterName?: string;
    interviewDepartment?: string | null;
    interviewerName?: string | null;
    requestCode?: string;
}

export interface CheckInOutRequestRecord extends VisitorRequestData {
    visitors: CheckInOutVisitorRecord[];
    createdAt?: string;
    filteredVisitors?: CheckInOutVisitorRecord[];
}

/** What the print page needs to open all the cards of a request */
export type PrintableRequest = Pick<VisitorRequestData, 'requestId' | 'requestCode' | 'visitorCategory'>;

export interface CheckInOutProcessedVisitor extends CheckInOutVisitorRecord {
    _requestInfo: CheckInOutRequestRecord;
}

export interface CheckInOutPagination {
    total: number;
    page: number;
    limit: number;
    totalPages: number;
}

export interface CheckInOutHistoryParams {
    /** Day whose check-in status is shown (YYYY-MM-DD, default today) */
    day?: string;
    /** Single day (requests whose visit covers it) */
    date?: string;
    /** Date range: requests whose visit overlaps dateFrom..dateTo */
    dateFrom?: string;
    dateTo?: string;
    category?: string;
    site?: string;
    search?: string;
    page?: number;
    limit?: number;
}

export interface CheckInOutHistoryResponse {
    requests: CheckInOutRequestRecord[];
    pagination: CheckInOutPagination;
}

export interface CheckInOutStats {
    total: number;
    checkedIn: number;
    checkedOut: number;
    pending: number;
}

/** One day of a visitor's visit */
export interface CheckInOutDayRecord {
    visitDate: string;
    checkInTime: string | null;
    checkOutTime: string | null;
    autoCheckedOut: boolean;
    checkInBy: string | null;
    checkOutBy: string | null;
    /** legacy: recorded before daily check-ins existed */
    source: 'daily' | 'legacy';
}

export interface CheckInOutDaysResponse {
    visitorCode: string;
    days: CheckInOutDayRecord[];
}

export type CheckInOutViewMode = 'group' | 'visitor';

export interface CheckInOutFilterState {
    /** Visit date range (preset such as Today / This week, or custom From - To) */
    dates: DateRangeValue;
    search: string;
    visitorName: string;
}
