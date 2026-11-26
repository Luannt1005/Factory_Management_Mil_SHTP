'use client';

import React, { useState } from 'react';
import type { Visitor } from '@/types/visitor.types';
import { getCardIssueStatus } from '@/features/visitor/checkinout/utils/cardIssueStatus';

export interface CardStatusCellProps {
    visitor: Pick<Visitor, 'cardNumber' | 'cardPrintedAt'>;
    saving: boolean;
    /** Only Visitor admins and Receptionists can open the print page */
    canPrint: boolean;
    /** False for Security: the ISSUE button is shown but cannot be pressed (the card number is typed instead) */
    canIssue?: boolean;
    onIssue: () => void;
    onPrint: () => void;
    /** Visitor admins only: undo an issue. Without it the Issued button has no action. */
    onReverse?: () => void;
    /** Saves a card number typed by hand; the visitor then counts as issued. Without it there is no input. */
    onSaveCardNumber?: (cardNumber: string) => void;
}

const BUTTON_CLASS = 'block w-[104px] whitespace-nowrap rounded px-1 py-1.5 text-center text-[11px] font-bold transition-colors';
const PRINT_STATE_CLASS = 'text-[9px] font-medium';
/** Under the button: the card number input, or the typed number once issued */
const SIDE_SLOT_CLASS = 'mx-auto mt-0.5 w-[104px]';
/** Saved by the ISSUE button when no card number was typed; not worth showing */
const DEFAULT_ISSUED_VALUE = 'đã phát';
const CARD_INPUT_MAX = 50;

/** One button per visitor: print the card first, then hand it out. Issued cards cannot be clicked again. */
export default function CardStatusCell({ visitor, saving, canPrint, canIssue = true, onIssue, onPrint, onReverse, onSaveCardNumber }: CardStatusCellProps) {
    const status = getCardIssueStatus(visitor);
    const [cardInput, setCardInput] = useState('');

/** Button on top, the small input or typed number under it */
    const row = (side: React.ReactNode, main: React.ReactNode) => (
        <div className="flex flex-col items-center">
            {main}
            {side && <div className={SIDE_SLOT_CLASS}>{side}</div>}
        </div>
    );

    if (status === 'issued') {
        const cardNumber = (visitor.cardNumber ?? '').trim();
        const typedNumber = cardNumber.toLowerCase() !== DEFAULT_ISSUED_VALUE ? cardNumber : '';
        const issued = (
            <button type="button" disabled title={cardNumber || undefined} className={`${BUTTON_CLASS} cursor-not-allowed bg-gray-200 text-gray-500`}>
                ISSUED
            </button>
        );
        const label = typedNumber && (
            <div className="truncate text-center text-[10px] font-semibold text-gray-600" title={typedNumber}>
                {typedNumber}
            </div>
        );
        if (!onReverse) return row(label, issued);
        return row(
            label,
            // The icon hangs outside on the right, so the button stays in line with the other rows
            <div className="relative w-[104px]">
                {issued}
                <button
                    type="button"
                    onClick={(e) => {
                        e.stopPropagation();
                        if (window.confirm('Reverse this issue? The card goes back to "Printed, not issued".')) onReverse();
                    }}
                    disabled={saving}
                    title="Reverse issue (admin only)"
                    aria-label="Reverse issue"
                    className="absolute left-full top-1/2 ml-1 -translate-y-1/2 rounded p-1 text-gray-400 transition-colors hover:bg-red-50 hover:text-red-600 disabled:opacity-50"
                >
                    <svg xmlns="http://www.w3.org/2000/svg" className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                    </svg>
                </button>
            </div>
        );
    }

    const saveTyped = () => {
        const value = cardInput.trim();
        if (!value || !onSaveCardNumber || saving) return;
        onSaveCardNumber(value);
        setCardInput('');
    };

    // Typing a card number counts as handing the card out, printed or not
    const input = onSaveCardNumber && (
        <input
            type="text"
            value={cardInput}
            maxLength={CARD_INPUT_MAX}
            disabled={saving}
            onClick={(e) => e.stopPropagation()}
            onChange={(e) => setCardInput(e.target.value)}
            onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === 'Enter') {
                    e.preventDefault();
                    saveTyped();
                }
                if (e.key === 'Escape') setCardInput('');
            }}
            placeholder="Card no."
            title="Type the card number and press Enter to save it as issued"
            aria-label="Card number"
            className="block h-[18px] w-full rounded border border-gray-300 bg-white px-1 text-center text-[10px] leading-none font-semibold text-gray-800 placeholder:font-normal placeholder:text-gray-400 focus:border-mwk focus:outline-none focus:ring-1 focus:ring-mwk disabled:bg-gray-50 disabled:opacity-60"
        />
    );

    if (status === 'not_issued') {
        return row(
            input,
            <button
                type="button"
                onClick={(e) => {
                    e.stopPropagation();
                    onIssue();
                }}
                disabled={saving || !canIssue}
                title={canIssue ? 'Card printed. Click when it is handed to the visitor.' : 'Security cannot press ISSUE. Type the card number below and press Enter.'}
                className={`${BUTTON_CLASS} bg-green-600 text-white ${canIssue ? 'cursor-pointer hover:bg-green-700' : ''} disabled:cursor-not-allowed disabled:opacity-50`}
            >
                ISSUE <span className={PRINT_STATE_CLASS}>(Printed)</span>
            </button>
        );
    }

    const printAllowed = canPrint && canIssue;
    return row(
        input,
        <button
            type="button"
            onClick={(e) => {
                e.stopPropagation();
                onPrint();
            }}
            disabled={!printAllowed}
            title={printAllowed ? 'Open the print page with every visitor of this request' : 'Card not printed yet. Only Visitor admins and Receptionists can print cards.'}
            className={`${BUTTON_CLASS} bg-mwk text-white ${printAllowed ? 'cursor-pointer hover:bg-mwk-hover' : 'cursor-not-allowed opacity-50'}`}
        >
            ISSUE <span className={PRINT_STATE_CLASS}>(Not Printed)</span>
        </button>
    );
}
