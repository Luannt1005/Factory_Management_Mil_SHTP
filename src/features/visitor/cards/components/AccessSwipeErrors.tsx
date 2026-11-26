'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import * as XLSX from 'xlsx';
import type { AccessSwipeErrorsResponse } from '@/types/visitor-access.types';
import { accessDoorApi } from '@/features/visitor/cards/services/accessDoorApi';
import { formatFactoryDateTime, toFactoryLocal } from '@/features/visitor/cards/utils/accessDoor';
import { SWIPE_ERROR_HINTS } from '@/features/visitor/cards/utils/doorEvents';
import AccessSwipesModal, { type SwipesTarget } from './AccessSwipesModal';

const MAX_DAYS = 31;
type ReapplyState = 'loading' | { message: string } | { error: string };

/** Factory day key (YYYY-MM-DD), offset in days from today */
function factoryDay(offsetDays = 0): string {
    return toFactoryLocal(new Date(Date.now() + offsetDays * 86_400_000).toISOString()).slice(0, 10);
}

function daysBetween(from: string, to: string): number {
    return Math.round((new Date(`${to}T00:00:00Z`).getTime() - new Date(`${from}T00:00:00Z`).getTime()) / 86_400_000) + 1;
}

const PRESETS = [
    { label: 'Today', from: 0, to: 0 },
    { label: 'Yesterday', from: -1, to: -1 },
    { label: 'Last 7 days', from: -6, to: 0 },
] as const;

/**
 * Refused door swipes of visitor cards in a period (read live from HikCentral), with Re-apply and
 * the full swipe history of each card.
 */
