'use client';

import { useEffect, useMemo, useState } from 'react';
import { analytics, cn } from '@/lib/api';
import { STOCK_COINS } from '@/lib/coins';
import { dock } from '@/lib/basket';
import { CoinIcon } from '@/components/CoinIcon';
import { useMarkets } from '../parts';
import { regimeLabel as labelOf, regimeTone as toneOf, useRegimeFeed, type RegimeRow as M } from './feeds';

// Market regime: BULK's own read of each market, live. BULK tags every market with a
// regime from about −12 (strong bearish) to +12 (strong bullish), plus its volatility
// estimate; BULK's margin requirements depend on the regime. Same labels as the Risk
// page. Below the list: every change in the last 24 hours, newest first.

const ago = (ms: number) => (ms < 3_600_000 ? `${Math.max(1, Math.round(ms / 60_000))}m` : ms < 86_400_000 ? `${Math.round(ms / 3_600_000)}h` : `${Math.round(ms / 86_400_000)}d`);

/** −12…+12 as a bar growing from the middle. */
function RegimeBar({ r }: { r: number }) {
  const f = Math.min(1, Math.abs(r) / 12);
  return (
    <span className="relative block h-1.5 w-full rounded-full bg-[var(--bg-muted)]">
      <span className="absolute inset-y-[-2px] left-1/2 w-px bg-[var(--text-tertiary)]" />
      <span className="absolute inset-y-0 rounded-full transition-[left,width] duration-500"
        style={{ left: r < 0 ? `${50 - f * 50}%` : '50%', width: `${Math.max(r === 0 ? 0 : 3, f * 50)}%`, background: toneOf(r) }} />
    </span>
  );
}

export function RegimeBoard() {
  const rows: M[] | null = useRegimeFeed();
  const [changes, setChanges] = useState<{ symbol: string; t: number; regime: number; prev: number }[]>([]);
  const [since, setSince] = useState<Record<string, number>>({});
  const [cls, setCls] = useState<'all' | 'crypto' | 'stock'>('all');
  const [now, setNow] = useState(Date.now());
  // Only markets trading on BULK now: BULK keeps publishing a regime for delisted ones.
  const { markets } = useMarkets();
  const tradable = useMemo(() => new Set(markets.map((m) => m.coin)), [markets]);

  useEffect(() => {
    let alive = true;
    const hist = () => analytics.getRegimeChanges(24).then((d) => { if (alive) { setChanges(d.changes); setSince(d.since); } }).catch(() => {});
    hist();
    const b = window.setInterval(hist, 60_000), c = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => { alive = false; [b, c].forEach(window.clearInterval); };
  }, []);

  const inCls = (coin: string) => (tradable.size === 0 || tradable.has(coin)) && (cls === 'all' || (cls === 'stock') === STOCK_COINS.includes(coin));
  const list = useMemo(() => (rows ?? []).filter((m) => inCls(m.symbol)).sort((a, b) => b.regime - a.regime || a.symbol.localeCompare(b.symbol)), [rows, cls, tradable]); // eslint-disable-line react-hooks/exhaustive-deps
  const recent = changes.filter((c) => inCls(c.symbol.replace(/-USD$/i, ''))).slice(0, 40);
  const bulls = list.filter((m) => m.regime > 0).length, bears = list.filter((m) => m.regime < 0).length;

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between gap-2 border-b border-[var(--border-color)] px-3 py-2">
        <span className="text-[11px] tabular-nums text-[var(--text-tertiary)]">
          <span style={{ color: 'var(--pos)' }}>{bulls} bullish</span>, <span style={{ color: 'var(--neg)' }}>{bears} bearish</span>, {list.length - bulls - bears} neutral
        </span>
        <div className="flex rounded-lg bg-[var(--bg-muted)] p-0.5">
          {([['all', 'All'], ['crypto', 'Crypto'], ['stock', 'TradFi']] as const).map(([k, l]) => (
            <button key={k} type="button" onClick={() => setCls(k)} className={cn('rounded-md px-2 py-0.5 text-[11px] font-medium', cls === k ? 'bg-[var(--bg-base)] text-[var(--text-primary)]' : 'text-[var(--text-tertiary)] hover:text-[var(--text-primary)]')}>{l}</button>
          ))}
        </div>
      </div>
      <div className="grid grid-cols-[minmax(0,1fr)_88px_44px_40px] gap-2 px-3 py-1 text-[10px] text-[var(--text-tertiary)]">
        <span>Market, regime</span><span /><span className="text-right">Vol</span><span className="text-right">Since</span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {rows === null && <p className="px-3 py-8 text-center text-[12px] text-[var(--text-tertiary)]">Loading…</p>}
        {list.map((m) => {
          const key = `${m.symbol}-USD`;
          return (
            <button key={m.symbol} type="button" onClick={() => dock.openChart(m.symbol)} title={`Open the ${m.symbol} chart`}
              className="grid w-full grid-cols-[minmax(0,1fr)_88px_44px_40px] items-center gap-2 px-3 py-1.5 text-left text-[12px] tabular-nums transition-colors hover:bg-[var(--bg-muted)]">
              <span className="flex min-w-0 items-center gap-1.5">
                <CoinIcon symbol={m.symbol} size={14} />
                <span className="font-medium text-[var(--text-primary)]">{m.symbol}</span>
                <span className="truncate" style={{ color: toneOf(m.regime) }}>{labelOf(m.regime)}</span>
              </span>
              <RegimeBar r={m.regime} />
              <span className="text-right text-[var(--text-secondary)]">{m.regimeVol ? m.regimeVol.toFixed(1) : '—'}</span>
              <span className="text-right text-[var(--text-tertiary)]">{since[key] ? ago(now - since[key]) : '7d+'}</span>
            </button>
          );
        })}
        {recent.length > 0 && (
          <>
            <div className="mt-2 border-t border-[var(--border-color)] px-3 pb-1 pt-3 text-[11px] font-medium text-[var(--text-secondary)]">Changes, last 24 hours</div>
            {recent.map((c, i) => {
              const coin = c.symbol.replace(/-USD$/i, '');
              return (
                <div key={`${c.symbol}-${c.t}-${i}`} className="flex items-center gap-1.5 px-3 py-1 text-[12px]">
                  <span className="w-8 shrink-0 tabular-nums text-[var(--text-tertiary)]">{ago(now - c.t)}</span>
                  <CoinIcon symbol={coin} size={13} />
                  <span className="font-medium text-[var(--text-primary)]">{coin}</span>
                  <span className="truncate text-[var(--text-tertiary)]">from <span style={{ color: toneOf(c.prev) }}>{labelOf(c.prev).toLowerCase()}</span> to <span style={{ color: toneOf(c.regime) }}>{labelOf(c.regime).toLowerCase()}</span></span>
                </div>
              );
            })}
          </>
        )}
      </div>
    </div>
  );
}
