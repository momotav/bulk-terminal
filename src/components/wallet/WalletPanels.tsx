'use client';
import { OptionSelect } from '@/components/ui/OptionSelect';

// The wallet page's analysis panels: market treemap, gross to net, maker/taker,
// PnL calendar, trade history, funding and transfers. Each takes figures that
// were already reconciled against BULK's account totals, and says so when a
// busy wallet's history is partial instead of presenting a sample as a total.

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { ArrowUpRight, ChevronLeft, ChevronRight } from 'lucide-react';
import { CopyLinkButton } from '@/components/CopyLinkButton';
import { cn, formatCompact, type WalletFunding } from '@/lib/api';
import { coinOf, dayKey, formatPx, money, pnlColor, shortDate, signed } from '@/lib/walletFormat';
import { gridCells, squarify, type MarketRow, type SideStats, type WalletFillLite } from '@/lib/walletMetrics';
import { CoinIcon } from '@/components/CoinIcon';
import { Sparkline } from '@/components/Sparkline';
import { drawable } from '@/lib/walletSeries';
import { MoreFooter, usePaged } from '@/components/wallet/BulkRow';

/** A strip of headline figures at the top of a tab. */
export interface StatItem {
  label: string; hint?: string; value: ReactNode; color?: string;
  bar?: { pct: number; color: string };
  /** History behind the number, drawn under it like the analytics KPIs. */
  series?: number[];
  /** Directional series (PnL, long/short) take green/red; magnitudes take gold. */
  seriesColor?: string;
}

export function StatStrip({ items }: { items: StatItem[] }) {
  // BULK's portfolio cards: one rounded box split into columns; each has its label,
  // the figure, and a quiet line under it (or a thin bar for a share).
  return (
    <div className="px-4 md:px-5 py-4 border-b border-[var(--border-color)]">
      <div className="grid grid-cols-2 lg:grid-cols-4 overflow-hidden rounded-xl border border-[var(--border-color)] bg-[var(--role-surface)] [&>*]:border-[var(--border-color)] max-lg:[&>*:nth-child(2n)]:border-l max-lg:[&>*:nth-child(n+3)]:border-t lg:[&>*:not(:first-child)]:border-l">
        {items.map((s) => (
          <div key={s.label} className="relative min-w-0 overflow-hidden px-4 py-3.5">
            {drawable(s.series) && (
              <div aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 h-[52px] opacity-[0.22]">
                <Sparkline data={s.series!} color={s.seriesColor ?? 'var(--role-content-muted)'} height={52} className="h-full w-full" />
              </div>
            )}
            <div className="relative text-[13px] text-[var(--role-content-muted)] truncate">{s.label}</div>
            <div className="relative mt-1.5 text-[22px] leading-tight font-medium tabular-nums tracking-tight truncate" style={{ color: s.color ?? 'var(--role-content)' }}>{s.value}</div>
            {s.bar ? (
              <div className="relative mt-2 h-1.5 rounded-full bg-[var(--role-surface-raised)] overflow-hidden">
                <div className="h-full rounded-full transition-[width] duration-500" style={{ width: `${Math.min(100, Math.max(0, s.bar.pct * 100))}%`, background: s.bar.color }} />
              </div>
            ) : s.hint ? <div className="relative mt-1 text-[12px] text-[var(--role-content-subtle)] truncate">{s.hint}</div> : null}
          </div>
        ))}
      </div>
    </div>
  );
}

function Panel({ title, hint, right, children }: { title: string; hint?: ReactNode; right?: ReactNode; children: ReactNode }) {
  return (
    <section className="bg-[var(--bg-muted)] [background-image:var(--surface-gradient)] border-b border-[var(--border-color)] min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-5 pt-4">
        <h2 className="text-[15px] text-[var(--role-content)]">{title}</h2>
        {right ?? (hint && <span className="text-[12px] text-[var(--role-content-subtle)]">{hint}</span>)}
      </div>
      {children}
    </section>
  );
}

/** A panel whose data is still on its way: same frame and height, so nothing jumps when it lands. */
export function PanelLoading({ title, className, note = 'Loading trade history' }: { title: string; className: string; note?: string }) {
  return (
    <Panel title={title}>
      <div className={cn('grid place-items-center text-[13px] text-[var(--role-content-subtle)]', className)}>
        <span className="inline-flex items-center gap-2">
          <span className="h-3.5 w-3.5 rounded-full border-2 border-[var(--role-line)] border-t-[var(--accent)] animate-spin" />
          {note}
        </span>
      </div>
    </Panel>
  );
}

