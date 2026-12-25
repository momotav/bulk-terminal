'use client';

import { LazySection } from '@/components/LazySection';
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  Customized,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { LiquidityCard } from '@/components/orderbook/LiquidityCard';
import { LiquidityHistory } from '@/components/orderbook/LiquidityHistory';
import { analytics, formatCompact, cn, impactBps, type OrderbookSnapshot, type OrderbookLevel, type OrderbookStats, type OrderbookCompare, type ImpactCurve } from '@/lib/api';
import { CoinPicker } from '@/components/CoinPicker';
import { InfoTip } from '@/components/InfoTip';
import { StatCard as SharedStatCard } from '@/components/StatCard';
import { useCurrentNetwork } from '@/hooks/useCurrentNetwork';

// ----------------------------------------------------------------------------
// Constants & helpers
// ----------------------------------------------------------------------------

type Market = string;

// recharts sets stroke/fill as SVG presentation attributes; in this app those
// resolve var(--…) fine (the other analytics charts rely on it), so the depth
// chart uses the palette variables directly and follows palette/theme switches.
const BID = 'var(--pos)';
const ASK = 'var(--neg)';

// recharts writes stroke/fill as SVG presentation attributes, where CSS custom
// properties don't reliably resolve (the depth/levels areas + axis ticks came
// out invisible even though the data + hover worked). Resolve palette vars to a
// concrete rgb() once, re-reading when the theme / palette changes.
function resolveCssColor(expr: string, fallback: string): string {
  if (typeof document === 'undefined') return fallback;
  const probe = document.createElement('span');
  probe.style.color = expr;
  probe.style.display = 'none';
  document.body.appendChild(probe);
  const resolved = getComputedStyle(probe).color;
  document.body.removeChild(probe);
  return resolved || fallback;
}

interface PaletteColors { bid: string; ask: string; accent: string; info: string; content: string; subtle: string; line: string; }
function usePaletteColors(): PaletteColors {
  const read = (): PaletteColors => ({
    bid: resolveCssColor('var(--pos)', '#21C07A'),
    ask: resolveCssColor('var(--neg)', '#E5484D'),
    accent: resolveCssColor('var(--accent)', '#FFB457'),
    info: resolveCssColor('var(--role-signal-info)', '#736A6C'),
    content: resolveCssColor('var(--role-content)', '#1B1A14'),
    subtle: resolveCssColor('var(--role-content-subtle)', '#9C9092'),
    line: resolveCssColor('var(--role-line)', 'rgba(120,110,110,0.3)'),
  });
  const [colors, setColors] = useState<PaletteColors>(read);
  useEffect(() => {
    const update = () => setColors(read());
    update();
    const obs = new MutationObserver(update);
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme', 'data-palette'] });
    return () => obs.disconnect();
  }, []);
  return colors;
}

// Matches the backend order-book cache TTL. The backend coalesces upstream
// requests, so polling here stays cheap regardless of how many users are on the
// page — no need to poll faster than the cache refreshes.
const REFRESH_INTERVAL_MS = 5000;

function formatPrice(px: number): string {
  let decimals = 2;
  if (px < 10) decimals = 4;
  else if (px < 1000) decimals = 3;
  return px.toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

function formatSize(sz: number): string {
  return sz.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 4 });
}

// Round, evenly-spaced ticks from 0 to >= hi, aiming for ~`count` intervals of a
// "nice" size (1/2/5 × 10ⁿ). The last tick is the domain max, so an axis can pin
// its numeric domain to it and recharts won't regenerate its own labels.
function niceTicks(lo: number, hi: number, count: number): number[] {
  if (!(hi > lo)) return [lo];
  const raw = (hi - lo) / count;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = (raw / mag >= 5 ? 5 : raw / mag >= 2 ? 2 : 1) * mag;
  const niceMax = Math.ceil(hi / step) * step;
  const t: number[] = [];
  for (let v = 0; v <= niceMax + step * 1e-6; v += step) t.push(Number(v.toFixed(10)));
  return t;
}

function formatBps(bps: number | null | undefined): string {
  if (bps == null || !isFinite(bps)) return '-';
  // BTC/ETH/SOL run an ultra-tight book (best bid touches best ask), so the
  // spread genuinely rounds to 0.00 — that's real, not broken.
  return bps.toFixed(2);
}

function formatUsd(n: number): string {
  return `$${formatCompact(n)}`;
}

// BULK taker fee, in bps, used for the "all-in" execution cost (slippage + fee).
// A market order is a taker fill. Per BULK's published fee schedule the taker
// fee is tiered by 14-day volume: 3.5 bps (tier 1) down to 2.2 bps (tier 8).
// We use the tier-1 rate — what most accounts pay — as the default; slippage
// itself is exact regardless of tier.
const BULK_TAKER_BPS = 3.5;

// ----------------------------------------------------------------------------
// Execution math — walk one side of the book to price a market order.
// asks are ascending (a BUY lifts them); bids are descending (a SELL hits them).
// slippage is measured as the average fill vs the mid, in bps; all-in folds in
// the taker fee. Both auto-scale to whatever depth the book actually has, so a
// shallow testnet book and a deep mainnet book both render sensibly.
// ----------------------------------------------------------------------------

type Side = 'buy' | 'sell';

type ImpactPoint = { notional: number; avgFill: number; slipBps: number; allInBps: number };

function buildImpactCurve(levels: OrderbookLevel[], mid: number, side: Side, takerBps: number): ImpactPoint[] {
  if (!mid || levels.length === 0) return [];
  const out: ImpactPoint[] = [{ notional: 0, avgFill: mid, slipBps: 0, allInBps: takerBps }];
  let cumSize = 0;
  let cumCost = 0;
  for (const l of levels) {
    cumSize += l.sz;
    cumCost += l.px * l.sz;
    const avgFill = cumCost / cumSize;
    const slip = side === 'buy' ? ((avgFill - mid) / mid) * 1e4 : ((mid - avgFill) / mid) * 1e4;
    const slipBps = Math.max(0, slip);
    out.push({ notional: cumCost, avgFill, slipBps, allInBps: slipBps + takerBps });
  }
  return out;
}

type SimResult = {
  filledSize: number;
  filledNotional: number;
  avgFill: number | null;
  slipBps: number | null;
  allInBps: number | null;
  bookExhausted: boolean;   // target larger than the whole book on that side
  bookNotional: number;     // total notional available on that side
};

function simulateOrder(levels: OrderbookLevel[], mid: number, side: Side, targetNotional: number, takerBps: number): SimResult {
  const bookNotional = levels.reduce((s, l) => s + l.px * l.sz, 0);
  let cumSize = 0;
  let cumCost = 0;
  for (const l of levels) {
    const levelNotional = l.px * l.sz;
    if (cumCost + levelNotional >= targetNotional) {
      const remaining = targetNotional - cumCost;
      cumSize += remaining / l.px;
      cumCost += remaining;
      const avgFill = cumCost / cumSize;
      const slip = Math.max(0, side === 'buy' ? ((avgFill - mid) / mid) * 1e4 : ((mid - avgFill) / mid) * 1e4);
      return { filledSize: cumSize, filledNotional: cumCost, avgFill, slipBps: slip, allInBps: slip + takerBps, bookExhausted: false, bookNotional };
    }
    cumSize += l.sz;
    cumCost += levelNotional;
  }
  // Ran out of book before filling the target.
  const avgFill = cumSize > 0 ? cumCost / cumSize : null;
  const slip = avgFill != null ? Math.max(0, side === 'buy' ? ((avgFill - mid) / mid) * 1e4 : ((mid - avgFill) / mid) * 1e4) : null;
  return {
    filledSize: cumSize,
    filledNotional: cumCost,
    avgFill,
    slipBps: slip,
    allInBps: slip != null ? slip + takerBps : null,
    bookExhausted: targetNotional > bookNotional,
    bookNotional,
  };
}

// BULK's authoritative book-impact (bps) for a USD notional on one side — the
// deep curve that doesn't hit ∞ like our 20-level walk. Converts notional →
// base-asset size via mid (the curve's x-axis is base units). null if no curve.
function bulkBookBps(impact: ImpactCurve | null, mid: number | null, side: Side, notionalUsd: number): number | null {
  if (!impact?.book || !mid || mid <= 0) return null;
  return impactBps(impact.book[side], notionalUsd / mid);
}

// Thin adapter around the shared <CoinPicker>: the orderbook API speaks full
// symbols ("BTC-USD") but CoinPicker's contract is bare coin names ("BTC").
function MarketSelector({ value, onChange }: { value: Market; onChange: (m: Market) => void }) {
  return (
    <CoinPicker
      value={value.replace('-USD', '')}
      onChange={(coin) => onChange(`${coin}-USD`)}
      ariaLabel="Select market for order book"
    />
  );
}

// ----------------------------------------------------------------------------
// FlashingValue — a subtle background pulse when the value changes, so a live
// feed reads as alive without being noisy. Tracks the previous value in a ref
// and flips a flag for ~500ms on a real change.
// ----------------------------------------------------------------------------

function FlashingValue({
  value,
  className,
  style,
  accent,
}: {
  value: string;
  className?: string;
  style?: CSSProperties;
  accent?: 'bid' | 'ask' | 'auto';
}) {
  const prevRef = useRef<string>(value);
  const [flashing, setFlashing] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (prevRef.current !== value) {
      setFlashing(true);
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => setFlashing(false), 500);
      prevRef.current = value;
    }
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [value]);

  const flashBg = !flashing
    ? 'transparent'
    : accent === 'bid'
    ? 'rgb(var(--pos-rgb) / 0.16)'
    : accent === 'ask'
    ? 'rgb(var(--neg-rgb) / 0.16)'
    : 'var(--bg-secondary-20)';

  return (
    <span
      className={cn('-mx-1 inline-block rounded px-1 transition-colors duration-500 ease-out', className)}
      style={{ ...style, backgroundColor: flashBg }}
    >
      {value}
    </span>
  );
}

// ----------------------------------------------------------------------------
// StatCard — flat KPI card matching the dashboard's stat row.
// ----------------------------------------------------------------------------

function StatCard({
  label,
  value,
  sub,
  unit,
  accent,
}: {
  label: string;
  value: string;
  sub?: string;
  unit?: string;
  accent?: 'bid' | 'ask';
}) {
  // Delegates to the shared StatCard so the orderbook KPIs match every other
  // page, while keeping this page's extras: a flash-on-change and a bid/ask
  // value tint. FlashingValue carries no typography of its own, so it inherits
  // the shared card's mono-26 treatment.
  const color = accent === 'bid' ? 'var(--pos)' : accent === 'ask' ? 'var(--neg)' : undefined;
  const flashAccent = accent === 'bid' ? 'bid' : accent === 'ask' ? 'ask' : 'auto';
  return (
    <SharedStatCard
      label={label}
      valueColor={color}
      unit={unit}
      sub={sub ?? ' '}
      value={<FlashingValue value={value} accent={flashAccent} />}
    />
  );
}

// ----------------------------------------------------------------------------
// Depth chart — cumulative-notional staircase, recharts, in a clean panel.
// ----------------------------------------------------------------------------

type DepthPoint = { px: number; bid?: number; ask?: number };

// The default (BULK) depth chart focuses on the near-mid book; the deep tail of
// the full book (sparse stray orders far out) would otherwise compress all the
// real structure into a thin cliff. Everything past this stays available to the
// impact / simulator / compare tools that walk the whole book.
const DEFAULT_DEPTH_WINDOW = 0.02; // ±2% of mid

function buildDepthSeries(ob: OrderbookSnapshot, mid: number | null): DepthPoint[] {
  const inWin = (px: number) => mid == null || Math.abs(px - mid) / mid <= DEFAULT_DEPTH_WINDOW;
  const points: DepthPoint[] = [];
  let bidCum = 0;
  for (const l of ob.bids) {
    if (!inWin(l.px)) continue;
    bidCum += l.px * l.sz;
    points.push({ px: l.px, bid: bidCum });
  }
  let askCum = 0;
  for (const l of ob.asks) {
    if (!inWin(l.px)) continue;
    askCum += l.px * l.sz;
    points.push({ px: l.px, ask: askCum });
  }
  return points.sort((a, b) => a.px - b.px);
}

type MidGeom = { x: number; top: number; height: number };

