'use client';

import { useEffect, useState } from 'react';
import type { AccessAssignment, AccessSwipesResponse } from '@/types/visitor-access.types';
import { accessDoorApi } from '@/features/visitor/cards/services/accessDoorApi';
import { formatFactoryDateTime } from '@/features/visitor/cards/utils/accessDoor';
import { SWIPE_ERROR_HINTS } from '@/features/visitor/cards/utils/doorEvents';
import StudioModal, { studioPrimaryButtonClass, studioSecondaryButtonClass } from './StudioModal';

export type SwipesTarget = Pick<AccessAssignment, 'id' | 'visitorCode' | 'visitorName' | 'cardNo' | 'status'>;

interface AccessSwipesModalProps {
    target: SwipesTarget | null;
    onClose: () => void;
}

type ReapplyState = 'idle' | 'loading' | { message: string } | { error: string };

/** Every door swipe of one visitor card (granted and refused), read live from HikCentral */
export default function AccessSwipesModal({ target, onClose }: AccessSwipesModalProps) {
    const [data, setData] = useState<AccessSwipesResponse | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [loading, setLoading] = useState(false);
    const [onlyErrors, setOnlyErrors] = useState(false);
    const [reapply, setReapply] = useState<ReapplyState>('idle');
    const [reloadKey, setReloadKey] = useState(0);

    const id = target?.id;
    useEffect(() => {
        if (!id) return;
        let cancelled = false;
        setLoading(true);
        setError(null);
        accessDoorApi
            .swipes(id)
            .then((d) => {
                if (!cancelled) setData(d);
            })
            .catch((err: unknown) => {
                if (!cancelled) setError(err instanceof Error ? err.message : 'Failed to load the swipes');
            })
            .finally(() => {
                if (!cancelled) setLoading(false);
            });
        return () => {
            cancelled = true;
        };
    }, [id, reloadKey]);

    // A new card starts clean
    useEffect(() => {
        setData(null);
        setOnlyErrors(false);
        setReapply('idle');
    }, [id]);

    if (!target) return null;

    const swipes = data?.swipes ?? [];
    const failed = swipes.filter((s) => !s.ok);
    const shown = onlyErrors ? failed : swipes;
    const lastFailure = failed[0];
    const lastSwipe = swipes[0];
    // The newest swipe was refused: the visitor is probably stuck at that door now
    const stuck = !!lastSwipe && !lastSwipe.ok;

    const handleReapply = async () => {
        setReapply('loading');
        try {
            setReapply({ message: (await accessDoorApi.reapply(target.id)).message });
        } catch (err) {
            setReapply({ error: err instanceof Error ? err.message : 'Re-apply failed' });
        }
    };

    return (
        <StudioModal
            open
            eyebrow={`Card ${target.cardNo} · ${target.visitorCode}`}
            title={`Door swipes · ${target.visitorName}`}
            onClose={onClose}
            maxWidthClass="max-w-4xl"
            footer={
                <>
                    {target.status === 'active' && failed.length > 0 && (
                        <button type="button" className={studioPrimaryButtonClass} onClick={handleReapply} disabled={reapply === 'loading'}>
                            {reapply === 'loading' ? 'Sending…' : 'Re-apply card'}
                        </button>
                    )}
                    <button type="button" className={studioSecondaryButtonClass} onClick={() => setReloadKey((k) => k + 1)} disabled={loading}>
                        Refresh
                    </button>
                    <button type="button" className={studioSecondaryButtonClass} onClick={onClose}>
                        Close
                    </button>
                </>
            }
        >
            <div className="space-y-3 text-xs">
                {data && (
                    <div className="flex flex-wrap items-center gap-2 font-semibold">
                        <span className="rounded-md border border-green-200 bg-green-50 px-2 py-0.5 text-green-700">{swipes.length - failed.length} granted</span>
                        <span className={`rounded-md border px-2 py-0.5 ${failed.length ? 'border-red-200 bg-red-50 text-red-700' : 'border-gray-200 bg-gray-50 text-gray-500'}`}>
                            {failed.length} refused
                        </span>
                        <span className="text-gray-400" title="Every card this visitor code held, not only this one">
                            All cards of {target.visitorCode} · {formatFactoryDateTime(data.from)} – {formatFactoryDateTime(data.to)}
                        </span>
                        <label className="ml-auto flex cursor-pointer items-center gap-1.5 text-gray-600">
                            <input type="checkbox" checked={onlyErrors} onChange={(e) => setOnlyErrors(e.target.checked)} className="h-3.5 w-3.5 accent-mwk" />
                            Only refused
                        </label>
                    </div>
                )}

                {stuck && lastFailure && (
                    <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-red-800">
                        <p className="font-bold">
                            Last swipe refused: {lastFailure.label} at {lastFailure.doorName} ({formatFactoryDateTime(lastFailure.eventTime)})
                        </p>
                        {SWIPE_ERROR_HINTS[lastFailure.eventType] && <p className="mt-0.5">{SWIPE_ERROR_HINTS[lastFailure.eventType]}</p>}
                    </div>
                )}
                {reapply !== 'idle' && reapply !== 'loading' && (
                    <p className={`rounded-lg border px-3 py-2 font-semibold ${'error' in reapply ? 'border-red-200 bg-red-50 text-red-700' : 'border-blue-200 bg-blue-50 text-blue-700'}`}>
                        {'error' in reapply ? reapply.error : reapply.message}
                    </p>
                )}
                {data?.truncated && <p className="text-[11px] text-orange-700">Many records: only the newest are listed.</p>}

                {loading && !data ? (
                    <div className="flex items-center justify-center gap-2 py-12 font-semibold text-gray-400">
                        <span className="h-4 w-4 animate-spin rounded-full border-2 border-gray-300 border-t-mwk" />
                        Reading swipes from HikCentral…
                    </div>
                ) : error ? (
                    <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 font-semibold text-red-700">{error}</p>
                ) : shown.length === 0 ? (
                    <p className="py-10 text-center text-gray-400">{onlyErrors ? 'No refused swipes.' : 'No swipes with this card yet.'}</p>
                ) : (
                    <div className={`max-h-[55vh] overflow-auto rounded-xl border border-gray-200 ${loading ? 'opacity-60' : ''}`}>
                        <table className="w-full min-w-[720px] border-collapse text-left">
                            <thead className="sticky top-0 border-b border-gray-200 bg-gray-50 text-[10px] font-bold uppercase tracking-wider text-gray-600">
                                <tr>
                                    <th className="px-3 py-2">Time</th>
                                    <th className="px-3 py-2">Result</th>
                                    <th className="px-3 py-2">Door</th>
                                    <th className="px-3 py-2">Reader</th>
                                    <th className="px-3 py-2">Card No.</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-gray-100">
                                {shown.map((s) => (
                                    <tr key={s.eventId || s.eventTime} className={s.ok ? '' : 'bg-red-50/40'}>
                                        <td className="whitespace-nowrap px-3 py-1.5 tabular-nums text-gray-700">{formatFactoryDateTime(s.eventTime)}</td>
                                        <td className="px-3 py-1.5">
                                            <span
                                                className={`inline-block rounded border px-1.5 py-px text-[10px] font-bold ${s.ok ? 'border-green-200 bg-green-50 text-green-700' : 'border-red-200 bg-red-50 text-red-700'}`}
                                                title={SWIPE_ERROR_HINTS[s.eventType]}
                                            >
                                                {s.ok ? 'Granted' : s.label}
                                            </span>
                                        </td>
                                        <td className="px-3 py-1.5 font-semibold text-gray-900">{s.doorName || '—'}</td>
                                        <td className="px-3 py-1.5 text-gray-500">{s.readerName || '—'}</td>
                                        <td className="whitespace-nowrap px-3 py-1.5 font-mono text-gray-600">
                                            {s.cardNo}
                                            {s.cardNo !== target.cardNo && <span className="ml-1 font-sans text-[10px] text-gray-400">(other card)</span>}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
            </div>
        </StudioModal>
    );
}