function Segmented<T extends string>({ value, options, onChange }: { value: T; options: readonly (readonly [T, string])[]; onChange: (v: T) => void }) {
  return (
    <div className="flex items-center rounded-lg border border-[var(--border-color)] p-0.5 text-[12px]">
      {options.map(([k, label]) => (
        <button key={k} type="button" onClick={() => onChange(k)}
          className={cn('px-2.5 py-1 rounded-md transition-colors', value === k ? 'text-[var(--role-content)] bg-[var(--role-surface-raised)]' : 'text-[var(--role-content-muted)] hover:text-[var(--role-content)]')}>
          {label}
        </button>
      ))}
    </div>
  );
}

/** Tells the reader a figure covers only part of a busy wallet's life. */
export function PartialNote({ fills, oldest }: { fills: number; oldest: number | null }) {
  return (
    <p className="px-5 pb-4 text-[12px] text-[var(--role-content-subtle)]">
      Based on the latest {fills.toLocaleString('en-US')} fills{oldest ? `, back to ${shortDate(oldest)}` : ''}. BULK doesn’t serve older fills for this wallet.
    </p>
  );
}

// ---- Market breakdown ------------------------------------------------------

/** Smallest tile that can carry its own text, in square pixels. */
const MIN_CELL_AREA = 7000;
/** What each small square gets, however little the market traded. */
const SQUARE_AREA = 2200;
const TIP_WIDTH = 232;
const TIP_GAP = 14;

const bpsText = (n: number) => `${n < 0 ? '−' : n > 0 ? '+' : ''}${Math.abs(n).toFixed(2)} bps`;

function CellTip({ cell, totalVolume }: { cell: MarketRow; totalVolume: number }) {
  const line = (label: string, value: ReactNode, color?: string) => (
    <div className="flex items-baseline justify-between gap-4">
      <span className="text-[var(--role-content-muted)]">{label}</span>
      <span className="tabular-nums" style={{ color: color ?? 'var(--role-content)' }}>{value}</span>
    </div>
  );
  const share = totalVolume > 0 ? (cell.volume / totalVolume) * 100 : 0;
  return (
    <>
      <div className="flex items-center gap-2 mb-2">
        <CoinIcon symbol={cell.symbol} size={18} />
        <span className="text-[13px] font-medium text-[var(--role-content)]">{cell.symbol}</span>
      </div>
      <div className="space-y-1 text-[12px]">
        {line('Net PnL', signed(cell.net), pnlColor(cell.net))}
        {line('Volume', `$${formatCompact(cell.volume)} · ${share > 0 && share < 1 ? 'under 1' : share.toFixed(0)}%`)}
        {line('Net on volume', bpsText(cell.bps))}
        {line('Maker', `${(cell.makerShare * 100).toFixed(0)}%`)}
      </div>
    </>
  );
}