// Reads the EXACT plot geometry recharts computed (x-scale + plot offset) for
// the mid price, and hands it up via `onGeom`. recharts strips inline styles
// off Customized SVG output, so instead of drawing the marker in the chart we
// use this only to measure, then render the marker as a DOM overlay whose CSS
// transform transitions smoothly. setState is deferred to a microtask so it
// never fires during recharts' render, and guarded so identical geometry
// doesn't loop.
function MidGeomReader({ xAxisMap, offset, mid, onGeom }: any) {
  const key = xAxisMap ? Object.keys(xAxisMap)[0] : null;
  const scale = key ? xAxisMap[key]?.scale : null;
  if (scale && offset && mid != null) {
    const x = scale(mid);
    if (typeof x === 'number' && isFinite(x)) {
      // Round so sub-pixel jitter in the measured geometry can't make the guard
      // below think it changed every frame (which would loop rAF→setState→
      // re-render forever and thrash the chart).
      const g: MidGeom = { x: Math.round(x), top: Math.round(offset.top), height: Math.round(offset.height) };
      // rAF (not a microtask) so the setState lands between frames, fully
      // outside React's render phase — no "update while rendering" warning.
      requestAnimationFrame(() =>
        onGeom((prev: MidGeom | null) =>
          prev && prev.x === g.x && prev.top === g.top && prev.height === g.height ? prev : g
        )
      );
    }
  }
  return null;
}

type LevelPoint = { px: number; bid?: number; ask?: number };

function DepthChartPanel({ book, mid }: { book: OrderbookSnapshot; mid: number | null }) {
  const [view, setView] = useState<'depth' | 'levels'>('depth');
  const [midGeom, setMidGeom] = useState<MidGeom | null>(null);
  const C = usePaletteColors();
  const BID = C.bid, ASK = C.ask;

  const depthData = useMemo(() => buildDepthSeries(book, mid), [book, mid]);
  // Per-price-level size (not cumulative), one point per level, split by side.
  // Clamped to the same near-mid window as the depth view.
  const levelData = useMemo<LevelPoint[]>(() => {
    const inWin = (px: number) => mid == null || Math.abs(px - mid) / mid <= DEFAULT_DEPTH_WINDOW;
    return [
      ...book.bids.filter((l) => inWin(l.px)).map((l) => ({ px: l.px, bid: l.sz })),
      ...book.asks.filter((l) => inWin(l.px)).map((l) => ({ px: l.px, ask: l.sz })),
    ].sort((a, b) => a.px - b.px);
  }, [book, mid]);

  const axisTick = { fill: C.subtle, fontSize: 10 };

  return (
    <div className="glass-card flex h-full flex-col">
      <div className="panel-header">
        <h2 className="panel-title t-h2">Market depth</h2>
        <div className="flex items-center gap-3">
          <div className="hidden items-center gap-3 md:flex">
            <span className="flex items-center gap-1.5 text-[11px] text-[var(--role-content-muted)]">
              <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: 'var(--pos)' }} /> Bids
            </span>
            <span className="flex items-center gap-1.5 text-[11px] text-[var(--role-content-muted)]">
              <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: 'var(--neg)' }} /> Asks
            </span>
          </div>
          {/* Chart type toggle: cumulative depth vs per-level liquidity bars. */}
          <div className="toggle-group">
            <button onClick={() => setView('depth')} className={cn('toggle-btn', view === 'depth' && 'active')}>Depth</button>
            <button onClick={() => setView('levels')} className={cn('toggle-btn', view === 'levels' && 'active')}>Levels</button>
          </div>
        </div>
      </div>

      <div className="min-h-0 flex-1 px-2 py-3">
        {(view === 'depth' ? depthData.length : levelData.length) < 2 ? (
          <div className="flex h-full items-center justify-center text-center text-sm text-[var(--role-content-subtle)]">
            No depth within ±{(DEFAULT_DEPTH_WINDOW * 100).toFixed(0)}% of mid.
          </div>
        ) : view === 'depth' ? (
          <div className="relative h-full w-full">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={depthData} margin={{ top: 26, right: 8, bottom: 4, left: 4 }}>
              <defs>
                <linearGradient id="ob-bid" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={BID} stopOpacity={0.32} />
                  <stop offset="100%" stopColor={BID} stopOpacity={0.04} />
                </linearGradient>
                <linearGradient id="ob-ask" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={ASK} stopOpacity={0.32} />
                  <stop offset="100%" stopColor={ASK} stopOpacity={0.04} />
                </linearGradient>
              </defs>
              <XAxis dataKey="px" type="number" domain={['dataMin', 'dataMax']} tickFormatter={(v) => formatCompact(v)} tick={axisTick} axisLine={{ stroke: 'var(--role-line)' }} tickLine={false} />
              <YAxis tickFormatter={(v) => `$${formatCompact(v)}`} tick={axisTick} axisLine={false} tickLine={false} width={52} />
              <Tooltip
                cursor={{ stroke: 'var(--role-content-subtle)', strokeDasharray: '3 3', strokeOpacity: 0.4 }}
                content={({ active, payload }) => {
                  if (!active || !payload || !payload.length) return null;
                  const p = payload[0].payload as DepthPoint;
                  return (
                    <div className="min-w-[170px] rounded-[var(--radius-sm)] border border-[var(--role-line)] bg-[var(--role-surface)] px-3 py-2 shadow-[var(--shadow-lg)]">
                      <p className="mb-1.5 tabular-nums text-[11px] text-[var(--role-content-subtle)]">Price ${formatPrice(p.px)}</p>
                      {typeof p.bid === 'number' && (
                        <p className="flex items-center gap-2 tabular-nums text-xs">
                          <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: 'var(--pos)' }} />
                          <span className="text-[var(--role-content-muted)]">Bids</span>
                          <span className="ml-auto font-medium text-[var(--role-content)]">${formatCompact(p.bid)}</span>
                        </p>
                      )}
                      {typeof p.ask === 'number' && (
                        <p className="flex items-center gap-2 tabular-nums text-xs">
                          <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: 'var(--neg)' }} />
                          <span className="text-[var(--role-content-muted)]">Asks</span>
                          <span className="ml-auto font-medium text-[var(--role-content)]">${formatCompact(p.ask)}</span>
                        </p>
                      )}
                    </div>
                  );
                }}
              />
              {mid !== null && <Customized component={(p: any) => <MidGeomReader {...p} mid={mid} onGeom={setMidGeom} />} />}
              <Area type="stepAfter" dataKey="bid" stroke={BID} fill="url(#ob-bid)" strokeWidth={1.75} connectNulls={false} isAnimationActive animationDuration={500} animationEasing="ease-out" />
              <Area type="stepBefore" dataKey="ask" stroke={ASK} fill="url(#ob-ask)" strokeWidth={1.75} connectNulls={false} isAnimationActive animationDuration={500} animationEasing="ease-out" />
            </AreaChart>
          </ResponsiveContainer>
          {/* Mid-price marker as a DOM overlay — its transform CSS-transitions,
              so on each update it glides to the new mid instead of snapping. */}
          {midGeom && mid !== null && (
            <div
              className="pointer-events-none absolute left-0 top-0"
              style={{ transform: `translateX(${midGeom.x}px)`, transition: 'transform 550ms cubic-bezier(0.22,0.61,0.36,1)' }}
            >
              <div
                className="absolute border-l border-dashed border-[var(--role-content-subtle)] opacity-60"
                style={{ top: midGeom.top, height: midGeom.height }}
              />
              <div
                className="absolute -translate-x-1/2 whitespace-nowrap tabular-nums text-[11px] font-semibold text-[var(--role-content-muted)]"
                style={{ top: midGeom.top - 17 }}
              >
                Mid ${formatPrice(mid)}
              </div>
            </div>
          )}
          </div>
        ) : (
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={levelData} margin={{ top: 12, right: 8, bottom: 4, left: 4 }} barCategoryGap={1}>
              {/* CATEGORY x-axis (not numeric): a band scale gives each bar a
                  real width automatically. A numeric axis left the bars 0-wide
                  (invisible) even with barSize. Thin the crowded price ticks. */}
              <XAxis dataKey="px" type="category" tickFormatter={(v) => formatCompact(Number(v))} tick={axisTick} axisLine={{ stroke: C.line }} tickLine={false} interval="preserveStartEnd" minTickGap={40} />
              <YAxis tickFormatter={(v) => formatCompact(v)} tick={axisTick} axisLine={false} tickLine={false} width={44} />
              <Tooltip
                cursor={{ fill: 'var(--bg-secondary-20)' }}
                content={({ active, payload }) => {
                  if (!active || !payload || !payload.length) return null;
                  const p = payload[0].payload as LevelPoint;
                  const side = typeof p.bid === 'number' ? 'bid' : 'ask';
                  const sz = side === 'bid' ? p.bid! : p.ask!;
                  return (
                    <div className="min-w-[150px] rounded-[var(--radius-sm)] border border-[var(--role-line)] bg-[var(--role-surface)] px-3 py-2 shadow-[var(--shadow-lg)]">
                      <p className="mb-1.5 tabular-nums text-[11px] text-[var(--role-content-subtle)]">Price ${formatPrice(p.px)}</p>
                      <p className="flex items-center gap-2 tabular-nums text-xs">
                        <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: side === 'bid' ? 'var(--pos)' : 'var(--neg)' }} />
                        <span className="text-[var(--role-content-muted)]">Size</span>
                        <span className="ml-auto font-medium text-[var(--role-content)]">{formatSize(sz)}</span>
                      </p>
                    </div>
                  );
                }}
              />
              {/* Band scale sizes the bars; cap the width so sparse books don't
                  render chunky blocks. */}
              <Bar dataKey="bid" fill={BID} fillOpacity={0.85} maxBarSize={14} isAnimationActive={false} />
              <Bar dataKey="ask" fill={ASK} fillOpacity={0.85} maxBarSize={14} isAnimationActive={false} />
            </BarChart>
          </ResponsiveContainer>
        )}
      </div>
    </div>
  );
}

// ----------------------------------------------------------------------------
// Order book — one panel, bids | asks coupled, spread strip up top.
// ----------------------------------------------------------------------------

function withCumulative(levels: OrderbookLevel[]): { px: number; sz: number; n: number; cum: number }[] {
  let cum = 0;
  return levels.map((l) => {
    cum += l.sz;
    return { ...l, cum };
  });
}

function LadderColumn({ side, rows, maxSz }: { side: 'bid' | 'ask'; rows: ReturnType<typeof withCumulative>; maxSz: number }) {
  const pxColor = side === 'bid' ? 'var(--pos)' : 'var(--neg)';
  const fill = side === 'bid' ? 'rgb(var(--pos-rgb) / 0.14)' : 'rgb(var(--neg-rgb) / 0.14)';
  return (
    <div className="min-w-0">
      {/* On phones the Total (cumulative) column is dropped and spacing is
          tightened — 2 sides × 3 numeric columns don't fit a phone width, so
          the bid Total was overlapping the ask Price. */}
      <div className="grid grid-cols-[1fr_auto] sm:grid-cols-[1fr_auto_auto] gap-1.5 sm:gap-3 px-2 sm:px-3 pb-1.5 pt-2">
        <span className="table-header">Price</span>
        <span className="table-header text-right">Size</span>
        <span className="table-header w-16 text-right hidden sm:block">Total</span>
      </div>
      <div>
        {rows.map((l) => {
          const pct = (l.sz / maxSz) * 100;
          return (
            <div key={`${side}-${l.px}`} className="relative grid grid-cols-[1fr_auto] sm:grid-cols-[1fr_auto_auto] items-center gap-1.5 sm:gap-3 px-2 sm:px-3 py-[4px] tabular-nums text-[12px] sm:text-[13px]">
              <div
                className={cn('pointer-events-none absolute inset-y-px transition-[width] duration-500 ease-out', side === 'bid' ? 'right-0' : 'left-0')}
                style={{ width: `${pct}%`, background: fill }}
              />
              <span className="relative font-medium" style={{ color: pxColor }}>{formatPrice(l.px)}</span>
              <span className="relative text-right text-[var(--role-content)]">{formatSize(l.sz)}</span>
              <span className="relative w-16 text-right text-[var(--role-content-subtle)] hidden sm:block">{formatSize(l.cum)}</span>
            </div>
          );
        })}
        {rows.length === 0 && (
          <div className="py-6 text-center text-[11px] text-[var(--role-content-subtle)]">No levels</div>
        )}
      </div>
    </div>
  );
}

