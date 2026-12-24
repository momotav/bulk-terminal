'use client';

import { useEffect, useMemo, useState } from 'react';
import { cn, formatCompact, type BookWall } from '@/lib/api';
import { useWallsFeed } from './feeds';
import { dock } from '@/lib/basket';
import { CoinIcon } from '@/components/CoinIcon';
import { CoinPick } from './CoinPick';
import { price } from '../parts';

// Wall watch: unusually large resting orders near the price, across every market.
// "Large" is relative to each market (at least 8× its typical level within ±1%, and
// $100K or more). Live walls show their size, distance and age; when one goes, it is
// marked FILLED if the price traded through it, or PULLED if it vanished first.

const usd = (n: number) => `$${formatCompact(n)}`;
const age = (ms: number) => (ms < 60_000 ? `${Math.max(1, Math.round(ms / 1000))}s` : ms < 3_600_000 ? `${Math.round(ms / 60_000)}m` : `${(ms / 3_600_000).toFixed(1)}h`);
const coinOf = (s: string) => s.replace(/-USD$/i, '');

export function WallWatch() {
  const data = useWallsFeed();
  const [view, setView] = useState<'live' | 'ended'>('live');
  const [coin, setCoin] = useState('All');
  const [now, setNow] = useState(Date.now());

  useEffect(() => { const b = window.setInterval(() => setNow(Date.now()), 1000); return () => window.clearInterval(b); }, []);

  const pick = (list: BookWall[]) => list.filter((w) => coin === 'All' || coinOf(w.symbol) === coin);
  const live = useMemo(() => pick(data?.live ?? []), [data, coin]); // eslint-disable-line react-hooks/exhaustive-deps
  const ended = useMemo(() => pick(data?.ended ?? []), [data, coin]); // eslint-disable-line react-hooks/exhaustive-deps
  const filled = ended.filter((w) => w.status === 'filled').length;
  const rows = view === 'live' ? live : ended;
  const max = Math.max(1, ...rows.map((w) => (view === 'live' ? w.usd : w.peakUsd)));

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between gap-2 border-b border-[var(--border-color)] px-3 py-2">
        <CoinPick value={coin} onChange={setCoin} allLabel="All markets" />
        <div className="flex rounded-lg bg-[var(--bg-muted)] p-0.5">
          {([['live', `Live ${live.length}`], ['ended', `Gone ${ended.length}`]] as const).map(([k, l]) => (
            <button key={k} type="button" onClick={() => setView(k)} className={cn('rounded-md px-2 py-0.5 text-[11px] font-medium tabular-nums', view === k ? 'bg-[var(--bg-base)] text-[var(--text-primary)]' : 'text-[var(--text-tertiary)] hover:text-[var(--text-primary)]')}>{l}</button>
          ))}
        </div>
      </div>
      {view === 'ended' && ended.length > 0 && (
        <div className="border-b border-[var(--border-color)] px-3 py-1.5 text-[11px] text-[var(--text-tertiary)]">
          Of the last {ended.length}: <span className="text-[var(--text-primary)]">{filled} filled</span>, <span className="text-[var(--text-primary)]">{ended.length - filled} pulled</span> before the price got there
        </div>
      )}
      <div className="grid grid-cols-[minmax(0,1fr)_76px_64px_44px] gap-2 px-3 py-1 text-[10px] text-[var(--text-tertiary)]">
        <span>Market, side, price</span><span className="text-right">Size</span><span className="text-right">From mid</span><span className="text-right">{view === 'live' ? 'Age' : 'Lived'}</span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {data === null && <p className="px-3 py-8 text-center text-[12px] text-[var(--text-tertiary)]">Loading…</p>}
        {data !== null && rows.length === 0 && <p className="px-3 py-8 text-center text-[12px] text-[var(--text-tertiary)]">{view === 'live' ? 'No big walls near the price right now.' : 'None gone yet.'}</p>}
        {rows.map((w) => {
          const size = view === 'live' ? w.usd : w.peakUsd;
          const bid = w.side === 'bid';
          return (
            <button key={w.id} type="button" onClick={() => dock.openChart(coinOf(w.symbol))} title="Open the chart"
              className="relative grid w-full grid-cols-[minmax(0,1fr)_76px_64px_44px] items-center gap-2 px-3 py-1.5 text-left text-[12px] tabular-nums transition-colors hover:bg-[var(--bg-muted)]">
              <span className="pointer-events-none absolute inset-y-1 left-0 rounded-r-[3px] opacity-[0.12]" style={{ width: `${(size / max) * 100}%`, background: bid ? 'var(--pos)' : 'var(--neg)' }} />
              <span className="relative flex min-w-0 items-center gap-1.5">
                <CoinIcon symbol={coinOf(w.symbol)} size={14} />
                <span className="font-medium text-[var(--text-primary)]">{coinOf(w.symbol)}</span>
                <span style={{ color: bid ? 'var(--pos)' : 'var(--neg)' }}>{bid ? 'Bid' : 'Ask'}</span>
                <span className="truncate text-[var(--text-tertiary)]">{price(w.px)}</span>
                {view === 'ended' && (
                  <span className={cn('ml-auto shrink-0 rounded-[4px] px-1.5 text-[10px]', w.status === 'filled' ? 'bg-[var(--role-surface-raised)] text-[var(--text-primary)]' : 'text-[var(--text-tertiary)]')}>{w.status === 'filled' ? 'Filled' : 'Pulled'}</span>
                )}
              </span>
              <span className="relative text-right font-medium text-[var(--text-primary)]">{usd(size)}</span>
              <span className="relative text-right text-[var(--text-secondary)]">{w.distBps < 10 ? w.distBps.toFixed(1) : Math.round(w.distBps)} bps</span>
              <span className="relative text-right text-[var(--text-tertiary)]">{age(view === 'live' ? now - w.firstSeen : (w.endedAt ?? w.lastSeen) - w.firstSeen)}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
