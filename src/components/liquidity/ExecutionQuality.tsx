'use client';

import { useEffect, useState } from 'react';
import { analytics, cn, type ExecutionQuality as Exec } from '@/lib/api';
import { CoinIcon } from '@/components/CoinIcon';
import { ASSET_CLASSES, inAssetClass, type AssetClass } from '@/lib/coins';

// Do you get the price you see? Every market order on BULK, scored against the best
// price on the book the instant before it landed. Minimal: three big figures, then
// one quiet row per market.

const coinOf = (s: string) => s.replace(/-USD$/i, '');
const pctTxt = (v: number | null, d = 1) => (v === null ? '—' : `${(v * 100).toFixed(d)}%`);
const slipTxt = (v: number | null) => (v === null ? '—' : `${v > 0.005 ? '+' : v < -0.005 ? '−' : ''}${Math.abs(v) < 10 ? Math.abs(v).toFixed(2) : Math.abs(v).toFixed(1)} bps`);
const lifeTxt = (ms: number | null) => (ms === null ? '—' : ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`);
const count = (n: number) => n.toLocaleString('en-US');

export function ExecutionQuality() {
  const [days, setDays] = useState<1 | 7>(1);
  const [cls, setCls] = useState<AssetClass>('all');
  const isIn = (coin: string) => inAssetClass(coin, cls);
  const [data, setData] = useState<Exec | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    const load = () => analytics.getExecution(days).then((d) => { if (alive) { setData(d); setFailed(false); } }).catch(() => { if (alive) setFailed(true); });
    load();
    const t = window.setInterval(load, 60_000);
    return () => { alive = false; window.clearInterval(t); };
  }, [days]);

  const markets = (data?.markets ?? []).filter((m) => isIn(coinOf(m.symbol)));
  // The headline follows the block's filter: order-weighted roll-up of the markets shown.
  const all = (() => {
    if (!data) return undefined;
    if (cls === 'all') return data.all;
    const orders = markets.reduce((t, m) => t + m.orders, 0);
    const w = (f: (m: (typeof markets)[number]) => number | null) => { let n = 0, d = 0; for (const m of markets) { const v = f(m); if (v !== null) { n += v * m.orders; d += m.orders; } } return d ? n / d : null; };
    return { orders, usd: markets.reduce((t, m) => t + m.usd, 0), atShown: w((m) => m.atShown), better: w((m) => m.better), avgSlip: w((m) => m.avgSlip), p95Slip: w((m) => m.p95Slip), quoteLifeMs: null };
  })();
  const enough = all && all.orders >= 20;
  const hoursIn = data?.firstHour ? Math.max(1, Math.round((Date.now() - data.firstHour) / 3_600_000)) : 0;

  return (
    <div>
      <div className="mb-8 flex items-center justify-between gap-4">
        <span className="text-[13px] text-[var(--text-tertiary)]">
          {all ? `${count(all.orders)} market orders${days === 1 ? ' in the last 24 hours' : ' in the last 7 days'}` : ''}
          {data && hoursIn > 0 && hoursIn < days * 24 ? `, recording for ${hoursIn < 24 ? `${hoursIn}h` : `${Math.round(hoursIn / 24)} days`} so far` : ''}
        </span>
        <div className="flex items-center gap-6">
        <div className="toggle-group">
          {ASSET_CLASSES.map(({ key, label }) => <button key={key} type="button" onClick={() => setCls(key)} className={cn('toggle-btn', cls === key && 'active')}>{label}</button>)}
        </div>
        <div className="toggle-group">
          {([[1, '24H'], [7, '7D']] as const).map(([d, l]) => <button key={d} type="button" onClick={() => setDays(d)} className={cn('toggle-btn', days === d && 'active')}>{l}</button>)}
        </div>
        </div>
      </div>

      {!data ? (
        failed ? <p className="py-12 text-center text-[14px] text-[var(--text-tertiary)]">Couldn&apos;t load this right now.</p>
          : <div className="h-[220px] animate-pulse rounded-2xl bg-[var(--bg-muted)]" />
      ) : !enough ? (
        <p className="py-12 text-center text-[14px] text-[var(--text-tertiary)]">Collecting the first orders. Figures appear after a few dozen market orders have been scored.</p>
      ) : (
        <>
          {/* The three numbers */}
          <div className="grid gap-8 sm:grid-cols-3">
            <div>
              <div className="text-[56px] font-medium leading-none tabular-nums tracking-tight text-[var(--text-primary)]">{pctTxt(all!.atShown)}</div>
              <div className="mt-3 text-[15px] leading-snug text-[var(--text-secondary)]">of market orders filled entirely at the price shown, or better</div>
            </div>
            <div>
              <div className="text-[56px] font-medium leading-none tabular-nums tracking-tight" style={{ color: (all!.avgSlip ?? 0) <= 0.05 ? 'var(--pos)' : 'var(--text-primary)' }}>{slipTxt(all!.avgSlip)}</div>
              <div className="mt-3 text-[15px] leading-snug text-[var(--text-secondary)]">average slippage against the shown price{all!.better !== null && all!.better > 0.001 ? `; ${pctTxt(all!.better)} filled better than shown` : ''}</div>
            </div>
            <div>
              <div className="text-[56px] font-medium leading-none tabular-nums tracking-tight text-[var(--text-primary)]">{slipTxt(all!.p95Slip)}</div>
              <div className="mt-3 text-[15px] leading-snug text-[var(--text-secondary)]">the worst 5% of orders, at most</div>
            </div>
          </div>

          {/* By market */}
          <div className="mt-12">
            <div className="grid grid-cols-[minmax(110px,160px)_minmax(0,1fr)_88px_96px_96px] items-center gap-4 border-b border-[var(--border-color)] pb-2.5 text-[12px] text-[var(--text-tertiary)]">
              <span>Market</span><span>Filled at the shown price</span><span className="text-right">Orders</span><span className="text-right">Avg slippage</span><span className="hidden text-right sm:block">Best price holds</span>
            </div>
            {markets.map((m) => (
              <div key={m.symbol} className="grid grid-cols-[minmax(110px,160px)_minmax(0,1fr)_88px_96px_96px] items-center gap-4 border-b border-[var(--border-color)] py-3 text-[14px] tabular-nums">
                <span className="flex items-center gap-2.5 font-medium text-[var(--text-primary)]"><CoinIcon symbol={coinOf(m.symbol)} size={18} />{coinOf(m.symbol)}</span>
                <span className="flex items-center gap-3">
                  <span className="relative h-2 flex-1 overflow-hidden rounded-full bg-[var(--bg-muted)]">
                    <span className="absolute inset-y-0 left-0 rounded-full bg-[var(--text-primary)] transition-[width] duration-700" style={{ width: `${(m.atShown ?? 0) * 100}%` }} />
                  </span>
                  <span className="w-14 text-right font-medium text-[var(--text-primary)]">{pctTxt(m.atShown)}</span>
                </span>
                <span className="text-right text-[var(--text-secondary)]">{count(m.orders)}</span>
                <span className="text-right" style={{ color: (m.avgSlip ?? 0) > 0.5 ? 'var(--neg)' : 'var(--text-primary)' }}>{slipTxt(m.avgSlip)}</span>
                <span className="hidden text-right text-[var(--text-secondary)] sm:block">{lifeTxt(m.quoteLifeMs)}</span>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
