'use client';

import { useEffect, useMemo, useState } from 'react';
import { analytics, cn, type CompareVenue, type FeeSchedule, type ImpactCurve, type ImpactSide, type LiquidityMarket, type OrderbookLevel } from '@/lib/api';
import { CoinIcon } from '@/components/CoinIcon';

// Where is it cheapest to trade? One market, one size (a slider, no typing), every
// venue ranked by what a market order of that size really costs: price impact
// against the venue's own mid, walked through its live book, plus its taker fee.
//
// BULK is read from its own full-book impact curve; Hyperliquid, Binance, Bybit and
// Lighter from the books our backend already fetches for the Order Book page (one
// shared, cached fetch, so many viewers never fan out to the venues). Each venue's
// public book only shows so many levels; when an order is bigger than what a venue
// shows, it says so rather than guessing.

const VENUES = ['hyperliquid', 'binance', 'bybit', 'lighter'];
// Centralised exchanges, left out when comparing perp DEXes only.
const CEX = new Set(['binance', 'bybit']);
const STOPS = [1e3, 2.5e3, 5e3, 1e4, 2.5e4, 5e4, 1e5, 2.5e5, 5e5, 1e6, 2.5e6, 5e6, 1e7];
const REFRESH_MS = 10_000;
const CAP_BPS = 500;
const ROW = 58;

const coinOf = (s: string) => s.replace(/-USD$/i, '');
/** Short money: $10K, $250K, $2.5M. */
const usd = (n: number) => {
  const a = Math.abs(n);
  const f = (v: number, u: string) => `$${v >= 100 ? Math.round(v) : v >= 10 ? v.toFixed(1).replace(/\.0$/, '') : v.toFixed(2).replace(/\.?0+$/, '')}${u}`;
  return a >= 1e6 ? f(a / 1e6, 'M') : a >= 1e3 ? f(a / 1e3, 'K') : `$${a < 10 ? a.toFixed(2) : Math.round(a)}`;
};
const bpsTxt = (n: number) => (n < 10 ? n.toFixed(2) : n.toFixed(1));

/** BULK: average fill (bps vs mid) for `coins` from one side of its impact curve. */
function curveBps(c: ImpactSide, coins: number): number | null {
  const n = c.bps.length;
  const f = ((Math.log(coins) - c.logMin) / c.logRange) * (n - 1);
  if (f > n - 1) return null;
  const i = Math.max(0, f), lo = Math.floor(i), hi = Math.min(n - 1, lo + 1);
  const v = c.bps[lo] + (i - lo) * (c.bps[hi] - c.bps[lo]);
  return v >= CAP_BPS ? null : v;
}
/** Another venue: walk its shown levels for `usdSize`; null when the shown book runs out. */
function walkBps(levels: OrderbookLevel[], mid: number, usdSize: number): number | null {
  let left = usdSize, qty = 0, cost = 0;
  for (const l of levels) {
    const take = Math.min(left, l.px * l.sz);
    qty += take / l.px; cost += take; left -= take;
    if (left <= 1e-6) break;
  }
  if (left > 1e-6 || qty <= 0) return null;
  return (Math.abs(cost / qty - mid) / mid) * 1e4;
}

interface Row { id: string; label: string; bulk: boolean; impact: number | null; fee: number }

