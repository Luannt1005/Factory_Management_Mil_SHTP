'use client';

import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { useUser } from '@/contexts/UserContext';
import CheckInOutFilters from '@/features/visitor/checkinout/components/CheckInOutFilters';
import VisitorViewTable from '@/features/visitor/checkinout/components/VisitorViewTable';
import GroupViewTable from '@/features/visitor/checkinout/components/GroupViewTable';
import RequestCheckInModal from '@/features/visitor/checkinout/components/RequestCheckInModal';
import VisitorDaysModal, { type VisitorDaysTarget } from '@/features/visitor/checkinout/components/VisitorDaysModal';
import { localDayKey, statusDayFor } from '@/features/visitor/checkinout/utils/visitDays';
import { getCardIssueStatus } from '@/features/visitor/checkinout/utils/cardIssueStatus';
import { removeAccents } from '@/utils/string';
import { formatDateShort, formatDateTime } from '@/utils/date';
import { getCategoryBadgeClass } from '@/utils/badge';
import { toCardRequestType } from '@/utils/visitorCategory';
import { canIssueVisitorCards, canPrintVisitorCards, isVisitorAdmin } from '@/utils/visitorRoles';
import type {
    CheckInOutAction,
    CheckInOutFilterState,
    CheckInOutProcessedVisitor,
    CheckInOutRequestRecord,
    CheckInOutViewMode,
    PrintableRequest,
    CheckInOutVisitorRecord,
    VisitorCheckInOutStatus,
} from '@/types/checkinout.types';
import { presetRange } from '@/components/ui/DateRangeFilter';
import {
    CheckInOutApiError,
    getCheckInOutHistory,
    lookupCheckInOutRequest,
    performCheckInOutAction,
} from '@/features/visitor/checkinout/services/checkinoutApi';

/** Other gates' check-ins appear without reloading the page */
const AUTO_REFRESH_MS = 15_000;

