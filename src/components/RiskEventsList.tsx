'use client';

import { useEffect, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { Chip, MarketCell, MoreFooter } from '@/components/wallet/BulkRow';
import {
  wallet,
  formatNumber,
  formatCompact,
  timeAgo,
  cn,
  type RiskEvent,
} from '@/lib/api';

// ----------------------------------------------------------------------------
// RiskEventsList
//
// Wallet liquidation + ADL history sourced from BULK's POST /account
// type:"riskHistory" endpoint (v1.0.15). Replaces the older DB-backed panel
// (which was actually never rendered) and is the first surface to expose
// BULK's richer event fields:
//
//   - marginPrior / marginAfter — balance snapshot around the event
//   - reason — human-readable cause ("equity X < maintenance margin Y")
//   - iso flag — isolated vs cross-margin events
//
// Layout: compact table. Header row + one row per event. Margin delta
// shown inline with a colored arrow so users see the dollar damage at a
// glance without expanding anything.
//
// Empty / truncated / error states all have non-alarming copy — these
// events are rare by nature, so "no events" is a normal state to render,
// not a problem.
// ----------------------------------------------------------------------------

interface Props {
  address: string;
  /** Max events to fetch. Default 50. */
  limit?: number;
  /** Filter by event type. Default 'all'. */
  type?: 'liquidation' | 'adl' | 'all';
  /** When true, skip the outer card chrome (background, border, header).
   *  Used when embedding the list inside another panel (e.g. the wallet
   *  page's tabbed positions panel) so we don't nest a card inside a
   *  card. Header label, count, and "Risk Events" title are also hidden
   *  in bare mode because the parent tab already provides that context. */
  bare?: boolean;
}

// Initial visible row count. Anything beyond this is hidden behind an
// expand button so the panel doesn't dominate the wallet page by default —
// most users care about the most recent few; the rest is on-demand.
const COLLAPSED_COUNT = 10;

export function RiskEventsList({ address, limit = 50, type = 'all', bare = false }: Props) {
  const [events, setEvents] = useState<RiskEvent[] | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [error, setError] = useState(false);
  const [isExpanded, setIsExpanded] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setEvents(null);
    setError(false);
    // Reset expanded state when the wallet changes — navigating between
    // wallets should always land on the collapsed default view.
    setIsExpanded(false);
    wallet
      .getLiquidations(address, { limit, type })
      .then((res) => {
        if (cancelled) return;
        setEvents(res.events);
        setTruncated(res.truncated);
      })
      .catch(() => {
        if (cancelled) return;
        setError(true);
        setEvents([]);
      });
    return () => {
      cancelled = true;
    };
  }, [address, limit, type]);

  // Bare mode: render only the body, no outer card or header. Caller
  // owns the surrounding layout.
  if (bare) {
    return (
      <RiskEventsBody
        events={events}
        error={error}
        isExpanded={isExpanded}
        onToggleExpand={() => setIsExpanded((v) => !v)}
      />
    );
  }

  return (
    <div className="bg-[var(--bg-muted)] border border-[var(--border-color)] rounded-lg flex flex-col">
      <div className="p-4 border-b border-[var(--border-color)] flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-2">
          <h2 className="font-semibold">Risk Events</h2>
          {events && events.length > 0 && (
            <span className="text-xs text-[var(--text-tertiary)] font-mono">
              {events.length}
              {truncated ? '+' : ''}
            </span>
          )}
        </div>
      </div>

      <RiskEventsBody
        events={events}
        error={error}
        isExpanded={isExpanded}
        onToggleExpand={() => setIsExpanded((v) => !v)}
      />
    </div>
  );
}