function OrderBookPanel({
  book,
  levels = 14,
}: {
  book: OrderbookSnapshot;
  levels?: number;
}) {
  const stats = book.stats;
  const bids = useMemo(() => withCumulative(book.bids.slice(0, levels)), [book.bids, levels]);
  const asks = useMemo(() => withCumulative(book.asks.slice(0, levels)), [book.asks, levels]);
  const maxSz = Math.max(1e-9, ...bids.map((l) => l.sz), ...asks.map((l) => l.sz));

  const imb = stats.imbalance;
  const imbLabel = imb > 0.05 ? 'Bid-heavy' : imb < -0.05 ? 'Ask-heavy' : 'Balanced';
  const imbColor = imb > 0.05 ? 'var(--pos)' : imb < -0.05 ? 'var(--neg)' : 'var(--role-content-muted)';
  // Bid share of the visible top-of-book, for the header ratio bar.
  const bidShare = 50 + Math.max(-50, Math.min(50, imb * 50));

  return (
    <div className="glass-card flex h-full flex-col">
      <div className="panel-header">
        <div className="min-w-0">
          <h2 className="panel-title t-h2 truncate">Order book</h2>
          <p className="t-caption truncate">{book.symbol}</p>
        </div>
        <div className="flex items-center gap-2.5">
          {book.stale && (
            <span
              className="flex items-center gap-1 text-[10px] font-medium text-[var(--role-content-muted)]"
              title="Live feed momentarily unavailable - showing the last received book."
            >
              <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent)]" />
              Delayed
            </span>
          )}
          <span className="text-[11px] font-medium" style={{ color: imbColor }}>
            {imbLabel} {imb >= 0 ? '+' : ''}{(imb * 100).toFixed(1)}%
          </span>
        </div>
      </div>

      {/* Imbalance ratio bar. */}
      <div className="flex h-1 w-full overflow-hidden">
        <div style={{ width: `${bidShare}%`, backgroundColor: 'rgb(var(--pos-rgb) / 0.55)' }} />
        <div style={{ width: `${100 - bidShare}%`, backgroundColor: 'rgb(var(--neg-rgb) / 0.55)' }} />
      </div>

      {/* Spread / mid strip. */}
      <div className="flex items-center justify-center gap-2.5 border-y border-[var(--role-line-subtle)] bg-[var(--role-background)]/40 py-2 tabular-nums text-[13px]">
        <span className="text-[var(--role-content-subtle)]">Spread</span>
        <span className="font-semibold text-[var(--role-content)]">{formatBps(stats.spreadBps)} bps</span>
        <span className="text-[var(--role-line)]">·</span>
        <span className="text-[var(--role-content-subtle)]">Mid</span>
        <span className="font-semibold text-[var(--role-content)]">{stats.mid != null ? `$${formatPrice(stats.mid)}` : '-'}</span>
      </div>

      {/* Coupled ladders. */}
      <div className="min-h-0 flex-1 overflow-y-auto custom-scrollbar">
        <div className="grid grid-cols-2 divide-x divide-[var(--role-line-subtle)]">
          <LadderColumn side="bid" rows={bids} maxSz={maxSz} />
          <LadderColumn side="ask" rows={asks} maxSz={maxSz} />
        </div>
      </div>
    </div>
  );
}

// ----------------------------------------------------------------------------
// Price-impact curve — how far a market order walks the book, per side.
// ----------------------------------------------------------------------------

function ImpactCurvePanel({ book, mid, impact }: { book: OrderbookSnapshot; mid: number | null; impact?: ImpactCurve | null }) {
  const [metric, setMetric] = useState<'slip' | 'allin'>('slip');
  const C = usePaletteColors();
  const BID = C.bid, ASK = C.ask;

  // When BULK's curve is available use it (deep + authoritative, no ∞); else
  // fall back to walking our 20-level book (shallow, caps at the book depth).
  const useBulk = !!(impact?.book?.buy && impact?.book?.sell && mid);

  const data = useMemo(() => {
    if (mid == null) return [];
    if (useBulk && impact?.book) {
      const taker = metric === 'allin' ? BULK_TAKER_BPS : 0;
      const out: { notional: number; buy?: number; sell?: number }[] = [];
      const addSide = (s: typeof impact.book.buy, key: 'buy' | 'sell') => {
        if (!s) return;
        const N = 120;
        for (let i = 0; i <= N; i++) {
          const t = i / N;
          const notional = Math.exp(s.logMin + t * s.logRange) * mid;
          const bps = s.bps[Math.round(t * (s.bps.length - 1))];
          out.push({ notional, [key]: bps + taker });
        }
      };
      addSide(impact.book.buy, 'buy');
      addSide(impact.book.sell, 'sell');
      return out.sort((a, b) => a.notional - b.notional);
    }
    const key = metric === 'allin' ? 'allInBps' : 'slipBps';
    const buy = buildImpactCurve(book.asks, mid, 'buy', BULK_TAKER_BPS);
    const sell = buildImpactCurve(book.bids, mid, 'sell', BULK_TAKER_BPS);
    return [
      ...buy.map((p) => ({ notional: p.notional, buy: p[key] })),
      ...sell.map((p) => ({ notional: p.notional, sell: p[key] })),
    ].sort((a, b) => a.notional - b.notional);
  }, [book, mid, metric, impact, useBulk]);

  // BULK's curve spans 3+ orders of magnitude → log x-axis (power-of-10 ticks);
  // the shallow fallback stays linear.
  const { xTicks, xDomain, xScale } = useMemo(() => {
    const ns = data.map((d) => d.notional).filter((n) => n > 0);
    const hi = ns.length ? Math.max(...ns) : 0;
    const lo = ns.length ? Math.min(...ns) : 0;
    if (hi <= 0) return { xTicks: undefined, xDomain: [0, 'dataMax'] as [number, string], xScale: 'linear' as const };
    if (useBulk) {
      const t: number[] = [];
      for (let e = Math.floor(Math.log10(lo)); e <= Math.ceil(Math.log10(hi)); e++) {
        const v = Math.pow(10, e);
        if (v >= lo * 0.6 && v <= hi * 1.6) t.push(v);
      }
      return { xTicks: t.length ? t : undefined, xDomain: ['auto', 'auto'] as [string, string], xScale: 'log' as const };
    }
    const t = niceTicks(0, hi, 5);
    return { xTicks: t, xDomain: [0, t[t.length - 1]] as [number, number], xScale: 'linear' as const };
  }, [data, useBulk]);

  const axisTick = { fill: C.subtle, fontSize: 10 };

  return (
    <div className="glass-card flex h-full flex-col">
      <div className="panel-header">
        <div className="min-w-0">
          <h2 className="panel-title t-h2">Price impact</h2>
          <p className="t-caption truncate">slippage as a market order walks the book</p>
        </div>
        <div className="flex items-center gap-3">
          <div className="hidden items-center gap-3 md:flex">
            <span className="flex items-center gap-1.5 text-[11px] text-[var(--role-content-muted)]">
              <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: 'var(--neg)' }} /> Buy
            </span>
            <span className="flex items-center gap-1.5 text-[11px] text-[var(--role-content-muted)]">
              <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: 'var(--pos)' }} /> Sell
            </span>
          </div>
          <div className="toggle-group">
            <button onClick={() => setMetric('slip')} className={cn('toggle-btn', metric === 'slip' && 'active')}>Slippage</button>
            <button onClick={() => setMetric('allin')} className={cn('toggle-btn', metric === 'allin' && 'active')}>All-in</button>
          </div>
        </div>
      </div>

      <div className="min-h-0 flex-1 px-2 py-3">
        {data.length <= 2 ? (
          <div className="flex h-full items-center justify-center text-sm text-[var(--role-content-subtle)]">Not enough depth.</div>
        ) : (
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={data} margin={{ top: 12, right: 30, bottom: 4, left: 4 }}>
              <defs>
                <linearGradient id="imp-buy" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={ASK} stopOpacity={0.22} />
                  <stop offset="100%" stopColor={ASK} stopOpacity={0.02} />
                </linearGradient>
                <linearGradient id="imp-sell" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={BID} stopOpacity={0.22} />
                  <stop offset="100%" stopColor={BID} stopOpacity={0.02} />
                </linearGradient>
              </defs>
              <XAxis dataKey="notional" type="number" scale={xScale} domain={xDomain} allowDataOverflow ticks={xTicks} interval={0} minTickGap={24} tickFormatter={(v) => formatUsd(v)} tick={axisTick} axisLine={{ stroke: 'var(--role-line)' }} tickLine={false} />
              <YAxis tickFormatter={(v) => `${v.toFixed(0)}`} tick={axisTick} axisLine={false} tickLine={false} width={40} unit=" bps" />
              <Tooltip
                cursor={{ stroke: 'var(--role-content-subtle)', strokeDasharray: '3 3', strokeOpacity: 0.4 }}
                content={({ active, payload }) => {
                  if (!active || !payload || !payload.length) return null;
                  const row = payload[0].payload as { notional: number; buy?: number; sell?: number };
                  return (
                    <div className="min-w-[180px] rounded-[var(--radius-sm)] border border-[var(--role-line)] bg-[var(--role-surface)] px-3 py-2 shadow-[var(--shadow-lg)]">
                      <p className="mb-1.5 tabular-nums text-[11px] text-[var(--role-content-subtle)]">Order size {formatUsd(row.notional)}</p>
                      {typeof row.buy === 'number' && (
                        <p className="flex items-center gap-2 tabular-nums text-xs">
                          <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: 'var(--neg)' }} />
                          <span className="text-[var(--role-content-muted)]">Buy</span>
                          <span className="ml-auto font-medium text-[var(--role-content)]">{row.buy.toFixed(2)} bps</span>
                        </p>
                      )}
                      {typeof row.sell === 'number' && (
                        <p className="flex items-center gap-2 tabular-nums text-xs">
                          <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: 'var(--pos)' }} />
                          <span className="text-[var(--role-content-muted)]">Sell</span>
                          <span className="ml-auto font-medium text-[var(--role-content)]">{row.sell.toFixed(2)} bps</span>
                        </p>
                      )}
                    </div>
                  );
                }}
              />
              <Area type="monotone" dataKey="buy" stroke={ASK} fill="url(#imp-buy)" strokeWidth={1.75} connectNulls isAnimationActive={false} dot={false} />
              <Area type="monotone" dataKey="sell" stroke={BID} fill="url(#imp-sell)" strokeWidth={1.75} connectNulls isAnimationActive={false} dot={false} />
            </AreaChart>
          </ResponsiveContainer>
        )}
      </div>
    </div>
  );
}

// ----------------------------------------------------------------------------
// Size simulator — enter a clip, get the fill, slippage and all-in cost.
// ----------------------------------------------------------------------------

const SIM_PRESETS = [1_000, 10_000, 50_000, 100_000, 500_000, 1_000_000];

