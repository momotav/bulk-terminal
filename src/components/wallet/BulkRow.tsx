'use client';

import { useState, type ReactNode } from 'react';
import { ChevronUp } from 'lucide-react';
import { CoinIcon } from '@/components/CoinIcon';

// Table pieces in BULK's own style, shared by every wallet table (positions,
// trades, liquidations, funding): a thin bar on the left in the side's colour,
// the full market name with small grey chips under it (leverage, isolated
// margin), and a quiet "N more" footer instead of an inner scroll box.

/** A small grey chip under the market name, like BULK's "25x". */
export function Chip({ children, title }: { children: ReactNode; title?: string }) {
  return (
    <span title={title} className="inline-flex h-[18px] items-center rounded-[4px] bg-[var(--role-surface-raised)] px-1.5 text-[11px] leading-none text-[var(--role-content-muted)] whitespace-nowrap">
      {children}
    </span>
  );
}

/** Leverage as BULK writes it: whole numbers, lowercase x. */
export const levChip = (lev?: number | null) => (lev && lev > 0 ? `${Math.round(lev)}x` : null);

/** The market cell: side bar, coin, full market name, chips under it. */
export function MarketCell({ symbol, long, chips = [] }: { symbol: string; long: boolean | null; chips?: (ReactNode | null | false | undefined)[] }) {
  const shown = chips.filter(Boolean);
  return (
    <span className="flex items-center gap-2.5 min-w-0">
      <span aria-hidden className="h-5 w-[2px] shrink-0 rounded-full" style={{ background: long === null ? 'var(--role-line)' : long ? 'var(--pos)' : 'var(--neg)' }} />
      <CoinIcon symbol={symbol} size={22} className="shrink-0" />
      <span className="text-[15px] font-medium text-[var(--role-content)] whitespace-nowrap">{/-USD$/i.test(symbol) ? symbol : `${symbol}-USD`}</span>
      {shown.map((c, i) => <span key={i} className="shrink-0">{typeof c === 'string' ? <Chip>{c}</Chip> : c}</span>)}
    </span>
  );
}

/** BULK's "show more": a small tab to fold back, and "N more trades" to open the rest. */
export function MoreFooter({ hidden, expanded, noun, onMore, onLess }: {
  hidden: number; expanded: boolean; noun: string; onMore: () => void; onLess: () => void;
}) {
  if (hidden <= 0 && !expanded) return null;
  return (
    <div className="relative border-t border-[var(--border-color)]">
      {expanded && (
        <button type="button" onClick={onLess}
          className="absolute -top-px left-5 inline-flex h-7 items-center gap-1 rounded-b-md border border-t-0 border-[var(--border-color)] bg-[var(--bg-muted)] px-2.5 text-[12px] text-[var(--role-content-muted)] hover:text-[var(--role-content)] transition-colors">
          Show less <ChevronUp className="h-3 w-3" />
        </button>
      )}
      {hidden > 0 ? (
        <button type="button" onClick={onMore}
          className={`block w-full px-5 pb-4 ${expanded ? 'pt-10' : 'pt-4'} text-left text-[13px] font-medium text-[var(--role-content-muted)] hover:text-[var(--role-content)] transition-colors`}>
          {hidden.toLocaleString('en-US')} more {noun}
        </button>
      ) : <div className="h-9" />}
    </div>
  );
}

/** How many rows to show: `first` to start, `step` more per click. */
export function usePaged(total: number, first = 15, step = 50) {
  const [count, setCount] = useState(first);
  const shown = Math.min(count, total);
  return {
    shown,
    footer: { hidden: total - shown, expanded: count > first, onMore: () => setCount((c) => c + step), onLess: () => setCount(first) },
  };
}