// ----------------------------------------------------------------------------
// Body — split out so loading / empty / populated all live in one place
// instead of nesting ternaries in the parent.
// ----------------------------------------------------------------------------
function RiskEventsBody({
  events,
  error,
  isExpanded,
  onToggleExpand,
}: {
  events: RiskEvent[] | null;
  error: boolean;
  isExpanded: boolean;
  onToggleExpand: () => void;
}) {
  // Loading: skeleton rows. Matches ClosedPositionsList style so the
  // wallet page doesn't feel inconsistent between panels.
  if (events === null) {
    return (
      <div className="divide-y divide-[var(--border-color)]">
        {Array.from({ length: 3 }).map((_, i) => (
          <div key={i} className="p-4">
            <div className="h-4 bg-[var(--bg-secondary-20)]/40 rounded w-3/4 mb-2 animate-pulse" />
            <div className="h-3 bg-[var(--bg-secondary-20)]/30 rounded w-1/2 animate-pulse" />
          </div>
        ))}
      </div>
    );
  }

  if (events.length === 0) {
    return (
      <div className="p-8 text-center text-[var(--text-tertiary)]">
        <AlertTriangle className="w-10 h-10 mx-auto mb-2 opacity-30" />
        {error ? (
          <>
            <p className="text-sm">Couldn’t load risk events</p>
            <p className="text-xs mt-1">BULK may be temporarily unavailable</p>
          </>
        ) : (
          <>
            <p className="text-sm">No liquidations or ADL events</p>
            <p className="text-xs mt-1">
              This wallet has a clean record on BULK’s recent history
            </p>
          </>
        )}
      </div>
    );
  }

  // Collapse logic: only show the first N rows unless expanded. The toggle
  // button below the table flips state and is only rendered when the
  // overflow actually exists (no point showing "Show 0 more").
  const hasOverflow = events.length > COLLAPSED_COUNT;
  const visible = isExpanded ? events : events.slice(0, COLLAPSED_COUNT);
  const hiddenCount = events.length - COLLAPSED_COUNT;

  return (
    <>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-[13px] text-[var(--role-content-muted)] border-b border-[var(--border-color)]">
              <th className="text-left font-normal px-5 py-3">Market</th>
              <th className="text-left font-normal px-3 py-3">Size</th>
              <th className="text-left font-normal px-3 py-3">Price</th>
              <th className="text-left font-normal px-3 py-3">Value</th>
              <th className="text-left font-normal px-3 py-3">Margin lost</th>
              <th className="text-left font-normal px-3 py-3 hidden lg:table-cell">Why</th>
              <th className="text-right font-normal px-5 py-3">When</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--role-line-subtle)]">
            {visible.map((e) => (
              <RiskEventRow key={`${e.timestamp}-${e.sequence}-${e.symbol}`} e={e} />
            ))}
          </tbody>
        </table>
      </div>

      <MoreFooter hidden={isExpanded ? 0 : Math.max(0, hiddenCount)} expanded={isExpanded && hasOverflow} noun={hiddenCount === 1 ? 'event' : 'events'}
        onMore={onToggleExpand} onLess={onToggleExpand} />
    </>
  );
}

// ----------------------------------------------------------------------------
// One row per event. Aims to convey at a glance: what happened, on what,
// for how much, how much it cost the margin balance, why, and when.
// ----------------------------------------------------------------------------
// BULK's reason reads "liquidation due to equity: 187.269 < maintenance margin: 195.4";
// shown as plain words with dollar amounts. Unknown wording passes through as is.
function readableReason(reason: string | undefined): string {
  if (!reason) return '';
  const m = reason.match(/equity:\s*(-?[\d.]+).*?maintenance margin[^\d-]*(-?[\d.]+)/i);
  if (!m) return reason;
  return `Equity $${formatNumber(Number(m[1]), 2)} fell below the $${formatNumber(Number(m[2]), 2)} maintenance margin`;
}

function RiskEventRow({ e }: { e: RiskEvent }) {
  const isLiq = e.eventType === 'liquidation';
  const isLong = e.side === 'long';
  const coin = e.symbol.replace(/-USD$/i, '');
  const why = readableReason(e.reason);
  // Same row as a trade: side bar and market with chips, size in the side's colour.
  return (
    <tr className="font-medium hover:bg-[var(--role-surface-raised)]/40 transition-colors">
      <td className="px-5 py-3 whitespace-nowrap">
        <MarketCell symbol={e.symbol} long={isLong} chips={[
          !isLiq && <Chip key="k" title="Closed by the exchange to cover another account">Auto-deleverage</Chip>,
          e.iso && <Chip key="i" title="Isolated margin: only this position's own collateral was at stake">Isolated</Chip>,
        ]} />
      </td>
      <td className="px-3 py-3 tabular-nums whitespace-nowrap" style={{ color: isLong ? 'var(--pos)' : 'var(--neg)' }}>{formatNumber(e.size, 4)} {coin}</td>
      <td className="px-3 py-3 tabular-nums text-[var(--role-content)]">{formatNumber(e.price, 4)}</td>
      <td className="px-3 py-3 tabular-nums text-[var(--role-content)]">${formatNumber(e.value, 2)}</td>
      <td className="px-3 py-3 tabular-nums"
        style={{ color: e.marginDelta < 0 ? 'var(--neg)' : e.marginDelta > 0 ? 'var(--pos)' : 'var(--role-content-muted)' }}
        title={`Margin: $${formatNumber(e.marginPrior, 2)} → $${formatNumber(e.marginAfter, 2)}`}>
        {e.marginDelta < 0 ? '\u2013' : e.marginDelta > 0 ? '+' : ''}${formatNumber(Math.abs(e.marginDelta), 2)}
      </td>
      <td className="px-3 py-3 text-[13px] font-normal text-[var(--role-content-subtle)] hidden lg:table-cell max-w-[340px] truncate" title={e.reason}>{why || '\u2014'}</td>
      <td className="px-5 py-3 text-right text-[13px] text-[var(--role-content-subtle)] tabular-nums whitespace-nowrap" title={new Date(e.timestamp).toISOString()}>{timeAgo(e.timestamp)}</td>
    </tr>
  );
}

export default RiskEventsList;