/** Net PnL per market as a treemap: size by volume or PnL, colour by bps on volume. */
export function MarketBreakdown({ rows, exact, fills, oldest, totalVolume, makerShare }: {
  rows: MarketRow[]; exact: boolean; fills: number; oldest: number | null; totalVolume: number; makerShare: number;
}) {
  const [sizeBy, setSizeBy] = useState<'volume' | 'pnl'>('volume');
  const box = useRef<HTMLDivElement | null>(null);
  const [dims, setDims] = useState({ w: 0, h: 0 });
  // State only says which tile: the tooltip's position is written straight to it,
  // so moving within a tile renders nothing.
  const [hover, setHover] = useState<string | null>(null);
  const tip = useRef<HTMLDivElement | null>(null);
  const mouse = useRef({ x: 0, y: 0 });
  const tipHeight = useRef(0);
  useEffect(() => {
    if (!box.current) return;
    const ro = new ResizeObserver(([e]) => setDims({ w: e.contentRect.width, h: e.contentRect.height }));
    ro.observe(box.current);
    return () => ro.disconnect();
  }, []);

  const metric = (r: MarketRow) => (sizeBy === 'volume' ? r.volume : Math.abs(r.net));
  const cells = useMemo(() => {
    const sorted = [...rows].sort((a, b) => metric(b) - metric(a));
    const total = sorted.reduce((sum, r) => sum + metric(r), 0);
    const area = dims.w * dims.h;
    if (total <= 0 || area <= 0) return [];
    // Every market stays on the map. Those too small for text share the bottom-right corner as
    // squares, sized equally because at that scale true proportions would be dots.
    const big = sorted.filter((r) => metric(r) >= (MIN_CELL_AREA / area) * total);
    const small = sorted.filter((r) => !big.includes(r));
    const smallValue = Math.max(small.reduce((sum, r) => sum + metric(r), 0), ((small.length * SQUARE_AREA) / area) * total);
    const rects = squarify<MarketRow | null>(
      big.map((item) => ({ item, value: metric(item) })), dims.w, dims.h,
      small.length ? { item: null, value: smallValue } : undefined,
    );
    return rects.flatMap((r) => (r.item
      ? [{ ...r, item: r.item, square: false }]
      : gridCells(small.length, r.w, r.h).map((g, i) => ({ item: small[i], x: r.x + g.x, y: r.y + g.y, w: g.w, h: g.h, square: true }))));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, sizeBy, dims.w, dims.h]);

  const peak = Math.max(1, ...rows.filter((r) => r.volume > 0).map((r) => Math.abs(r.bps)));
  const net = rows.reduce((s, r) => s + r.net, 0);

  const place = () => {
    const el = tip.current;
    if (!el) return;
    const { x, y } = mouse.current;
    // Beside the mouse, flipping sides and clamping so it stays inside the map.
    const tx = x + TIP_GAP + TIP_WIDTH <= dims.w ? x + TIP_GAP : Math.max(0, x - TIP_GAP - TIP_WIDTH);
    const ty = Math.max(0, Math.min(y + TIP_GAP, dims.h - tipHeight.current));
    el.style.transform = `translate3d(${tx}px, ${ty}px, 0)`;
  };
  const track = (el: HTMLElement, clientX: number, clientY: number) => {
    const r = el.getBoundingClientRect();
    const x = clientX - r.left;
    const y = clientY - r.top;
    mouse.current = { x, y };
    const cell = cells.find((c) => x >= c.x && x < c.x + c.w && y >= c.y && y < c.y + c.h);
    const symbol = cell ? cell.item.symbol : null;
    if (symbol !== hover) setHover(symbol);
    place();
  };
  const hovered = hover ? cells.find((c) => c.item.symbol === hover)?.item : undefined;
  // Each tile's tooltip is its own height, measured once when the tile changes.
  useLayoutEffect(() => {
    if (tip.current) tipHeight.current = tip.current.offsetHeight;
    place();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hovered?.symbol]);

  return (
    <Panel title="Market breakdown" right={<Segmented value={sizeBy} options={[['volume', 'Volume'], ['pnl', 'PnL']] as const} onChange={setSizeBy} />}>
      <div className="px-5 pt-3 flex flex-wrap gap-x-8 gap-y-2 text-[13px]">
        <span className="text-[var(--role-content-muted)]">{rows.length} markets</span>
        <span className="text-[var(--role-content-muted)]">Volume <span className="text-[var(--role-content)] tabular-nums">${formatCompact(totalVolume)}</span></span>
        <span className="text-[var(--role-content-muted)]">Maker <span className="text-[var(--role-content)] tabular-nums">{(makerShare * 100).toFixed(0)}%</span></span>
        {totalVolume > 0 && exact && <span className="text-[var(--role-content-muted)]">Net <span className="tabular-nums" style={{ color: pnlColor(net) }}>{(net / totalVolume * 10_000).toFixed(2)} bps</span> on volume</span>}
      </div>
      <div ref={box} className="relative mx-5 my-4 h-[320px] sm:h-[420px]" style={{ touchAction: 'pan-y' }}
        // Mouse and touch events, as in PnlChart: pointer moves didn't arrive for one user.
        onMouseMove={(e) => track(e.currentTarget, e.clientX, e.clientY)} onMouseDown={(e) => track(e.currentTarget, e.clientX, e.clientY)}
        onMouseLeave={() => setHover(null)}
        onTouchStart={(e) => track(e.currentTarget, e.touches[0].clientX, e.touches[0].clientY)}
        onTouchMove={(e) => track(e.currentTarget, e.touches[0].clientX, e.touches[0].clientY)}>
        {cells.map(({ item: c, x, y, w, h, square }) => {
          // Square root keeps mid-sized edges visible next to a single outlier.
          const strength = c.volume > 0 ? Math.sqrt(Math.min(1, Math.abs(c.bps) / peak)) : 0.3;
          const large = w > 210 && h > 120;
          const medium = w > 104 && h > 66;
          const name = coinOf(c.symbol);
          const active = hover === c.symbol;
          const icon = Math.min(20, Math.floor(Math.min(w, h)) - 12);
          return (
            <div key={c.symbol} role="img" aria-label={`${name}: ${signed(c.net)}, $${formatCompact(c.volume)} volume`}
              className={cn('absolute overflow-hidden flex transition-opacity duration-150',
                square ? 'rounded items-center justify-center' : cn('rounded-lg flex-col', large ? 'p-4' : 'p-2.5'))}
              style={{
                left: x + 1, top: y + 1, width: Math.max(0, w - 2), height: Math.max(0, h - 2),
                background: `color-mix(in srgb, ${pnlColor(c.net)} ${Math.round(8 + strength * 30 + (active ? 8 : 0))}%, var(--bg-muted))`,
                opacity: hover && !active ? 0.6 : 1,
                boxShadow: active ? `inset 0 0 0 1px color-mix(in srgb, ${pnlColor(c.net)} 55%, transparent)` : undefined,
              }}>
              {square ? (icon >= 10 && <CoinIcon symbol={c.symbol} size={icon} />) : (
                <>
                  <div className="flex items-center gap-1.5 min-w-0">
                    {medium && <CoinIcon symbol={c.symbol} size={large ? 20 : 16} className="shrink-0" />}
                    <span className={cn('text-[var(--role-content)] truncate', large ? 'text-[15px]' : 'text-[12px]')}>{name}</span>
                  </div>
                  {/* Too narrow for the figure means no figure: a cut-off number reads as a wrong one. */}
                  {w >= 72 && (
                    <span className={cn('tabular-nums font-medium truncate', large ? 'mt-1.5 text-[28px] leading-none' : medium ? 'mt-1 text-[15px] leading-tight' : 'text-[12px] leading-tight')}
                      style={{ color: `color-mix(in srgb, ${pnlColor(c.net)} 75%, var(--role-content))` }}>{signed(c.net)}</span>
                  )}
                  {large && (
                    <span className="mt-auto text-[12px] text-[var(--role-content-muted)] tabular-nums truncate">
                      ${formatCompact(c.volume)} volume · {bpsText(c.bps)}
                    </span>
                  )}
                </>
              )}
            </div>
          );
        })}
        {hovered && (
          <div ref={tip} className="glass-tooltip pointer-events-none absolute z-20 rounded-lg border border-[var(--border-color)] p-3 will-change-transform"
            style={{ width: TIP_WIDTH, left: 0, top: 0 }}>
            <CellTip cell={hovered} totalVolume={totalVolume} />
          </div>
        )}
      </div>
      {!exact && <PartialNote fills={fills} oldest={oldest} />}
    </Panel>
  );
}

