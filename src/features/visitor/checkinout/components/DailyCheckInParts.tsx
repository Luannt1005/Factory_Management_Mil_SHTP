'use client';

import React from 'react';

/** Shown next to a check-out written by the system at 23:59 */
export function AutoCheckOutBadge() {
    return (
        <span
            className="ml-1 rounded border border-orange-200 bg-orange-50 px-1 py-px align-middle text-[8px] font-bold uppercase text-orange-700"
            title="Not checked out: closed by the system at 23:59"
        >
            Auto
        </span>
    );
}

/** Opens the day-by-day check-in history of a visitor */
export function VisitDaysButton({ days, onClick }: { days?: number; onClick: () => void }) {
    return (
        <button
            type="button"
            onClick={(e) => {
                e.stopPropagation();
                onClick();
            }}
            title="Check-in history (every day of the visit)"
            aria-label="Check-in history"
            className="inline-flex cursor-pointer items-center gap-0.5 rounded p-1 text-gray-400 transition-colors hover:bg-gray-100 hover:text-gray-700"
        >
            <svg xmlns="http://www.w3.org/2000/svg" className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
            </svg>
            {!!days && <span className="text-[9px] font-bold tabular-nums">{days}</span>}
        </button>
    );
}
