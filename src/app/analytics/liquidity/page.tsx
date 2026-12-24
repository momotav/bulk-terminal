'use client';

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { analytics, cn, formatCompact, type DepthBand, type LiquidityDay, type LiquidityGroup, type LiquidityMarket, type LiquidityOverview } from '@/lib/api';
import { CoinIcon } from '@/components/CoinIcon';
import { InfoTip } from '@/components/InfoTip';
import { Sparkline } from '@/components/Sparkline';
import { ASSET_CLASSES, inAssetClass, type AssetClass } from '@/lib/coins';

// Liquidity: how deep BULK's order books are and how that is changing.
//
// Laid out like a research note: one chart per row, each with a small eyebrow, a
// headline, a sentence with the key numbers, the chart with its values written on
// it, and a footnote on method.
//
// Two measures, both from BULK itself, recorded every 5 minutes:
//   • Depth within ±N bp of the mid (both sides, USD), from BULK's full-book impact
//     curve: the size whose last unit fills N bp from the mid.
//   • Round-trip cost to trade $10K / $100K / $1M (buy then sell, bps vs mid),
//     recorded since 23 Nov. It carries the longer history, so "before → after"
//     comparisons use it.
// Group colours come from one lightness ramp of the palette (identity); green/red
// only mark whether a figure improved.

const GROUPS: { key: LiquidityGroup; label: string; color: string }[] = [
  { key: 'majors', label: 'Majors', color: 'var(--coin-1)' },
  { key: 'stocks', label: 'Stocks and RWA', color: 'var(--coin-3)' },
  { key: 'alts', label: 'Alts', color: 'var(--coin-5)' },
];
const GROUP = Object.fromEntries(GROUPS.map((g) => [g.key, g])) as Record<LiquidityGroup, (typeof GROUPS)[number]>;
const BANDS: DepthBand[] = ['10', '25', '50', '100'];
// Before → after only at sizes the history measured the same way throughout (walking the
// real book). $1M past the top 20 levels used an estimate before Dec 16, so it isn't compared.
const SIZES = [['c10k', '$10K'], ['c100k', '$100K'], ['c1m', '$1M']] as const;
const COMPARE_SIZES = [['c10k', '$10K'], ['c100k', '$100K']] as const;
type SizeKey = (typeof SIZES)[number][0];
const DAY = 86_400_000;