export default function AccessSwipeErrors() {
    const [from, setFrom] = useState(() => factoryDay());
    const [to, setTo] = useState(() => factoryDay());
    const [data, setData] = useState<AccessSwipeErrorsResponse | null>(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [typeFilter, setTypeFilter] = useState<number | null>(null);
    const [search, setSearch] = useState('');
    const [swipesTarget, setSwipesTarget] = useState<SwipesTarget | null>(null);
    const [reapplies, setReapplies] = useState<Record<string, ReapplyState>>({});

    const rangeError = !from || !to ? 'Choose both dates' : to < from ? 'The end date is before the start date' : daysBetween(from, to) > MAX_DAYS ? `Choose up to ${MAX_DAYS} days` : null;

    const load = useCallback(async (f: string, t: string) => {
        setLoading(true);
        setError(null);
        try {
            setData(await accessDoorApi.swipeErrors(f, t));
            setTypeFilter(null);
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to load the swipe errors');
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        load(factoryDay(), factoryDay());
    }, [load]);

    const errors = useMemo(() => data?.errors ?? [], [data]);
    const types = useMemo(() => {
        const counts = new Map<number, { label: string; count: number }>();
        for (const e of errors) counts.set(e.eventType, { label: e.label, count: (counts.get(e.eventType)?.count ?? 0) + 1 });
        return [...counts.entries()].sort((a, b) => b[1].count - a[1].count);
    }, [errors]);
    const shown = useMemo(() => {
        const q = search.trim().toLowerCase();
        return errors.filter(
            (e) =>
                (typeFilter === null || e.eventType === typeFilter) &&
                (!q || [e.assignment.visitorCode, e.assignment.visitorName, e.cardNo, e.doorName].some((v) => v.toLowerCase().includes(q)))
        );
    }, [errors, typeFilter, search]);
    const visitors = new Set(shown.map((e) => e.assignment.id)).size;

    const handleReapply = async (assignmentId: string) => {
        setReapplies((prev) => ({ ...prev, [assignmentId]: 'loading' }));
        try {
            const { message } = await accessDoorApi.reapply(assignmentId);
            setReapplies((prev) => ({ ...prev, [assignmentId]: { message } }));
        } catch (err) {
            setReapplies((prev) => ({ ...prev, [assignmentId]: { error: err instanceof Error ? err.message : 'Re-apply failed' } }));
        }
    };

    const exportExcel = () => {
        const rows = shown.map((e) => ({
            Time: formatFactoryDateTime(e.eventTime),
            Error: e.label,
            Door: e.doorName,
            Reader: e.readerName,
            'Card No.': e.cardNo,
            'Visitor code': e.assignment.visitorCode,
            Visitor: e.assignment.visitorName,
            Company: e.assignment.company,
            'Card status': e.assignment.status,
        }));
        const ws = XLSX.utils.json_to_sheet(rows);
        ws['!cols'] = [{ wch: 17 }, { wch: 28 }, { wch: 30 }, { wch: 16 }, { wch: 13 }, { wch: 15 }, { wch: 28 }, { wch: 24 }, { wch: 11 }];
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, 'Swipe errors');
        XLSX.writeFile(wb, `Visitor_swipe_errors_${from}${to !== from ? `_${to}` : ''}.xlsx`);
    };

    return (
        <div className="overflow-hidden rounded-2xl border border-gray-200 bg-white shadow-sm">
            {/* Period */}
            <div className="flex flex-wrap items-end gap-3 border-b border-gray-200 bg-gray-50/60 px-4 py-3">
                <label className="text-xs font-bold text-gray-700">
                    From
                    <input type="date" value={from} max={factoryDay()} onChange={(e) => setFrom(e.target.value)} className="mt-1 block rounded-lg border border-gray-300 bg-white px-2 py-1.5 text-xs font-semibold" />
                </label>
                <label className="text-xs font-bold text-gray-700">
                    To
                    <input type="date" value={to} max={factoryDay()} onChange={(e) => setTo(e.target.value)} className="mt-1 block rounded-lg border border-gray-300 bg-white px-2 py-1.5 text-xs font-semibold" />
                </label>
                <div className="flex gap-1">
                    {PRESETS.map((p) => (
                        <button
                            key={p.label}
                            type="button"
                            onClick={() => {
                                const f = factoryDay(p.from);
                                const t = factoryDay(p.to);
                                setFrom(f);
                                setTo(t);
                                load(f, t);
                            }}
                            disabled={loading}
                            className="cursor-pointer rounded-lg border border-gray-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-gray-600 hover:border-gray-400 disabled:opacity-50"
                        >
                            {p.label}
                        </button>
                    ))}
                </div>
                <button
                    type="button"
                    onClick={() => load(from, to)}
                    disabled={loading || !!rangeError}
                    className="cursor-pointer rounded-lg bg-mwk px-4 py-1.5 text-xs font-bold text-white hover:bg-mwk-hover disabled:cursor-not-allowed disabled:opacity-50"
                >
                    {loading ? 'Searching…' : 'Search'}
                </button>
                {rangeError && <span className="text-xs font-semibold text-red-600">{rangeError}</span>}
                <div className="ml-auto flex items-center gap-2">
                    <input
                        type="search"
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                        placeholder="Visitor, code, card, door…"
                        className="w-56 rounded-lg border border-gray-300 bg-white px-2.5 py-1.5 text-xs"
                    />
                    <button
                        type="button"
                        onClick={exportExcel}
                        disabled={shown.length === 0}
                        className="cursor-pointer rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-xs font-bold text-gray-700 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                        Export Excel
                    </button>
                </div>
            </div>

            {/* Summary and error types */}
            {data && (
                <div className="flex flex-wrap items-center gap-2 border-b border-gray-200 px-4 py-2.5 text-xs font-semibold">
                    <span className="text-gray-700">
                        {shown.length} refused swipe{shown.length === 1 ? '' : 's'} · {visitors} visitor card{visitors === 1 ? '' : 's'}
                    </span>
                    <span className="text-gray-300">|</span>
                    <button
                        type="button"
                        onClick={() => setTypeFilter(null)}
                        className={`cursor-pointer rounded-full border px-2.5 py-0.5 ${typeFilter === null ? 'border-gray-800 bg-gray-800 text-white' : 'border-gray-200 bg-white text-gray-600'}`}
                    >
                        All
                    </button>
                    {types.map(([code, t]) => (
                        <button
                            key={code}
                            type="button"
                            onClick={() => setTypeFilter(typeFilter === code ? null : code)}
                            title={SWIPE_ERROR_HINTS[code]}
                            className={`cursor-pointer rounded-full border px-2.5 py-0.5 ${typeFilter === code ? 'border-red-700 bg-red-700 text-white' : 'border-red-200 bg-red-50 text-red-700'}`}
                        >
                            {t.label} · {t.count}
                        </button>
                    ))}
                    {data.truncated && <span className="text-orange-700">Many failures in this period: only the newest were searched.</span>}
                </div>
            )}

            {error && <p className="m-4 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-semibold text-red-700">{error}</p>}

            <div className={`w-full overflow-x-auto ${loading ? 'opacity-60' : ''}`}>
                <table className="w-full min-w-[1100px] border-collapse text-left text-xs">
                    <thead className="border-b border-gray-200 bg-gray-50 font-bold uppercase tracking-wider text-gray-600">
                        <tr>
                            <th className="px-3 py-2.5">Time</th>
                            <th className="px-3 py-2.5">Error</th>
                            <th className="px-3 py-2.5">Door / reader</th>
                            <th className="px-3 py-2.5">Card No.</th>
                            <th className="px-3 py-2.5">Visitor</th>
                            <th className="px-3 py-2.5">Card</th>
                            <th className="px-3 py-2.5 text-right">Action</th>
                        </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100">
                        {shown.length === 0 ? (
                            <tr>
                                <td colSpan={7} className="px-6 py-16 text-center">
                                    <p className="text-sm font-bold text-gray-900">{loading ? 'Searching HikCentral…' : 'No refused swipes'}</p>
                                    {!loading && data && <p className="mt-1 text-gray-500">No visitor card was refused at a door in this period.</p>}
                                </td>
                            </tr>
                        ) : (
                            shown.map((e) => {
                                const a = e.assignment;
                                const re = reapplies[a.id];
                                return (
                                    <tr key={e.eventId || `${a.id}-${e.eventTime}`} className="align-top">
                                        <td className="whitespace-nowrap px-3 py-2 tabular-nums text-gray-700">{formatFactoryDateTime(e.eventTime)}</td>
                                        <td className="px-3 py-2">
                                            <span className="inline-block rounded border border-red-200 bg-red-50 px-1.5 py-px text-[10px] font-bold text-red-700" title={SWIPE_ERROR_HINTS[e.eventType]}>
                                                {e.label}
                                            </span>
                                        </td>
                                        <td className="px-3 py-2">
                                            <p className="font-semibold text-gray-900">{e.doorName || '—'}</p>
                                            <p className="text-gray-500">{e.readerName}</p>
                                        </td>
                                        <td className="whitespace-nowrap px-3 py-2 font-mono font-bold text-gray-900">{e.cardNo}</td>
                                        <td className="px-3 py-2">
                                            <p className="font-semibold text-gray-900">{a.visitorName}</p>
                                            <p className="font-mono text-gray-500">{a.visitorCode}</p>
                                            {a.company && <p className="text-gray-500">{a.company}</p>}
                                        </td>
                                        <td className="px-3 py-2">
                                            <span className={`inline-block rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase ${a.status === 'active' ? 'border-green-200 bg-green-50 text-green-700' : 'border-gray-200 bg-gray-50 text-gray-500'}`}>
                                                {a.status}
                                            </span>
                                        </td>
                                        <td className="px-3 py-2 text-right">
                                            <div className="flex justify-end gap-3 whitespace-nowrap">
                                                {a.status === 'active' && (
                                                    <button
                                                        type="button"
                                                        onClick={() => handleReapply(a.id)}
                                                        disabled={re === 'loading'}
                                                        className="cursor-pointer font-bold text-blue-600 hover:text-blue-800 disabled:cursor-not-allowed disabled:opacity-50"
                                                    >
                                                        Re-apply
                                                    </button>
                                                )}
                                                <button
                                                    type="button"
                                                    onClick={() => setSwipesTarget({ id: a.id, visitorCode: a.visitorCode, visitorName: a.visitorName, cardNo: a.cardNo, status: a.status })}
                                                    className="cursor-pointer font-bold text-gray-500 hover:text-gray-900"
                                                >
                                                    Swipes
                                                </button>
                                            </div>
                                            {re === 'loading' && <p className="mt-1 text-[11px] text-gray-500">Sending to the doors…</p>}
                                            {re && re !== 'loading' && (
                                                <p className={`mt-1 max-w-[220px] text-left text-[11px] ${'error' in re ? 'text-red-600' : 'text-blue-700'}`}>{'error' in re ? re.error : re.message}</p>
                                            )}
                                        </td>
                                    </tr>
                                );
                            })
                        )}
                    </tbody>
                </table>
            </div>

            <AccessSwipesModal target={swipesTarget} onClose={() => setSwipesTarget(null)} />
        </div>
    );
}