// ---- Gross to net ----------------------------------------------------------

/** How the PnL adds up. Every line is BULK's lifetime account figure. */
export function GrossToNet({ gross, fees, funding, net }: { gross: number; fees: number; funding: number; net: number }) {
  const lines = [
    { sign: '', label: 'Gross PnL', note: 'From price moves, before costs', value: gross },
    { sign: '', label: 'Fees', note: 'Taker fees, less maker rebates', value: fees },
    { sign: '', label: 'Funding', note: 'Paid or received while holding', value: funding },
    { sign: '=', label: 'Net PnL', note: 'What it actually kept', value: net, total: true },
  ];
  const max = Math.max(1, ...lines.map((l) => Math.abs(l.value)));
  return (
    <Panel title="Gross to net" hint="How the PnL adds up">
      <div className="px-5 pt-2 pb-3 divide-y divide-[var(--role-line-subtle)]">
        {lines.map((l) => (
          <div key={l.label} className="grid grid-cols-[16px_minmax(0,1fr)_minmax(0,0.9fr)_auto] items-center gap-3 py-3">
            <span className="text-[var(--role-content-subtle)]">{l.sign}</span>
            <span className="min-w-0">
              <span className={cn('block text-[14px] text-[var(--role-content)]', l.total && 'font-medium')}>{l.label}</span>
              <span className="block text-[12px] text-[var(--role-content-subtle)] truncate">{l.note}</span>
            </span>
            <span className="h-1.5 rounded-full bg-[var(--role-surface-raised)] overflow-hidden">
              <span className="block h-full rounded-full" style={{ width: `${(Math.abs(l.value) / max) * 100}%`, background: l.total ? 'var(--accent)' : pnlColor(l.value) }} />
            </span>
            <span className="text-[14px] tabular-nums text-right w-24" style={{ color: pnlColor(l.value) }}>{signed(l.value)}</span>
          </div>
        ))}
      </div>
    </Panel>
  );
}

// ---- Maker / taker ---------------------------------------------------------