export default function CheckInOutManagement() {
    const router = useRouter();
    const { user } = useUser();
    const isSecurity = user?.app_role_names?.includes('Security') || false;
    const isReceptionist = user?.app_role_names?.includes('Receptionist') || false;
    const canPrintCards = canPrintVisitorCards(user);
    const canReverseIssue = isVisitorAdmin(user);
    const canIssueCards = canIssueVisitorCards(user);

    const [history, setHistory] = useState<CheckInOutRequestRecord[]>([]);
    const [loading, setLoading] = useState(false);

    // Filters and View State
    const [filters, setFilters] = useState<CheckInOutFilterState>({
        dates: presetRange('today'),
        search: '',
        visitorName: ''
    });
    const [statusFilters, setStatusFilters] = useState<string[]>([]);
    const [cardStatuses, setCardStatuses] = useState<string[]>([]);
    const [categories, setCategories] = useState<string[]>([]);
    const [sites, setSites] = useState<string[]>([]);
    const [viewMode, setViewMode] = useState<CheckInOutViewMode>('visitor');
    const [currentPage, setCurrentPage] = useState(1);
    const ITEMS_PER_PAGE = 15;

    const [expandedRequest, setExpandedRequest] = useState<string | null>(null);
    const [actionLoading, setActionLoading] = useState<string | null>(null);

    // Scanner Gun & Modal States (Runs silently in background)
    const [scanLoading, setScanLoading] = useState(false);
    const [scanError, setScanError] = useState<string | null>(null);
    const [scannedRequest, setScannedRequest] = useState<CheckInOutRequestRecord | null>(null);
    const [isModalOpen, setIsModalOpen] = useState(false);
    const barcodeBufferRef = useRef<string>('');
    const lastKeyTimeRef = useRef<number>(0);

    const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
    const [daysTarget, setDaysTarget] = useState<VisitorDaysTarget | null>(null);
    // Today changes at midnight while the page stays open (the 15 s refresh picks it up)
    const [today, setToday] = useState(() => localDayKey());
    /** Check-in status is shown for one day: today, or the nearest day of the chosen range */
    const statusDay = statusDayFor(filters.dates, today);
    /** Only today can be checked in / out */
    const actionsLocked = statusDay !== today;
    /** Only the newest load may write the list (an older one can finish later) */
    const fetchSeqRef = useRef(0);
    /** Bumped by every saved gate action: a load started before it may not contain that action yet */
    const mutationVersionRef = useRef(0);
    const actionBusyRef = useRef(false);
    useEffect(() => {
        actionBusyRef.current = actionLoading !== null;
    }, [actionLoading]);

    /** silent: background refresh, no loading overlay */
    const fetchHistory = useCallback(async (silent = false) => {
        const seq = ++fetchSeqRef.current;
        const version = mutationVersionRef.current;
        if (!silent) setLoading(true);
        try {
            const data = await getCheckInOutHistory({
                day: statusDay,
                dateFrom: filters.dates.from || undefined,
                dateTo: filters.dates.to || undefined,
                limit: 500,
            });
            if (seq !== fetchSeqRef.current || version !== mutationVersionRef.current) return;
            const requests = data.requests || [];
            setHistory(requests);
            // Keep the scan window in step; a request found by code outside the date range stays as it was
            setScannedRequest(prev => (prev ? requests.find(r => r.requestId === prev.requestId) ?? prev : prev));
            setLastUpdated(new Date());
        } catch (err: unknown) {
            if (err instanceof CheckInOutApiError && (err.status === 401 || err.status === 403)) {
                router.push('/login?redirect=' + window.location.pathname);
                return;
            }
            console.error('Failed to fetch history:', err);
        } finally {
            if (!silent) setLoading(false);
        }
    }, [filters.dates, statusDay, router]);

    useEffect(() => {
        fetchHistory();
    }, [fetchHistory]);

    // Background refresh: skipped while a gate action is running or the tab is hidden, immediate when the tab is shown again
    const fetchHistoryRef = useRef(fetchHistory);
    useEffect(() => {
        fetchHistoryRef.current = fetchHistory;
    }, [fetchHistory]);
    useEffect(() => {
        const refresh = () => {
            setToday((prev) => (prev === localDayKey() ? prev : localDayKey()));
            if (document.hidden || actionBusyRef.current) return;
            fetchHistoryRef.current(true);
        };
        const timer = window.setInterval(refresh, AUTO_REFRESH_MS);
        const onVisibilityChange = () => {
            if (!document.hidden) refresh();
        };
        document.addEventListener('visibilitychange', onVisibilityChange);
        return () => {
            window.clearInterval(timer);
            document.removeEventListener('visibilitychange', onVisibilityChange);
        };
    }, []);

    // Reset pagination to page 1 on filter or view mode changes
    useEffect(() => {
        setCurrentPage(1);
    }, [filters, statusFilters, cardStatuses, categories, sites, viewMode]);

    /** typedCardNumber: UPDATE_CARD from the Card Status input */
    const handleAction = async (requestId: string, v: CheckInOutVisitorRecord, action: CheckInOutAction, requestCode?: string, typedCardNumber?: string) => {
        setActionLoading(`${requestId}-${v.visitorIndex}`);
        try {
            const cardNumber = typedCardNumber ?? v.cardNumber ?? '';
            const result = await performCheckInOutAction({
                action,
                requestId,
                requestCode: requestCode || (v as CheckInOutProcessedVisitor)._requestInfo?.requestCode || v.requestCode || requestId,
                visitorIndex: v.visitorIndex,
                visitorName: v.visitorName,
                visitorCode: v.visitorCode || `${requestId}V${v.visitorIndex + 1}`,
                cardNumber
            });
            mutationVersionRef.current += 1;

            const updatedStatus: VisitorCheckInOutStatus = action === 'CHECK_IN' ? 'CHECKED_IN' : action === 'CHECK_OUT' ? 'CHECKED_OUT' : 'PENDING';
            const nowIso = new Date().toISOString();

            const applyResult = <T extends CheckInOutVisitorRecord>(visitor: T): T => {
                if (visitor.visitorIndex !== v.visitorIndex) return visitor;
                if (action === 'RESET') {
                    // Today's check-in / check-out only; the card covers the whole visit and stays
                    const hadCheckIn = !!visitor.checkInTime;
                    return { ...visitor, checkInOutStatus: 'PENDING', checkInTime: null, checkOutTime: null, autoCheckedOut: false, checkInDays: Math.max(0, (visitor.checkInDays ?? 0) - (hadCheckIn ? 1 : 0)) };
                }
                if (action === 'REVERSE_ISSUE_CARD') {
                    return { ...visitor, cardNumber: undefined, cardIssuedAt: null };
                }
                if (action === 'ISSUE_CARD') {
                    return { ...visitor, cardNumber: result.cardNumber ?? undefined, cardIssuedAt: result.cardIssuedAt ?? nowIso };
                }
                if (action === 'UPDATE_CARD') {
                    return { ...visitor, cardNumber: result.cardNumber ?? cardNumber, cardIssuedAt: result.cardIssuedAt ?? visitor.cardIssuedAt ?? nowIso };
                }
                if (action === 'CHECK_IN') {
                    // A new day: no check-out yet
                    return { ...visitor, cardNumber, checkInOutStatus: updatedStatus, checkInTime: nowIso, checkOutTime: null, autoCheckedOut: false, checkInDays: (visitor.checkInDays ?? 0) + 1 };
                }
                return {
                    ...visitor,
                    cardNumber,
                    checkInOutStatus: updatedStatus,
                    checkOutTime: nowIso,
                    autoCheckedOut: false
                };
            };

            // 1. Refresh list locally
            setHistory(prev => prev.map(req => (req.requestId === requestId ? { ...req, visitors: req.visitors?.map(applyResult) } : req)));

            // 2. Also refresh currently opened scannedRequest in Modal
            setScannedRequest(prev => (!prev || prev.requestId !== requestId ? prev : { ...prev, visitors: prev.visitors?.map(applyResult) }));
        } catch (err: unknown) {
            console.error('Failed to perform check in/out:', err);
            // 409: already checked in / out today (another gate may have done it): show it and reload
            if (err instanceof CheckInOutApiError && err.status === 409) fetchHistoryRef.current(true);
            alert(err instanceof CheckInOutApiError && (err.status === 403 || err.status === 409) && err.message ? err.message : 'Thao tác thất bại');
        } finally {
            setActionLoading(null);
        }
    };

    const handleIssueCard = (requestId: string, v: CheckInOutVisitorRecord, requestCode?: string) =>
        handleAction(requestId, v, 'ISSUE_CARD', requestCode);

    const handleReverseIssueCard = (requestId: string, v: CheckInOutVisitorRecord, requestCode?: string) =>
        handleAction(requestId, v, 'REVERSE_ISSUE_CARD', requestCode);

    const handleOpenDays = (request: CheckInOutRequestRecord, v: CheckInOutVisitorRecord) =>
        setDaysTarget({
            visitorCode: v.visitorCode || `${request.requestId}V${v.visitorIndex + 1}`,
            visitorName: v.visitorName,
            startDate: request.startDate,
            endDate: request.endDate,
        });

    const handleSaveCardNumber = (requestId: string, v: CheckInOutVisitorRecord, cardNumber: string, requestCode?: string) =>
        handleAction(requestId, v, 'UPDATE_CARD', requestCode, cardNumber);

    /** Print page with every visitor of the request; the user comes back here to click Issue */
    const handlePrintRequest = (request: PrintableRequest) => {
        const code = (request.requestCode || request.requestId).toUpperCase();
        router.push(`/visitoradmin/cards?type=${toCardRequestType(request.visitorCategory)}&requests=${encodeURIComponent(code)}`);
    };

    const handleLookupRequest = async (rawCode: string) => {
        if (!rawCode || !rawCode.trim()) return;
        let cleanCode = rawCode.trim();
        // If it's a URL or contains slashes, extract the last segment
        if (cleanCode.includes('/')) {
            const segments = cleanCode.split('/').filter(Boolean);
            cleanCode = segments[segments.length - 1];
        }
        if (cleanCode.startsWith('#')) {
            cleanCode = cleanCode.substring(1);
        }

        setScanLoading(true);
        setScanError(null);

        try {
            // 1. First check if it is already loaded in current history
            const existing = history.find(r =>
                (r.requestId && r.requestId.toLowerCase() === cleanCode.toLowerCase()) ||
                (r.requestCode && r.requestCode.toLowerCase() === cleanCode.toLowerCase())
            );

            if (existing) {
                setScannedRequest(existing);
                setIsModalOpen(true);
                return;
            }

            // 2. Fetch directly from server by search (without date/category filter restrictions)
            try {
                const data = await lookupCheckInOutRequest(cleanCode, 10);
                const found = (data.requests || []).find(r =>
                    (r.requestId && r.requestId.toLowerCase() === cleanCode.toLowerCase()) ||
                    (r.requestCode && r.requestCode.toLowerCase() === cleanCode.toLowerCase())
                ) || data.requests?.[0];

                if (found) {
                    setScannedRequest(found);
                    setIsModalOpen(true);
                } else {
                    setScanError(`Không tìm thấy yêu cầu hợp lệ với mã "${cleanCode}". Vui lòng kiểm tra lại đơn đã được duyệt (Approved) chưa.`);
                }
            } catch (apiErr: unknown) {
                if (apiErr instanceof CheckInOutApiError) {
                    setScanError('Lỗi tra cứu thông tin yêu cầu từ máy chủ.');
                } else {
                    throw apiErr;
                }
            }
        } catch (err) {
            console.error('Scan lookup error:', err);
            setScanError('Lỗi kết nối khi tra cứu yêu cầu.');
        } finally {
            setScanLoading(false);
        }
    };

    // Global KeyDown listener to capture Scanner Gun barcode directly anywhere on page
    useEffect(() => {
        const handleGlobalKeyDown = (e: KeyboardEvent) => {
            if (isModalOpen) return;

            const now = Date.now();
            const timeDiff = now - lastKeyTimeRef.current;
            lastKeyTimeRef.current = now;

            const activeEl = document.activeElement;
            const isInsideInput = activeEl &&
                (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA');

            // Scanner guns end with Enter or Tab
            if (e.key === 'Enter' || e.key === 'Tab') {
                const bufferCode = barcodeBufferRef.current.trim();
                let candidate = bufferCode.length >= 4 ? bufferCode : '';

                // If cursor was in a filter input when scanned or typed:
                if (!candidate && isInsideInput && (activeEl as HTMLInputElement).value) {
                    const val = (activeEl as HTMLInputElement).value.trim();
                    if (val.length >= 4 && (val.startsWith('V') || val.startsWith('v') || val.includes('_'))) {
                        candidate = val;
                    }
                }

                if (candidate) {
                    e.preventDefault();
                    e.stopPropagation();
                    barcodeBufferRef.current = '';
                    handleLookupRequest(candidate);
                }
                return;
            }

            // If user is typing slowly in a text input (e.g. search filter), don't buffer as scanner gun
            if (isInsideInput && timeDiff > 80) {
                barcodeBufferRef.current = '';
                return;
            }

            // Buffer single printable characters
            if (e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey) {
                if (timeDiff > 150) {
                    barcodeBufferRef.current = '';
                }
                barcodeBufferRef.current += e.key;
            }
        };

        window.addEventListener('keydown', handleGlobalKeyDown, true);
        return () => {
            window.removeEventListener('keydown', handleGlobalKeyDown, true);
        };
    }, [isModalOpen, history]);

    // Filter visitors based on statusFilters, categories, sites, visitorName, and search
    const processedHistory = history.map(req => {
        const filteredVisitors = req.visitors?.filter((v: CheckInOutVisitorRecord) => {
            if (statusFilters.length > 0 && !statusFilters.includes(v.checkInOutStatus)) return false;
            // Saved value on purpose: a row must not vanish while its number is still being typed
            if (cardStatuses.length > 0 && !cardStatuses.includes(getCardIssueStatus(v))) return false;
            if (filters.visitorName && filters.visitorName.trim()) {
                const nameMatch = removeAccents(v.visitorName || '').includes(removeAccents(filters.visitorName.trim()));
                if (!nameMatch) return false;
            }
            if (filters.search && filters.search.trim()) {
                const s = removeAccents(filters.search.trim());
                const matchReq = removeAccents(req.requestCode || req.requestId || '').includes(s) ||
                                 removeAccents(req.submitterName || '').includes(s);
                const matchVisitor = removeAccents(v.visitorName || '').includes(s) ||
                                     removeAccents(v.visitorCode || '').includes(s) ||
                                     removeAccents(v.cardNumber || '').includes(s);
                if (!matchReq && !matchVisitor) return false;
            }
            return true;
        }) || [];

        return {
            ...req,
            filteredVisitors
        };
    }).filter(req => {
        if (categories.length > 0 && !categories.includes(req.visitorCategory || '')) {
            return false;
        }
        if (sites.length > 0) {
            const reqSite = req.visitingSite || '';
            const matchSite = sites.some(s => {
                if (s === 'SHTP' || s === 'DDK') {
                    return reqSite.includes(s) || reqSite === 'SHTP/DDK' || reqSite === 'Both';
                }
                if (s === 'SHTP/DDK') {
                    return reqSite === 'SHTP/DDK' || reqSite === 'Both' || (reqSite.includes('SHTP') && reqSite.includes('DDK'));
                }
                return reqSite === s;
            });
            if (!matchSite) return false;
        }
        if (filters.visitorName && filters.visitorName.trim()) {
            return req.filteredVisitors.length > 0;
        }
        if (filters.search && filters.search.trim()) {
            return req.filteredVisitors.length > 0;
        }
        if (statusFilters.length > 0 || cardStatuses.length > 0) {
            return req.filteredVisitors.length > 0;
        }
        return true;
    });

    // Flatten visitors for Visitor View
    const allVisitors: CheckInOutProcessedVisitor[] = processedHistory.flatMap(req =>
        req.filteredVisitors.map((v: CheckInOutVisitorRecord) => ({
            ...v,
            _requestInfo: req
        }))
    );

    const totalPages = viewMode === 'group'
        ? Math.ceil(processedHistory.length / ITEMS_PER_PAGE) || 1
        : Math.ceil(allVisitors.length / ITEMS_PER_PAGE) || 1;

    // A refresh can shorten the list: stay on the last page that still exists
    useEffect(() => {
        if (currentPage > totalPages) setCurrentPage(totalPages);
    }, [currentPage, totalPages]);

    const paginatedGroups = processedHistory.slice(
        (currentPage - 1) * ITEMS_PER_PAGE,
        currentPage * ITEMS_PER_PAGE
    );

    const paginatedVisitors = allVisitors.slice(
        (currentPage - 1) * ITEMS_PER_PAGE,
        currentPage * ITEMS_PER_PAGE
    );

    const handleOpenModal = (request: CheckInOutRequestRecord) => {
        setScannedRequest(request);
        setIsModalOpen(true);
    };

    const handleClearAllFilters = () => {
        setFilters(prev => ({ ...prev, search: '', visitorName: '' }));
        setStatusFilters([]);
        setCardStatuses([]);
        setCategories([]);
        setSites([]);
    };

    return (
        <div className="w-full pb-10 mx-auto [scrollbar-gutter:stable]">

            {/* Floating Scanner status notifications */}
            {scanLoading && (
                <div className="fixed top-5 right-5 z-50 px-4 py-2.5 bg-black/80 backdrop-blur-sm text-white text-xs font-bold rounded-xl shadow-2xl flex items-center gap-2 animate-in fade-in duration-200">
                    <span className="animate-spin">⏳</span> Đang tra cứu mã đơn...
                </div>
            )}
            {scanError && (
                <div className="fixed top-5 right-5 z-50 px-4 py-3 bg-red-600 text-white text-xs font-bold rounded-xl shadow-2xl flex items-center gap-3 animate-in fade-in duration-200">
                    <span>⚠️ {scanError}</span>
                    <button onClick={() => setScanError(null)} className="text-white/80 hover:text-white font-black text-sm">✕</button>
                </div>
            )}

            <div className="bg-white border border-gray-200 rounded-lg shadow-sm overflow-hidden">
                {/* Advanced Filters */}
                <CheckInOutFilters
                    filters={filters}
                    onFiltersChange={setFilters}
                    onSearchKeyDown={(e) => {
                        if (e.key === 'Enter') {
                            const clean = filters.search.trim();
                            if (clean.length >= 4) {
                                handleLookupRequest(clean);
                            }
                        }
                    }}
                    statusFilters={statusFilters}
                    onStatusFiltersChange={setStatusFilters}
                    cardStatuses={cardStatuses}
                    onCardStatusesChange={setCardStatuses}
                    categories={categories}
                    onCategoriesChange={setCategories}
                    sites={sites}
                    onSitesChange={setSites}
                    viewMode={viewMode}
                    onViewModeChange={setViewMode}
                    showingCount={viewMode === 'group' ? paginatedGroups.length : paginatedVisitors.length}
                    totalCount={viewMode === 'group' ? processedHistory.length : allVisitors.length}
                    onClearAllFilters={handleClearAllFilters}
                    lastUpdated={lastUpdated}
                    refreshSeconds={AUTO_REFRESH_MS / 1000}
                />

                {/* Which day the check-in status belongs to (a visit can last many days) */}
                {(filters.dates.from !== today || filters.dates.to !== today) && (
                    <div className={`flex flex-wrap items-center gap-2 border-b px-4 py-2 text-[11px] font-semibold ${actionsLocked ? 'border-orange-200 bg-orange-50 text-orange-800' : 'border-gray-200 bg-gray-50 text-gray-600'}`}>
                        <span>
                            Check-in status of <span className="font-extrabold">{formatDateShort(`${statusDay}T00:00:00`)}</span>
                            {actionsLocked ? ' · view only. Choose Today to check visitors in or out.' : ' (today)'}
                        </span>
                        <span className="text-gray-400">Use the calendar button in Action to see every day of a visit.</span>
                    </div>
                )}

                {/* List Container */}
                <div className="p-0 relative min-h-[500px]">
                    {loading && history.length === 0 ? (
                        <div className="p-16 flex flex-col items-center justify-center text-gray-400 gap-3 min-h-[450px]">
                            <div className="w-8 h-8 border-2 border-gray-300 border-t-mwk rounded-full animate-spin"></div>
                            <span className="text-xs font-semibold">Đang tải dữ liệu check-in...</span>
                        </div>
                    ) : (viewMode === 'group' && processedHistory.length === 0) || (viewMode === 'visitor' && allVisitors.length === 0) ? (
                        <div className="p-16 text-center text-gray-500 min-h-[400px] flex items-center justify-center">
                            {viewMode === 'group' ? 'No requests found matching the filters.' : 'No visitors found matching the filters.'}
                        </div>
                    ) : (
                        <div className={`relative transition-opacity duration-200 ${loading ? 'opacity-50 pointer-events-none' : 'opacity-100'}`}>
                            {loading && (
                                <div className="absolute inset-0 bg-white/50 backdrop-blur-[0.5px] z-20 flex items-center justify-center min-h-[300px]">
                                    <div className="px-4 py-2 bg-black/80 text-white rounded-lg text-xs font-bold flex items-center gap-2 shadow-xl">
                                        <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin"></div>
                                        <span>Đang cập nhật...</span>
                                    </div>
                                </div>
                            )}

                            {/* Visitor View Table */}
                            {viewMode === 'visitor' && (
                                <VisitorViewTable
                                    visitors={paginatedVisitors}
                                    canPrintCards={canPrintCards}
                                    onIssueCard={handleIssueCard}
                                    onPrintRequest={handlePrintRequest}
                                    onReverseIssueCard={canReverseIssue ? handleReverseIssueCard : undefined}
                                    canIssueCards={canIssueCards}
                                    onSaveCardNumber={handleSaveCardNumber}
                                    actionsLocked={actionsLocked}
                                    onOpenDays={handleOpenDays}
                                    onAction={handleAction}
                                    actionLoading={actionLoading}
                                    isSecurity={isSecurity}
                                    isReceptionist={isReceptionist}
                                    onOpenModal={handleOpenModal}
                                />
                            )}

                            {/* Group View Table */}
                            {viewMode === 'group' && (
                                <GroupViewTable
                                    groups={paginatedGroups}
                                    expandedRequest={expandedRequest}
                                    onToggleExpand={(reqId) => setExpandedRequest(expandedRequest === reqId ? null : reqId)}
                                    canPrintCards={canPrintCards}
                                    onIssueCard={handleIssueCard}
                                    onPrintRequest={handlePrintRequest}
                                    onReverseIssueCard={canReverseIssue ? handleReverseIssueCard : undefined}
                                    canIssueCards={canIssueCards}
                                    onSaveCardNumber={handleSaveCardNumber}
                                    actionsLocked={actionsLocked}
                                    onOpenDays={handleOpenDays}
                                    onAction={handleAction}
                                    actionLoading={actionLoading}
                                    isSecurity={isSecurity}
                                    isReceptionist={isReceptionist}
                                    onOpenModal={handleOpenModal}
                                />
                            )}
                        </div>
                    )}
                </div>

                {/* Pagination Controls */}
                {totalPages > 1 && (
                    <div className="flex items-center justify-between px-6 py-4 bg-gray-50/50 border-t border-gray-200 rounded-b-lg">
                        <button
                            disabled={currentPage === 1}
                            onClick={() => setCurrentPage(p => Math.max(p - 1, 1))}
                            className="px-4 py-2 text-xs font-bold text-gray-600 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 disabled:opacity-50 transition-colors shadow-sm"
                        >
                            Previous
                        </button>

                        <div className="flex items-center gap-1.5">
                            {Array.from({ length: totalPages }, (_, i) => i + 1)
                                .filter(p => p === 1 || p === totalPages || (p >= currentPage - 2 && p <= currentPage + 2))
                                .map((p, idx, arr) => {
                                    const prev = arr[idx - 1];
                                    return (
                                        <div key={p} className="flex items-center gap-1.5">
                                            {prev && p - prev > 1 && <span className="px-1 text-gray-400 font-bold">...</span>}
                                            <button
                                                onClick={() => setCurrentPage(p)}
                                                className={`w-8 h-8 text-xs font-black rounded-lg transition-all flex items-center justify-center ${
                                                    currentPage === p
                                                        ? 'bg-mwk text-white shadow-md'
                                                        : 'bg-white text-gray-700 border border-gray-300 hover:border-gray-400'
                                                }`}
                                            >
                                                {p}
                                            </button>
                                        </div>
                                    );
                                })
                            }
                        </div>

                        <button
                            disabled={currentPage === totalPages}
                            onClick={() => setCurrentPage(p => Math.min(p + 1, totalPages))}
                            className="px-4 py-2 text-xs font-bold text-gray-600 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 disabled:opacity-50 transition-colors shadow-sm"
                        >
                            Next
                        </button>
                    </div>
                )}
            </div>

            <VisitorDaysModal target={daysTarget} onClose={() => setDaysTarget(null)} />

            {/* Request Check-In Modal */}
            <RequestCheckInModal
                isOpen={isModalOpen}
                onClose={() => {
                    setIsModalOpen(false);
                    setScannedRequest(null);
                }}
                request={scannedRequest}
                canPrintCards={canPrintCards}
                onIssueCard={handleIssueCard}
                onPrintRequest={handlePrintRequest}
                onReverseIssueCard={canReverseIssue ? handleReverseIssueCard : undefined}
                canIssueCards={canIssueCards}
                onSaveCardNumber={handleSaveCardNumber}
                actionsLocked={actionsLocked}
                onOpenDays={handleOpenDays}
                onAction={handleAction}
                actionLoading={actionLoading}
                isSecurity={isSecurity}
                isReceptionist={isReceptionist}
                formatDateTime={formatDateTime}
                formatDateShort={formatDateShort}
                getCategoryBadgeClass={getCategoryBadgeClass}
            />
        </div>
    );
}