export function SlippageCalc({ markets }: { markets: LiquidityMarket[] }) {
  // Crypto markets the other venues list too (stocks trade only on BULK among these).
  // Majors first, then the alts by depth; a fixed order so chips don't shuffle while data loads.
  const coins = useMemo(() => {
    const first = ['BTC-USD', 'ETH-USD', 'SOL-USD'];
    const list = markets.filter((m) => m.group !== 'stocks' && m.mid);
    return [...first.map((f) => list.find((m) => m.symbol === f)).filter((m): m is LiquidityMarket => !!m),
      ...list.filter((m) => !first.includes(m.symbol)).sort((a, b) => (b.depth?.['25'].total ?? 0) - (a.depth?.['25'].total ?? 0))].slice(0, 8);
  }, [markets]);
  const [symbol, setSymbol] = useState('BTC-USD');
  const [side, setSide] = useState<'buy' | 'sell'>('buy');
  const [stop, setStop] = useState(6); // $100K
  const [withFees, setWithFees] = useState(true);
  const [dexOnly, setDexOnly] = useState(false);
  const [curve, setCurve] = useState<ImpactCurve | null>(null);
  const [others, setOthers] = useState<CompareVenue[] | null>(null);
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  const [fees, setFees] = useState<FeeSchedule | null>(null);
  const size = STOPS[stop];

  useEffect(() => { analytics.getFeeTiers().then(setFees).catch(() => {}); }, []);
  useEffect(() => { if (coins.length && !coins.some((c) => c.symbol === symbol)) setSymbol(coins[0].symbol); }, [coins, symbol]);
  useEffect(() => {
    let alive = true;
    const load = () => Promise.all([
      analytics.getImpact(symbol).catch(() => null),
      analytics.getOrderbookCompare(symbol, VENUES).then((d) => d.venues).catch(() => null),
    ]).then(([c, v]) => { if (!alive) return; setCurve(c); setOthers(v); setLoadedFor(symbol); });
    load();
    const t = window.setInterval(load, REFRESH_MS);
    return () => { alive = false; window.clearInterval(t); };
  }, [symbol]);

  const mid = markets.find((m) => m.symbol === symbol)?.mid ?? null;
  const bulkFee = useMemo(() => (fees ? (fees.overrides?.find((x) => x.symbol === symbol)?.tiers[0] ?? fees.tiers[0])?.takerBps ?? null : null), [fees, symbol]);

  const rows: Row[] = useMemo(() => {
    if (loadedFor !== symbol) return [];
    const out: Row[] = [];
    const book = curve ? (curve.book ?? curve.full) : null;
    const c = book ? book[side] : null;
    if (c && mid && bulkFee !== null) out.push({ id: 'bulk', label: 'BULK', bulk: true, impact: curveBps(c, size / mid), fee: bulkFee });
    for (const v of others ?? []) {
      if (!v.ok || !v.stats?.mid || !v.bids || !v.asks || (dexOnly && CEX.has(v.id))) continue;
      out.push({ id: v.id, label: v.label, bulk: false, impact: walkBps(side === 'buy' ? v.asks : v.bids, v.stats.mid, size), fee: v.takerBps ?? 0 });
    }
    return out;
  }, [curve, others, loadedFor, symbol, side, size, mid, bulkFee, dexOnly]);

  // Cheapest first; venues whose shown book can't fill the size go last.
  const feeOf = (r: Row) => (withFees ? r.fee : 0);
  const ranked = [...rows].sort((a, b) => (a.impact === null ? 1 : 0) - (b.impact === null ? 1 : 0) || ((a.impact ?? 0) + feeOf(a)) - ((b.impact ?? 0) + feeOf(b)));
  const rank = new Map(ranked.map((r, i) => [r.id, i]));
  const stable = [...rows].sort((a, b) => a.id.localeCompare(b.id));
  const max = Math.max(withFees ? 1 : 0.2, ...ranked.filter((r) => r.impact !== null).map((r) => r.impact! + feeOf(r)));
  const bulkRank = rank.get('bulk');
  const filled = ranked.filter((r) => r.impact !== null);

  return (
    <div>
      {/* Market and side: one quiet line */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-1">
          {coins.map((m) => (
            <button key={m.symbol} type="button" onClick={() => setSymbol(m.symbol)}
              className={cn('inline-flex h-9 items-center gap-2 rounded-full px-3.5 text-[14px] transition-colors',
                symbol === m.symbol ? 'bg-[var(--text-primary)] text-[var(--bg-base)]' : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]')}>
              <CoinIcon symbol={coinOf(m.symbol)} size={16} />{coinOf(m.symbol)}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-6">
          <div className="toggle-group">
            {([[true, 'With fees'], [false, 'No fees']] as const).map(([v, l]) => <button key={l} type="button" onClick={() => setWithFees(v)} className={cn('toggle-btn', withFees === v && 'active')}>{l}</button>)}
          </div>
          <div className="toggle-group">
            {([[false, 'All venues'], [true, 'Perp DEXes']] as const).map(([v, l]) => <button key={l} type="button" onClick={() => setDexOnly(v)} className={cn('toggle-btn', dexOnly === v && 'active')}>{l}</button>)}
          </div>
          <div className="toggle-group">
            {(['buy', 'sell'] as const).map((s) => <button key={s} type="button" onClick={() => setSide(s)} className={cn('toggle-btn', side === s && 'active')}>{s === 'buy' ? 'Buy' : 'Sell'}</button>)}
          </div>
        </div>
      </div>

      {/* Size: one slider */}
      <div className="mt-8">
        <div className="flex items-baseline gap-3">
          <span className="text-[44px] font-medium leading-none tabular-nums tracking-tight text-[var(--text-primary)]">{usd(size)}</span>
          <span className="text-[15px] text-[var(--text-secondary)]">market {side} of {coinOf(symbol)}</span>
        </div>
        <input type="range" min={0} max={STOPS.length - 1} step={1} value={stop} onChange={(e) => setStop(Number(e.target.value))} aria-label="Order size"
          className="venue-range mt-5 w-full" style={{ '--fill': `${(stop / (STOPS.length - 1)) * 100}%` } as React.CSSProperties} />
        <div className="mt-2 flex justify-between text-[12px] tabular-nums text-[var(--text-tertiary)]">
          {['$1K', '$10K', '$100K', '$1M', '$10M'].map((t) => <span key={t}>{t}</span>)}
        </div>
      </div>

      {/* Venues, cheapest first */}
      <div className="mt-10">
        <div className="mb-3 flex items-center gap-5 text-[12px] text-[var(--text-tertiary)]">
          <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-5 rounded-[3px] bg-[var(--text-secondary)]" />Price impact</span>
          {withFees && <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-5 rounded-[3px] bg-[var(--text-secondary)] opacity-35" />Taker fee</span>}
          <span className="ml-auto">bps, and dollars on {usd(size)}</span>
        </div>
        {rows.length === 0 ? (
          <div className="h-[300px] animate-pulse rounded-2xl bg-[var(--bg-muted)]" />
        ) : (
          <div className="relative" style={{ height: rows.length * ROW }}>
            {stable.map((r) => {
              const i = rank.get(r.id) ?? 0;
              const total = r.impact === null ? null : r.impact + feeOf(r);
              const tone = r.bulk ? 'var(--accent)' : 'var(--text-secondary)';
              return (
                <div key={r.id} className={cn('absolute inset-x-0 grid grid-cols-[28px_120px_minmax(0,1fr)_minmax(150px,auto)] items-center gap-4 border-t border-[var(--border-color)] px-2 transition-[top] duration-700 ease-[cubic-bezier(.22,1,.36,1)]',
                  r.bulk && 'rounded-lg border-transparent bg-[color-mix(in_srgb,var(--accent)_9%,transparent)]')}
                  style={{ top: i * ROW, height: ROW }}>
                  <span className="text-[13px] tabular-nums text-[var(--text-tertiary)]">{total === null ? '—' : i + 1}</span>
                  <span className={cn('truncate text-[16px]', r.bulk ? 'font-medium text-[var(--text-primary)]' : 'text-[var(--text-secondary)]')}>{r.label}</span>
                  <span className="relative h-3.5">
                    {total === null ? (
                      <span className="absolute inset-y-0 left-0 flex items-center text-[13px] text-[var(--text-tertiary)]">Bigger than the book it publishes</span>
                    ) : (
                      <>
                        <span className="absolute inset-y-0 left-0 rounded-l-[4px] transition-[width] duration-700 ease-[cubic-bezier(.22,1,.36,1)]" style={{ width: `${(r.impact! / max) * 100}%`, background: tone }} />
                        <span className="absolute inset-y-0 rounded-r-[4px] transition-[left,width,opacity] duration-700 ease-[cubic-bezier(.22,1,.36,1)]" style={{ left: `${(r.impact! / max) * 100}%`, width: `${withFees ? Math.max(0.5, (r.fee / max) * 100) : 0}%`, opacity: withFees ? 0.35 : 0, background: tone }} />
                      </>
                    )}
                  </span>
                  <span className="whitespace-nowrap pr-1 text-right tabular-nums">
                    {total === null ? <span className="text-[13px] text-[var(--text-tertiary)]">—</span> : (
                      <>
                        <span className={cn('text-[16px]', r.bulk ? 'font-medium text-[var(--text-primary)]' : 'text-[var(--text-primary)]')}>{bpsTxt(total)} bps</span>
                        <span className="ml-2 text-[13px] text-[var(--text-tertiary)]">{usd((size * total) / 1e4)}</span>
                      </>
                    )}
                  </span>
                </div>
              );
            })}
          </div>
        )}
        {bulkRank !== undefined && filled.length > 1 && rows.find((r) => r.id === 'bulk')?.impact !== null && (
          <p className="mt-5 text-[14px] text-[var(--text-secondary)]">
            BULK is <span className="font-medium text-[var(--text-primary)]">{bulkRank === 0 ? 'the cheapest' : `#${bulkRank + 1} of ${filled.length}`}</span> for a {usd(size)} {side} of {coinOf(symbol)} right now.
          </p>
        )}
      </div>
    </div>
  );
}