export function MakerTaker({ maker, taker, partial, fills, oldest }: { maker: SideStats; taker: SideStats; partial: boolean; fills: number; oldest: number | null }) {
  const total = maker.volume + taker.volume;
  const share = total > 0 ? maker.volume / total : 0;
  const Side = ({ name, s, pct }: { name: string; s: SideStats; pct: number }) => (
    <div className="min-w-0">
      <div className="flex items-baseline justify-between py-2">
        <span className="text-[14px] text-[var(--role-content)]">{name}</span>
        <span className="text-[13px] text-[var(--role-content-muted)] tabular-nums">{(pct * 100).toFixed(0)}%</span>
      </div>
      {([
        ['Volume', `$${formatCompact(s.volume)}`],
        ['Fills', s.fills.toLocaleString('en-US')],
        ['Fee rate', `${s.volume > 0 ? ((-s.fees / s.volume) * 10_000).toFixed(2) : '0.00'} bps`],
      ] as const).map(([k, v]) => (
        <div key={k} className="flex items-baseline justify-between py-1.5 border-t border-[var(--role-line-subtle)] text-[13px]">
          <span className="text-[var(--role-content-muted)]">{k}</span>
          <span className="tabular-nums text-[var(--role-content)]">{v}</span>
        </div>
      ))}
      <div className="flex items-baseline justify-between py-1.5 border-t border-[var(--role-line-subtle)] text-[13px]">
        <span className="text-[var(--role-content-muted)]">Fees</span>
        <span className="tabular-nums" style={{ color: pnlColor(s.fees) }}>{signed(s.fees)}</span>
      </div>
    </div>
  );
  return (
    <Panel title="Maker / taker" hint="By volume">
      <div className="px-5 pt-3 pb-4">
        <div className="flex h-1.5 gap-0.5 rounded-full overflow-hidden">
          <div className="rounded-full bg-[var(--accent)]" style={{ width: `${share * 100}%` }} />
          <div className="flex-1 rounded-full bg-[var(--role-content-subtle)]" />
        </div>
        <div className="mt-1 grid grid-cols-2 gap-6">
          <Side name="Maker" s={maker} pct={share} />
          <Side name="Taker" s={taker} pct={total > 0 ? 1 - share : 0} />
        </div>
      </div>
      {partial && <PartialNote fills={fills} oldest={oldest} />}
    </Panel>
  );
}

