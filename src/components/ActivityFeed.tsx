'use client';

import { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { MoreFooter, usePaged } from '@/components/wallet/BulkRow';
import { wallet, formatNumber, formatAddress, type ActivityEvent, type ActivityResponse } from '@/lib/api';

// ---------------------------------------------------------------------------
// ActivityFeed
//
// Timeline of protocol-level events for a wallet (deposits, withdrawals,
// transfers, sub-account create/remove/rename, multisig proposals).
//
// Backed by GET /api/wallet/:address/activity which proxies BULK's
// `activityHistory` query and adds resolver-friendly labels for sub-account
// addresses. Cached 30s on the backend.
//
// Design choices:
//
//  - We render the same component regardless of how many events exist; for
//    a fresh wallet that's just one row ("Deposited 10,000 USDC"). This is
//    intentional — even a single event is informative, and the empty state
//    would otherwise just say "nothing here yet" which adds no value.
//
//  - Each event type gets its own icon + verb so the timeline reads like a
//    sentence: "[icon] alice deposited 10,000 USDC, 2 days ago". The icons
//    come from lucide-react and are color-coded (deposits green, transfers
//    neutral, removals red).
//
//  - Counterparties get smart labels. If `from` or `to` is a sub-account,
//    the backend resolver substitutes "farm (8cbN…oFFN's sub-account)"
//    instead of the off-curve pubkey. Vanilla wallets show as a shortened
//    address with no extra context — clean.
// ---------------------------------------------------------------------------

const PAGE_SIZE = 50;

// Plain words for BULK's activity types. Unknown future types read as their own
// name, split into words ("transferInternal" -> "Transfer internal").
function verbOf(activityType: string, isOutgoing: boolean): string {
  switch (activityType) {
    case 'deposit': return 'Deposit';
    case 'withdrawal': return 'Withdrawal';
    case 'transfer': return isOutgoing ? 'Sent' : 'Received';
    case 'transferInternal': return isOutgoing ? 'Moved out' : 'Moved in';
    case 'createSubAccount': return 'Created a sub-account';
    case 'removeSubAccount': return 'Removed a sub-account';
    case 'renameSubAccount': return 'Renamed a sub-account';
    case 'multisigCreated': return 'Created a multisig';
    case 'proposalCreated': return 'Proposed a multisig action';
    case 'proposalExecuted': return 'Executed a multisig proposal';
    case 'proposalFailed': return 'Multisig proposal failed';
    case 'proposalCancelled': return 'Cancelled a multisig proposal';
    default: return titleCase(activityType);
  }
}

function titleCase(s: string): string {
  if (!s) return s;
  const words = s.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

// Format a timestamp into a relative display string (e.g. "2h ago",
// "3 days ago"). BULK uses nanoseconds, JS uses milliseconds — divide by 1e6.
function relativeTime(nanoTs: number): string {
  const ms = Math.floor(nanoTs / 1_000_000);
  const diff = Date.now() - ms;
  const sec = Math.floor(diff / 1000);
  if (sec < 60) return 'just now';
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const day = Math.floor(hr / 24);
  if (day < 30) return `${day}d ago`;
  const month = Math.floor(day / 30);
  if (month < 12) return `${month}mo ago`;
  return `${Math.floor(month / 12)}y ago`;
}

// Pretty-print a counterparty: prefer the resolver-supplied label, otherwise
// shorten the pubkey. Returns null for the system program (deposits' from
// field) since "from system program" is noise — for a deposit the user only
// cares about the amount.
function counterpartyDisplay(addr: string | undefined, label: string | undefined): string | null {
  if (!addr) return null;
  if (addr === '11111111111111111111111111111111') return null;
  return label ?? formatAddress(addr);
}

export function ActivityFeed({ address, flush = false, provided, isoSymbols }: {
  address: string; flush?: boolean; provided?: ActivityEvent[];
  /** Isolated-margin pool -> its market, so a transfer into one reads "BTC isolated margin". */
  isoSymbols?: Record<string, string>;
}) {
  // A parent that already holds the events passes them in, so the panel can't
  // disagree with the totals above it and doesn't fetch a second time.
  const [fetched, setEvents] = useState<ActivityEvent[]>([]);
  const events = provided ?? fetched;
  const [fetching, setLoading] = useState(true);
  const loading = !provided && fetching;
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (provided) return;
    let cancelled = false;
    setLoading(true);
    setError(null);

    wallet
      .getActivity(address, PAGE_SIZE)
      .then((res: ActivityResponse) => {
        if (cancelled) return;
        setEvents(res.data);
      })
      .catch((err) => {
        if (cancelled) return;
        console.warn('[ActivityFeed] fetch failed:', err);
        setError('Could not load activity');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [address, provided]);
  const paged = usePaged(events.length, 15, 50);

  return (
    <div className={flush ? 'flex flex-col' : 'bg-[var(--bg-muted)] border border-[var(--border-color)] rounded-lg flex flex-col'}>
      <div className="p-4 border-b border-[var(--border-color)]">
        <h2 className="text-[15px] text-[var(--role-content)] flex items-center gap-2">
          Activity
          {events.length > 0 && (
            <span className="text-xs text-[var(--text-tertiary)] font-normal">
              ({events.length})
            </span>
          )}
        </h2>
      </div>

      {loading ? (
        <div className="p-6 flex items-center gap-2 text-[var(--text-tertiary)] text-sm">
          <Loader2 className="w-4 h-4 animate-spin" />
          Loading activity…
        </div>
      ) : error ? (
        <div className="p-6 text-sm text-[var(--text-tertiary)]">{error}</div>
      ) : events.length === 0 ? (
        <div className="p-6 text-sm text-[var(--text-tertiary)]">
          No activity yet. Deposits, withdrawals, transfers, and sub-account
          events will appear here.
        </div>
      ) : (
        <>
          <div className="divide-y divide-[var(--role-line-subtle)]">
            {events.slice(0, paged.shown).map((e, i) => (
              <ActivityRow key={`${e.timestamp}-${i}`} event={e} viewerAddress={address} isoSymbols={isoSymbols} />
            ))}
          </div>
          <MoreFooter {...paged.footer} noun={paged.footer.hidden === 1 ? 'event' : 'events'} />
        </>
      )}
    </div>
  );
}

// One row: what happened and with whom, when, and the amount on the right
// (green when money came in, red when it left).
function ActivityRow({ event, viewerAddress, isoSymbols }: { event: ActivityEvent; viewerAddress: string; isoSymbols?: Record<string, string> }) {
  const isOutgoing = event.from === viewerAddress;
  const iso = event as ActivityEvent & { isoPubkey?: string };
  let verb = verbOf(event.activityType, isOutgoing);
  let detail: string | null = null;
  if (event.iso) {
    // Collateral moved between the account and one of its isolated-margin positions.
    const coin = iso.isoPubkey && isoSymbols?.[iso.isoPubkey] ? isoSymbols[iso.isoPubkey].replace(/-USD$/i, '') : null;
    const pool = coin ? `${coin} isolated margin` : 'isolated margin';
    verb = isOutgoing ? `Added to ${pool}` : `Returned from ${pool}`;
  } else if (event.activityType === 'transfer' || event.activityType === 'transferInternal' || event.activityType === 'withdrawal') {
    const other = isOutgoing ? counterpartyDisplay(event.to, event.toLabel) : counterpartyDisplay(event.from, event.fromLabel);
    if (other) detail = `${isOutgoing ? 'to' : 'from'} ${other}`;
  }
  const signedAmount = event.amount === undefined ? null
    : event.activityType === 'deposit' || (!isOutgoing && event.activityType !== 'withdrawal') ? event.amount : -event.amount;
  // Moving collateral into an isolated position isn't money leaving the account.
  const color = signedAmount === null || event.iso ? 'var(--role-content)' : signedAmount > 0 ? 'var(--pos)' : 'var(--neg)';
  const date = new Date(Math.floor(event.timestamp / 1_000_000));
  return (
    <div className="flex items-center justify-between gap-4 px-5 py-3">
      <div className="min-w-0">
        <div className="text-[14px] text-[var(--role-content)] truncate">
          {verb}{detail && <span className="text-[var(--role-content-muted)]"> {detail}</span>}
        </div>
        <div className="mt-0.5 flex items-center gap-2 text-[12px] text-[var(--role-content-subtle)]">
          <span title={date.toLocaleString()}>{relativeTime(event.timestamp)}</span>
          {event.status && event.status !== 'completed' && <span className="text-[var(--neg)] first-letter:uppercase">{event.status}</span>}
        </div>
      </div>
      {signedAmount !== null && (
        <span className="shrink-0 tabular-nums text-[14px]" style={{ color }}>
          {event.iso ? '' : signedAmount > 0 ? '+' : '\u2013'}${formatNumber(Math.abs(signedAmount), 2)}{event.symbol && event.symbol !== 'USD' && event.symbol !== 'USDC' ? ` ${event.symbol}` : ''}
        </span>
      )}
    </div>
  );
}
