'use client';

import { useEffect, useRef, useState } from 'react';
import { analytics, formatCompact, type DepthLive } from '@/lib/api';
import { CoinPick } from './CoinPick';
import { price } from '../parts';

// Depth meter: one market's book, live. How much money rests within ±10 / 25 / 50 /
// 100bp of the mid on each side (bids green to the left, asks red to the right), and
// a depth curve: total resting size as you move away from the price. Counted level by
// level from BULK's whole live book, refreshed every second.

const BANDS = ['10', '25', '50', '100'] as const;
const usd = (n: number) => `$${formatCompact(n)}`;

/** Cumulative depth by distance, bids mirrored left of the mid and asks right. */
function DepthCurve({ d }: { d: DepthLive }) {
  const box = useRef<HTMLDivElement | null>(null);
  const [w, setW] = useState(360);
  useEffect(() => { const el = box.current; if (!el) return; const ro = new ResizeObserver(() => setW(el.clientWidth)); ro.observe(el); setW(el.clientWidth); return () => ro.disconnect(); }, []);
  const H = 120, pad = 4, half = w / 2;
  const maxBp = d.profile[d.profile.length - 1]?.bp ?? 100;
  const max = Math.max(1, ...d.profile.map((p) => Math.max(p.bid, p.ask)));
  // Square-root distance axis: the first few bps, where most money sits, get room.
  const X = (bp: number, side: 'bid' | 'ask') => half + (side === 'bid' ? -1 : 1) * Math.sqrt(bp / maxBp) * (half - pad);
  const Y = (v: number) => H - pad - (v / max) * (H - pad * 2);
  const area = (side: 'bid' | 'ask') => {
    const pts = [{ bp: 0, v: 0 }, ...d.profile.map((p) => ({ bp: p.bp, v: side === 'bid' ? p.bid : p.ask }))];
    const line = pts.map((p, i) => `${i ? 'L' : 'M'}${X(p.bp, side).toFixed(1)},${Y(p.v).toFixed(1)}`).join('');
    return `${line}L${X(maxBp, side).toFixed(1)},${H - pad}L${half},${H - pad}Z`;
  };
  return (
    <div ref={box} className="relative">
      <svg width={w} height={H} className="block">
        <path d={area('bid')} style={{ fill: 'rgb(var(--pos-rgb) / 0.22)', stroke: 'var(--pos)' }} strokeWidth={1.5} />
        <path d={area('ask')} style={{ fill: 'rgb(var(--neg-rgb) / 0.22)', stroke: 'var(--neg)' }} strokeWidth={1.5} />
        <line x1={half} x2={half} y1={0} y2={H} strokeDasharray="3 3" style={{ stroke: 'var(--text-tertiary)' }} />
      </svg>
      <div className="mt-1 flex justify-between text-[10px] tabular-nums text-[var(--text-tertiary)]">
        <span>−{maxBp}bp</span><span>mid {price(d.mid)}</span><span>+{maxBp}bp</span>
      </div>
    </div>
  );
}

export function DepthMeter({ coin, onCoin, attached, actions }: {
  coin: string; onCoin?: (c: string) => void;
  /** Inside a chart's side panel: the chart sets the market, the panel controls go top right. */
  attached?: boolean; actions?: React.ReactNode;
}) {
  const [d, setD] = useState<DepthLive | null>(null);
  const [missing, setMissing] = useState(false);

  useEffect(() => {
    let alive = true;
    setD(null); setMissing(false);
    const load = () => analytics.getDepthLive(coin).then((x) => { if (alive) { setD(x); setMissing(false); } }).catch(() => { if (alive) setMissing(true); });
    load();
    const t = window.setInterval(load, 1000);
    return () => { alive = false; window.clearInterval(t); };
  }, [coin]);

  const max = d ? Math.max(1, ...BANDS.map((b) => Math.max(d.bands[b].bid, d.bands[b].ask))) : 1;
  const lean = d ? d.bands['25'].bid / Math.max(1, d.bands['25'].total) : 0.5;

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between gap-2 border-b border-[var(--border-color)] px-3 py-2">
        {attached || !onCoin ? <span className="text-[12px] font-medium text-[var(--text-primary)]">Depth</span> : <CoinPick value={coin} onChange={onCoin} />}
        <span className="flex items-center gap-2">
          {d && <span className="text-[11px] tabular-nums text-[var(--text-tertiary)]">Spread <span className="text-[var(--text-primary)]">{d.spread < 0.005 ? '≈0' : d.spread.toFixed(2)} bps</span></span>}
          {actions && <span className="flex items-center gap-0.5">{actions}</span>}
        </span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
        {!d ? (
          <p className="py-10 text-center text-[12px] text-[var(--text-tertiary)]">{missing ? 'No live book for this market yet.' : 'Loading the book…'}</p>
        ) : (
          <>
            <div className="flex items-baseline justify-between">
              <span className="text-[11px] text-[var(--text-tertiary)]">Within ±25bp</span>
              <span className="text-[11px] tabular-nums text-[var(--text-tertiary)]">{Math.round(lean * 100)}% bids</span>
            </div>
            <div className="mt-0.5 text-[26px] font-medium leading-tight tabular-nums tracking-tight text-[var(--text-primary)]">{usd(d.bands['25'].total)}</div>

            {/* Values on their own line, a thin butterfly bar under: nothing sits on top of a bar, at any width. */}
            <div className="mt-4 space-y-2.5">
              {BANDS.map((b) => (
                <div key={b}>
                  <div className="flex items-baseline justify-between text-[11px] tabular-nums">
                    <span className="text-[var(--text-secondary)]">{usd(d.bands[b].bid)}</span>
                    <span className="text-[var(--text-tertiary)]">±{b}bp</span>
                    <span className="text-[var(--text-secondary)]">{usd(d.bands[b].ask)}</span>
                  </div>
                  <div className="mt-1 grid grid-cols-2 gap-1">
                    <span className="relative h-1.5 rounded-l-full bg-[var(--bg-muted)]">
                      <span className="absolute inset-y-0 right-0 rounded-l-full transition-[width] duration-500" style={{ width: `${Math.max(1, (d.bands[b].bid / max) * 100)}%`, background: 'var(--pos)' }} />
                    </span>
                    <span className="relative h-1.5 rounded-r-full bg-[var(--bg-muted)]">
                      <span className="absolute inset-y-0 left-0 rounded-r-full transition-[width] duration-500" style={{ width: `${Math.max(1, (d.bands[b].ask / max) * 100)}%`, background: 'var(--neg)' }} />
                    </span>
                  </div>
                </div>
              ))}
            </div>

            <div className="mt-5 text-[11px] text-[var(--text-tertiary)]">Depth curve</div>
            <div className="mt-1.5"><DepthCurve d={d} /></div>
            <div className="mt-3 flex justify-between text-[11px] tabular-nums text-[var(--text-tertiary)]">
              <span>Best bid <span className="text-[var(--pos)]">{price(d.bestBid)}</span></span>
              <span>Best ask <span className="text-[var(--neg)]">{price(d.bestAsk)}</span></span>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