// ---- PnL calendar ----------------------------------------------------------

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/** A month of daily PnL: colour for the result, a bar for that day's volume. */
export function PnlCalendar({ daily, volume }: { daily: Map<string, number> | null; volume: Map<string, number> }) {
  const [cursor, setCursor] = useState(() => { const d = new Date(); return { y: d.getFullYear(), m: d.getMonth() }; });
  const label = new Date(cursor.y, cursor.m, 1).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  const days = new Date(cursor.y, cursor.m + 1, 0).getDate();
  const lead = (new Date(cursor.y, cursor.m, 1).getDay() + 6) % 7; // Monday first
  const key = (d: number) => dayKey(new Date(cursor.y, cursor.m, d).getTime());
  const cells = Array.from({ length: days }, (_, i) => ({ d: i + 1, pnl: daily?.get(key(i + 1)) ?? null, vol: volume.get(key(i + 1)) ?? 0 }));
  const traded = cells.filter((c) => c.pnl !== null);
  const net = traded.reduce((s, c) => s + (c.pnl as number), 0);
  const best = traded.length ? traded.reduce((a, b) => ((b.pnl as number) > (a.pnl as number) ? b : a)) : null;
  const worst = traded.length ? traded.reduce((a, b) => ((b.pnl as number) < (a.pnl as number) ? b : a)) : null;
  const peakPnl = Math.max(1, ...traded.map((c) => Math.abs(c.pnl as number)));
  const peakVol = Math.max(1, ...cells.map((c) => c.vol));
  const weeks: ((typeof cells)[number] | null)[][] = [];
  const padded = [...Array(lead).fill(null), ...cells];
  while (padded.length % 7) padded.push(null);
  for (let i = 0; i < padded.length; i += 7) weeks.push(padded.slice(i, i + 7));
  const step = (n: number) => setCursor(({ y, m }) => { const d = new Date(y, m + n, 1); return { y: d.getFullYear(), m: d.getMonth() }; });
  const dayLabel = (d?: number) => (d ? shortDate(new Date(cursor.y, cursor.m, d).getTime()) : undefined);

  return (
    <>
      <StatStrip items={[
        { label: 'Net', hint: label, value: traded.length ? signed(net) : '—', color: traded.length ? pnlColor(net) : undefined },
        { label: 'Green days', hint: 'Of days recorded', value: traded.length ? `${traded.filter((c) => (c.pnl as number) > 0).length} / ${traded.length}` : '—' },
        { label: 'Best day', hint: dayLabel(best?.d), value: best ? signed(best.pnl as number) : '—', color: best ? pnlColor(best.pnl as number) : undefined },
        { label: 'Worst day', hint: dayLabel(worst?.d), value: worst ? signed(worst.pnl as number) : '—', color: worst ? pnlColor(worst.pnl as number) : undefined },
      ]} />
      <Panel title={label} right={
        <div className="flex items-center gap-1">
          <button type="button" aria-label="Previous month" onClick={() => step(-1)} className="p-1.5 rounded-md text-[var(--role-content-muted)] hover:bg-[var(--role-surface-raised)]"><ChevronLeft className="w-4 h-4" /></button>
          <button type="button" aria-label="Next month" onClick={() => step(1)} className="p-1.5 rounded-md text-[var(--role-content-muted)] hover:bg-[var(--role-surface-raised)]"><ChevronRight className="w-4 h-4" /></button>
        </div>
      }>
        <div className="px-3 sm:px-5 py-3">
          <div className="grid grid-cols-7 sm:grid-cols-[repeat(7,minmax(0,1fr))_minmax(0,0.7fr)] gap-1 sm:gap-1.5 text-[12px] text-[var(--role-content-subtle)] mb-1.5">
            {WEEKDAYS.map((d) => <span key={d} className="text-center">{d}</span>)}
            <span className="hidden sm:block text-center">Week</span>
          </div>
          {weeks.map((week, i) => {
            const total = week.reduce((s, c) => s + (c?.pnl ?? 0), 0);
            const any = week.some((c) => c?.pnl !== null && c !== null);
            return (
              <div key={i} className="grid grid-cols-7 sm:grid-cols-[repeat(7,minmax(0,1fr))_minmax(0,0.7fr)] gap-1 sm:gap-1.5 mb-1 sm:mb-1.5">
                {week.map((c, j) => c === null ? <span key={j} /> : (
                  <div key={j} title={c.pnl === null ? `${dayLabel(c.d)}: nothing recorded` : `${dayLabel(c.d)}: ${signed(c.pnl)}, $${formatCompact(c.vol)} volume`}
                    className="relative min-w-0 h-14 sm:h-[72px] rounded-lg border border-[var(--role-line-subtle)] p-1 sm:p-1.5 flex flex-col"
                    style={c.pnl === null ? undefined : { background: `color-mix(in srgb, ${pnlColor(c.pnl)} ${Math.round(10 + Math.sqrt(Math.abs(c.pnl) / peakPnl) * 30)}%, var(--bg-muted))`, borderColor: 'transparent' }}>
                    <span className="text-[11px] text-[var(--role-content-subtle)] leading-none">{c.d}</span>
                    {c.pnl !== null && (
                      <span className="flex-1 grid place-items-center text-[11px] sm:text-[13px] tabular-nums text-[var(--role-content)] truncate">
                        <span className="sm:hidden">{c.pnl < 0 ? '−' : '+'}{formatCompact(Math.abs(c.pnl))}</span>
                        <span className="hidden sm:inline">{signed(c.pnl)}</span>
                      </span>
                    )}
                    {c.vol > 0 && <span className="h-0.5 rounded-full bg-[var(--role-content-muted)]" style={{ width: `${Math.max(4, (c.vol / peakVol) * 100)}%` }} />}
                  </div>
                ))}
                <div className="hidden sm:grid place-items-center h-[72px] rounded-lg border border-dashed border-[var(--role-line-subtle)] text-[13px] tabular-nums truncate" style={{ color: any ? pnlColor(total) : 'var(--role-content-subtle)' }}>{any ? signed(total) : '—'}</div>
              </div>
            );
          })}
          <p className="mt-2 text-[12px] text-[var(--role-content-subtle)]">Change in total PnL each day, open positions included. Darker means a bigger day; the bar is that day’s volume.</p>
        </div>
      </Panel>
    </>
  );
}

// ---- Trade history ---------------------------------------------------------

const PAGE = 50;

