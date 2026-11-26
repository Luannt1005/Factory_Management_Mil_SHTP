'use client';

import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import type { CheckInOutDayRecord } from '@/types/checkinout.types';
import { formatDateShort, formatTimeOnly } from '@/utils/date';
import { getVisitorCheckInDays } from '@/features/visitor/checkinout/services/checkinoutApi';
import { buildVisitDayRows } from '@/features/visitor/checkinout/utils/visitDays';

export interface VisitorDaysTarget {
    visitorCode: string;
    visitorName: string;
    startDate?: string | null;
    endDate?: string | null;
}

export interface VisitorDaysModalProps {
    target: VisitorDaysTarget | null;
    onClose: () => void;
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** "Mon 24/11/2026" */
function dayLabel(key: string): string {
    const d = new Date(`${key}T00:00:00`);
    return `${WEEKDAYS[d.getDay()]} ${formatDateShort(d)}`;
}

/** Day-by-day check-in / check-out of one visitor over the whole visit */
export default function VisitorDaysModal({ target, onClose }: VisitorDaysModalProps) {
    const [records, setRecords] = useState<CheckInOutDayRecord[]>([]);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const visitorCode = target?.visitorCode;
    useEffect(() => {
        if (!visitorCode) return;
        let cancelled = false;
        setLoading(true);
        setError(null);
        setRecords([]);
        getVisitorCheckInDays(visitorCode)
            .then((data) => {
                if (!cancelled) setRecords(data.days);
            })
            .catch((err: unknown) => {
                if (!cancelled) setError(err instanceof Error ? err.message : 'Failed to load check-in days');
            })
            .finally(() => {
                if (!cancelled) setLoading(false);
            });
        return () => {
            cancelled = true;
        };
    }, [visitorCode]);

    useEffect(() => {
        if (!target) return;
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                e.stopPropagation();
                onClose();
            }
        };
        // Capture: the check-in window underneath must not close too
        window.addEventListener('keydown', onKeyDown, true);
        return () => window.removeEventListener('keydown', onKeyDown, true);
    }, [target, onClose]);

    if (!target || typeof document === 'undefined') return null;

    const rows = buildVisitDayRows(target.startDate, target.endDate, records);
    const visited = rows.filter((r) => r.record?.checkInTime).length;
    const autoCount = rows.filter((r) => r.record?.autoCheckedOut).length;

    return createPortal(
        <div
            className="fixed inset-0 z-[130] flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm"
            onClick={onClose}
            role="dialog"
            aria-modal="true"
            aria-label={`Check-in history of ${target.visitorName}`}
        >
            <div className="flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-gray-100 bg-white shadow-2xl" onClick={(e) => e.stopPropagation()}>
                <div className="flex items-start justify-between gap-4 border-b border-gray-100 bg-gray-50/60 px-5 py-4">
                    <div className="min-w-0">
                        <h3 className="truncate text-sm font-bold text-gray-900">Check-in history · {target.visitorName}</h3>
                        <p className="mt-0.5 text-[11px] text-gray-500">
                            <span className="font-mono font-semibold text-gray-700">{target.visitorCode}</span>
                            {target.startDate && (
                                <>
                                    {' · '}Registered {formatDateShort(target.startDate)}
                                    {target.endDate && target.endDate !== target.startDate ? ` – ${formatDateShort(target.endDate)}` : ''}
                                </>
                            )}
                        </p>
                    </div>
                    <button
                        type="button"
                        onClick={onClose}
                        aria-label="Close"
                        className="cursor-pointer rounded-lg p-1.5 text-gray-400 transition-colors hover:bg-gray-100 hover:text-gray-700"
                    >
                        <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                        </svg>
                    </button>
                </div>

                {!loading && !error && (
                    <div className="flex flex-wrap gap-2 border-b border-gray-100 px-5 py-2.5 text-[11px] font-semibold">
                        <span className="rounded-md border border-green-200 bg-green-50 px-2 py-0.5 text-green-700">{visited} day{visited === 1 ? '' : 's'} checked in</span>
                        <span className="rounded-md border border-gray-200 bg-gray-50 px-2 py-0.5 text-gray-600">{rows.length - visited} not checked in</span>
                        {autoCount > 0 && (
                            <span className="rounded-md border border-orange-200 bg-orange-50 px-2 py-0.5 text-orange-700">{autoCount} auto check-out at 23:59</span>
                        )}
                    </div>
                )}

                <div className="flex-1 overflow-y-auto">
                    {loading ? (
                        <div className="flex items-center justify-center gap-2 p-10 text-xs font-semibold text-gray-400">
                            <span className="h-4 w-4 animate-spin rounded-full border-2 border-gray-300 border-t-mwk" />
                            Loading…
                        </div>
                    ) : error ? (
                        <div className="m-5 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-semibold text-red-700">{error}</div>
                    ) : rows.length === 0 ? (
                        <div className="p-10 text-center text-xs text-gray-400">No check-in yet.</div>
                    ) : (
                        <table className="w-full border-collapse text-left text-xs">
                            <thead className="sticky top-0 border-b border-gray-200 bg-gray-50 text-[10px] font-bold uppercase tracking-wider text-gray-500">
                                <tr>
                                    <th className="px-5 py-2">Date</th>
                                    <th className="px-3 py-2">Time in</th>
                                    <th className="px-3 py-2">Time out</th>
                                    <th className="px-3 py-2">By</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-gray-100">
                                {rows.map(({ visitDate, record }) => (
                                    <tr key={visitDate} className={record?.checkInTime ? '' : 'text-gray-400'}>
                                        <td className="whitespace-nowrap px-5 py-2 font-semibold text-gray-800">{dayLabel(visitDate)}</td>
                                        <td className="whitespace-nowrap px-3 py-2 font-semibold text-green-700">
                                            {record?.checkInTime ? formatTimeOnly(record.checkInTime) : <span className="font-medium text-gray-400">Not checked in</span>}
                                        </td>
                                        <td className="whitespace-nowrap px-3 py-2 font-semibold text-gray-700">
                                            {record?.checkOutTime ? formatTimeOnly(record.checkOutTime) : record?.checkInTime ? <span className="font-medium text-gray-400">-</span> : ''}
                                            {record?.autoCheckedOut && (
                                                <span className="ml-1.5 rounded border border-orange-200 bg-orange-50 px-1 py-px text-[9px] font-bold uppercase text-orange-700" title="Not checked out: closed by the system at 23:59">
                                                    Auto
                                                </span>
                                            )}
                                        </td>
                                        <td className="px-3 py-2 text-[11px] text-gray-500">
                                            {record?.source === 'legacy' ? (
                                                <span title="Recorded before daily check-ins">Old record</span>
                                            ) : (
                                                [record?.checkInBy, record?.autoCheckedOut ? null : record?.checkOutBy].filter(Boolean).join(' / ')
                                            )}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    )}
                </div>
            </div>
        </div>,
        document.body
    );
}
