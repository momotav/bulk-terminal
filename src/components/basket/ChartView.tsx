'use client';

import { useState } from 'react';
import { BarChart3, BookOpen, Unlink, X } from 'lucide-react';
import { cn } from '@/lib/api';
import { BOOK_W, useDock } from '@/lib/basket';
import { useDockCandles } from './useDockCandles';
import { DockCandleChart } from './DockCharts';
import { IntervalToggle, price, signedPct } from './parts';
import { useLivePrice } from './live';
import { BookView } from './BookView';
import { DepthMeter } from './tools/DepthMeter';
import { regimeLabel, regimeTone, useRegimeFeed, useWallsFeed } from './tools/feeds';

/**
 * One market's live candles with its price, change over the window and timeframe.
 * With `book`, the market's order book sits attached on the right; it can be hidden
 * or detached into a window of its own.
 */
export function ChartView({ coin, interval, onInterval, book, onToggleBook, onDetachBook, depth, onToggleDepth, onDetachDepth }: {
  coin: string; interval: string; onInterval: (v: string) => void;
  book?: boolean; onToggleBook?: () => void; onDetachBook?: () => void;
  depth?: boolean; onToggleDepth?: () => void; onDetachDepth?: () => void;
}) {
  // Working together with the tools: while Wall watch is open, this market's walls are
  // drawn on the chart; while Market regime is open, its regime shows in the header.
  const st = useDock();
  const toolOpen = (k: string) => st.windows.some((w) => w.kind === k && !w.min && !w.popped);
  const wallsFeed = useWallsFeed(toolOpen('walls'));
  const regimeFeed = useRegimeFeed(toolOpen('regime'));
  // The 6 biggest only: more labels pile up on the price axis.
  const allWalls = wallsFeed?.live.filter((w) => w.symbol === `${coin}-USD`);
  const walls = allWalls && [...allWalls].sort((a, b) => b.usd - a.usd).slice(0, 6).map((w) => ({ px: w.px, side: w.side, usd: w.usd }));
  const regime = regimeFeed?.find((r) => r.symbol === coin);
  // Book and depth share one side panel; with both on, tabs switch between them.
  const [tab, setTab] = useState<'book' | 'depth'>('book');
  const panel = book && depth ? tab : book ? 'book' : depth ? 'depth' : null;
  const candlesOf = useDockCandles([coin], interval);
  const cs = candlesOf(coin);
  const tick = useLivePrice(coin);
  const first = cs?.[0];
  const now = tick?.price ?? cs?.[cs.length - 1]?.c;
  const chg = first && now ? (now / first.o - 1) * 100 : null;

  return (
    <div className="flex h-full min-h-0">
      <div className="flex flex-col flex-1 min-w-0">
        <div className="flex items-center gap-2 px-3 h-9 shrink-0">
          {now !== undefined && <span className="text-[14px] font-medium tabular-nums text-[var(--text-primary)]">{price(now)}</span>}
          {chg !== null && <span className={cn('text-[12px] tabular-nums', chg >= 0 ? 'text-[var(--pos)]' : 'text-[var(--neg)]')}>{signedPct(chg)}</span>}
          {regime && (
            <span className="ml-1 inline-flex h-5 shrink-0 items-center whitespace-nowrap rounded-md px-1.5 text-[11px] font-medium ws-pop" title={`BULK regime ${regime.regime > 0 ? '+' : ''}${regime.regime}, volatility ${regime.regimeVol.toFixed(1)}`}
              style={{ color: regimeTone(regime.regime), background: `color-mix(in srgb, ${regimeTone(regime.regime)} 12%, transparent)` }}>
              {regimeLabel(regime.regime)}
            </span>
          )}
          {allWalls && allWalls.length > 0 && <span className="shrink-0 whitespace-nowrap text-[11px] text-[var(--text-tertiary)]" title={walls && allWalls.length > walls.length ? `The ${walls.length} biggest are drawn on the chart` : undefined}>{allWalls.length} wall{allWalls.length === 1 ? '' : 's'}</span>}
          <div className="flex-1" />
          {onToggleDepth && (
            <button type="button" onClick={() => { onToggleDepth(); if (!depth) setTab('depth'); }} aria-pressed={!!depth} title={depth ? 'Hide depth meter' : 'Show depth meter'}
              className={cn('flex items-center gap-1 h-6 px-2 rounded-md text-[11px] font-medium transition-colors',
                depth ? 'bg-[var(--bg-muted)] text-[var(--text-primary)]' : 'text-[var(--text-tertiary)] hover:text-[var(--text-primary)]')}>
              <BarChart3 className="w-3.5 h-3.5" />Depth
            </button>
          )}
          {onToggleBook && (
            <button type="button" onClick={() => { onToggleBook(); if (!book) setTab('book'); }} aria-pressed={!!book} title={book ? 'Hide order book' : 'Show order book'}
              className={cn('flex items-center gap-1 h-6 px-2 rounded-md text-[11px] font-medium transition-colors',
                book ? 'bg-[var(--bg-muted)] text-[var(--text-primary)]' : 'text-[var(--text-tertiary)] hover:text-[var(--text-primary)]')}>
              <BookOpen className="w-3.5 h-3.5" />Book
            </button>
          )}
          <IntervalToggle value={interval} onChange={onInterval} />
        </div>
        <div className="relative flex-1 min-h-0">
          {cs === undefined ? <div className="absolute inset-0 flex items-center justify-center text-[12px] text-[var(--text-tertiary)]">Loading…</div>
            : cs === null || cs.length === 0 ? <div className="absolute inset-0 flex items-center justify-center text-[12px] text-[var(--text-tertiary)]">No candles for {coin} right now.</div>
            : <DockCandleChart candles={cs} coin={coin} interval={interval} walls={walls} />}
        </div>
      </div>

      {panel && (
        <div className="flex shrink-0 flex-col border-l border-[var(--border-color)] bg-[var(--bg-base)] ws-pop" style={{ width: BOOK_W }}>
          {book && depth && (
            <div className="flex shrink-0 gap-1 border-b border-[var(--border-color)] px-2 py-1.5">
              {([['book', 'Book'], ['depth', 'Depth']] as const).map(([k, l]) => (
                <button key={k} type="button" onClick={() => setTab(k)}
                  className={cn('h-6 rounded-md px-2 text-[11px] font-medium transition-colors', tab === k ? 'bg-[var(--bg-muted)] text-[var(--text-primary)]' : 'text-[var(--text-tertiary)] hover:text-[var(--text-primary)]')}>{l}</button>
              ))}
            </div>
          )}
          <div className="min-h-0 flex-1">
            {panel === 'book' ? (
              <BookView coin={coin} actions={
                <>
                  {onDetachBook && <BookCtl label="Detach: float the book in its own window" onClick={onDetachBook}><Unlink className="w-3.5 h-3.5" /></BookCtl>}
                  {onToggleBook && <BookCtl label="Hide order book" onClick={onToggleBook}><X className="w-3.5 h-3.5" /></BookCtl>}
                </>
              } />
            ) : (
              <DepthMeter coin={coin} attached actions={
                <>
                  {onDetachDepth && <BookCtl label="Detach: float the depth meter in its own window" onClick={onDetachDepth}><Unlink className="w-3.5 h-3.5" /></BookCtl>}
                  {onToggleDepth && <BookCtl label="Hide depth meter" onClick={onToggleDepth}><X className="w-3.5 h-3.5" /></BookCtl>}
                </>
              } />
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export function BookCtl({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" onClick={onClick} aria-label={label} title={label}
      className="w-6 h-6 rounded-md flex items-center justify-center text-[var(--text-tertiary)] hover:bg-[var(--bg-muted)] hover:text-[var(--text-primary)] transition-colors">
      {children}
    </button>
  );
}