const coinOf = (s: string) => s.replace(/-USD$/i, '');
const usd = (n: number | null | undefined) => (n === null || n === undefined || !Number.isFinite(n) ? '—' : `$${formatCompact(n)}`);
// "≈0", not "<0.01": BULK's font draws "<" as an arrow.
const bpsN = (n: number) => (n > 0 && n < 0.005 ? '≈0' : n < 10 ? n.toFixed(2) : n.toFixed(1));
const bps = (n: number | null | undefined) => (n === null || n === undefined || !Number.isFinite(n) ? '—' : `${bpsN(n)} bps`);
const pct = (n: number | null) => (n === null || !Number.isFinite(n) ? '—' : `${n >= 0 ? '+' : '−'}${Math.abs(n * 100).toFixed(Math.abs(n) < 0.1 ? 1 : 0)}%`);
const avg = (xs: (number | null | undefined)[]) => { const v = xs.filter((x): x is number => x !== null && x !== undefined && Number.isFinite(x)); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
const median = (xs: (number | null | undefined)[]) => {
  const v = xs.filter((x): x is number => x !== null && x !== undefined && Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
};
const dayLabel = (t: number) => new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
// Past the book, BULK's impact curve saturates (hundreds of bps, 1000 = no fill): that is "not enough book", not a cost.
const realCost = (v: number | null | undefined) => (v === null || v === undefined || v >= 500 ? null : v);

/** The two windows every "before → after" compares: the first week we recorded, and the last 7 days. */
function windows(cov: LiquidityOverview['coverage']) {
  if (!cov.first || !cov.last) return null;
  const span = cov.last - cov.first;
  const w = Math.min(7 * DAY, Math.floor(span / 2));
  if (w < DAY) return null;
  return { early: [cov.first, cov.first + w] as const, late: [cov.last - w, cov.last + 1] as const, days: Math.round(w / DAY) };
}

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T | null>(null);
  const [w, setW] = useState(900);
  useEffect(() => {
    const el = ref.current; if (!el) return;
    const ro = new ResizeObserver(() => setW(el.clientWidth)); ro.observe(el); setW(el.clientWidth);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

// ── Layout pieces ───────────────────────────────────────────────────────────

/** One section: headline (method behind the (i)), the sentence with the numbers, controls, chart. */
function Section({ title, lead, right, note, children }: { eyebrow?: string; title: ReactNode; lead?: ReactNode; right?: ReactNode; note?: ReactNode; children: ReactNode }) {
  return (
    <section className="border-t border-[var(--border-color)] py-10 first:border-t-0 first:pt-2">
      <div className="mb-6 flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div className="min-w-0 max-w-[820px]">
          <h2 className="text-[24px] font-medium leading-[1.15] tracking-tight text-[var(--text-primary)] md:text-[30px]">
            {title}
            {note && <span className="ml-2 inline-block align-middle"><InfoTip label="How this is measured" width={340}>{note}</InfoTip></span>}
          </h2>
          {lead && <p className="mt-2.5 text-[15px] leading-relaxed text-[var(--text-secondary)] [&_b]:font-medium [&_b]:text-[var(--text-primary)]">{lead}</p>}
        </div>
        {right && <div className="-mx-1 min-w-0 max-w-full overflow-x-auto px-1 [scrollbar-width:none] lg:shrink-0">{right}</div>}
      </div>
      {children}
    </section>
  );
}

function Toggle<T extends string>({ value, options, onChange }: { value: T; options: readonly (readonly [T, string])[]; onChange: (v: T) => void }) {
  return (
    <div className="toggle-group">
      {options.map(([k, l]) => <button key={k} type="button" onClick={() => onChange(k)} className={cn('toggle-btn', value === k && 'active')}>{l}</button>)}
    </div>
  );
}

function Legend({ items }: { items: { label: string; color: string; shape?: 'square' | 'line' | 'dot' }[] }) {
  return (
    <div className="mb-5 flex flex-wrap items-center gap-x-5 gap-y-1.5 text-[13px] text-[var(--text-secondary)]">
      {items.map((it) => (
        <span key={it.label} className="inline-flex items-center gap-2">
          {it.shape === 'line' ? <span className="h-[2px] w-4 rounded-full" style={{ background: it.color }} />
            : it.shape === 'dot' ? <span className="h-2.5 w-2.5 rounded-full" style={{ background: it.color }} />
            : <span className="h-3 w-3 rounded-[3px]" style={{ background: it.color }} />}
          {it.label}
        </span>
      ))}
    </div>
  );
}
const groupLegend = (groups: LiquidityGroup[]) => groups.map((g) => ({ label: GROUP[g].label, color: GROUP[g].color }));

// ── Charts ──────────────────────────────────────────────────────────────────

interface Change { symbol: string; group: LiquidityGroup; before: number; after: number }
/** A row that stays put when the size changes: its figures may be missing at this size. */
interface Slot { symbol: string; group: LiquidityGroup; before: number | null; after: number | null; order: number }

/** All · Crypto · TradFi for one block, so nobody scrolls to the top to filter. */
function ClassSwitch({ value, onChange }: { value: AssetClass; onChange: (v: AssetClass) => void }) {
  return (
    <div className="toggle-group">
      {ASSET_CLASSES.map(({ key, label }) => <button key={key} type="button" onClick={() => onChange(key)} className={cn('toggle-btn', value === key && 'active')}>{label}</button>)}
    </div>
  );
}
function Controls({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap items-center gap-x-6 gap-y-2 lg:justify-end">{children}</div>;
}

/** How much cheaper each market got to trade: bars to the right = cheaper, left = costlier. */
function ChangeBars({ rows }: { rows: Slot[] }) {
  const items = rows.map((r) => ({ ...r, cut: r.before !== null && r.after !== null && r.before > 0 ? 1 - r.after / r.before : null }))
    .sort((a, b) => (a.cut === null ? 1 : 0) - (b.cut === null ? 1 : 0) || (b.cut ?? 0) - (a.cut ?? 0));
  const cuts = items.map((i) => i.cut).filter((c): c is number => c !== null);
  const minCut = Math.min(0, ...cuts);
  const maxCut = Math.max(0.05, ...cuts);
  const span = maxCut - minCut;
  const X = (v: number) => ((v - minCut) / span) * 100;
  const step = span > 0.6 ? 0.25 : 0.1;
  const ticks: number[] = [];
  for (let t = Math.ceil(minCut / step) * step; t <= maxCut + 1e-9; t += step) ticks.push(Math.round(t * 100) / 100);
  // Rows stay in one DOM order (by symbol) and are placed by rank, so switching size
  // slides each row to its new place while its bar glides to the new length.
  const ROW = 32;
  const rank = new Map(items.map((r, i) => [r.symbol, i]));
  const stable = [...items].sort((a, b) => a.symbol.localeCompare(b.symbol));
  return (
    <div>
      <div className="relative transition-[height] duration-500" style={{ height: items.length * ROW }}>
        {/* grid */}
        <div className="pointer-events-none absolute inset-y-0 left-[66px] right-[104px] sm:left-[96px] sm:right-[260px]">
          {ticks.map((t) => <span key={t} className={cn('absolute inset-y-0 w-px transition-[left] duration-700', t === 0 ? 'bg-[var(--text-tertiary)] opacity-60' : 'bg-[var(--border-color)] opacity-70')} style={{ left: `${X(t)}%` }} />)}
        </div>
        {stable.map((r) => {
          const cut = r.cut ?? 0, has = r.cut !== null;
          const pos = cut >= 0;
          const left = X(Math.min(0, cut)), width = has ? Math.abs(X(cut) - X(0)) : 0;
          return (
            <div key={r.symbol} className="absolute inset-x-0 grid grid-cols-[54px_minmax(0,1fr)_92px] items-center gap-3 sm:grid-cols-[84px_minmax(0,1fr)_248px] transition-[top] duration-700 ease-[cubic-bezier(.22,1,.36,1)]"
              style={{ top: (rank.get(r.symbol) ?? 0) * ROW, height: ROW, opacity: has ? 1 : 0.55 }}>
              <span className="truncate text-right text-[13px] font-medium text-[var(--text-primary)] sm:text-[14px]">{coinOf(r.symbol)}</span>
              <span className="relative h-[22px]">
                <span className="absolute inset-y-0 rounded-[5px] transition-[left,width,opacity] duration-500 ease-[cubic-bezier(.22,1,.36,1)]" style={{ left: `${left}%`, width: `${has ? Math.max(0.4, width) : 0}%`, opacity: has ? 1 : 0, background: GROUP[r.group].color }} />
              </span>
              <span className="flex items-baseline gap-2.5 whitespace-nowrap text-[14px] tabular-nums">
                {has ? <>
                  <span className="font-medium sm:w-[86px]" style={{ color: pos ? 'var(--pos)' : 'var(--neg)' }}>{pos ? `${Math.round(cut * 100)}%` : `+${Math.round(-cut * 100)}%`}<span className="hidden sm:inline">{pos ? ' cheaper' : ' costlier'}</span></span>
                  <span className="hidden text-[var(--text-secondary)] sm:inline">from {bpsN(r.before!)} to {bpsN(r.after!)} bps</span>
                </> : <span className="text-[12px] text-[var(--text-tertiary)] sm:text-[13px]">No book<span className="hidden sm:inline"> at this size</span></span>}
              </span>
            </div>
          );
        })}
      </div>
      <div className="mt-2 grid grid-cols-[54px_minmax(0,1fr)_92px] gap-3 text-[12px] text-[var(--text-tertiary)] sm:grid-cols-[84px_minmax(0,1fr)_248px]">
        <span />
        <span className="relative h-4">{ticks.map((t) => <span key={t} className="absolute -translate-x-1/2 tabular-nums transition-[left] duration-700" style={{ left: `${X(t)}%` }}>{t === 0 ? '0%' : `${Math.round(t * 100)}%`}</span>)}</span>
        <span />
      </div>
    </div>
  );
}

/** Depth within the chosen distance as an order-book butterfly: bids grow left, asks grow
 *  right, market in the middle, one shared scale, grouped. Bids and asks are directional, so
 *  they take green and red (the chart colour rule); the total sits at the far right. */
function DepthBars({ markets, band }: { markets: LiquidityMarket[]; band: DepthBand }) {
  const rows = markets.filter((m) => m.depth);
  const max = Math.max(1, ...rows.map((m) => Math.max(m.depth![band].bid, m.depth![band].ask)));
  const [hover, setHover] = useState<string | null>(null);
  const W = (v: number) => `${Math.max(0.6, (v / max) * 80)}%`;
  const maxTotal = Math.max(1, ...rows.map((m) => m.depth![band].total));
  return (
    <>
    {/* Phone: each market's total, with its bids (green) and asks (red) as one split bar */}
    <div className="md:hidden">
      {GROUPS.map((g) => {
        const list = rows.filter((m) => m.group === g.key).sort((a, b) => b.depth![band].total - a.depth![band].total);
        if (!list.length) return null;
        return (
          <div key={g.key} className="border-t border-[var(--border-color)] pb-2 pt-3 first:border-t-0">
            <div className="mb-2 flex items-baseline justify-between text-[14px]">
              <span className="font-medium text-[var(--text-primary)]">{g.label}</span>
              <span className="tabular-nums text-[var(--text-secondary)]">{usd(list.reduce((t, m) => t + m.depth![band].total, 0))}</span>
            </div>
            {list.map((m) => {
              const d = m.depth![band];
              return (
                <div key={m.symbol} className="py-[7px]">
                  <div className="flex items-center justify-between text-[14px]">
                    <span className="flex items-center gap-2 font-medium text-[var(--text-primary)]"><CoinIcon symbol={coinOf(m.symbol)} size={16} />{coinOf(m.symbol)}</span>
                    <span className="font-medium tabular-nums text-[var(--text-primary)]">{usd(d.total)}</span>
                  </div>
                  <div className="mt-1.5 flex h-2 overflow-hidden rounded-full transition-[width] duration-700" style={{ width: `${Math.max(2, (d.total / maxTotal) * 100)}%` }}>
                    <span className="grad-pos-l h-full" style={{ width: `${(d.bid / Math.max(1, d.total)) * 100}%` }} />
                    <span className="w-px" />
                    <span className="grad-neg-r h-full flex-1" />
                  </div>
                </div>
              );
            })}
          </div>
        );
      })}
    </div>
    <div className="hidden md:block">
      <div className="grid grid-cols-[minmax(0,1fr)_132px_minmax(0,1fr)_88px] items-end gap-x-3 pb-2 text-[12px] text-[var(--text-tertiary)]">
        <span className="text-right">Bids</span><span /><span>Asks</span><span className="text-right">Total</span>
      </div>
      {GROUPS.map((g) => {
        const list = rows.filter((m) => m.group === g.key).sort((a, b) => b.depth![band].total - a.depth![band].total);
        if (!list.length) return null;
        const sum = list.reduce((t, m) => t + m.depth![band].total, 0);
        return (
          <div key={g.key} className="border-t border-[var(--border-color)] pb-2 pt-3 first-of-type:border-t-0">
            <div className="mb-1.5 flex items-baseline justify-between text-[14px]">
              <span className="font-medium text-[var(--text-primary)]">{g.label}</span>
              <span className="tabular-nums text-[var(--text-secondary)]">{usd(sum)}</span>
            </div>
            {list.map((m) => {
              const d = m.depth![band];
              const dim = hover && hover !== m.symbol;
              return (
                <div key={m.symbol} onMouseEnter={() => setHover(m.symbol)} onMouseLeave={() => setHover(null)}
                  className={cn('grid grid-cols-[minmax(0,1fr)_132px_minmax(0,1fr)_88px] items-center gap-x-3 py-[4px] transition-opacity', dim && 'opacity-45')}>
                  <span className="relative h-[20px]">
                    <span className="grad-pos-l absolute inset-y-0 right-0 rounded-l-[5px] transition-[width] duration-700" style={{ width: W(d.bid) }} />
                    <span className="absolute top-1/2 -translate-y-1/2 whitespace-nowrap pr-2 text-[13px] tabular-nums text-[var(--text-secondary)] transition-[right] duration-700" style={{ right: W(d.bid) }}>{usd(d.bid)}</span>
                  </span>
                  <span className="flex items-center justify-center gap-2 text-[14px] font-medium text-[var(--text-primary)]">
                    <CoinIcon symbol={coinOf(m.symbol)} size={18} />{coinOf(m.symbol)}
                  </span>
                  <span className="relative h-[20px]">
                    <span className="grad-neg-r absolute inset-y-0 left-0 rounded-r-[5px] transition-[width] duration-700" style={{ width: W(d.ask) }} />
                    <span className="absolute top-1/2 -translate-y-1/2 whitespace-nowrap pl-2 text-[13px] tabular-nums text-[var(--text-secondary)] transition-[left] duration-700" style={{ left: W(d.ask) }}>{usd(d.ask)}</span>
                  </span>
                  <span className="text-right text-[14px] font-medium tabular-nums text-[var(--text-primary)]">{usd(d.total)}</span>
                </div>
              );
            })}
          </div>
        );
      })}
    </div>
    </>
  );
}

/** Lines by day with each line's last value written at its end, like a research chart. */
function DayLines({ times, series, format, shadeFrom, domain, baseline }: { times: number[]; series: { key: string; label: string; color: string; values: (number | null)[] }[]; format: (v: number) => string; shadeFrom?: number | null; domain?: [number, number]; baseline?: { value: number; label: string } }) {
  const [ref, w] = useWidth<HTMLDivElement>();
  // The hover line follows the mouse freely (like the wallet PnL chart); the readout
  // shows the nearest day's values, and the dots ride the lines at the mouse.
  const [mx, setMx] = useState<number | null>(null);
  const narrow = w < 560;
  const H = narrow ? 260 : 340, padL = narrow ? 46 : 64, padR = narrow ? 70 : 96, padT = 14, padB = 30;
  const all = series.flatMap((s) => s.values.filter((v): v is number => v !== null));
  if (times.length < 2 || !all.length) return <div ref={ref} className="grid h-[200px] place-items-center text-[13px] text-[var(--text-tertiary)]">Not enough days yet.</div>;
  const [lo, hi] = domain ?? [0, Math.max(...all) * 1.1];
  const X = (i: number) => padL + (i / (times.length - 1)) * (w - padL - padR);
  const Y = (v: number) => padT + (1 - (v - lo) / (hi - lo)) * (H - padT - padB);
  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((f) => lo + f * (hi - lo));
  const xEvery = Math.max(1, Math.ceil(times.length / (narrow ? 3 : 6)));
  // End labels, nudged apart so they never sit on top of each other.
  const ends = series.map((s) => { const i = s.values.map((v, k) => (v === null ? -1 : k)).filter((k) => k >= 0).pop(); return { s, v: i === undefined ? null : s.values[i]! }; })
    .filter((e) => e.v !== null).map((e) => ({ ...e, y: Y(e.v as number) })).sort((a, b) => a.y - b.y);
  for (let i = 1; i < ends.length; i++) if (ends[i].y - ends[i - 1].y < 18) ends[i].y = ends[i - 1].y + 18;
  const shadeI = shadeFrom ? times.findIndex((t) => t >= shadeFrom) : -1;
  const plotW = w - padL - padR;
  const f = mx === null ? null : Math.max(0, Math.min(times.length - 1, ((mx - padL) / plotW) * (times.length - 1)));
  const hover = f === null ? null : Math.round(f);
  /** A line's value at a fractional day index, between its two neighbours. */
  const at = (vals: (number | null)[], x: number) => {
    const a = Math.floor(x), b = Math.min(vals.length - 1, a + 1), va = vals[a], vb = vals[b];
    if (va === null || vb === null) return va ?? vb ?? null;
    return va + (vb - va) * (x - a);
  };
  return (
    <div ref={ref} className="relative select-none" onMouseLeave={() => setMx(null)}
      onMouseMove={(e) => { const r = ref.current!.getBoundingClientRect(); const x = e.clientX - r.left; setMx(x >= padL && x <= w - padR ? x : null); }}>
      <svg width={w} height={H} className="block overflow-visible">
        {shadeI > 0 && <rect x={X(shadeI)} y={padT} width={X(times.length - 1) - X(shadeI)} height={H - padT - padB} style={{ fill: 'var(--text-primary)', opacity: 0.05 }} />}
        {yTicks.map((t) => (
          <g key={t}>
            <line x1={padL} x2={w - padR} y1={Y(t)} y2={Y(t)} style={{ stroke: 'var(--border-color)' }} />
            <text x={padL - 8} y={Y(t) + 4} textAnchor="end" fontSize={narrow ? 10 : 12} style={{ fill: 'var(--text-tertiary)' }}>{narrow ? format(t).replace(' bps', '') : format(t)}</text>
          </g>
        ))}
        {times.map((t, i) => (i % xEvery === 0 || i === times.length - 1) && (
          <text key={t} x={X(i)} y={H - 8} textAnchor="middle" fontSize={12} style={{ fill: 'var(--text-tertiary)' }}>{dayLabel(t)}</text>
        ))}
        {baseline && (
          <g>
            <line x1={padL} x2={w - padR} y1={Y(baseline.value)} y2={Y(baseline.value)} strokeDasharray="4 4" style={{ stroke: 'var(--text-tertiary)' }} />
            <text x={padL + 6} y={Y(baseline.value) - 6} fontSize={11} style={{ fill: 'var(--text-tertiary)' }}>{baseline.label}</text>
          </g>
        )}
        {series.map((s) => {
          let d = '';
          s.values.forEach((v, i) => { if (v === null) return; d += `${d ? 'L' : 'M'}${X(i).toFixed(1)},${Y(v).toFixed(1)}`; });
          return <path key={s.key} d={d} fill="none" strokeWidth={2.25} strokeLinejoin="round" strokeLinecap="round" style={{ stroke: s.color }} />;
        })}
        {ends.map((e) => (
          <text key={e.s.key} x={w - padR + 8} y={e.y + 4} fontSize={narrow ? 12 : 14} fontWeight={500} style={{ fill: 'var(--text-primary)' }}>{format(e.v as number)}</text>
        ))}
        {mx !== null && <line x1={mx} x2={mx} y1={padT} y2={H - padB} style={{ stroke: 'var(--text-tertiary)' }} strokeDasharray="3 4" />}
        {mx !== null && f !== null && series.map((s) => { const v = at(s.values, f); return v !== null && <circle key={s.key} cx={mx} cy={Y(v)} r={4} style={{ fill: s.color, stroke: 'var(--bg-base)' }} strokeWidth={2} />; })}
      </svg>
      {hover !== null && mx !== null && (
        <div className="liq-tip pointer-events-none absolute top-2 z-10 min-w-[180px] rounded-lg px-3 py-2 text-[12px]" style={{ left: mx + 16 + 200 > w ? mx - 16 - 200 : mx + 16, transition: 'left 90ms linear' }}>
          <div className="mb-1 text-[11px] text-[var(--text-tertiary)]">{dayLabel(times[hover])}</div>
          {series.map((s) => (
            <div key={s.key} className="flex items-center justify-between gap-4">
              <span className="inline-flex items-center gap-1.5 text-[var(--text-secondary)]"><span className="h-[2px] w-3 rounded-full" style={{ background: s.color }} />{s.label}</span>
              <span className="tabular-nums text-[var(--text-primary)]">{s.values[hover] === null ? '—' : format(s.values[hover]!)}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** Before → after per market, grouped, on a log scale; the label sits right after the gold dot. */
function Dumbbell({ rows, days }: { rows: Slot[]; days: number }) {
  const [box, boxW] = useWidth<HTMLDivElement>();
  const plotW = Math.max(1, boxW - 96);
  const narrow = boxW < 560;
  /** Room for the label to the right of x (0–1)? Otherwise it goes on the left of the pair. */
  const fitsRight = (x: number, label = narrow ? 70 : 140) => x * plotW + 14 + label < plotW;
  const vals = rows.flatMap((r) => [r.before, r.after]).filter((v): v is number => v !== null && v > 0);
  const lo = Math.max(0.05, Math.min(...vals) * 0.8), hi = Math.max(...vals) * 1.6;
  const L = (v: number) => (Math.log(Math.max(lo, v)) - Math.log(lo)) / (Math.log(hi) - Math.log(lo));
  const ticks = [0.1, 0.25, 0.5, 1, 2.5, 5, 10, 25, 50, 100, 250].filter((t) => t >= lo && t <= hi);
  return (
    <div>
      <Legend items={[{ label: `First ${days} days`, color: 'var(--text-tertiary)', shape: 'dot' }, { label: `Last ${days} days`, color: 'var(--accent)', shape: 'dot' }]} />
      {(() => {
        // One stable DOM order; each group header and row is placed by its slot, so
        // switching size slides rows within their group and glides the dots.
        const HEAD = 34, ROW = 28;
        const slots = new Map<string, number>();
        let y = 0;
        const heads: { key: LiquidityGroup; label: string; top: number }[] = [];
        for (const g of GROUPS) {
          const list = rows.filter((r) => r.group === g.key).sort((a, b) => a.order - b.order);
          if (!list.length) continue;
          heads.push({ key: g.key, label: g.label, top: y }); y += HEAD;
          list.forEach((r) => { slots.set(r.symbol, y); y += ROW; });
        }
        const stable = [...rows].sort((a, b) => a.symbol.localeCompare(b.symbol));
        const ease = 'ease-[cubic-bezier(.22,1,.36,1)]';
        return (
          <div ref={box} className="relative transition-[height] duration-500" style={{ height: y }}>
            <div className="pointer-events-none absolute inset-y-0 left-[96px] right-0">
              {ticks.map((t) => <span key={t} className="absolute inset-y-0 w-px bg-[var(--border-color)] opacity-70 transition-[left] duration-700" style={{ left: `${L(t) * 100}%` }} />)}
            </div>
            {heads.map((h) => <div key={h.key} className="absolute inset-x-0 flex items-end pb-1 text-[14px] font-medium text-[var(--text-primary)]" style={{ top: h.top, height: HEAD }}>{h.label}</div>)}
            {stable.map((r) => {
              const has = r.before !== null && r.after !== null;
              const onlyNow = r.before === null && r.after !== null;
              const before = r.before ?? 0, after = r.after ?? 0;
              const better = after <= before;
              const ch = has && before > 0 ? after / before - 1 : null;
              const a = has ? L(Math.min(before, after)) : 0, b = has ? L(Math.max(before, after)) : 0;
              const glide = cn('transition-[left,width,opacity] duration-500', ease);
              return (
                <div key={r.symbol} className="absolute inset-x-0 grid grid-cols-[84px_minmax(0,1fr)] items-center gap-3" style={{ top: slots.get(r.symbol) ?? 0, height: ROW }}>
                  <span className={cn('truncate text-right text-[14px] transition-colors', has || onlyNow ? 'text-[var(--text-secondary)]' : 'text-[var(--text-tertiary)]')}>{coinOf(r.symbol)}</span>
                  <span className="relative h-4">
                    <span className={cn('absolute top-1/2 h-[2px] -translate-y-1/2 bg-[var(--text-tertiary)]', glide)} style={{ left: `${a * 100}%`, width: `${(b - a) * 100}%`, opacity: has ? 0.6 : 0 }} />
                    <span className={cn('absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[var(--text-tertiary)]', glide)} style={{ left: `${has ? L(before) * 100 : 0}%`, opacity: has ? 1 : 0 }} />
                    <span className={cn('absolute top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full', glide)} style={{ left: `${has || onlyNow ? L(after) * 100 : 0}%`, opacity: has || onlyNow ? 1 : 0, background: 'var(--accent)' }} />
                    {has ? (
                      <span className={cn('absolute top-1/2 whitespace-nowrap text-[14px] tabular-nums', glide)}
                        style={fitsRight(b) ? { left: `${b * 100}%`, transform: 'translate(12px, -50%)' } : { left: `${a * 100}%`, transform: 'translate(calc(-100% - 12px), -50%)' }}>
                        <span className="font-medium text-[var(--text-primary)]">{narrow ? bpsN(after) : bps(after)}</span>
                        <span className="ml-2 hidden font-medium sm:inline" style={{ color: better ? 'var(--pos)' : 'var(--neg)' }}>{pct(ch)}</span>
                      </span>
                    ) : onlyNow ? (
                      <span className={cn('absolute top-1/2 whitespace-nowrap text-[14px] tabular-nums', glide)} style={{ left: `${L(after) * 100}%`, transform: fitsRight(L(after), narrow ? 70 : 330) ? 'translate(14px, -50%)' : 'translate(calc(-100% - 14px), -50%)' }}>
                        <span className="font-medium text-[var(--text-primary)]">{narrow ? bpsN(after) : bps(after)}</span>
                        <span className="ml-2 hidden text-[13px] text-[var(--text-tertiary)] sm:inline">no book this size in the first {days} days</span>
                      </span>
                    ) : <span className="absolute left-0 top-1/2 -translate-y-1/2 whitespace-nowrap text-[13px] text-[var(--text-tertiary)]">Not enough book at this size</span>}
                  </span>
                </div>
              );
            })}
          </div>
        );
      })()}
      <div className="mt-2 grid grid-cols-[84px_minmax(0,1fr)] gap-3 text-[12px] text-[var(--text-tertiary)]">
        <span />
        <span className="relative h-4">{ticks.map((t) => <span key={t} className="absolute -translate-x-1/2 tabular-nums transition-[left] duration-700" style={{ left: `${L(t) * 100}%` }}>{t}</span>)}</span>
      </div>
    </div>
  );
}

/** Per group: depth at every distance now (and the first week, once there's band history to compare). */
function GroupBands({ markets, daily, win }: { markets: LiquidityMarket[]; daily: LiquidityDay[]; win: ReturnType<typeof windows> }) {
  const groups = GROUPS.filter((g) => markets.some((m) => m.group === g.key && m.depth));
  const now = (g: LiquidityGroup, b: DepthBand) => markets.filter((m) => m.group === g && m.depth).reduce((t, m) => t + m.depth![b].total, 0);
  const earlier = (g: LiquidityGroup, b: DepthBand) => {
    if (!win) return null;
    const key = `d${b}` as 'd10' | 'd25' | 'd50' | 'd100';
    const rows = daily.filter((d) => d.group === g && d.day >= win.early[0] && d.day < win.early[1] && d[key] !== null);
    if (rows.length < 3) return null;
    const perDay = new Map<number, number>();
    rows.forEach((r) => perDay.set(r.day, (perDay.get(r.day) ?? 0) + (r[key] as number)));
    return avg([...perDay.values()]);
  };
  return (
    <div className="grid gap-4 md:grid-cols-3">
      {groups.map((g) => {
        const vals = BANDS.map((b) => ({ b, now: now(g.key, b), before: earlier(g.key, b) }));
        const max = Math.max(1, ...vals.flatMap((v) => [v.now, v.before ?? 0]));
        return (
          <div key={g.key} className="rounded-2xl border border-[var(--border-color)] p-5">
            <div className="mb-5 text-[17px] font-medium text-[var(--text-primary)]">{g.label}</div>
            <div className="space-y-4">
              {vals.map((v) => (
                <div key={v.b} className="grid grid-cols-[58px_minmax(0,1fr)] items-center gap-3">
                  <span className="text-[13px] text-[var(--text-tertiary)]">±{v.b}bp</span>
                  <span className="space-y-1">
                    {v.before !== null && (
                      <span className="flex items-center gap-2"><span className="h-3 rounded-[3px] bg-[var(--text-tertiary)] opacity-50" style={{ width: `${(v.before / max) * 62}%` }} /><span className="text-[13px] tabular-nums text-[var(--text-tertiary)]">{usd(v.before)}</span></span>
                    )}
                    <span className="flex items-center gap-2">
                      <span className="h-[18px] rounded-[4px]" style={{ width: `${Math.max(1, (v.now / max) * 62)}%`, background: g.color }} />
                      <span className="text-[14px] font-medium tabular-nums text-[var(--text-primary)]">{usd(v.now)}</span>
                      {v.before !== null && v.before > 0 && <span className="text-[13px] font-medium tabular-nums" style={{ color: v.now >= v.before ? 'var(--pos)' : 'var(--neg)' }}>{pct(v.now / v.before - 1)}</span>}
                    </span>
                  </span>
                </div>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** Cost to trade $100K by UTC hour, per group, against the group's own average: when is BULK deepest. */
function HourMap({ byHour, groups }: { byHour: LiquidityOverview['byHour']; groups: LiquidityGroup[] }) {
  const [hover, setHover] = useState<{ g: LiquidityGroup; h: number } | null>(null);
  const rows = groups.map((g) => {
    const per = Array.from({ length: 24 }, (_, h) => median(byHour.filter((r) => r.group === g && r.hour === h).map((r) => realCost(r.c100k))));
    const mean = avg(per);
    const vals = per.filter((v): v is number => v !== null);
    const lo = vals.length ? Math.min(...vals) : 0, hi = vals.length ? Math.max(...vals) : 0;
    const best = per.reduce<number | null>((b, v, h) => (v !== null && (b === null || v < (per[b] as number)) ? h : b), null);
    return { g, per, mean, best, lo, hi };
  }).filter((r) => r.mean !== null);
  const nowH = new Date().getUTCHours();
  return (
    <div>
      <div>
        <div className="grid grid-cols-[52px_repeat(24,minmax(0,1fr))] gap-[2px] pb-2 text-[11px] text-[var(--text-tertiary)] sm:grid-cols-[140px_repeat(24,minmax(0,1fr))] sm:gap-1 sm:text-[12px]">
          <span />{Array.from({ length: 24 }, (_, h) => <span key={h} className={cn('text-center tabular-nums', h === nowH && 'font-medium text-[var(--text-primary)]')}>{h % 6 === 0 ? String(h).padStart(2, '0') : <span className="hidden sm:inline">{h % 3 === 0 ? String(h).padStart(2, '0') : ''}</span>}</span>)}
        </div>
        {rows.map((r) => (
          <div key={r.g} className="grid grid-cols-[52px_repeat(24,minmax(0,1fr))] items-center gap-[2px] py-[2px] sm:grid-cols-[140px_repeat(24,minmax(0,1fr))] sm:gap-1 sm:py-[3px]">
            <span className="truncate pr-1 text-[12px] text-[var(--text-primary)] sm:pr-2 sm:text-[14px]"><span className="sm:hidden">{GROUP[r.g].label.split(' ')[0]}</span><span className="hidden sm:inline">{GROUP[r.g].label}</span></span>
            {r.per.map((v, h) => {
              // Within the row: its cheapest hour is brightest, its costliest darkest.
              const rel = v !== null && r.hi > r.lo ? (r.hi - v) / (r.hi - r.lo) : v !== null ? 1 : null;
              const on = hover?.g === r.g && hover.h === h;
              return (
                <span key={h} onMouseEnter={() => setHover({ g: r.g, h })} onMouseLeave={() => setHover(null)}
                  onClick={() => setHover({ g: r.g, h })}
                  className={cn('relative h-8 rounded-[3px] transition-transform sm:h-10 sm:rounded-[5px]', on && 'z-10 scale-110 ring-1 ring-[var(--text-primary)]', h === r.best && 'max-sm:ring-1 max-sm:ring-[var(--text-primary)]')}
                  style={{ background: rel === null ? 'var(--bg-muted)' : `color-mix(in srgb, var(--accent) ${Math.round(12 + rel * 80)}%, var(--bg-muted))` }}>
                  {h === r.best && <span className="absolute inset-0 hidden items-center justify-center text-[11px] font-medium leading-none text-[var(--bg-base)] sm:flex">best</span>}
                </span>
              );
            })}
          </div>
        ))}
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[12px] text-[var(--text-tertiary)]">
          <span className="inline-flex items-center gap-2">
            Costlier
            <span className="h-2 w-32 rounded-full" style={{ background: 'linear-gradient(90deg, color-mix(in srgb, var(--accent) 12%, var(--bg-muted)), color-mix(in srgb, var(--accent) 92%, var(--bg-muted)))' }} />
            Cheaper, deeper
          </span>
          <span className="w-full tabular-nums text-[var(--text-secondary)] sm:w-auto">
            {hover ? (() => { const r = rows.find((x) => x.g === hover.g); const v = r?.per[hover.h] ?? null; return `${GROUP[hover.g].label} at ${String(hover.h).padStart(2, '0')}:00 UTC: ${bps(v)} to trade $100K (its average ${bps(r?.mean ?? null)})`; })() : 'Hover or tap a cell for the figure. The marked cell is each group\'s cheapest hour.'}
          </span>
        </div>
      </div>
    </div>
  );
}

const SESSIONS = [
  { key: 'open', label: 'US market hours', hint: 'Mon–Fri, 9:30–16:00 New York' },
  { key: 'night', label: 'Weeknights', hint: 'Mon–Fri, outside those hours' },
  { key: 'weekend', label: 'Weekends', hint: 'Saturday and Sunday' },
] as const;
type SessionKey = (typeof SESSIONS)[number]['key'];

/** Cost to trade $100K by session: three headline figures, then one row per market. */
function SessionView({ rows }: { rows: LiquidityOverview['bySession'] }) {
  const symbols = [...new Set(rows.map((r) => r.symbol))];
  const per = symbols.map((symbol) => {
    const v = Object.fromEntries(SESSIONS.map((x) => [x.key, rows.find((r) => r.symbol === symbol && r.session === x.key)?.c100k ?? null])) as Record<SessionKey, number | null>;
    const vals = Object.values(v).filter((n): n is number => n !== null);
    const best = vals.length ? (SESSIONS.find((x) => v[x.key] === Math.min(...vals))?.key ?? null) : null;
    return { symbol, v, best, max: vals.length ? Math.max(...vals) : 1 };
  }).filter((m) => m.best !== null).sort((a, b) => (a.v.open ?? 99) - (b.v.open ?? 99));
  const head = Object.fromEntries(SESSIONS.map((x) => [x.key, median(per.map((m) => m.v[x.key]))])) as Record<SessionKey, number | null>;
  const headVals = SESSIONS.map((x) => head[x.key]).filter((n): n is number => n !== null);
  const cheapest = headVals.length ? SESSIONS.find((x) => head[x.key] === Math.min(...headVals))?.key : null;
  if (!per.length) return <p className="py-12 text-center text-[14px] text-[var(--text-tertiary)]">Not enough history yet.</p>;
  return (
    <div>
      <div className="grid gap-6 sm:grid-cols-3">
        {SESSIONS.map((x) => (
          <div key={x.key} className={cn('border-l-2 pl-4', cheapest === x.key ? 'border-[var(--accent)]' : 'border-[var(--border-color)]')}>
            <div className="text-[14px] text-[var(--text-secondary)]">{x.label}</div>
            <div className="mt-1 text-[34px] font-medium leading-tight tabular-nums tracking-tight text-[var(--text-primary)]">{head[x.key] === null ? '—' : bps(head[x.key])}</div>
            <div className="mt-1 text-[12px] text-[var(--text-tertiary)]">{x.hint}{cheapest === x.key ? ', the cheapest' : ''}</div>
          </div>
        ))}
      </div>
      <div className="mt-10">
        <div className="grid grid-cols-[64px_repeat(3,minmax(0,1fr))] gap-3 border-b border-[var(--border-color)] pb-2.5 text-[12px] text-[var(--text-tertiary)] sm:grid-cols-[110px_repeat(3,minmax(0,1fr))] sm:gap-6">
          <span>Market</span>{SESSIONS.map((x) => <span key={x.key} className="truncate">{x.label}</span>)}
        </div>
        {per.map((m) => (
          <div key={m.symbol} className="grid grid-cols-[64px_repeat(3,minmax(0,1fr))] items-center gap-3 border-b border-[var(--border-color)] py-2.5 sm:grid-cols-[110px_repeat(3,minmax(0,1fr))] sm:gap-6">
            <span className="flex items-center gap-2 text-[14px] font-medium text-[var(--text-primary)]"><CoinIcon symbol={coinOf(m.symbol)} size={16} />{coinOf(m.symbol)}</span>
            {SESSIONS.map((x) => {
              const v = m.v[x.key];
              const best = m.best === x.key;
              return (
                <span key={x.key} className="min-w-0">
                  <span className={cn('block text-[14px] tabular-nums', best ? 'font-medium text-[var(--text-primary)]' : 'text-[var(--text-secondary)]')}>{v === null ? '—' : bpsN(v)}</span>
                  <span className="mt-1 block h-1.5 overflow-hidden rounded-full bg-[var(--bg-muted)]">
                    <span className="block h-full rounded-full transition-[width] duration-700" style={{ width: `${v === null ? 0 : (v / m.max) * 100}%`, background: best ? 'var(--accent)' : 'var(--text-tertiary)' }} />
                  </span>
                </span>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}

type SortKey = 'symbol' | 'spread' | 'd10' | 'd25' | 'd100' | 'bid' | 'c10k' | 'c100k' | 'c1m' | 'change';

export default function LiquidityPage() {
  const [data, setData] = useState<LiquidityOverview | null>(null);
  const [failed, setFailed] = useState(false);
  const [band, setBand] = useState<DepthBand>('25');
  const [size, setSize] = useState<SizeKey>('c100k');
  const [trend, setTrend] = useState<'cost' | 'spread' | 'depth'>('cost');
  const [sort, setSort] = useState<{ k: SortKey; dir: 1 | -1 }>({ k: 'd25', dir: -1 });
  // Each block has its own All · Crypto · TradFi, kept here by block name.
  const [cls, setCls] = useState<Record<string, AssetClass>>({});
  const clsOf = (k: string): AssetClass => cls[k] ?? 'all';
  const inCls = (k: string) => (sym: string) => inAssetClass(coinOf(sym), clsOf(k));
  const switchFor = (k: string) => <ClassSwitch value={clsOf(k)} onChange={(v) => setCls((c) => ({ ...c, [k]: v }))} />;

  useEffect(() => {
    let alive = true;
    const load = () => analytics.getLiquidityOverview(30).then((d) => { if (alive) { setData(d); setFailed(false); } }).catch(() => { if (alive) setFailed(true); });
    load();
    const t = window.setInterval(load, 2 * 60_000);
    return () => { alive = false; window.clearInterval(t); };
  }, []);

  const markets = useMemo(() => data?.markets ?? [], [data]);
  const daily = useMemo(() => data?.daily ?? [], [data]);
  const byHour = useMemo(() => data?.byHour ?? [], [data]);
  const groupsIn = (list: { group: LiquidityGroup }[]) => GROUPS.map((g) => g.key).filter((g) => list.some((m) => m.group === g));
  const groups = groupsIn(markets);
  const win = data ? windows(data.coverage) : null;
  const sizeLabel = SIZES.find(([k]) => k === size)![1];

  // Before → after for every size at once, so switching size only moves dots.
  const changeBy = useMemo(() => {
    const out = {} as Record<SizeKey, Map<string, { symbol: string; group: LiquidityGroup; before: number | null; after: number | null }>>;
    for (const [k] of SIZES) {
      out[k] = new Map();
      if (!win) continue;
      for (const m of markets) {
        const rows = daily.filter((d) => d.symbol === m.symbol);
        // The typical day of each window (median), so a few thin hours don't stand for the week.
        const before = median(rows.filter((d) => d.day >= win.early[0] - DAY && d.day < win.early[1]).map((d) => realCost(d[k])));
        const after = median(rows.filter((d) => d.day >= win.late[0] - DAY).map((d) => realCost(d[k])));
        if (before !== null || after !== null) out[k].set(m.symbol, { symbol: m.symbol, group: m.group, before, after });
      }
    }
    return out;
  }, [markets, daily, win]);
  const changeAny = changeBy[size];
  // Markets with both windows at this size: the ones a before → after can be said about.
  const changes: Change[] = useMemo(() => [...changeAny.values()].filter((c): c is Change => c.before !== null && c.after !== null), [changeAny]);
  const changeOf = useMemo(() => new Map(changes.map((c) => [c.symbol, c])), [changes]);
  /** One row per market of the block (whatever the size), in a fixed order: its $100K cost now. */
  const slotsFor = (k: string): Slot[] => markets
    .filter((m) => inCls(k)(m.symbol) && changeBy.c100k.get(m.symbol)?.after != null)
    .map((m) => { const c = changeAny.get(m.symbol); return { symbol: m.symbol, group: m.group, before: c?.before ?? null, after: c?.after ?? null, order: changeBy.c100k.get(m.symbol)!.after! }; });

  const dayCls = clsOf('day');
  const trendSeries = useMemo(() => {
    const dailyIn = daily.filter((d) => inAssetClass(coinOf(d.symbol), dayCls));
    const days = [...new Set(dailyIn.map((d) => d.day))].sort((a, b) => a - b);
    const pick = (d: LiquidityDay) => (trend === 'cost' ? realCost(d.c100k) : trend === 'spread' ? d.spread : (d[`d${band}` as 'd25'] ?? null));
    const series = groupsIn(dailyIn).map((g) => ({
      key: g, label: GROUP[g].label, color: GROUP[g].color,
      values: days.map((day) => {
        const rows = dailyIn.filter((d) => d.day === day && d.group === g);
        if (trend === 'depth') { const v = rows.map(pick).filter((x): x is number => x !== null); return v.length ? v.reduce((a, b) => a + b, 0) : null; }
        return median(rows.map(pick));
      }),
    }));
    return { times: days, series };
  }, [daily, dayCls, trend, band]); // eslint-disable-line react-hooks/exhaustive-deps

  const costSpark = useMemo(() => {
    const m = new Map<string, number[]>();
    for (const d of daily) { const v = realCost(d.c100k); if (v !== null) { if (!m.has(d.symbol)) m.set(d.symbol, []); m.get(d.symbol)!.push(v); } }
    return m;
  }, [daily]);

  const [sessGroup, setSessGroup] = useState<LiquidityGroup>('stocks');
  // Which way the books lean: bids' share of the ±2% depth, per group per day.
  const leanCls = clsOf('lean');
  const lean = useMemo(() => {
    const dailyIn = daily.filter((d) => inAssetClass(coinOf(d.symbol), leanCls) && d.bid2 !== null && d.ask2 !== null);
    const days = [...new Set(dailyIn.map((d) => d.day))].sort((a, b) => a - b);
    const series = groupsIn(dailyIn).map((g) => ({
      key: g, label: GROUP[g].label, color: GROUP[g].color,
      values: days.map((day) => {
        const rows = dailyIn.filter((d) => d.day === day && d.group === g);
        const b = rows.reduce((t, d) => t + (d.bid2 ?? 0), 0), a = rows.reduce((t, d) => t + (d.ask2 ?? 0), 0);
        return b + a > 0 ? b / (b + a) : null;
      }),
    }));
    const all = series.flatMap((x) => x.values).filter((v): v is number => v !== null);
    const d = all.length ? Math.max(0.03, ...all.map((v) => Math.abs(v - 0.5))) + 0.01 : 0.05;
    return { times: days, series, domain: [0.5 - d, 0.5 + d] as [number, number] };
  }, [daily, leanCls]); // eslint-disable-line react-hooks/exhaustive-deps
  const tableCls = clsOf('table');
  const tableRows = useMemo(() => {
    const val = (m: LiquidityMarket, k: SortKey): number | string | null => {
      switch (k) {
        case 'symbol': return coinOf(m.symbol);
        case 'spread': return m.spread;
        case 'd10': case 'd25': case 'd100': return m.depth ? m.depth[k.slice(1) as DepthBand].total : null;
        case 'bid': return m.depth && m.depth['25'].total > 0 ? m.depth['25'].bid / m.depth['25'].total : null;
        case 'c10k': case 'c100k': case 'c1m': return realCost(m[k]);
        case 'change': { const c = changeOf.get(m.symbol); return c && c.before > 0 ? c.after / c.before - 1 : null; }
      }
    };
    return markets.filter((m) => inAssetClass(coinOf(m.symbol), tableCls)).sort((a, b) => {
      const x = val(a, sort.k), y = val(b, sort.k);
      if (x === null) return 1; if (y === null) return -1;
      return (typeof x === 'string' ? x.localeCompare(String(y)) : x - (y as number)) * sort.dir;
    });
  }, [markets, sort, changeOf, tableCls]);

  // Headline figures.
  const totalBand = markets.reduce((t, m) => t + (m.depth?.[band].total ?? 0), 0);
  const medBefore = median(changes.map((c) => c.before)), medAfter = median(changes.map((c) => c.after));
  const improved = changes.filter((c) => c.after < c.before).length;
  const byGroup = groups.map((g) => ({ g, v: markets.filter((m) => m.group === g).reduce((t, m) => t + (m.depth?.[band].total ?? 0), 0) }));
  const firstDay = data?.coverage.first ? dayLabel(data.coverage.first) : '—';
  const lastDay = data?.coverage.last ? dayLabel(data.coverage.last) : '—';
  const groupBest = groups.map((g) => {
    const list = changes.filter((c) => c.group === g);
    return { g, before: median(list.map((c) => c.before)), after: median(list.map((c) => c.after)) };
  });

  const th = (k: SortKey, label: string, cls = 'text-right') => (
    <button type="button" onClick={() => setSort((s) => ({ k, dir: s.k === k ? (s.dir === 1 ? -1 : 1) : k === 'symbol' || k.startsWith('c') || k === 'spread' || k === 'change' ? 1 : -1 }))}
      className={cn('whitespace-nowrap transition-colors hover:text-[var(--text-primary)]', cls, sort.k === k && 'text-[var(--text-primary)]')}>
      {label}{sort.k === k ? (sort.dir === 1 ? ' ↑' : ' ↓') : ''}
    </button>
  );
  const sizeToggle = <Toggle value={size} onChange={setSize} options={COMPARE_SIZES} />;
  const bandToggle = <Toggle value={band} onChange={setBand} options={BANDS.map((b) => [b, `±${b}bp`] as const)} />;

  return (
    <div className="mx-auto w-full max-w-[1280px] px-4 py-6 md:px-8 md:py-10">
      {/* Masthead */}
      <header className="mb-8">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
          <div className="max-w-[760px]">
            <h1 className="text-[32px] font-medium leading-[1.1] tracking-tight text-[var(--text-primary)] md:text-[42px]">
              How deep are BULK&apos;s books?
              <span className="ml-2 inline-block align-middle"><InfoTip label="About liquidity" width={360}>
                Depth is the money resting in BULK&apos;s order books close to the price: within ±10bp (0.1%), ±25bp, ±50bp or ±100bp (1%) of the mid, bids and asks together.
                It is counted level by level from BULK&apos;s complete live order book, which we rebuild from BULK&apos;s public feed.
                Cost to trade is buying a size and selling it back straight away, against the mid, in basis points. Recorded every 5 minutes.
              </InfoTip></span>
            </h1>
            <p className="mt-3 text-[16px] leading-relaxed text-[var(--text-secondary)]">
              Order-book depth near the price, what it costs to trade size, and how both have moved since {firstDay}. Live, from BULK&apos;s own book.
            </p>
          </div>
        </div>
        {data && markets.length > 0 && (
          <div className="mt-8 grid grid-cols-2 gap-y-6 border-t border-[var(--border-color)] pt-6 lg:grid-cols-4">
            {(() => {
              const c100 = [...changeBy.c100k.values()].filter((c) => c.before !== null && c.after !== null) as Change[];
              const b = median(c100.map((c) => c.before)), a = median(c100.map((c) => c.after));
              const deepest = [...markets].filter((m) => m.depth).sort((x, y) => y.depth!['25'].total - x.depth!['25'].total)[0];
              return [
                ['Depth within ±25bp', usd(markets.reduce((t, m) => t + (m.depth?.['25'].total ?? 0), 0)), `${markets.length} markets, both sides`],
                ['Cost to trade $100K', bps(median(markets.map((m) => realCost(m.c100k)))), 'Median market, buy and sell back'],
                [`Cheaper to trade than ${win ? `the first ${win.days} days` : 'before'}`, c100.length ? `${c100.filter((c) => c.after < c.before).length} of ${c100.length}` : '—', b !== null && a !== null ? `$100K, median from ${bpsN(b)} to ${bpsN(a)} bps` : '$100K'],
                ['Deepest book', deepest ? `${coinOf(deepest.symbol)} ${usd(deepest.depth!['25'].total)}` : '—', 'Within ±25bp'],
              ];
            })().map(([k, v, h], i) => (
              <div key={k} className={cn('min-w-0 px-0 lg:px-6', i % 2 === 1 && 'pl-6', i > 0 && 'lg:border-l lg:border-[var(--border-color)]', i % 2 === 1 && 'max-lg:border-l max-lg:border-[var(--border-color)]', i === 0 && 'lg:pl-0')}>
                <div className="text-[13px] leading-snug text-[var(--text-secondary)] lg:truncate">{k}</div>
                <div className="mt-1 text-[24px] font-medium leading-tight tabular-nums tracking-tight text-[var(--text-primary)] md:text-[28px] lg:truncate">{v}</div>
                <div className="mt-1 text-[12px] leading-snug text-[var(--text-tertiary)] lg:truncate">{h}</div>
              </div>
            ))}
          </div>
        )}
      </header>

      {!data ? (
        failed ? <div className="py-20 text-center text-[14px] text-[var(--text-tertiary)]">Couldn&apos;t load liquidity right now. It retries every two minutes.</div>
          : <div className="h-[520px] animate-pulse rounded-2xl bg-[var(--bg-muted)]" />
      ) : markets.length === 0 ? (
        <div className="py-20 text-center text-[14px] text-[var(--text-tertiary)]">No markets in this view.</div>
      ) : (
        <>
          {/* Hidden for now: venue cost comparison (SlippageCalc) and execution quality (ExecutionQuality). */}

          {changes.length > 0 && win && (
            <Section eyebrow="Cost to trade"
              title={`Trading ${sizeLabel}: change by market`}
              lead={<>The first {win.days} days against the last {win.days}. Median market: from <b>{bps(medBefore)}</b> to <b>{bps(medAfter)}</b>{medBefore && medAfter ? <> (<b>{pct(medAfter / medBefore - 1)}</b>)</> : null}. <b>{improved} of {changes.length}</b> markets got cheaper to trade.</>}
              right={<Controls>{switchFor('change')}{sizeToggle}</Controls>}
              note={<>Buying the size and selling it back straight away, average fill against the mid, in basis points; lower is cheaper. Each window is its typical day. Recorded every 5 minutes from {firstDay}. Markets listed late in November start from their first, thinner days, so their drop is partly a new book filling in.</>}>
              <Legend items={groupLegend(groupsIn(slotsFor('change')))} />
              <ChangeBars rows={slotsFor('change')} />
            </Section>
          )}

          <Section eyebrow="Order book depth"
            title={`Depth within ±${band}bp of mid, by market`}
            lead={<>Both sides of the book, right now. All {markets.length} markets: <b>{usd(totalBand)}</b>{byGroup.length > 1 && <>: {byGroup.map((x, i) => <span key={x.g}>{i ? ', ' : ''}{GROUP[x.g].label} <b>{usd(x.v)}</b></span>)}</>}.</>}
            right={<Controls>{switchFor('depth')}{bandToggle}</Controls>}
            note={<>Every resting order within {band}bp of the mid, counted level by level from BULK&apos;s complete live book. Bids grow left, asks right, on one scale for every market.</>}>
            <Legend items={[{ label: 'Bids', color: 'var(--pos)' }, { label: 'Asks', color: 'var(--neg)' }]} />
            <DepthBars markets={markets.filter((m) => inCls('depth')(m.symbol))} band={band} />
          </Section>

          <Section eyebrow="By day"
            title={trend === 'cost' ? 'Cost to trade $100K, day by day' : trend === 'spread' ? 'Spread, day by day' : `Depth within ±${band}bp, day by day`}
            lead={trend === 'cost'
              ? <>The median market in each group. {groupBest.filter((x) => x.before && x.after).map((x, i) => <span key={x.g}>{i ? ', ' : ''}{GROUP[x.g].label} from <b>{bpsN(x.before!)}</b> to <b>{bpsN(x.after!)} bps</b></span>)}.</>
              : trend === 'spread' ? <>The median market in each group, daily average spread.</> : <>Each group&apos;s depth summed over its markets, daily average.</>}
            right={<Controls>{switchFor('day')}<Toggle value={trend} onChange={setTrend} options={[['cost', 'Cost $100K'], ['spread', 'Spread'], ['depth', `Depth ±${band}bp`]] as const} /></Controls>}
            note={<>Days in UTC, {firstDay} to {lastDay}. The shaded area is the last {win?.days ?? 7} days. {trend === 'depth' ? 'Depth by distance is recorded from the day this view launched.' : ''}</>}>
            <Legend items={trendSeries.series.map((x) => ({ label: x.label, color: x.color, shape: 'line' as const }))} />
            {trend === 'depth' && (!data.coverage.firstBands || trendSeries.times.filter((t) => t >= data.coverage.firstBands! - DAY).length < 2) ? (
              <p className="py-16 text-center text-[14px] text-[var(--text-tertiary)]">Depth by distance is recorded from {data.coverage.firstBands ? dayLabel(data.coverage.firstBands) : 'now on'}; the daily line fills in from there. Cost and spread already reach back to {firstDay}.</p>
            ) : (
              <DayLines times={trendSeries.times} series={trendSeries.series} shadeFrom={win?.late[0] ?? null}
                format={(v) => (trend === 'depth' ? usd(v) : `${bpsN(v)}${trend === 'cost' ? ' bps' : ''}`)} />
            )}
          </Section>

          <Section title="Which way are the books leaning?"
            lead={<>Bids&apos; share of the money resting near the price, day by day. Above the line, more is waiting to buy than to sell{lean.series.length ? <>; latest: {lean.series.map((x, i) => { const v = [...x.values].reverse().find((n) => n !== null); return <span key={x.key}>{i ? ', ' : ''}{x.label} <b>{v == null ? '—' : `${Math.round(v * 100)}% bids`}</b></span>; })}</> : null}.</>}
            right={switchFor('lean')}
            note={<>Daily average of the resting bids and asks within 2% of the mid, added up over each group&apos;s markets; 50% means the two sides hold the same. Before mid-December this counts the top 20 levels of each book, after it the whole book. A lean shows where resting orders sit, not where the price goes.</>}>
            <Legend items={lean.series.map((x) => ({ label: x.label, color: x.color, shape: 'line' as const }))} />
            <DayLines times={lean.times} series={lean.series} domain={lean.domain} baseline={{ value: 0.5, label: 'Even' }}
              format={(v) => `${(v * 100).toFixed(1)}%`} />
          </Section>

          {changes.length > 0 && win && (
            <Section eyebrow="Before and after"
              title={`Cost to trade ${sizeLabel}, by market`}
              lead={<>A typical day in the first {win.days} days we recorded against a typical day in the last {win.days}.</>}
              note={<>Grey dot: the first {win.days} days. Gold dot: the last {win.days}. The scale is logarithmic so a 1 bps market and a 100 bps one both read clearly.</>}
              right={<Controls>{switchFor('dumb')}{sizeToggle}</Controls>}>
              <Dumbbell rows={slotsFor('dumb')} days={win.days} />
            </Section>
          )}

          <Section eyebrow="Distance from mid"
            title="Every group, at each distance from the mid"
            lead={<>How much rests within ±10, ±25, ±50 and ±100bp, bids and asks together, right now.</>}
            right={switchFor('groups')}
            note={<>Once a week of distance history is recorded, each row also shows the first week in grey.</>}>
            <GroupBands markets={markets.filter((m) => inCls('groups')(m.symbol))} daily={daily.filter((d) => inCls('groups')(d.symbol))} win={win} />
          </Section>

          <Section eyebrow="Time of day"
            title="When is BULK deepest?"
            lead={<>Cost to trade $100K by hour of day over the last 14 days. In each row, the brightest hour is that group&apos;s cheapest and the darkest its most expensive.</>}
            right={switchFor('hour')}
            note={<>The median market in each group, in UTC. &ldquo;best&rdquo; marks each group&apos;s cheapest hour.</>}>
            <HourMap byHour={byHour.filter((r) => inCls('hour')(r.symbol))} groups={groupsIn(byHour.filter((r) => inCls('hour')(r.symbol)))} />
          </Section>

          <Section title="Around the clock"
            lead={<>BULK&apos;s stock markets trade 24/7, also when Wall Street is shut. The cost to trade $100K during US market hours, on weeknights and over weekends, last 14 days.</>}
            right={<Toggle value={sessGroup} onChange={setSessGroup} options={GROUPS.filter((g) => (data.bySession ?? []).some((r) => r.group === g.key)).map((g) => [g.key, g.label] as const)} />}
            note={<>Each figure is the typical (median) 5-minute reading in that session, buying $100K and selling it back. Sessions are in New York time: US market hours are Monday to Friday 9:30 to 16:00, weeknights the rest of Monday to Friday, weekends Saturday and Sunday. US holidays count as weekdays. In each row, the cheapest session is in gold.</>}>
            <SessionView rows={(data.bySession ?? []).filter((r) => r.group === sessGroup)} />
          </Section>

          <Section eyebrow="Every market" title="All markets, side by side" right={switchFor('table')} lead={<>Sort by any column. Spread and cost are bps; depth is both sides of the book.</>}>
            <div className="-mx-4 overflow-x-auto md:mx-0">
              <table className="w-full min-w-[1040px] text-[14px] tabular-nums">
                <thead>
                  <tr className="border-y border-[var(--border-color)] text-[12px] text-[var(--text-tertiary)]">
                    <th className="px-3 py-3 text-left font-normal">{th('symbol', 'Market', 'text-left')}</th>
                    <th className="px-3 py-3 text-right font-normal">{th('spread', 'Spread')}</th>
                    <th className="px-3 py-3 text-right font-normal">{th('d10', '±10bp')}</th>
                    <th className="px-3 py-3 text-right font-normal">{th('d25', '±25bp')}</th>
                    <th className="px-3 py-3 text-right font-normal">{th('d100', '±100bp')}</th>
                    <th className="px-3 py-3 text-right font-normal">{th('bid', 'Bid share')}</th>
                    <th className="px-3 py-3 text-right font-normal">{th('c10k', 'Cost $10K')}</th>
                    <th className="px-3 py-3 text-right font-normal">{th('c100k', 'Cost $100K')}</th>
                    <th className="px-3 py-3 text-right font-normal">{th('c1m', 'Cost $1M')}</th>
                    <th className="px-3 py-3 text-right font-normal">{th('change', `${sizeLabel} change`)}</th>
                    <th className="px-3 py-3 text-right font-normal">$100K cost, daily</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-color)]">
                  {tableRows.map((m) => {
                    const c = changeOf.get(m.symbol);
                    const ch = c && c.before > 0 ? c.after / c.before - 1 : null;
                    const share = m.depth && m.depth['25'].total > 0 ? m.depth['25'].bid / m.depth['25'].total : null;
                    const spark = costSpark.get(m.symbol) ?? [];
                    const notEnough = <span className="text-[12px] font-normal text-[var(--text-tertiary)]">Not enough book</span>;
                    return (
                      <tr key={m.symbol} className="font-medium transition-colors hover:bg-[var(--bg-muted)]">
                        <td className="px-3 py-3">
                          <span className="flex items-center gap-2.5">
                            <span aria-hidden className="h-4 w-[3px] rounded-full" style={{ background: GROUP[m.group].color }} />
                            <CoinIcon symbol={coinOf(m.symbol)} size={20} />
                            <span className="whitespace-nowrap text-[var(--text-primary)]">{coinOf(m.symbol)}<span className="hidden sm:inline">-USD</span></span>
                          </span>
                        </td>
                        <td className="px-3 py-3 text-right text-[var(--text-secondary)]">{m.spread === null ? '—' : bpsN(m.spread)}</td>
                        <td className="px-3 py-3 text-right text-[var(--text-primary)]">{usd(m.depth?.['10'].total)}</td>
                        <td className="px-3 py-3 text-right text-[var(--text-primary)]">{usd(m.depth?.['25'].total)}</td>
                        <td className="px-3 py-3 text-right text-[var(--text-primary)]">{usd(m.depth?.['100'].total)}</td>
                        <td className="px-3 py-3 text-right text-[var(--text-secondary)]">{share === null ? '—' : `${Math.round(share * 100)}%`}</td>
                        <td className="px-3 py-3 text-right text-[var(--text-secondary)]">{realCost(m.c10k) === null ? notEnough : bpsN(m.c10k!)}</td>
                        <td className="px-3 py-3 text-right text-[var(--text-primary)]">{realCost(m.c100k) === null ? notEnough : bpsN(m.c100k!)}</td>
                        <td className="px-3 py-3 text-right text-[var(--text-secondary)]">{realCost(m.c1m) === null ? notEnough : bpsN(m.c1m!)}</td>
                        <td className="px-3 py-3 text-right" style={{ color: ch === null ? undefined : ch <= 0 ? 'var(--pos)' : 'var(--neg)' }}>{pct(ch)}</td>
                        <td className="px-3 py-3"><span className="ml-auto block h-6 w-28">{spark.length > 1 && <Sparkline data={spark} height={24} color="var(--text-secondary)" className="h-full w-full" />}</span></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Section>
        </>
      )}
    </div>
  );
}