function SizeSimPanel({ book, mid, impact }: { book: OrderbookSnapshot; mid: number | null; impact?: ImpactCurve | null }) {
  const [side, setSide] = useState<Side>('buy');
  const [notional, setNotional] = useState<number>(100_000);

  const levels = side === 'buy' ? book.asks : book.bids;
  const result = useMemo(
    () => (mid != null ? simulateOrder(levels, mid, side, notional, BULK_TAKER_BPS) : null),
    [levels, mid, side, notional]
  );
  const fullNotional = useMemo(() => levels.reduce((s, l) => s + l.px * l.sz, 0), [levels]);

  // Decompose the all-in cost into the three real components a trader pays,
  // the way the reference tool does: crossing the (half) spread, then walking
  // deeper into the book (slippage), then the taker fee. slipBps from
  // simulateOrder is avg-fill-vs-mid, which already contains the half-spread —
  // so split it: the first halfSpread bps is "spread", the rest is "slippage".
  const breakdown = useMemo(() => {
    if (!result) return null;
    const halfSpread = Math.max(0, (book.stats.spreadBps ?? 0) / 2);
    const feeBps = BULK_TAKER_BPS;
    // Prefer our 20-level walk; when it exhausts (or can't fill), fall back to
    // BULK's authoritative deep impact curve so the cost is real, not ∞.
    let slipTotal = result.slipBps;
    let notionalFilled = result.filledNotional;
    let fromBulk = false;
    if (result.bookExhausted || slipTotal == null) {
      const b = bulkBookBps(impact ?? null, mid, side, notional);
      if (b != null) { slipTotal = b; notionalFilled = notional; fromBulk = true; }
    }
    if (slipTotal == null) return null;
    const spreadBps = Math.min(slipTotal, halfSpread);
    const slipBps = Math.max(0, slipTotal - spreadBps);
    const toUsd = (bps: number) => (bps / 1e4) * notionalFilled;
    const totalBps = spreadBps + slipBps + feeBps;
    return {
      spreadBps, slipBps, feeBps, totalBps, fromBulk,
      spreadUsd: toUsd(spreadBps), slipUsd: toUsd(slipBps), feeUsd: toUsd(feeBps), totalUsd: toUsd(totalBps),
      impactPct: slipTotal / 100, // avg-fill vs mid, as a percent
    };
  }, [result, book.stats.spreadBps, impact, mid, side, notional]);

  const fmtUsdCost = (n: number) => (n > 0 && n < 0.005 ? '<$0.01' : `$${n.toFixed(2)}`);

  const Row = ({ label, value, accent }: { label: string; value: string; accent?: string }) => (
    <div className="flex items-baseline justify-between border-b border-[var(--role-line-subtle)] py-1.5 last:border-0">
      <span className="text-xs text-[var(--role-content-muted)]">{label}</span>
      <span className="tabular-nums text-sm font-medium" style={{ color: accent ?? 'var(--role-content)' }}>{value}</span>
    </div>
  );

  return (
    <div className="glass-card flex h-full flex-col">
      <div className="panel-header">
        <div className="min-w-0">
          <h2 className="panel-title t-h2">Cost to trade</h2>
          <p className="t-caption truncate">simulate a market order</p>
        </div>
        <div className="toggle-group">
          <button onClick={() => setSide('buy')} className={cn('toggle-btn', side === 'buy' && 'active')}>Buy</button>
          <button onClick={() => setSide('sell')} className={cn('toggle-btn', side === 'sell' && 'active')}>Sell</button>
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-3">
        {/* Size input + presets */}
        <div>
          <label className="mb-1.5 block text-[11px] text-[var(--role-content-subtle)]">Order size (USD)</label>
          <div className="flex items-center gap-2 rounded-[var(--radius-sm)] border border-[var(--role-line)] bg-[var(--role-background)]/40 px-3 py-2">
            <span className="text-[var(--role-content-subtle)]">$</span>
            <input
              type="number"
              min={0}
              value={notional}
              onChange={(e) => setNotional(Math.max(0, Number(e.target.value) || 0))}
              className="w-full bg-transparent tabular-nums text-sm text-[var(--role-content)] outline-none"
            />
            {mid != null && mid > 0 && (
              <span className="shrink-0 tabular-nums text-[11px] text-[var(--role-content-subtle)]">≈ {formatSize(notional / mid)}</span>
            )}
          </div>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {SIM_PRESETS.map((p) => (
              <button key={p} onClick={() => setNotional(p)} className={cn('toggle-btn', notional === p && 'active')}>{formatUsd(p)}</button>
            ))}
            <button onClick={() => setNotional(Math.round(fullNotional))} className="toggle-btn">Full</button>
          </div>
        </div>

        {/* You pay — headline + stacked breakdown bar */}
        {result && result.avgFill != null && breakdown ? (
          <>
            <div className="rounded-[var(--radius-sm)] border border-[var(--role-line-subtle)] bg-[var(--role-background)]/30 p-3">
              <div className="mb-1 text-[11px] uppercase tracking-wide text-[var(--role-content-subtle)]">You pay</div>
              <div className="flex items-end gap-2">
                <span className="tabular-nums text-2xl font-medium leading-none text-[var(--role-content)]">{fmtUsdCost(breakdown.totalUsd)}</span>
                <span className="pb-0.5 tabular-nums text-[11px] text-[var(--role-content-subtle)]">{formatBps(breakdown.totalBps)} bps</span>
              </div>
              {/* Stacked bar: spread · slippage · fee */}
              <div className="mt-2.5 flex h-2 w-full overflow-hidden rounded-full bg-[var(--role-line-subtle)]">
                {breakdown.totalBps > 0 && (<>
                  <div style={{ width: `${(breakdown.spreadBps / breakdown.totalBps) * 100}%`, backgroundColor: 'var(--role-signal-info)' }} />
                  <div style={{ width: `${(breakdown.slipBps / breakdown.totalBps) * 100}%`, backgroundColor: side === 'buy' ? 'var(--neg)' : 'var(--pos)' }} />
                  <div style={{ width: `${(breakdown.feeBps / breakdown.totalBps) * 100}%`, backgroundColor: 'var(--accent)' }} />
                </>)}
              </div>
              <div className="mt-2 grid grid-cols-3 gap-2 text-center">
                <Legend sw="var(--role-signal-info)" label="Spread" value={fmtUsdCost(breakdown.spreadUsd)} />
                <Legend sw={side === 'buy' ? 'var(--neg)' : 'var(--pos)'} label="Slippage" value={fmtUsdCost(breakdown.slipUsd)} />
                <Legend sw="var(--accent)" label={`Fee ${BULK_TAKER_BPS}bp`} value={fmtUsdCost(breakdown.feeUsd)} />
              </div>
            </div>

            <div className="rounded-[var(--radius-sm)] border border-[var(--role-line-subtle)] bg-[var(--role-background)]/30 px-3">
              <Row label="Avg fill price" value={`$${formatPrice(result.avgFill)}`} />
              <Row label="With fee" value={`$${formatPrice(side === 'buy' ? result.avgFill * (1 + BULK_TAKER_BPS / 1e4) : result.avgFill * (1 - BULK_TAKER_BPS / 1e4))}`} />
              <Row label="Price impact" value={`${breakdown.impactPct < 0.0005 ? '≈0' : breakdown.impactPct.toFixed(3)}%`} accent={breakdown.impactPct > 0 ? (side === 'buy' ? 'var(--neg)' : 'var(--pos)') : undefined} />
              <Row label="Filled" value={`${formatUsd(result.filledNotional)} of ${formatUsd(fullNotional)}`} />
            </div>
          </>
        ) : (
          <div className="flex flex-1 items-center justify-center text-sm text-[var(--role-content-subtle)]">Enter a size.</div>
        )}

        {result?.bookExhausted && (
          breakdown?.fromBulk ? (
            <div className="rounded-[var(--radius-sm)] px-3 py-2 text-[11px]" style={{ backgroundColor: 'rgb(var(--accent-rgb) / 0.1)', color: 'var(--accent-text)' }}>
              Beyond our visible book — cost estimated from BULK&apos;s deep impact curve.
            </div>
          ) : (
            <div className="rounded-[var(--radius-sm)] px-3 py-2 text-[11px]" style={{ backgroundColor: 'rgb(var(--neg-rgb) / 0.1)', color: 'var(--neg)' }}>
              Order exceeds the visible book - only {formatUsd(result.filledNotional)} fills before {side === 'buy' ? 'asks' : 'bids'} run out.
            </div>
          )
        )}
      </div>
    </div>
  );
}

function Legend({ sw, label, value }: { sw: string; label: string; value: string }) {
  return (
    <div>
      <div className="flex items-center justify-center gap-1">
        <span className="h-1.5 w-1.5 rounded-[1px]" style={{ backgroundColor: sw }} />
        <span className="text-[10px] uppercase tracking-wide text-[var(--role-content-subtle)]">{label}</span>
      </div>
      <div className="mt-0.5 tabular-nums text-xs font-medium text-[var(--role-content)]">{value}</div>
    </div>
  );
}

// ----------------------------------------------------------------------------
// Two-sided depth — band depth + imbalance + a slippage ladder for both sides.
// Answers "how much liquidity is near the top, is it lopsided, and what does a
// $X market order cost to buy vs sell" at a glance. All from the live book.
// ----------------------------------------------------------------------------

const DEPTH_BANDS = [5, 10, 25]; // ±bp around mid
const LADDER_SIZES = [10_000, 50_000, 100_000, 250_000, 500_000, 1_000_000];