/** Every fill, newest first, with a market filter. */
export function FillsTable({ fills, address }: { fills: WalletFillLite[]; address?: string }) {
  const [market, setMarket] = useState('all');
  const [shown, setShown] = useState(PAGE);
  const markets = useMemo(() => Array.from(new Set(fills.map((f) => f.symbol))).sort(), [fills]);
  const rows = useMemo(() => [...(market === 'all' ? fills : fills.filter((f) => f.symbol === market))].sort((a, b) => b.timestamp - a.timestamp), [fills, market]);
  if (fills.length === 0) return <div className="p-10 text-center text-[14px] text-[var(--role-content-subtle)]">No fills yet</div>;
  return (
    <div>
      <div className="flex items-center justify-between gap-3 px-5 py-3">
        <span className="text-[13px] text-[var(--role-content-muted)] tabular-nums">{rows.length.toLocaleString('en-US')} fills</span>
        <OptionSelect value={market} onChange={(v) => { setMarket(v); setShown(PAGE); }} className="w-[170px]"
          options={[{ value: 'all', label: 'All markets' }, ...markets.map((m) => ({ value: m, label: coinOf(m), icon: <CoinIcon symbol={coinOf(m)} size={16} className="shrink-0" /> }))]} />
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-[14px] whitespace-nowrap">
          <thead>
            <tr className="text-[12px] text-[var(--role-content-muted)] border-y border-[var(--border-color)]">
              <th className="text-left font-normal px-5 py-2.5">Time</th>
              <th className="text-left font-normal px-3 py-2.5">Market</th>
              <th className="text-left font-normal px-3 py-2.5">Side</th>
              <th className="text-right font-normal px-3 py-2.5">Price</th>
              <th className="text-right font-normal px-3 py-2.5">Value</th>
              <th className="text-right font-normal px-3 py-2.5">Fee</th>
              <th className="text-right font-normal px-3 py-2.5">Role</th>
              <th className="w-px px-3 py-2.5"><span className="sr-only">Share</span></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--role-line-subtle)]">
            {rows.slice(0, shown).map((f, i) => (
              <tr key={`${f.timestamp}-${i}`}>
                <td className="px-5 py-2.5 text-[13px] text-[var(--role-content-muted)] tabular-nums">{new Date(f.timestamp).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })}</td>
                <td className="px-3 py-2.5"><span className="flex items-center gap-2 text-[var(--role-content)]"><CoinIcon symbol={f.symbol} size={16} />{coinOf(f.symbol)}</span></td>
                <td className="px-3 py-2.5" style={{ color: f.isBuy ? 'var(--pos)' : 'var(--neg)' }}>{f.isBuy ? 'Buy' : 'Sell'}</td>
                <td className="px-3 py-2.5 text-right tabular-nums text-[var(--role-content)]">{formatPx(f.price)}</td>
                <td className="px-3 py-2.5 text-right tabular-nums text-[var(--role-content)]">{money(Math.abs(f.size) * f.price)}</td>
                <td className="px-3 py-2.5 text-right tabular-nums text-[var(--role-content-muted)]">{f.fee ? signed(f.fee) : '—'}</td>
                <td className="px-3 py-2.5 text-right text-[13px] text-[var(--role-content-muted)]">{f.isMaker ? 'Maker' : 'Taker'}</td>
                <td className="pl-1 pr-3 py-1.5 text-right">
                  {f.tradeId && (f.account || address) && (
                    <span className="inline-flex items-center gap-0.5">
                      <Link href={`/wallet/${f.account || address}/trade/${f.tradeId}`} title={`Trade ${f.tradeId}`} aria-label="Open this trade" className="inline-flex items-center justify-center w-7 h-7 rounded-md text-[var(--role-content-subtle)] hover:text-[var(--role-content)] hover:bg-[var(--role-surface-raised)] transition-colors"><ArrowUpRight className="w-3.5 h-3.5" /></Link>
                      <CopyLinkButton iconOnly path={`/wallet/${f.account || address}/trade/${f.tradeId}`} label="Copy link to this trade" />
                    </span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {shown < rows.length && (
        <div className="p-3 text-center">
          <button type="button" onClick={() => setShown((n) => n + 200)} className="h-9 px-4 rounded-lg text-[13px] border border-[var(--border-color)] text-[var(--role-content)] hover:bg-[var(--role-surface-raised)] transition-colors">Show more</button>
        </div>
      )}
    </div>
  );
}

// ---- Funding ---------------------------------------------------------------

/** `lifetime` = BULK's all-time net funding (margin.funding). BULK trims the payment list of very
 *  busy wallets, so the rows can sum to less: then they're labelled by the period they cover. */
export function FundingPanel({ funding, lifetime = null }: { funding: WalletFunding | null; lifetime?: number | null }) {
  const rows = funding ? Object.entries(funding.bySymbol).map(([symbol, v]) => ({ symbol, v })).sort((a, b) => Math.abs(b.v) - Math.abs(a.v)) : [];
  const markets = usePaged(rows.length, 10, 50);
  const payments = usePaged(funding?.recent.length ?? 0, 10, 50);
  if (!funding) return <div className="p-10 text-center text-[14px] text-[var(--role-content-subtle)]">Loading funding</div>;
  const max = Math.max(1, ...rows.map((r) => Math.abs(r.v)));
  const when = (t: number) => new Date(t).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
  const allTime = lifetime ?? funding.net;
  const rowsShort = lifetime !== null && Math.abs(lifetime - funding.net) > Math.max(1, Math.abs(lifetime) * 0.01);
  const oldest = funding.oldest ?? (funding.recent.length ? Math.min(...funding.recent.map((r) => r.timestamp)) : null);
  const since = rowsShort && oldest ? new Date(oldest).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : null;
  return (
    <>
      <StatStrip items={[
        { label: 'Net funding', hint: 'All time', value: signed(allTime), color: pnlColor(allTime) },
        { label: 'Paid', hint: rowsShort && since ? `Since ${since}` : 'To the other side', value: money(funding.paid) },
        { label: 'Received', hint: rowsShort && since ? `Since ${since}` : 'From the other side', value: money(funding.received) },
        { label: 'Payments', hint: `Across ${rows.length} market${rows.length === 1 ? '' : 's'}`, value: funding.count.toLocaleString('en-US') },
      ]} />
      {/* Two tables of the same shape: what each market cost or paid in total, and the latest payments. */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-px bg-[var(--border-color)] border-b border-[var(--border-color)]">
        <section className="bg-[var(--bg-muted)] min-w-0 flex flex-col">
          <h2 className="px-5 pt-4 pb-2 text-[15px] text-[var(--role-content)]">By market</h2>
          <table className="w-full text-[14px]">
            <thead><tr className="text-[13px] text-[var(--role-content-muted)] border-b border-[var(--border-color)]">
              <th className="text-left font-normal px-5 py-2.5">Market</th><th className="font-normal px-3 py-2.5" /><th className="text-right font-normal px-5 py-2.5">Net funding</th>
            </tr></thead>
            <tbody className="divide-y divide-[var(--role-line-subtle)]">
              {rows.length === 0 && <tr><td colSpan={3} className="px-5 py-6 text-[var(--role-content-subtle)]">No funding yet</td></tr>}
              {rows.slice(0, markets.shown).map((r) => (
                <tr key={r.symbol}>
                  <td className="px-5 py-3 whitespace-nowrap"><span className="flex items-center gap-2 text-[var(--role-content)]"><CoinIcon symbol={r.symbol} size={18} />{coinOf(r.symbol)}-USD</span></td>
                  <td className="px-3 py-3 w-[40%]"><div className="h-1.5 rounded-full bg-[var(--role-surface-raised)] overflow-hidden"><div className="h-full rounded-full" style={{ width: `${(Math.abs(r.v) / max) * 100}%`, background: pnlColor(r.v) }} /></div></td>
                  <td className="px-5 py-3 text-right tabular-nums whitespace-nowrap" style={{ color: pnlColor(r.v) }}>{signed(r.v)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="mt-auto"><MoreFooter {...markets.footer} noun={markets.footer.hidden === 1 ? 'market' : 'markets'} /></div>
        </section>
        <section className="bg-[var(--bg-muted)] min-w-0 flex flex-col">
          <h2 className="px-5 pt-4 pb-2 text-[15px] text-[var(--role-content)]">Latest payments</h2>
          <table className="w-full text-[14px]">
            <thead><tr className="text-[13px] text-[var(--role-content-muted)] border-b border-[var(--border-color)]">
              <th className="text-left font-normal px-5 py-2.5">Market</th><th className="text-left font-normal px-3 py-2.5">Time</th>
              <th className="text-left font-normal px-3 py-2.5 hidden sm:table-cell">Rate</th><th className="text-right font-normal px-5 py-2.5">Payment</th>
            </tr></thead>
            <tbody className="divide-y divide-[var(--role-line-subtle)]">
              {funding.recent.length === 0 && <tr><td colSpan={4} className="px-5 py-6 text-[var(--role-content-subtle)]">No payments yet</td></tr>}
              {funding.recent.slice(0, payments.shown).map((p, i) => (
                <tr key={`${p.timestamp}-${p.symbol}-${i}`}>
                  <td className="px-5 py-3 whitespace-nowrap"><span className="flex items-center gap-2 text-[var(--role-content)]"><CoinIcon symbol={p.symbol} size={18} />{coinOf(p.symbol)}-USD</span></td>
                  <td className="px-3 py-3 tabular-nums text-[var(--role-content-muted)] whitespace-nowrap">{when(p.timestamp)}</td>
                  <td className="px-3 py-3 tabular-nums text-[var(--role-content-muted)] hidden sm:table-cell">{Number.isFinite(p.fundingRate) ? `${(p.fundingRate * 100).toFixed(4)}%` : '—'}</td>
                  <td className="px-5 py-3 text-right tabular-nums whitespace-nowrap" style={{ color: pnlColor(p.payment) }}>{signed(p.payment)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="mt-auto"><MoreFooter {...payments.footer} noun={payments.footer.hidden === 1 ? 'payment' : 'payments'} /></div>
        </section>
      </div>
    </>
  );
}