function TwoSidedDepthPanel({ book, mid, impact }: { book: OrderbookSnapshot; mid: number | null; impact?: ImpactCurve | null }) {
  const [bandBp, setBandBp] = useState(10);
  const stats = book.stats;

  const m = useMemo(() => {
    if (mid == null || mid <= 0) return null;
    const lo = mid * (1 - bandBp / 1e4);
    const hi = mid * (1 + bandBp / 1e4);
    const bidDepth = book.bids.filter((l) => l.px >= lo).reduce((s, l) => s + l.px * l.sz, 0);
    const askDepth = book.asks.filter((l) => l.px <= hi).reduce((s, l) => s + l.px * l.sz, 0);
    const both = bidDepth + askDepth;
    const bidShare = both > 0 ? bidDepth / both : 0.5;
    const hi2 = Math.max(bidDepth, askDepth), lo2 = Math.min(bidDepth, askDepth);
    const ratio = lo2 > 0 ? hi2 / lo2 : (hi2 > 0 ? Infinity : 1);
    const label = ratio < 1.25 ? 'Balanced' : bidDepth > askDepth ? 'Bid heavy' : 'Ask heavy';
    // Slippage ladder — pure book-walk slippage (no fee), both sides.
    const ladder = LADDER_SIZES.map((sz) => ({
      sz,
      bid: simulateOrder(book.bids, mid, 'sell', sz, 0),
      ask: simulateOrder(book.asks, mid, 'buy', sz, 0),
    }));
    // Max finite slippage across the ladder — normalizes the butterfly bars.
    let maxSlip = 0;
    for (const r of ladder) {
      if (!r.bid.bookExhausted && r.bid.slipBps != null) maxSlip = Math.max(maxSlip, r.bid.slipBps);
      if (!r.ask.bookExhausted && r.ask.slipBps != null) maxSlip = Math.max(maxSlip, r.ask.slipBps);
    }
    if (maxSlip <= 0) maxSlip = 1;
    const maxDepth = Math.max(bidDepth, askDepth);
    return { bidDepth, askDepth, both, bidShare, ratio, label, ladder, maxSlip, maxDepth };
  }, [book, mid, bandBp]);

  // When our 20-level walk exhausts, fall back to BULK's authoritative deep
  // impact curve instead of showing ∞. A ~ prefix marks the BULK-sourced value.
  const slipTxt = (r: SimResult, side: Side, sz: number) => {
    if (!r.bookExhausted && r.slipBps != null) return formatBps(r.slipBps);
    const b = bulkBookBps(impact ?? null, mid, side, sz);
    if (b != null) return b >= 400 ? '≥400' : `~${formatBps(b)}`;
    return '∞';
  };

  return (
    <div className="glass-card flex h-full flex-col">
      <div className="panel-header">
        <h2 className="panel-title t-h2">Two-sided depth</h2>
        <div className="toggle-group">
          {DEPTH_BANDS.map((b) => (
            <button key={b} onClick={() => setBandBp(b)} className={cn('toggle-btn', bandBp === b && 'active')}>±{b}bp</button>
          ))}
        </div>
      </div>

      {!m ? (
        <div className="flex flex-1 items-center justify-center text-sm text-[var(--role-content-subtle)]">No book.</div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          {/* ── Top: two comparison bars (bid vs ask), each scaled to the larger
               side so the imbalance is read by bar LENGTH. Spread sits as a chip
               on the right; a one-line summary underneath. ── */}
          <div className="border-b border-[var(--role-line)] px-4 pb-3 pt-3">
            <div className="mb-2 flex items-center justify-between text-[9px] uppercase tracking-wider text-[var(--role-content-subtle)]">
              <span>Resting liquidity · ±{bandBp}bp</span>
              <span>Spread <span className="tabular-nums text-[11px] font-medium normal-case tracking-normal text-[var(--role-content)]">{formatBps(stats.spreadBps)}</span> bp</span>
            </div>
            {([['Bid', m.bidDepth, 'var(--pos)'], ['Ask', m.askDepth, 'var(--neg)']] as const).map(([lbl, dep, col]) => {
              const w = m.maxDepth > 0 ? (dep / m.maxDepth) * 100 : 0;
              return (
                <div key={lbl} className="mb-1.5 flex items-center gap-2 last:mb-0">
                  <span className="w-7 shrink-0 text-[10px] font-medium uppercase" style={{ color: col }}>{lbl}</span>
                  <div className="relative h-5 flex-1 overflow-hidden rounded-[var(--radius-sm)] bg-[var(--role-line-subtle)]">
                    <div className="absolute inset-y-0 left-0 rounded-[var(--radius-sm)]" style={{ width: `${Math.max(w, 2)}%`, backgroundColor: col, opacity: 0.5 }} />
                    <span className="absolute inset-y-0 right-2 flex items-center tabular-nums text-[12px] font-medium" style={{ color: 'var(--role-content)' }}>${formatCompact(dep)}</span>
                  </div>
                </div>
              );
            })}
            <div className="mt-2 text-center text-[10px] text-[var(--role-content-subtle)]">
              <span className="font-medium" style={{ color: m.label === 'Balanced' ? 'var(--role-content-muted)' : (m.bidDepth > m.askDepth ? 'var(--pos)' : 'var(--neg)') }}>{m.label}</span>
              {' · '}{Number.isFinite(m.ratio) ? `${m.ratio.toFixed(2)}×` : '—'}{' · '}
              <span className="font-medium text-[var(--role-content-muted)]">${formatCompact(m.both)}</span> both sides
            </div>
          </div>

          {/* ── Slippage ladder: sell slip (left, dim) · size (center) · buy slip
               (right, emphasised) — one row per order size. ── */}
          <div className="flex items-center justify-between px-4 pt-2.5 pb-1 text-[9px] font-medium uppercase tracking-wider">
            <span style={{ color: 'var(--pos)' }}>Sell slip</span>
            <span className="text-[var(--role-content-subtle)]">Market order</span>
            <span style={{ color: 'var(--neg)' }}>Buy slip</span>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-4">
            {m.ladder.map((r) => (
              <div key={r.sz} className="grid grid-cols-3 items-center border-b border-[var(--role-line-subtle)] py-3 last:border-0">
                <span className="tabular-nums text-[15px] text-[var(--role-content-subtle)]">
                  {slipTxt(r.bid, 'sell', r.sz)}<span className="ml-1 text-[11px]">bp</span>
                </span>
                <span className="text-center text-[11px] font-medium uppercase tracking-wider text-[var(--role-content-subtle)]">
                  ${formatCompact(r.sz)} order
                </span>
                <span className="text-right tabular-nums text-[15px] font-medium text-[var(--role-content)]">
                  {slipTxt(r.ask, 'buy', r.sz)}<span className="ml-1 text-[11px] text-[var(--role-content-subtle)]">bp</span>
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// ----------------------------------------------------------------------------
// Venue overlays — BULK is always drawn; these can be toggled on from the header
// switcher to overlay their book on the depth + impact charts (and add a row to
// the liquidity table). Colours come from the palette coin ramp so they follow
// the active theme; BULK is the accent.
// ----------------------------------------------------------------------------

const OVERLAY_VENUES: { id: string; label: string; available: boolean }[] = [
  { id: 'hyperliquid', label: 'Hyperliquid', available: true },
  { id: 'lighter', label: 'Lighter', available: true },
  { id: 'binance', label: 'Binance', available: true },
  { id: 'bybit', label: 'Bybit', available: true },
];
// BULK keeps the palette accent (the "home" venue, adapts to theme); the rest
// get fixed, maximally-distinct colours so five lines never blur together in a
// warm/monochrome palette — and they roughly echo each venue's brand.
const VENUE_COLOR: Record<string, string> = {
  bulk: 'var(--role-content)', // theme-aware high-contrast — the reference line, never clashes
  hyperliquid: '#6fae8e',      // muted sage green
  binance: '#c99a52',          // muted ochre (harmonizes with the warm palette)
  bybit: '#7f97c4',            // dusty blue
  lighter: '#a98cc0',          // muted mauve
};

type ActiveVenue = {
  id: string; label: string; color: string;
  bids: OrderbookLevel[]; asks: OrderbookLevel[]; mid: number; takerBps: number; spreadBps: number | null;
};

// ± distance presets (fraction of mid) for the multi-venue depth chart. Now
// that the full book is fetched, there's real (if sparse) depth well past ±2%,
// so the wider zooms are meaningful again.
const DEPTH_DISTANCES = [0.0002, 0.0005, 0.001, 0.002, 0.005, 0.01, 0.02, 0.05, 0.1];
function distLabel(d: number): string {
  const pct = d * 100;
  return `±${pct >= 1 ? pct : pct.toFixed(2)}%`;
}

// Build ONE dataset where every venue has a cumulative-$ value at every x (%
// from mid) within the window — so hovering shows a dot + value for every venue
// at once (like loris), not just the venue that happens to own that breakpoint.
// Each venue's depth is a step function of pct; we sample all of them on the
// union of their price breakpoints (downsampled for perf on dense CEX books).
function buildMergedDepth(venues: ActiveVenue[], distFrac: number): Record<string, number>[] {
  const lim = distFrac * 100;
  const prep = venues.map((v) => {
    const bid: { pct: number; cum: number }[] = [];
    let cum = 0;
    for (const l of v.bids) { cum += l.px * l.sz; bid.push({ pct: ((l.px - v.mid) / v.mid) * 100, cum }); }
    const ask: { pct: number; cum: number }[] = [];
    cum = 0;
    for (const l of v.asks) { cum += l.px * l.sz; ask.push({ pct: ((l.px - v.mid) / v.mid) * 100, cum }); }
    return { id: v.id, bid, ask };
  });

  const xs = new Set<number>([0]);
  for (const p of prep) {
    for (const b of p.bid) if (Math.abs(b.pct) <= lim) xs.add(b.pct);
    for (const a of p.ask) if (Math.abs(a.pct) <= lim) xs.add(a.pct);
  }
  let grid = [...xs].sort((a, b) => a - b);
  const MAX = 480;
  if (grid.length > MAX) {
    const step = grid.length / MAX;
    const s: number[] = [];
    for (let i = 0; i < grid.length; i += step) s.push(grid[Math.floor(i)]);
    if (s[s.length - 1] !== grid[grid.length - 1]) s.push(grid[grid.length - 1]);
    grid = s;
  }

  // Cumulative at pct q on one side (bids best-first pct-desc; asks best-first pct-asc).
  const valAt = (p: typeof prep[number], q: number): number => {
    if (q === 0) return 0;
    let c = 0;
    if (q < 0) { for (const b of p.bid) { if (b.pct >= q) c = b.cum; else break; } }
    else { for (const a of p.ask) { if (a.pct <= q) c = a.cum; else break; } }
    return c;
  };

  return grid.map((q) => {
    const row: Record<string, number> = { pct: q };
    for (const p of prep) row[p.id] = valAt(p, q);
    return row;
  });
}

// One "Compare" button that opens a checklist of venues to overlay. BULK is
// always on; the rest toggle. Closes on outside-click / Escape.
function CompareMenu({ enabled, onToggle }: { enabled: Record<string, boolean>; onToggle: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const activeCount = OVERLAY_VENUES.filter((v) => v.available && enabled[v.id]).length;

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, [open]);

  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen((o) => !o)}
        className="flex items-center gap-2 rounded-lg border border-[var(--border-color)] bg-[var(--bg-muted)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)]"
      >
        <span>Compare{activeCount > 0 ? ` · ${activeCount}` : ''}</span>
        <svg className={cn('h-3 w-3 transition-transform', open && 'rotate-180')} viewBox="0 0 16 16" fill="none">
          <path d="M4 6l4 4 4-4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>

      {open && (
        <div className="absolute right-0 z-50 mt-2 w-60 rounded-xl border border-[var(--role-line)] bg-[var(--role-surface)] p-1.5 shadow-[var(--shadow-lg)]">
          <div className="px-2 py-1 text-[10px] font-medium uppercase tracking-wide text-[var(--role-content-subtle)]">Overlay venues</div>
          <div className="flex items-center justify-between rounded-lg px-2 py-1.5">
            <span className="flex items-center gap-2 text-sm text-[var(--role-content)]">
              <span className="h-2 w-2 rounded-full" style={{ backgroundColor: VENUE_COLOR.bulk }} /> BULK
            </span>
            <span className="text-[11px] text-[var(--role-content-subtle)]">always</span>
          </div>
          {OVERLAY_VENUES.map((v) => (
            <button
              key={v.id}
              disabled={!v.available}
              onClick={() => v.available && onToggle(v.id)}
              className={cn(
                'flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-sm transition-colors',
                v.available ? 'hover:bg-[var(--bg-secondary-20)]' : 'cursor-not-allowed opacity-50',
              )}
            >
              <span className="flex items-center gap-2">
                <span className="h-2 w-2 rounded-full" style={{ backgroundColor: enabled[v.id] && v.available ? VENUE_COLOR[v.id] : 'var(--role-content-subtle)' }} />
                <span className={enabled[v.id] ? 'text-[var(--role-content)]' : 'text-[var(--role-content-muted)]'}>{v.label}</span>
                {!v.available && <span className="text-[10px] text-[var(--role-content-subtle)]">soon</span>}
              </span>
              {v.available && (
                <span className={cn('flex h-4 w-4 items-center justify-center rounded border', enabled[v.id] ? 'border-[var(--accent)] bg-[var(--accent)]' : 'border-[var(--role-line)]')}>
                  {enabled[v.id] && (
                    <svg viewBox="0 0 16 16" className="h-3 w-3" fill="none"><path d="M3.5 8.5l3 3 6-7" stroke="var(--accent-text)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>
                  )}
                </span>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// ----------------------------------------------------------------------------
// Cross-exchange liquidity table — the flagship Compare view. Rows are venues
// (BULK pinned + highlighted on top), columns are clip sizes; each cell is the
// slippage in bps to fill that clip on that venue, colour-graded green→red.
// ----------------------------------------------------------------------------

const CMP_SIZES = [10_000, 100_000, 500_000, 1_000_000, 5_000_000, 10_000_000];

// Slippage (bps) to fill `notional` on one side, or null if it exceeds the book.
function slipForSize(levels: OrderbookLevel[], mid: number, side: Side, notional: number): number | null {
  const r = simulateOrder(levels, mid, side, notional, 0);
  return r.bookExhausted || r.slipBps == null ? null : r.slipBps;
}

// green (cheap) → red (expensive); transparent when the clip can't fill.
function bpsHeat(bps: number | null): string {
  if (bps == null) return 'transparent';
  const t = Math.min(1, bps / 15); // 15 bps ≈ full red
  const hue = 130 - t * 130;
  return `hsl(${hue} 58% 45% / 0.20)`;
}

type CmpRow = { key: string; label: string; highlight: boolean; bids: OrderbookLevel[]; asks: OrderbookLevel[]; stats: OrderbookStats };

function CompareLiquidityTable({ book, compare, base }: { book: OrderbookSnapshot; compare: OrderbookCompare | null; base: string }) {
  const [side, setSide] = useState<Side>('buy');

  const rows = useMemo<CmpRow[]>(() => {
    const out: CmpRow[] = [{ key: 'bulk', label: 'BULK', highlight: true, bids: book.bids, asks: book.asks, stats: book.stats }];
    for (const v of compare?.venues ?? []) {
      if (v.ok && v.bids && v.asks && v.stats) {
        out.push({ key: v.id, label: v.label, highlight: false, bids: v.bids, asks: v.asks, stats: v.stats });
      }
    }
    return out;
  }, [book, compare]);

  const th = 'px-3 py-2 text-right text-[11px] font-medium uppercase tracking-wide text-[var(--role-content-subtle)] whitespace-nowrap';
  const td = 'px-3 py-2.5 text-right tabular-nums text-xs whitespace-nowrap';

  return (
    <div className="glass-card flex flex-col">
      <div className="panel-header">
        <div className="min-w-0">
          <h2 className="panel-title t-h2">Cross-exchange liquidity</h2>
          <p className="t-caption truncate">{base} {side === 'buy' ? 'BUY' : 'SELL'} ladder · slippage in bps to fill each clip</p>
        </div>
        <div className="toggle-group">
          <button onClick={() => setSide('buy')} className={cn('toggle-btn', side === 'buy' && 'active')}>Buy</button>
          <button onClick={() => setSide('sell')} className={cn('toggle-btn', side === 'sell' && 'active')}>Sell</button>
        </div>
      </div>

      <div className="min-h-0 overflow-x-auto custom-scrollbar">
        <table className="w-full border-collapse">
          <thead>
            <tr className="border-b border-[var(--role-line)]">
              <th className={cn(th, 'text-left')}>Exchange</th>
              <th className={th}>Mid</th>
              <th className={th}>Spread</th>
              <th className={th}>Best Bid</th>
              <th className={th}>Best Ask</th>
              {CMP_SIZES.map((s) => (
                <th key={s} className={th}>{formatUsd(s)}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const levels = side === 'buy' ? r.asks : r.bids;
              const mid = r.stats.mid ?? 0;
              return (
                <tr
                  key={r.key}
                  className="border-b border-[var(--role-line-subtle)] last:border-0"
                  style={r.highlight ? { background: 'rgb(var(--pos-rgb) / 0.06)' } : undefined}
                >
                  <td className={cn(td, 'text-left')}>
                    <span className="flex items-center gap-2">
                      {r.highlight && <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: 'var(--role-chrome)' }} />}
                      <span className={cn('font-sans font-medium', r.highlight ? 'text-[var(--role-content)]' : 'text-[var(--role-content-muted)]')}>{r.label}</span>
                    </span>
                  </td>
                  <td className={cn(td, 'text-[var(--role-content-muted)]')}>{mid ? `$${formatPrice(mid)}` : '-'}</td>
                  <td className={cn(td, 'text-[var(--role-content-muted)]')}>{formatBps(r.stats.spreadBps)}</td>
                  <td className={td} style={{ color: 'var(--pos)' }}>{r.stats.bestBid ? `$${formatPrice(r.stats.bestBid.px)}` : '-'}</td>
                  <td className={td} style={{ color: 'var(--neg)' }}>{r.stats.bestAsk ? `$${formatPrice(r.stats.bestAsk.px)}` : '-'}</td>
                  {CMP_SIZES.map((s) => {
                    const bps = mid ? slipForSize(levels, mid, side, s) : null;
                    return (
                      <td key={s} className={td} style={{ backgroundColor: bpsHeat(bps), color: bps == null ? 'var(--role-content-subtle)' : 'var(--role-content)' }}>
                        {bps == null ? '-' : `${bps.toFixed(2)}`}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="px-3 py-2 text-[11px] text-[var(--role-content-subtle)]">
        Cells show pure book slippage (bps). "-" means the clip is larger than the visible book on that venue. Venue books are top-of-book depth from each exchange's public feed.
      </p>
    </div>
  );
}

// ----------------------------------------------------------------------------
// Multi-venue market depth — cumulative resting $ by % from mid, one line per
// venue, with a ± distance filter. Renders in place of the BULK depth chart
// whenever a venue overlay is toggled on.
// ----------------------------------------------------------------------------

function MultiVenueDepthPanel({ venues }: { venues: ActiveVenue[] }) {
  const [dist, setDist] = useState(0.005); // ±0.5% default
  const C = usePaletteColors();

  const data = useMemo(() => buildMergedDepth(venues, dist), [venues, dist]);
  // Per-venue totals + quote stats for the legend chips and the tooltip sublines.
  const meta = useMemo(() =>
    venues.map((v) => ({
      id: v.id, label: v.label, color: v.color, mid: v.mid, spreadBps: v.spreadBps,
      bidTotal: v.bids.reduce((s, l) => s + l.px * l.sz, 0),
      askTotal: v.asks.reduce((s, l) => s + l.px * l.sz, 0),
    })), [venues]);
  const metaById = useMemo(() => new Map(meta.map((m) => [m.id, m])), [meta]);

  const axisTick = { fill: C.subtle, fontSize: 10 };
  const dpct = dist * 100;
  // Draw BULK last so its (often shallower) line sits on top and stays visible.
  const drawOrder = [...venues.filter((v) => v.id !== 'bulk'), ...venues.filter((v) => v.id === 'bulk')];

  return (
    <div className="glass-card flex h-full flex-col">
      {/* Title + ±distance filter, one row. */}
      <div className="panel-header">
        <h2 className="panel-title t-h2">Market depth</h2>
        <div className="flex items-center gap-0.5">
          {DEPTH_DISTANCES.map((d) => (
            <button
              key={d}
              onClick={() => setDist(d)}
              className={cn(
                'rounded px-1.5 py-0.5 text-[10px] font-medium tabular-nums whitespace-nowrap transition-colors',
                dist === d ? 'bg-[var(--accent)] text-[var(--accent-text)]' : 'text-[var(--role-content-subtle)] hover:text-[var(--role-content)]',
              )}
            >
              {distLabel(d)}
            </button>
          ))}
        </div>
      </div>

      {/* Venue chips with bid/ask totals. */}
      <div className="flex flex-wrap items-center gap-1.5 px-4 pt-0.5">
        {meta.map((m) => (
          <span key={m.id} className="flex items-center gap-1.5 rounded-lg border border-[var(--role-line-subtle)] px-2 py-1 text-[11px]">
            <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: m.color }} />
            <span className="font-medium text-[var(--role-content)]">{m.label}</span>
            <span className="tabular-nums text-[var(--role-content-subtle)]">bid ${formatCompact(m.bidTotal)} / ask ${formatCompact(m.askTotal)}</span>
          </span>
        ))}
      </div>

      <div className="min-h-0 flex-1 px-2 py-2">
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={data} margin={{ top: 8, right: 8, bottom: 4, left: 4 }}>
            <defs>
              {venues.map((v) => (
                <linearGradient key={v.id} id={`dep-${v.id}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={v.color} stopOpacity={0.16} />
                  <stop offset="100%" stopColor={v.color} stopOpacity={0.02} />
                </linearGradient>
              ))}
            </defs>
            <XAxis dataKey="pct" type="number" domain={[-dpct, dpct]} allowDataOverflow
              tickFormatter={(v) => `${v}%`} tick={axisTick} axisLine={{ stroke: 'var(--role-line)' }} tickLine={false} />
            <YAxis tickFormatter={(v) => `$${formatCompact(v)}`} tick={axisTick} axisLine={false} tickLine={false} width={52} />
            <ReferenceLine x={0} stroke="var(--role-content-subtle)" strokeDasharray="3 3" strokeOpacity={0.5} label={{ value: 'mid', position: 'top', fill: 'var(--role-content-subtle)', fontSize: 10 }} />
            <Tooltip
              cursor={{ stroke: 'var(--role-content-subtle)', strokeDasharray: '3 3', strokeOpacity: 0.4 }}
              content={({ active, payload, label }) => {
                if (!active || !payload || !payload.length) return null;
                const q = Number(label);
                const side = q < 0 ? 'Bid' : q > 0 ? 'Ask' : 'Mid';
                const rows = payload
                  .map((p: any) => ({ id: p.dataKey as string, value: Number(p.value), color: p.stroke as string, m: metaById.get(p.dataKey) }))
                  .filter((r) => r.m)
                  .sort((a, b) => b.value - a.value);
                return (
                  <div className="min-w-[230px] rounded-[var(--radius-sm)] border border-[var(--role-line)] bg-[var(--role-surface)] px-3 py-2.5 shadow-[var(--shadow-lg)]">
                    <p className="mb-2 text-[11px] font-medium text-[var(--role-content)]">{side} {Math.abs(q).toFixed(2)}% from mid</p>
                    {rows.map((r) => (
                      <div key={r.id} className="mb-1.5 last:mb-0">
                        <div className="flex items-center gap-2 tabular-nums text-xs">
                          <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: r.color }} />
                          <span className="text-[var(--role-content)]">{r.m!.label}</span>
                          <span className="ml-auto font-medium text-[var(--role-content)]">${formatCompact(r.value)}</span>
                        </div>
                        <p className="pl-3.5 text-[10px] text-[var(--role-content-subtle)]">Mid ${formatPrice(r.m!.mid)} · Spread {r.m!.spreadBps != null ? r.m!.spreadBps.toFixed(2) : '-'} bps</p>
                      </div>
                    ))}
                  </div>
                );
              }}
            />
            {drawOrder.map((v) => (
              <Area key={v.id} type="stepAfter" dataKey={v.id} stroke={v.color} fill={`url(#dep-${v.id})`} strokeWidth={2} dot={false} activeDot={{ r: 3, strokeWidth: 0 }} isAnimationActive={false} />
            ))}
          </AreaChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

// ----------------------------------------------------------------------------
// Multi-venue price impact — slippage vs order size, one line per venue, for a
// chosen side. Renders in place of the BULK impact curve when comparing.
// ----------------------------------------------------------------------------

// Floor for log-scale rendering: a log axis can't take 0, and sub-0.01 bps
// slippage is visually meaningless anyway.
const LOG_FLOOR_BPS = 0.01;
const IMPACT_RANGES: { label: string; max: number | null }[] = [
  { label: '$10M', max: 10_000_000 },
  { label: '$100M', max: 100_000_000 },
  { label: 'Full', max: null },
];

function MultiVenueImpactPanel({ venues }: { venues: ActiveVenue[] }) {
  const [side, setSide] = useState<Side>('buy');
  const [metric, setMetric] = useState<'slip' | 'allin'>('slip');
  const [logScale, setLogScale] = useState(true);
  const C = usePaletteColors();
  const [xmax, setXmax] = useState<number | null>(10_000_000);

  const data = useMemo(() => {
    const key = metric === 'allin' ? 'allInBps' : 'slipBps';
    const all: Record<string, number>[] = [];
    for (const v of venues) {
      const levels = side === 'buy' ? v.asks : v.bids;
      for (const p of buildImpactCurve(levels, v.mid, side, v.takerBps)) {
        if (xmax != null && p.notional > xmax) break; // points are ascending per venue
        if (logScale && p.notional <= 0) continue;    // log axis can't render 0
        all.push({ notional: p.notional, [v.id]: logScale ? Math.max(p[key], LOG_FLOOR_BPS) : p[key] });
      }
    }
    return all.sort((a, b) => (a.notional as number) - (b.notional as number));
  }, [venues, side, metric, logScale, xmax]);

  // Explicit ticks + a numeric domain that matches them. Without a fixed numeric
  // domain, recharts regenerates its own ticks (labelling every data point across
  // five deep books) and they collapse into a grey smear along the axis.
  const { xTicks, xDomain } = useMemo(() => {
    const ns = data.map((d) => d.notional as number).filter((n) => n > 0);
    if (ns.length === 0) return { xTicks: undefined, xDomain: (logScale ? ['auto', 'auto'] : [0, 'dataMax']) as [number | string, number | string] };
    const lo = Math.min(...ns), hi = Math.max(...ns);
    if (logScale) {
      const t: number[] = [];
      for (let e = Math.floor(Math.log10(lo)); e <= Math.ceil(Math.log10(hi)); e++) {
        const v = Math.pow(10, e);
        if (v >= lo * 0.6 && v <= hi * 1.6) t.push(v);
      }
      return { xTicks: t.length ? t : undefined, xDomain: ['auto', 'auto'] as [string, string] };
    }
    const t = niceTicks(0, hi, 5);
    return { xTicks: t, xDomain: [0, t[t.length - 1]] as [number, number] };
  }, [data, logScale]);

  // Same treatment for the y (bps) axis, so tick labels are uniformly formatted
  // instead of a mix of "40", "15", "5.0", "0.00".
  const { yTicks, yDomain, yFmt } = useMemo(() => {
    let hi = 0, lo = Infinity;
    for (const d of data) for (const v of venues) {
      const y = d[v.id] as number | undefined;
      if (typeof y === 'number' && isFinite(y)) { if (y > hi) hi = y; if (y > 0 && y < lo) lo = y; }
    }
    if (hi <= 0) return { yTicks: undefined, yDomain: (logScale ? ['auto', 'auto'] : [0, 'auto']) as [number | string, number | string], yFmt: (v: number) => v.toFixed(0) };
    if (logScale) {
      const t: number[] = [];
      for (let e = Math.floor(Math.log10(lo)); e <= Math.ceil(Math.log10(hi)); e++) {
        const v = Math.pow(10, e);
        if (v >= lo * 0.5 && v <= hi * 2) t.push(v);
      }
      const fmt = (v: number) => (v >= 1 ? v.toFixed(0) : v >= 0.1 ? v.toFixed(1) : v.toFixed(2));
      return { yTicks: t.length ? t : undefined, yDomain: ['auto', 'auto'] as [string, string], yFmt: fmt };
    }
    const t = niceTicks(0, hi, 4);
    const step = t.length > 1 ? t[1] - t[0] : t[0];
    const dec = step >= 1 ? 0 : step >= 0.1 ? 1 : 2;
    return { yTicks: t, yDomain: [0, t[t.length - 1]] as [number, number], yFmt: (v: number) => v.toFixed(dec) };
  }, [data, venues, logScale]);

  const axisTick = { fill: C.subtle, fontSize: 10 };

  return (
    <div className="glass-card flex h-full flex-col">
      <div className="panel-header">
        <div className="min-w-0">
          <h2 className="panel-title t-h2">Price impact</h2>
          <p className="t-caption truncate">{side === 'buy' ? 'buy' : 'sell'} slippage vs order size, across venues</p>
        </div>
        <div className="flex items-center gap-2">
          <div className="toggle-group">
            <button onClick={() => setSide('buy')} className={cn('toggle-btn', side === 'buy' && 'active')}>Buy</button>
            <button onClick={() => setSide('sell')} className={cn('toggle-btn', side === 'sell' && 'active')}>Sell</button>
          </div>
          <div className="toggle-group">
            <button onClick={() => setMetric('slip')} className={cn('toggle-btn', metric === 'slip' && 'active')}>Slippage</button>
            <button onClick={() => setMetric('allin')} className={cn('toggle-btn', metric === 'allin' && 'active')}>All-in</button>
          </div>
        </div>
      </div>

      {/* Toolbar: venue legend (left) + scale / x-range controls (right), one row. */}
      <div className="flex items-center justify-between gap-3 px-4 pt-1">
        <div className="flex flex-wrap items-center gap-3">
          {venues.map((v) => (
            <span key={v.id} className="flex items-center gap-1.5 text-[11px] text-[var(--role-content-muted)]">
              <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: v.color }} /> {v.label}
            </span>
          ))}
        </div>
        <div className="flex items-center gap-2">
          <div className="flex items-center gap-0.5">
            {IMPACT_RANGES.map((r) => (
              <button
                key={r.label}
                onClick={() => setXmax(r.max)}
                className={cn(
                  'rounded px-1.5 py-0.5 text-[10px] font-medium tabular-nums whitespace-nowrap transition-colors',
                  xmax === r.max ? 'bg-[var(--accent)] text-[var(--accent-text)]' : 'text-[var(--role-content-subtle)] hover:text-[var(--role-content)]',
                )}
              >
                {r.label}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-0.5">
            {([['Log', true], ['Linear', false]] as const).map(([label, isLog]) => (
              <button
                key={label}
                onClick={() => setLogScale(isLog)}
                className={cn(
                  'rounded px-1.5 py-0.5 text-[10px] font-medium whitespace-nowrap transition-colors',
                  logScale === isLog ? 'bg-[var(--accent)] text-[var(--accent-text)]' : 'text-[var(--role-content-subtle)] hover:text-[var(--role-content)]',
                )}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="min-h-0 flex-1 px-2 py-2">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={data} margin={{ top: 8, right: 30, bottom: 4, left: 4 }}>
            <XAxis dataKey="notional" type="number"
              scale={logScale ? 'log' : 'linear'}
              domain={xDomain} allowDataOverflow
              ticks={xTicks} interval={0} minTickGap={24}
              tickFormatter={(v) => formatUsd(v)} tick={axisTick} axisLine={{ stroke: 'var(--role-line)' }} tickLine={false} />
            <YAxis
              scale={logScale ? 'log' : 'linear'}
              domain={yDomain} allowDataOverflow
              ticks={yTicks} interval={0}
              tickFormatter={yFmt}
              tick={axisTick} axisLine={false} tickLine={false} width={44} unit=" bps" />
            <Tooltip
              cursor={{ stroke: 'var(--role-content-subtle)', strokeDasharray: '3 3', strokeOpacity: 0.4 }}
              content={({ active, payload, label }) => {
                if (!active || !payload || !payload.length) return null;
                return (
                  <div className="min-w-[180px] rounded-[var(--radius-sm)] border border-[var(--role-line)] bg-[var(--role-surface)] px-3 py-2 shadow-[var(--shadow-lg)]">
                    <p className="mb-1.5 tabular-nums text-[11px] text-[var(--role-content-subtle)]">Order size {formatUsd(Number(label))}</p>
                    {payload.map((p: any) => (
                      <p key={p.dataKey} className="flex items-center gap-2 tabular-nums text-xs">
                        <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: p.stroke }} />
                        <span className="text-[var(--role-content-muted)]">{venues.find((v) => v.id === p.dataKey)?.label ?? p.dataKey}</span>
                        <span className="ml-auto font-medium text-[var(--role-content)]">{Number(p.value).toFixed(2)} bps</span>
                      </p>
                    ))}
                  </div>
                );
              }}
            />
            {venues.map((v) => (
              <Line key={v.id} type="monotone" dataKey={v.id} stroke={v.color} strokeWidth={1.75} dot={false} connectNulls isAnimationActive={false} />
            ))}
          </LineChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

// ----------------------------------------------------------------------------
// Page
// ----------------------------------------------------------------------------

export default function OrderBookPage() {
  const [coin, setCoin] = useState<Market>('BTC-USD');
  const [enabled, setEnabled] = useState<Record<string, boolean>>({});
  const { network } = useCurrentNetwork();
  const [book, setBook] = useState<OrderbookSnapshot | null>(null);
  const [compare, setCompare] = useState<OrderbookCompare | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [initialLoading, setInitialLoading] = useState(true);
  // BULK's authoritative size-impact curve (deep — fixes our 20-level book
  // walk hitting ∞ on large orders). null if BULK hasn't published one.
  const [impact, setImpact] = useState<ImpactCurve | null>(null);
  const lastFetchedCoinRef = useRef<Market | null>(null);

  // Deep-link support for the ⌘K command palette, which links markets here as
  // /analytics/orderbook?coin=SYMBOL. Read it client-side on mount (no
  // useSearchParams, so the static route needs no Suspense boundary) and
  // preselect the coin when it looks like a valid market symbol.
  useEffect(() => {
    const c = new URLSearchParams(window.location.search).get('coin');
    if (c && /^[A-Z0-9]+-USD$/.test(c)) setCoin(c as Market);
  }, []);

  const fetchBook = useCallback(async (target: Market, resetLoading: boolean) => {
    if (resetLoading) setInitialLoading(true);
    try {
      // Ask for the full book (BULK returns however many real levels exist —
      // ~130 on testnet, spanning well past ±2% of mid). The ladder still shows
      // the top 20; the depth/impact/compare tools walk the whole thing.
      const snap = await analytics.getOrderbook(target, 500);
      if (lastFetchedCoinRef.current !== target && lastFetchedCoinRef.current !== null) return;
      setBook(snap);
      setError(null);
    } catch (err) {
      console.error('Failed to load order book:', err);
      setError(err instanceof Error ? err.message : 'Failed to load order book');
    } finally {
      if (resetLoading) setInitialLoading(false);
    }
  }, []);

  useEffect(() => {
    lastFetchedCoinRef.current = coin;
    setBook(null);
    fetchBook(coin, true);
  }, [coin, fetchBook, network]);

  // BULK's authoritative impact curve for this market, polled every 30s.
  useEffect(() => {
    let alive = true;
    const pull = () => analytics.getImpact(coin.replace('-USD', ''))
      .then((r) => { if (alive) setImpact(r); })
      .catch(() => { if (alive) setImpact(null); });
    setImpact(null);
    pull();
    const id = setInterval(pull, 30_000);
    return () => { alive = false; clearInterval(id); };
  }, [coin, network]);

  useEffect(() => {
    const id = setInterval(() => fetchBook(coin, false), REFRESH_INTERVAL_MS);
    return () => clearInterval(id);
  }, [coin, fetchBook, network]);

  const enabledIds = OVERLAY_VENUES.filter((v) => v.available && enabled[v.id]).map((v) => v.id);
  const comparing = enabledIds.length > 0;
  const enabledKey = enabledIds.join(',');
  const toggleVenue = (id: string) => setEnabled((e) => ({ ...e, [id]: !e[id] }));

  // Cross-exchange feed — only polled while a venue overlay is toggled on.
  useEffect(() => {
    if (!enabledKey) { setCompare(null); return; }
    let alive = true;
    const load = async () => {
      try { const c = await analytics.getOrderbookCompare(coin, enabledKey.split(',')); if (alive) setCompare(c); } catch { /* keep last */ }
    };
    load();
    const id = setInterval(load, REFRESH_INTERVAL_MS);
    return () => { alive = false; clearInterval(id); };
  }, [enabledKey, coin, network]);

  const stats = book?.stats;

  // BULK is always drawn first; enabled + live venues overlay on top.
  const activeVenues = useMemo<ActiveVenue[]>(() => {
    if (!book) return [];
    const list: ActiveVenue[] = [{
      id: 'bulk', label: 'BULK', color: VENUE_COLOR.bulk,
      bids: book.bids, asks: book.asks, mid: book.stats.mid ?? 0, takerBps: BULK_TAKER_BPS, spreadBps: book.stats.spreadBps,
    }];
    for (const v of compare?.venues ?? []) {
      if (v.ok && v.bids && v.asks && v.stats?.mid) {
        list.push({
          id: v.id, label: v.label, color: VENUE_COLOR[v.id] ?? 'var(--coin-7)',
          bids: v.bids, asks: v.asks, mid: v.stats.mid, takerBps: v.takerBps ?? 0, spreadBps: v.stats.spreadBps,
        });
      }
    }
    return list;
  }, [book, compare]);
  const multi = comparing && activeVenues.length > 1;

  // Headline figures for the masthead and the strip under it.
  const sym = coin.replace(/-USD$/, '');
  const mid = stats?.mid ?? null;
  const bidD = stats?.bidDepth2pctUsd ?? 0, askD = stats?.askDepth2pctUsd ?? 0;
  const bidShare = bidD + askD > 0 ? bidD / (bidD + askD) : null;
  const lean = bidShare === null ? null : bidShare > 0.55 ? 'leaning to the bids' : bidShare < 0.45 ? 'leaning to the asks' : 'roughly balanced';
  const cost100k = (() => {
    if (!book || mid == null) return null;
    const side = (sd: Side) => bulkBookBps(impact, mid, sd, 100_000) ?? simulateOrder(sd === 'buy' ? book.asks : book.bids, mid, sd, 100_000, 0).slipBps;
    const b = side('buy'), a = side('sell');
    return b != null && a != null ? b + a : null;
  })();

  return (
    <div className="ob-note mx-auto w-full max-w-[1280px] px-4 py-6 md:px-8 md:py-10">
      {/* Masthead */}
      <header className="mb-2">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
          <div className="max-w-[760px]">
            <h1 className="text-[32px] font-medium leading-[1.1] tracking-tight text-[var(--text-primary)] md:text-[42px]">
              The {sym} order book, live
              <span className="ml-2 inline-block align-middle"><InfoTip label="About the order book" width={360}>
                Every resting order on BULK for this market, rebuilt from BULK&apos;s public feed and refreshed every few seconds.
                Depth counts bids and asks within ±2% of the mid. Cost to trade $100K is buying it and selling it straight back, against the mid, using BULK&apos;s own full-book impact curve where the shown levels run out.
              </InfoTip></span>
            </h1>
            <p className="mt-3 text-[16px] leading-relaxed text-[var(--text-secondary)] [&_b]:font-medium [&_b]:text-[var(--text-primary)]">
              {book && mid != null
                ? <>Mid <b>${formatPrice(mid)}</b>, spread <b>{formatBps(stats?.spreadBps)} bps</b>. <b>${formatCompact(bidD)}</b> of bids and <b>${formatCompact(askD)}</b> of asks rest within 2% of the price{lean ? <>, {lean}</> : null}.</>
                : 'Depth, the live ladder, and what it costs to trade size on BULK.'}
            </p>
          </div>
          <div className="flex items-center gap-2 lg:shrink-0">
            <CompareMenu enabled={enabled} onToggle={toggleVenue} />
            <MarketSelector value={coin} onChange={setCoin} />
          </div>
        </div>
        {book && (
          <div className="mt-8 grid grid-cols-2 gap-y-6 border-t border-[var(--border-color)] pt-6 lg:grid-cols-4">
            {([
              ['Mid price', mid != null ? `$${formatPrice(mid)}` : '—', stats?.bestBid && stats?.bestAsk ? `Bid ${formatPrice(stats.bestBid.px)}, ask ${formatPrice(stats.bestAsk.px)}` : 'Book midpoint'],
              ['Spread', `${formatBps(stats?.spreadBps)} bps`, stats?.spreadAbs != null ? `$${stats.spreadAbs.toFixed(4)} wide` : 'Best ask over best bid'],
              ['Depth within ±2%', `$${formatCompact(bidD + askD)}`, bidShare !== null ? `${Math.round(bidShare * 100)}% bids, ${Math.round((1 - bidShare) * 100)}% asks` : 'Both sides'],
              ['Cost to trade $100K', cost100k != null ? `${formatBps(cost100k)} bps` : '—', 'Buy and sell back, before fees'],
            ] as const).map(([k, v, h], n) => (
              <div key={k} className={cn('min-w-0 lg:px-6', n % 2 === 1 && 'pl-6 max-lg:border-l max-lg:border-[var(--border-color)]', n > 0 && 'lg:border-l lg:border-[var(--border-color)]', n === 0 && 'lg:pl-0')}>
                <div className="text-[13px] leading-snug text-[var(--text-secondary)] lg:truncate">{k}</div>
                <div className="mt-1 text-[24px] font-medium leading-tight tabular-nums tracking-tight text-[var(--text-primary)] md:text-[28px] lg:truncate">{v}</div>
                <div className="mt-1 text-[12px] leading-snug text-[var(--text-tertiary)] lg:truncate">{h}</div>
              </div>
            ))}
          </div>
        )}
      </header>

      {error && !initialLoading && (
        <div className="my-4 rounded-[var(--radius-sm)] border px-4 py-2 text-sm" style={{ borderColor: 'rgb(var(--neg-rgb) / 0.3)', backgroundColor: 'rgb(var(--neg-rgb) / 0.1)', color: 'var(--neg)' }}>
          {error}
        </div>
      )}

      <NoteSection title="The book right now"
        lead={multi ? <>BULK against the venues you turned on, at the same distance from each venue&apos;s own mid.</> : <>Cumulative depth on each side of the mid, and the top 20 levels of the ladder. Updates every few seconds.</>}>
        <div className="grid grid-cols-1 gap-8 lg:grid-cols-12">
          <div className="h-[300px] lg:col-span-7 lg:h-[560px]">
            {initialLoading || !book ? (
              <div className="flex h-full items-center justify-center">
                {initialLoading ? <div className="h-7 w-7 animate-spin rounded-full border-b-2 border-[var(--role-chrome)]" /> : <span className="text-sm text-[var(--role-content-subtle)]">No depth data.</span>}
              </div>
            ) : multi ? (
              <LazySection minHeight={420}><MultiVenueDepthPanel venues={activeVenues} /></LazySection>
            ) : (
              <DepthChartPanel book={book} mid={stats?.mid ?? null} />
            )}
          </div>
          <div className="h-[560px] lg:col-span-5">
            {initialLoading ? <div className="h-full animate-pulse rounded-xl bg-[var(--bg-muted)]" /> : book ? <OrderBookPanel book={book} levels={20} /> : (
              <div className="flex h-full items-center justify-center text-sm text-[var(--role-content-subtle)]">No order book data.</div>
            )}
          </div>
        </div>
      </NoteSection>

      {book && mid != null && (() => {
        const rows = distanceRows(book, mid);
        const r10 = rows.find((r) => r.bp === 10), r100 = rows.find((r) => r.bp === 100);
        return (
          <NoteSection title="Liquidity at every distance from the mid"
            lead={<>Bids and asks resting within each distance of the mid, from the top of the book out to 1%.{r10 && r100 ? <> <b className="font-medium text-[var(--text-primary)]">{r10.atLeast ? 'At least ' : ''}${formatCompact(r10.bid + r10.ask)}</b> within ±10bp, <b className="font-medium text-[var(--text-primary)]">{r100.atLeast ? 'at least ' : ''}${formatCompact(r100.bid + r100.ask)}</b> within ±1%.</> : null}</>}
            note={<>Counted level by level from BULK&apos;s full live order book: the dollar value (price × size) of every bid at or above, and every ask at or below, the given distance from the mid. 1bp is 0.01%. &quot;At least&quot; means the book we received ends inside that distance.</>}>
            <DistanceLadder rows={rows} />
          </NoteSection>
        );
      })()}

      {book && (
        <NoteSection title="Spread at every size" lead={<>What a round trip costs as the size grows, with the best bid and ask, mark against the oracle, and depth on each side.</>}>
          <LiquidityCard coin={coin} book={book} impact={impact} />
        </NoteSection>
      )}

      <NoteSection title="How the book has changed" className="ob-history"
        lead={<>Cost to trade, spread and depth for {sym}, recorded every 5 minutes, and the cost of a $100K round trip by hour of day.</>}
        note={<>Cost to trade is a round trip, buying and selling the size at once, against the mid price. Depth is both sides within ±2%. Recorded every 5 minutes from BULK&apos;s own book.</>}>
        <LazySection minHeight={520}><LiquidityHistory coin={coin} /></LazySection>
      </NoteSection>

      <NoteSection title="Trading size"
        lead={<>Simulate a market order, see resting liquidity next to the mid and the slippage at each size, and how impact grows into the millions.</>}>
        <div className="grid grid-cols-1 gap-8 lg:grid-cols-12">
          <div className="lg:col-span-4 lg:h-[520px]">
            {initialLoading || !book ? <div className="h-[520px] animate-pulse rounded-xl bg-[var(--bg-muted)] lg:h-full" /> : <SizeSimPanel book={book} mid={stats?.mid ?? null} impact={impact} />}
          </div>
          <div className="lg:col-span-4 lg:h-[520px]">
            {initialLoading || !book ? <div className="h-[520px] animate-pulse rounded-xl bg-[var(--bg-muted)] lg:h-full" /> : <TwoSidedDepthPanel book={book} mid={stats?.mid ?? null} impact={impact} />}
          </div>
          <div className="h-[320px] lg:col-span-4 lg:h-[520px]">
            {initialLoading || !book ? <div className="h-full animate-pulse rounded-xl bg-[var(--bg-muted)]" /> : multi ? <MultiVenueImpactPanel venues={activeVenues} /> : <ImpactCurvePanel book={book} mid={stats?.mid ?? null} impact={impact} />}
          </div>
        </div>
      </NoteSection>

      {multi && book && (
        <NoteSection title="Against other venues" lead={<>Slippage for the same order sizes on BULK and on each venue you turned on.</>}>
          <CompareLiquidityTable book={book} compare={compare} base={sym} />
        </NoteSection>
      )}
    </div>
  );
}

/** One section of the note: a big title (method behind the (i)), a sentence, then the content. */
function NoteSection({ title, lead, note, className, children }: { title: React.ReactNode; lead?: React.ReactNode; note?: React.ReactNode; className?: string; children: React.ReactNode }) {
  return (
    <section className={cn('border-t border-[var(--border-color)] py-10', className)}>
      <div className="mb-6 max-w-[820px]">
        <h2 className="text-[24px] font-medium leading-[1.15] tracking-tight text-[var(--text-primary)] md:text-[30px]">
          {title}
          {note && <span className="ml-2 inline-block align-middle"><InfoTip label="How this is measured" width={340}>{note}</InfoTip></span>}
        </h2>
        {lead && <p className="mt-2.5 text-[15px] leading-relaxed text-[var(--text-secondary)]">{lead}</p>}
      </div>
      {children}
    </section>
  );
}

// ── Liquidity at every distance ─────────────────────────────────────────────

const DISTANCES = [0, 0.1, 0.25, 0.5, 1, 2, 5, 10, 25, 50, 100] as const; // bp; 0 = best level only
type DistRow = { bp: number; bid: number; ask: number; atLeast: boolean };

/** Dollar depth on each side within each distance of the mid, from the full book. */
function distanceRows(book: OrderbookSnapshot, mid: number): DistRow[] {
  const usdOf = (l: OrderbookLevel) => l.px * l.sz;
  // A partial book (BULK's REST top 20, or the 500-level cap) can end inside a band: then the
  // figure is a floor. The whole live book ending inside a band just means no more orders.
  const bidsEnd = book.bids.length ? book.bids[book.bids.length - 1].px : mid;
  const asksEnd = book.asks.length ? book.asks[book.asks.length - 1].px : mid;
  const partial = (n: number) => !book.full || n >= 500;
  return DISTANCES.map((bp) => {
    if (bp === 0) return { bp, bid: book.bids[0] ? usdOf(book.bids[0]) : 0, ask: book.asks[0] ? usdOf(book.asks[0]) : 0, atLeast: false };
    const lo = mid * (1 - bp / 1e4), hi = mid * (1 + bp / 1e4);
    const bid = book.bids.filter((l) => l.px >= lo).reduce((t, l) => t + usdOf(l), 0);
    const ask = book.asks.filter((l) => l.px <= hi).reduce((t, l) => t + usdOf(l), 0);
    const atLeast = (partial(book.bids.length) && bidsEnd >= lo) || (partial(book.asks.length) && asksEnd <= hi);
    return { bp, bid, ask, atLeast };
  });
}

function DistanceLadder({ rows }: { rows: DistRow[] }) {
  const max = Math.max(1, ...rows.map((r) => Math.max(r.bid, r.ask)));
  const label = (bp: number) => (bp === 0 ? 'Top of book' : `±${bp}bp`);
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[720px] text-[14px] tabular-nums">
        <thead>
          <tr className="border-b border-[var(--border-color)] text-[12px] text-[var(--text-tertiary)]">
            <th className="py-2 pr-3 text-left font-normal">Bids</th>
            <th className="w-[30%] py-2 font-normal" />
            <th className="py-2 px-3 text-center font-normal">From mid</th>
            <th className="w-[30%] py-2 font-normal" />
            <th className="py-2 pl-3 text-right font-normal">Asks</th>
            <th className="py-2 pl-6 text-right font-normal">Both sides</th>
            <th className="py-2 pl-6 text-right font-normal">Bid / ask</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const total = r.bid + r.ask;
            const share = total > 0 ? r.bid / total : 0.5;
            const tilt = share > 0.55 ? 'var(--pos)' : share < 0.45 ? 'var(--neg)' : 'var(--text-secondary)';
            const hot = r.bp === 10;
            const pre = r.atLeast ? '≥ ' : '';
            return (
              <tr key={r.bp} className={cn('border-b border-[var(--border-color)]/60', hot && 'bg-[var(--bg-muted)]')}>
                <td className="py-2.5 pr-3 text-left text-[var(--text-primary)]">{pre}${formatCompact(r.bid)}</td>
                <td className="py-2.5">
                  <div className="flex justify-end"><span className="h-2 rounded-l-sm" style={{ width: `${(r.bid / max) * 100}%`, minWidth: r.bid > 0 ? 2 : 0, background: 'var(--pos)', opacity: 0.75 }} /></div>
                </td>
                <td className={cn('whitespace-nowrap px-3 py-2.5 text-center', hot ? 'text-[var(--text-primary)]' : 'text-[var(--text-secondary)]')}>{label(r.bp)}</td>
                <td className="py-2.5">
                  <div className="flex"><span className="h-2 rounded-r-sm" style={{ width: `${(r.ask / max) * 100}%`, minWidth: r.ask > 0 ? 2 : 0, background: 'var(--neg)', opacity: 0.75 }} /></div>
                </td>
                <td className="py-2.5 pl-3 text-right text-[var(--text-primary)]">{pre}${formatCompact(r.ask)}</td>
                <td className="py-2.5 pl-6 text-right text-[var(--text-secondary)]">{pre}${formatCompact(total)}</td>
                <td className="py-2.5 pl-6 text-right" style={{ color: tilt }}>{Math.round(share * 100)} / {100 - Math.round(share * 100)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
