'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { CoinIcon } from '@/components/CoinIcon';
import { createChart, ColorType, IChartApi, ISeriesApi, LineStyle, CandlestickData, UTCTimestamp, IPriceLine, type AutoscaleInfo, type WhitespaceData } from 'lightweight-charts';
import Link from 'next/link';
import { X, Loader2, ExternalLink, Image as ImageIcon, Link2, Check } from 'lucide-react';
import { analytics, wallet, formatNumber, formatCompact, marketStreamUrl, type Candle, type WalletFill } from '@/lib/api';
import { annotateFills, buildTradeLifecycle, closedTradeLifecycle, type TradeLifecycle } from '@/lib/positionWalk';
import { anchorFills } from '@/lib/walletMetrics';
import { clampWicks } from '@/lib/candles';
import { TradeShareCard, type ShareCardData } from '@/components/TradeShareCard';
import { LogoLoader } from '@/components/LogoLoader';

// ---------------------------------------------------------------------------
// PositionChartModal
//
// Modal that opens when the user clicks a position row on the wallet page.
// Shows OHLC candles for the position's market with three horizontal lines
// drawn on top:
//
//   - Entry price   (green for longs, red for shorts) — solid
//   - Mark price    (white)                            — dashed, subtle
//   - Liquidation   (red)                              — dashed, prominent
//
// The chart is the focal piece of BULK's tournament broadcast view: a
// streamer shows a wallet, clicks a position, and viewers can immediately
// see "they entered at X, getting closer to liq at Y."
//
// Built on lightweight-charts (already installed). Library is ~30KB gzipped
// and renders OHLC + price lines natively, so the integration is small.
// ---------------------------------------------------------------------------

// Live position — open in the wallet right now. Includes mark price and
// liquidation price (only meaningful for currently-open positions).
export interface LivePositionForChart {
  kind: 'live';
  walletAddress: string;
  symbol: string;
  side: 'long' | 'short';
  entryPrice: number;
  markPrice: number;
  liquidationPrice: number;
  size: number;
  leverage: number;
  unrealizedPnl: number;
}

// Closed position — finished trade pulled from the wallet's
// closed-position history. No mark or liq (those are live concepts);
// instead we have a closePrice and timestamps bounding the trade.
export interface ClosedPositionForChart {
  kind: 'closed';
  walletAddress: string;
  symbol: string;
  side: 'long' | 'short';
  entryPrice: number;     // avgOpenPrice
  closePrice: number;     // avgClosePrice
  size: number;
  leverage: number;       // 0 if BULK didn't include it for closed positions
  realizedPnl: number;
  fees: number;
  funding: number;
  openedAt: number;       // ms epoch - start of trade
  closedAt: number;       // ms epoch - end of trade
  liquidated: boolean;
}

// What the modal renders. Discriminated by `kind` so the chart effect
// branches on live-vs-closed behavior cleanly. Older code using
// `PositionForChart` directly continues to work since the type is the
// union — pages just have to set `kind` when constructing the value.
export type PositionForChart = LivePositionForChart | ClosedPositionForChart;

interface Props {
  position: PositionForChart | null; // null = closed
  onClose: () => void;
}

// Available time intervals. 1m added so users can zoom right into the
// minutes around a trade's entry/exit.
const INTERVALS: { id: string; label: string }[] = [
  { id: '1m', label: '1m' },
  { id: '5m', label: '5m' },
  { id: '15m', label: '15m' },
  { id: '1h', label: '1H' },
  { id: '4h', label: '4H' },
  { id: '1d', label: '1D' },
];

// BULK returns the full range for a ranged query (caps at 5000); the backend
// `limit` param is effectively ignored once startTime/endTime are given.
const CANDLE_LIMIT = 5000;
const IV_SECONDS: [string, number][] = [['1m', 60], ['5m', 300], ['15m', 900], ['1h', 3600], ['4h', 14400], ['1d', 86400]];
const barSeconds = (iv: string): number => (IV_SECONDS.find(([n]) => n === iv)?.[1] ?? 3600);
// Default (auto) interval targets this many candles for the full history view.
const FIT_BARS = 1200;
// Load the ENTIRE history at a user-picked interval whenever it fits under this
// (kept below BULK's ~5000 ranged cap so the range returns complete).
const FULL_HISTORY_MAX_BARS = 4800;
// When even full history is too many bars (5m/1m over weeks), load this many
// candles CENTERED on the trade — price action on both sides of the entry.
const WINDOW_BARS = 2500;
/** Decimals that keep a price readable at any size (BTC 2, a $0.0025 coin 6). */
function priceDecimals(p: number): number {
  const a = Math.abs(p);
  if (!(a > 0)) return 2;
  if (a >= 1000) return 2;
  if (a >= 1) return a >= 100 ? 2 : a >= 10 ? 3 : 4;
  return Math.min(8, Math.max(4, 3 - Math.floor(Math.log10(a)) + 1));
}
const px$ = (p: number) => `$${formatNumber(p, priceDecimals(p))}`;
const signed$ = (n: number) => `${n >= 0 ? '+' : '−'}$${formatNumber(Math.abs(n), 2)}`;

/** A closed trade opens on candles that fit it: the finest interval where the
 *  trade spans at most ~90 bars (a 6-minute scalp → 1m, a 2-day hold → 1h). */
function pickTradeInterval(openedAt: number, closedAt: number): string {
  const dur = Math.max(60, (closedAt - openedAt) / 1000);
  for (const [name, sec] of IV_SECONDS) if (dur / sec <= 90) return name;
  return '1d';
}

function pickFullInterval(histStart: number, now: number): string {
  const span = (now - histStart) / 1000;
  for (const [name, sec] of IV_SECONDS) {
    if (span / sec <= FIT_BARS) return name;
  }
  return '1d';
}

// One custom trade marker (the position's open, and the close for closed
// trades). Rendered as an HTML overlay and positioned each frame from its
// (time, price) via the chart's coordinate conversion.
interface MarkerDatum {
  key: 'open' | 'close';
  timeSec: number;
  price: number;
  isBuy: boolean;
}

export function PositionChartModal({ position, onClose }: Props) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
  // The PNL/Size badge is positioned by directly mutating this element's
  // style on every price-scale change. We deliberately bypass React state
  // here: range-change events fire dozens of times per second during a
  // zoom/pan gesture, and a setState per event would re-render the modal
  // mid-gesture and stutter the chart's canvas redraw.
  const badgeRef = useRef<HTMLDivElement | null>(null);
  // Custom B/S trade markers are HTML overlays (filled circle + white glyph +
  // hover tooltip), not native lightweight-charts markers — the native ones
  // can't put the letter inside the circle or carry a rich tooltip. markerEls
  // maps each marker's key to its DOM node; markerDataRef mirrors the memo so
  // the rAF positioning loop can read the current markers without re-closing.
  const markerElsRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const markerDataRef = useRef<MarkerDatum[]>([]);
  // Live-update plumbing (live positions only). markLineRef is the mark
  // price line we mutate on each tick; liveBarRef is the in-progress last
  // candle we extend via series.update(); latestMarkRef holds the newest
  // mark price, flushed to the throttled header state on an interval.
  const markLineRef = useRef<IPriceLine | null>(null);
  const liveBarRef = useRef<{ time: number; open: number; high: number; low: number; close: number } | null>(null);
  const latestMarkRef = useRef<number | null>(null);

  // Tracks whether the most recent mousedown on the modal originated on
  // the backdrop itself (vs. on a child like the chart canvas). Used to
  // suppress modal-close on clicks that ended up on the backdrop only
  // because the user dragged a chart axis past the panel boundary. See
  // the backdrop element below for the full rationale.
  const mouseDownOnBackdropRef = useRef(false);

  // The market's earliest candle (its listing), probed once per symbol so the
  // default view can span the WHOLE history (first candle → now) like the
  // observe page, instead of only the few candles around the trade.
  const [histStart, setHistStart] = useState<number | null>(null);
  // User-chosen interval (null = auto). The effective interval is derived: the
  // finest one whose full history fits in FIT_BARS, falling back to 1h until
  // the probe resolves.
  const [userInterval, setUserInterval] = useState<string | null>(null);
  const interval = userInterval ?? (position?.kind === 'closed' ? pickTradeInterval(position.openedAt, position.closedAt) : histStart != null ? pickFullInterval(histStart, Date.now()) : '1h');

  // Throttled live mark price (live positions only). null until the first
  // SSE tick arrives; the header falls back to the snapshot mark until then.
  const [liveMark, setLiveMark] = useState<number | null>(null);

  // Reset the picked interval + live mark when the active position changes.
  useEffect(() => {
    setUserInterval(null);
    setLiveMark(null);
    setShowShareCard(false);
  }, [position]);

  // Probe the market's earliest candle (cheap daily pull from epoch 0; BULK
  // returns from the listing forward). Falls back to the trade's own start so
  // we still render if the probe fails.
  useEffect(() => {
    if (!position) return;
    let cancelled = false;
    setHistStart(null);
    const fallback = position.kind === 'closed' ? position.openedAt : Date.now() - 7 * 86_400_000;
    analytics
      .getCandles(position.symbol, '1d', 1000, { startTime: 0, endTime: Date.now() })
      .then((res) => { if (!cancelled) setHistStart(res.candles[0]?.t ?? fallback); })
      .catch(() => { if (!cancelled) setHistStart(fallback); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [position]);
  const [candles, setCandles] = useState<Candle[] | null>(null);
  const [fills, setFills] = useState<WalletFill[] | null>(null);
  const [showShareCard, setShowShareCard] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // BULK returns placeholder candles (zero/empty OHLC) for hours with no
  // trading — e.g. the testnet's quiet/upgrade stretches. lightweight-charts
  // plots those as empty index slots, which shows up as a blank "gap" in the
  // middle of the chart. Drop them so only real candles are plotted and they
  // sit adjacent (a genuinely flat candle keeps a valid >0 price, so it stays).
  // Then clamp obvious bad-print wicks (see clampWicks) so a stray 77k high or
  // 49k low on a ~64k market can't blow out the whole price scale.
  const plottedCandles = useMemo(
    () =>
      clampWicks(
        (candles ?? []).filter(
          (c) =>
            Number.isFinite(c.o) && c.o > 0 &&
            Number.isFinite(c.h) && c.h > 0 &&
            Number.isFinite(c.l) && c.l > 0 &&
            Number.isFinite(c.c) && c.c > 0,
        ),
        // The trader's own fills are real prints: their wicks always stay.
        (fills ?? []).map((f) => ({ t: f.timestamp, price: f.price })),
      ),
    [candles, fills],
  );
  // Close on Esc — small UX nicety. Streamers using the keyboard expect this.
  useEffect(() => {
    if (!position) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [position, onClose]);

  // Lock body scroll while open. Without this the page behind scrolls
  // along with the modal and looks broken.
  useEffect(() => {
    if (!position) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, [position]);

  // Fetch candles whenever the active position, interval, or history start
  // changes. By default (auto interval) we load the WHOLE history, listing →
  // now, at an interval that fits in FIT_BARS — same as the observe page. When
  // the interval is too fine to cover all of it (e.g. 1m over weeks), we load a
  // window anchored at the trade so the user still gets minute detail there.
  useEffect(() => {
    if (!position) return;
    if (histStart == null) { setLoading(true); return; } // wait for the probe
    let cancelled = false;
    setLoading(true);
    setError(null);

    const now = Date.now();
    const bar = barSeconds(interval) * 1000;
    const pad = bar * 6;
    const fullBars = (now - histStart) / bar;
    let timeWindow: { startTime?: number; endTime?: number };
    if (fullBars <= FULL_HISTORY_MAX_BARS) {
      // Whole history fits under BULK's cap — show first candle → now.
      timeWindow = { startTime: Math.max(0, histStart - pad), endTime: now + bar * 4 };
    } else if (position.kind === 'closed') {
      // Too fine for the full range — center a large window on the trade so
      // there's price action on both sides of the entry, not just after it.
      const mid = (position.openedAt + position.closedAt) / 2;
      const startTime = Math.max(histStart, mid - (WINDOW_BARS * bar) / 2);
      timeWindow = { startTime, endTime: Math.min(now + bar * 4, startTime + WINDOW_BARS * bar) };
    } else {
      // Live + fine interval: the most recent window up to now.
      timeWindow = { startTime: Math.max(histStart, now - WINDOW_BARS * bar), endTime: now + bar * 4 };
    }

    analytics
      .getCandles(position.symbol, interval, CANDLE_LIMIT, timeWindow)
      .then((res) => {
        if (cancelled) return;
        setCandles(res.candles);
      })
      .catch((err) => {
        if (cancelled) return;
        console.warn('[PositionChartModal] candle fetch failed:', err);
        setError('Could not load chart');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [position, interval, histStart]);

  // Fetch the wallet's fill history for this market. Doesn't depend on
  // the interval — fills are point events, not aggregates. Fired once per
  // (wallet, symbol) pair. Failing silently here is fine: if fills can't
  // load, the chart still works, just without entry markers.
  useEffect(() => {
    if (!position) return;
    let cancelled = false;
    setFills(null);

    wallet
      .getFills(position.walletAddress, { symbol: position.symbol, limit: 40000, lite: true })
      .then((res) => {
        if (cancelled) return;
        setFills(res.fills || []);
      })
      .catch((err) => {
        if (cancelled) return;
        console.warn('[PositionChartModal] fills fetch failed:', err);
        setFills([]); // don't block the chart on this
      });

    return () => {
      cancelled = true;
    };
  }, [position]);

  // Filter the wallet's full fill history down to just the fills that
  // belong to the position the user is looking at.
  //
  // - Live position: walk fills chronologically; find the most recent
  //   open / flip transition and slice from there. (Older fills come
  //   from positions that have since been closed.)
  // - Closed position: take fills within the trade's lifespan window
  //   [openedAt, closedAt] inclusive, with a 1s slop on each end to
  //   catch fills that landed exactly at the boundary.
  //
  // Both paths share the same shape — fills are annotated with action
  // labels so the hover tooltip can say "Open long" rather than just
  // "Buy". Memoized because it feeds both the header fill count and
  // the chart marker effect — same source of truth.
  const currentPositionFills = useMemo(() => {
    if (!fills || fills.length === 0 || !position) return [];
    const annotated = annotateFills(fills);

    if (position.kind === 'closed') {
      const SLOP = 1000;
      return annotated.filter(
        (f) =>
          f.timestamp >= position.openedAt - SLOP &&
          f.timestamp <= position.closedAt + SLOP
      );
    }

    for (let i = annotated.length - 1; i >= 0; i--) {
      const a = annotated[i].action;
      if (a === 'open' || a === 'flip') {
        return annotated.slice(i);
      }
    }
    return annotated;
  }, [fills, position]);

  // Reconstruct the shareable trade card for THIS position (same lifecycle the
  // observe page builds) so the Card button can open it inline.
  const shareCardData = useMemo<ShareCardData | null>(() => {
    if (!position || !fills) return null;
    const coin = position.symbol.replace(/-USD$/, '');
    const shared = {
      address: position.walletAddress, symbol: position.symbol, coin,
    };
    const series = (life: TradeLifecycle) => ({
      events: life.events.map((e) => ({ t: e.t, price: e.price, buy: e.sizeDelta > 0, action: e.action, label: e.actionLabel, realized: e.realizedDelta, units: Math.abs(e.sizeDelta), liq: e.liq ?? null })),
      pnlCurve: life.pnlCurve.map((p) => ({ t: p.t, pnl: p.pnl })),
      liqCurve: life.liqCurve,
    });

    // The card's facts are BULK's, so they always match the row that opened it.
    // Fills only supply the markers and the journey between them.
    if (position.kind === 'closed') {
      const life = closedTradeLifecycle(
        {
          side: position.side, size: position.size, openPrice: position.entryPrice, closePrice: position.closePrice,
          openedAt: position.openedAt, closedAt: position.closedAt, realizedPnl: position.realizedPnl, liquidated: position.liquidated,
          grossPnl: position.realizedPnl - (position.fees || 0) - (position.funding || 0),
        },
        position.symbol,
        fills.filter((f) => f.timestamp <= position.closedAt + 2000),
        plottedCandles,
        { markPrice: null, leverage: position.leverage ?? 0 },
      );
      return {
        ...shared, ...series(life),
        side: position.side, isOpen: false, openedAt: life.openedAt, closedAt: position.closedAt,
        avgEntry: position.entryPrice, size: Math.abs(position.size), leverage: position.leverage ?? 0,
        markPrice: null, exitPrice: position.closePrice, pnl: position.realizedPnl, liquidated: position.liquidated,
      };
    }

    const mark = liveMark ?? position.markPrice;
    const signedSize = position.side === 'long' ? Math.abs(position.size) : -Math.abs(position.size);
    const life = buildTradeLifecycle(anchorFills(fills, signedSize, position.entryPrice).fills, plottedCandles, {
      markPrice: mark, leverage: position.leverage ?? 0, liqPrice: position.liquidationPrice,
    });
    if (!life) return null;
    return {
      ...shared, ...series(life),
      side: position.side, isOpen: true, openedAt: life.openedAt, closedAt: null,
      avgEntry: position.entryPrice, size: Math.abs(position.size), leverage: Math.round(position.leverage ?? 0),
      markPrice: mark, exitPrice: mark, pnl: position.unrealizedPnl,
    };
  }, [position, fills, plottedCandles, liveMark]);

  // The trade's endpoint markers. B/S direction comes from the position's own
  // side (the LONG/SHORT badge), never from a fills walk — BULK's fill history
  // can lag the live position, and a marker that contradicts the badge is worse
  // than none. Anchored at the entry price (open) / close price (close).
  const markerData = useMemo<MarkerDatum[]>(() => {
    if (!position) return [];
    const isLong = position.side === 'long';
    // Markers sit where the trade actually printed: the first fill's price (and the
    // last fill's for the close). The entry/close LINES keep the averages. Pinning
    // the marker to the average entry put it far off the candles on positions built
    // over many fills (a BTC short opened near 80K, averaged 61.6K a month later).
    const first = currentPositionFills[0];
    const last = currentPositionFills[currentPositionFills.length - 1];
    if (position.kind === 'closed') {
      // A long opens with a buy and closes with a sell; a short is the mirror.
      return [
        { key: 'open', timeSec: Math.floor(position.openedAt / 1000), price: first?.price || position.entryPrice, isBuy: isLong },
        // The close marker sits on the Close line (the average close): the closing fills
        // all land on the candle wick, which is no longer trimmed away.
        { key: 'close', timeSec: Math.floor(position.closedAt / 1000), price: position.closePrice || last?.price || 0, isBuy: !isLong },
      ];
    }
    // Live: only the open marker, at the start of the current position segment.
    if (!first) return [];
    return [{ key: 'open', timeSec: Math.floor(first.timestamp / 1000), price: first.price || position.entryPrice, isBuy: isLong }];
  }, [position, currentPositionFills]);
  markerDataRef.current = markerData;

  // The shareable page for THIS position instance: its open (and close) time pins
  // exactly this trade, not the coin's whole history. Pasted anywhere, the link
  // unfolds into a preview card (see /api/og/position).
  const observeHref = (() => {
    if (!position) return '';
    const base = `/observe/${position.walletAddress}/${position.symbol.replace(/-USD$/, '')}`;
    if (position.kind === 'closed') return `${base}?from=${Math.floor(position.openedAt)}&to=${Math.floor(position.closedAt)}`;
    const openMs = currentPositionFills[0]?.timestamp;
    return openMs ? `${base}?from=${Math.floor(openMs)}` : base;
  })();
  const [linkCopied, setLinkCopied] = useState(false);
  const copyLink = async () => {
    try { await navigator.clipboard.writeText(`${window.location.origin}${observeHref}`); setLinkCopied(true); setTimeout(() => setLinkCopied(false), 1800); } catch { /* clipboard blocked */ }
  };

  // Build / rebuild the chart whenever candles arrive. We tear down and
  // recreate on every change rather than mutating in place — the data
  // doesn't change often (open modal, switch interval) and re-creation is
  // simpler than reconciling between intervals.
  //
  // IMPORTANT: lightweight-charts needs a non-zero width and height at
  // construction time, otherwise it renders blank. The modal opens via a
  // flex layout, and there's a brief window where the container's
  // `clientHeight` is still 0 because the browser hasn't laid out yet. To
  // handle that we (1) seed the chart with a fallback size, (2) immediately
  // re-apply the actual measured size after the next paint, and (3) wire a
  // ResizeObserver to keep it in sync afterwards.
  useEffect(() => {
    if (!position || !candles || !containerRef.current) return;

    // Tear down any previous chart instance.
    if (chartRef.current) {
      chartRef.current.remove();
      chartRef.current = null;
      seriesRef.current = null;
    }

    const container = containerRef.current;

    // Detect light mode at chart creation. Cleaner than threading a theme
    // prop through; lightweight-charts needs concrete colors anyway.
    const isLight =
      typeof document !== 'undefined' &&
      !document.documentElement.classList.contains('dark') &&
      document.documentElement.getAttribute('data-theme') !== 'dark';

    const gridColor = isLight ? 'rgba(115, 106, 108, 0.15)' : 'rgba(84, 74, 76, 0.15)';
    const borderColor = isLight ? 'rgba(115, 106, 108, 0.4)' : 'rgba(84, 74, 76, 0.4)';
    const textColor = isLight ? '#736A6C' : '#807678';

    // lightweight-charts renders to canvas and CANNOT parse CSS variables
    // (`var(--pos)` throws "Cannot parse color"). Resolve the active palette
    // colours to a concrete rgb() once, via a throwaway element so the browser
    // normalises to the canonical form the library understands.
    const resolveColor = (expr: string, fallback: string): string => {
      if (typeof document === 'undefined') return fallback;
      const probe = document.createElement('span');
      probe.style.color = expr;
      probe.style.display = 'none';
      document.body.appendChild(probe);
      const resolved = getComputedStyle(probe).color;
      document.body.removeChild(probe);
      return resolved || fallback;
    };
    const posColor = resolveColor('var(--pos)', '#21C07A');
    const negColor = resolveColor('var(--neg)', '#E5484D');
    const accentColor = resolveColor('var(--accent)', '#FFB457');

    // Seed with non-zero dimensions even if the container hasn't been
    // measured yet — chart will be resized to actual dimensions on the next
    // paint via the ResizeObserver below.
    const initialWidth = container.clientWidth || 800;
    const initialHeight = container.clientHeight || 420;

    const chart = createChart(container, {
      width: initialWidth,
      height: initialHeight,
      localization: { locale: 'en-US' },
      layout: {
        attributionLogo: false,
        background: { type: ColorType.Solid, color: 'transparent' },
        textColor,
        fontSize: 11,
        fontFamily: getComputedStyle(document.body).fontFamily,
      },
      grid: {
        vertLines: { color: gridColor },
        horzLines: { color: gridColor },
      },
      crosshair: {
        // 0 = Normal (free crosshair that follows the cursor). Was 1 (Magnet),
        // which snapped the crosshair onto the nearest candle's OHLC.
        mode: 0,
        // The shared FreeChartCursor line replaces this one, which snaps to bars.
        vertLine: { visible: false },
      },
      rightPriceScale: {
        borderColor,
      },
      timeScale: {
        borderColor,
        timeVisible: true,
        secondsVisible: false,
      },
    });
    chartRef.current = chart;

    // Reference prices that must always stay in view (the drawn price lines).
    // The liquidation line is only fitted into view when it's near (≤10% from the
    // mark). A far one (27% away on a 10× position) would squash the candles into a
    // strip; it's named in a corner label instead.
    const liqNear = position.kind === 'live' && position.liquidationPrice > 0 && position.markPrice > 0
      && Math.abs(position.liquidationPrice / position.markPrice - 1) <= 0.1;
    const priceRefs = (position.kind === 'live'
      ? [position.entryPrice, position.markPrice, ...(liqNear ? [position.liquidationPrice] : [])]
      : [position.entryPrice, position.closePrice]
    ).filter((p) => Number.isFinite(p) && p > 0);

    const prec = priceDecimals(position.entryPrice);
    const series = chart.addCandlestickSeries({
      priceFormat: { type: 'price', precision: prec, minMove: Math.pow(10, -prec) },
      upColor: posColor,
      downColor: negColor,
      borderUpColor: posColor,
      borderDownColor: negColor,
      wickUpColor: posColor,
      wickDownColor: negColor,
      // Robust price scale: fit the VISIBLE bars' 0.5–99.5th percentile of
      // OHLC rather than absolute min/max, so a stray wick that slips the
      // clamp still can't dominate the axis. Computed over the visible slice
      // so vertical scale still tightens as you zoom/pan; unioned with the
      // Entry/Mark/Liq lines so they never fall off-screen. Falls back to the
      // library's default when we don't have enough bars.
      autoscaleInfoProvider: (baseImpl: () => AutoscaleInfo | null): AutoscaleInfo | null => {
        const base = baseImpl();
        if (plottedCandles.length < 5) return base;
        let lo = 0;
        let hi = plottedCandles.length - 1;
        const range = chart.timeScale().getVisibleLogicalRange();
        if (range) {
          lo = Math.max(0, Math.floor(range.from));
          hi = Math.min(plottedCandles.length - 1, Math.ceil(range.to));
        }
        const slice = plottedCandles.slice(lo, hi + 1);
        if (slice.length < 3) return base;
        const highs = slice.map((c) => c.h).sort((a, b) => a - b);
        const lows = slice.map((c) => c.l).sort((a, b) => a - b);
        const q = (arr: number[], p: number) =>
          arr[Math.min(arr.length - 1, Math.max(0, Math.round((arr.length - 1) * p)))];
        let maxValue = q(highs, 0.995);
        let minValue = q(lows, 0.005);
        for (const p of priceRefs) {
          if (p > maxValue) maxValue = p;
          if (p < minValue) minValue = p;
        }
        if (!(minValue < maxValue)) return base;
        const pad = (maxValue - minValue) * 0.08;
        return { priceRange: { minValue: minValue - pad, maxValue: maxValue + pad } };
      },
    });
    seriesRef.current = series;

    // Convert BULK kline shape to lightweight-charts CandlestickData.
    // BULK uses ms timestamps; lightweight-charts expects seconds (Unix).
    // plottedCandles has already dropped the empty no-trade filler candles.
    // One bar per second-timestamp, ascending: BULK sometimes returns the newest candle
    // twice, and lightweight-charts throws on a repeated time (it took the whole page down).
    const bySec = new Map<number, Candle>();
    for (const c of plottedCandles) bySec.set(Math.floor(c.t / 1000), c);
    const data: (CandlestickData | WhitespaceData)[] = [...bySec.entries()].sort((a, b) => a[0] - b[0]).map(([t, c]) => ({
      time: t as UTCTimestamp,
      open: c.o,
      high: c.h,
      low: c.l,
      close: c.c,
    }));
    // For closed trades, pad the right with a few empty (whitespace) bars so a
    // trade that closed at the last available candle isn't jammed against the
    // price scale — its close marker gets breathing room. Whitespace reserves
    // time-scale space without drawing anything and is honored by fitContent,
    // unlike a manual visible-range tweak (which fights the auto-fit).
    if (position.kind === 'closed' && data.length > 0) {
      const barSec = barSeconds(interval);
      const lastSec = data[data.length - 1].time as number;
      for (let i = 1; i <= 3; i++) {
        data.push({ time: (lastSec + i * barSec) as UTCTimestamp });
      }
    }
    series.setData(data);

    // Seed the in-progress bar with the most recent candle so live ticks
    // extend it (rather than dropping the first tick into a fresh bar).
    if (plottedCandles.length > 0) {
      const lc = plottedCandles[plottedCandles.length - 1];
      liveBarRef.current = {
        time: Math.floor(lc.t / 1000),
        open: lc.o,
        high: lc.h,
        low: lc.l,
        close: lc.c,
      };
    }

    // Horizontal price lines, BULK-style: thin lines with colored axis
    // tags. Entry (side-colored dashed) + the floating PNL/Size badge,
    // Liq (amber dashed), Mark (green dotted) for live; Close for closed.
    series.createPriceLine({
      price: position.entryPrice,
      color: position.side === 'long' ? posColor : negColor,
      lineWidth: 1,
      lineStyle: LineStyle.Dashed,
      axisLabelVisible: true,
      title: 'Entry',
    });

    if (position.kind === 'live') {
      // Keep a handle on the mark line so live ticks can move it in place
      // (applyOptions) instead of recreating it.
      markLineRef.current = series.createPriceLine({
        price: position.markPrice,
        color: posColor,
        lineWidth: 1,
        lineStyle: LineStyle.Dotted,
        axisLabelVisible: true,
        title: 'Mark',
      });

      if (position.liquidationPrice > 0) {
        series.createPriceLine({
          price: position.liquidationPrice,
          color: accentColor,
          lineWidth: 1,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: true,
          title: 'Liq.',
        });
      }
    } else {
      // Closed position: draw the close price as the second reference
      // line, colored by win/loss so users see "did this trade work"
      // at a glance (green=profit, red=loss).
      const wasProfitable =
        (position.side === 'long' && position.closePrice > position.entryPrice) ||
        (position.side === 'short' && position.closePrice < position.entryPrice);
      series.createPriceLine({
        price: position.closePrice,
        color: wasProfitable ? posColor : negColor,
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
        title: 'Close',
      });
    }

    // Trade markers (open + close) are HTML overlays, not native markers —
    // see markerData / the marker overlay JSX. They're positioned by the same
    // rAF loop that glues the PNL badge to the entry line, below.

    // Fit time range immediately and again after the first paint, in case
    // the container was 0px when we created the chart and it's now real.
    // Open zoomed on the trade itself, not the whole loaded history (where a
    // short trade is a sliver at the edge). Live positions show recent bars.
    const focusTrade = () => {
      const ts = chart.timeScale();
      const bars = plottedCandles;
      if (bars.length < 2) { ts.fitContent(); return; }
      const step = Math.max(60_000, bars[bars.length - 1].t - bars[bars.length - 2].t);
      const last = bars[bars.length - 1].t, first = bars[0].t;
      // Live: from when the position opened (its first fill) to now.
      const openedMs = (markerDataRef.current.find((m) => m.key === 'open')?.timeSec ?? 0) * 1000;
      const a = position.kind === 'closed' ? position.openedAt : openedMs > 0 ? openedMs : last - 80 * step;
      const b = position.kind === 'closed' ? position.closedAt : last;
      const pad = Math.max((b - a) * 0.9, 30 * step);
      const from = Math.max(first, a - pad), to = Math.min(last + 6 * step, b + pad);
      if (!(to > from)) { ts.fitContent(); return; }
      try { ts.setVisibleRange({ from: Math.floor(from / 1000) as UTCTimestamp, to: Math.floor(to / 1000) as UTCTimestamp }); } catch { ts.fitContent(); }
    };
    focusTrade();

    // Glue the PNL/Size badge to the entry line every animation frame.
    // lightweight-charts has no "price scale changed" event, so dragging the
    // price axis (vertical zoom) wouldn't otherwise reposition the badge.
    // A rAF loop keeps it locked to the line through any pan / zoom /
    // price-drag / autoscale. Crucially we move it with `transform`
    // (translateY) and toggle it with `opacity` — both compositor-only — so
    // there's no per-frame layout reflow fighting the chart's canvas redraw
    // during a drag. No React re-render either.
    // Candle bar times (seconds), ascending — used to snap marker times onto a
    // real bar. lightweight-charts' timeToCoordinate returns null for a time
    // outside the loaded bars' range, and BULK's trade open/close timestamps
    // routinely land a hair outside the fetched window (or between bars). We
    // snap to the nearest bar so a marker always resolves to a coordinate.
    const candleSecs = plottedCandles.map((c) => Math.floor(c.t / 1000));
    const snapToBar = (sec: number): number => {
      if (candleSecs.length === 0) return sec;
      let best = candleSecs[0];
      let bestD = Math.abs(best - sec);
      for (let i = 1; i < candleSecs.length; i++) {
        const d = Math.abs(candleSecs[i] - sec);
        if (d < bestD) { bestD = d; best = candleSecs[i]; }
      }
      return best;
    };
    let lastBadgeY = Number.NaN;
    let badgeShown = false;
    const recomputeBadge = () => {
      const s = seriesRef.current;
      const el = badgeRef.current;
      if (!s || !el) return;
      const y = s.priceToCoordinate(position.entryPrice);
      const h = containerRef.current?.clientHeight ?? 0;
      const show = typeof y === 'number' && y >= 0 && (h === 0 || y <= h);
      if (show) {
        const top = Math.round((y as number) + 8 /* p-2 padding */);
        if (top !== lastBadgeY) {
          // translate(-50%) keeps it horizontally centered on left:58%;
          // translateY(-50%) centers it on the line; translateY(top) places it.
          el.style.transform = `translate(-50%, -50%) translateY(${top}px)`;
          lastBadgeY = top;
        }
        if (!badgeShown) { el.style.opacity = '1'; badgeShown = true; }
      } else if (badgeShown) {
        el.style.opacity = '0';
        badgeShown = false;
      }

      // Position the B/S marker overlays on the same frame — each is glued to
      // its (time, price) point. Same compositor-only transform + opacity so
      // they track pan / zoom / axis-drag without layout thrash or re-renders.
      const chartApi = chartRef.current;
      if (chartApi) {
        const ts = chartApi.timeScale();
        const w = containerRef.current?.clientWidth ?? 0;
        for (const m of markerDataRef.current) {
          const node = markerElsRef.current.get(m.key);
          if (!node) continue;
          const x = ts.timeToCoordinate(snapToBar(m.timeSec) as UTCTimestamp);
          const my = s.priceToCoordinate(m.price);
          const visible =
            x != null && my != null &&
            (x as number) >= 0 && (w === 0 || (x as number) <= w) &&
            (my as number) >= 0 && (h === 0 || (my as number) <= h);
          if (visible) {
            node.style.transform =
              `translate(${Math.round((x as number) + 8)}px, ${Math.round((my as number) + 8)}px) translate(-50%, -50%)`;
            node.style.opacity = '1';
          } else {
            node.style.opacity = '0';
          }
        }
      }
    };
    let badgeRaf = requestAnimationFrame(function loop() {
      recomputeBadge();
      badgeRaf = requestAnimationFrame(loop);
    });

    // Apply the *actual* measured size as soon as the browser has laid out.
    // Using requestAnimationFrame ensures we read clientWidth/Height after
    // the layout pass that follows this useEffect.
    const raf = requestAnimationFrame(() => {
      if (containerRef.current && chart) {
        const w = containerRef.current.clientWidth;
        const h = containerRef.current.clientHeight;
        if (w > 0 && h > 0) {
          chart.applyOptions({ width: w, height: h });
          focusTrade();
          recomputeBadge();
        }
      }
    });

    // Resize observer — keeps the chart sized to its container when the
    // modal resizes (e.g. window resize or theme switch shifting layout).
    const resize = () => {
      if (containerRef.current && chart) {
        const w = containerRef.current.clientWidth;
        const h = containerRef.current.clientHeight;
        if (w > 0 && h > 0) {
          chart.applyOptions({ width: w, height: h });
          recomputeBadge();
        }
      }
    };
    const obs = new ResizeObserver(resize);
    obs.observe(container);

    // --- Live updates (live positions only) -------------------------------
    // Open an SSE stream of mark/last prices for this symbol while the modal
    // is mounted. Chart updates go through the imperative lightweight-charts
    // API (series.update / priceLine.applyOptions) so they never trigger a
    // React re-render; the header mark is throttled to a few updates/sec.
    let es: EventSource | null = null;
    let headerFlush: number | null = null;
    if (position.kind === 'live') {
      const bucketSec = barSeconds(interval);

      es = new EventSource(marketStreamUrl(position.symbol));
      es.onmessage = (ev) => {
        let msg: { price: number; kind: string; ts: number };
        try { msg = JSON.parse(ev.data); } catch { return; }
        const price = Number(msg.price);
        if (!(price > 0)) return;
        const s = seriesRef.current;
        if (!s) return;

        // Extend / append the in-progress candle from any price print.
        const tSec = Math.floor((msg.ts || Date.now()) / 1000);
        const bucketStart = Math.floor(tSec / bucketSec) * bucketSec;
        const bar = liveBarRef.current;
        if (!bar || bucketStart > bar.time) {
          const nb = { time: bucketStart, open: price, high: price, low: price, close: price };
          liveBarRef.current = nb;
          s.update({ time: nb.time as UTCTimestamp, open: nb.open, high: nb.high, low: nb.low, close: nb.close });
        } else if (bucketStart === bar.time) {
          bar.close = price;
          if (price > bar.high) bar.high = price;
          if (price < bar.low) bar.low = price;
          s.update({ time: bar.time as UTCTimestamp, open: bar.open, high: bar.high, low: bar.low, close: bar.close });
        }
        // else: stale (older than current bar) — ignore.

        // Mark ticks move the mark line + feed the throttled header.
        if (msg.kind === 'mark') {
          markLineRef.current?.applyOptions({ price });
          latestMarkRef.current = price;
        }
      };
      // Don't spam the console on transient reconnects — EventSource retries
      // on its own (server sends `retry:`).
      es.onerror = () => { /* auto-reconnect handled by EventSource */ };

      // Flush the newest mark into React state a few times a second.
      headerFlush = window.setInterval(() => {
        const m = latestMarkRef.current;
        if (m != null) setLiveMark((prev) => (prev === m ? prev : m));
      }, 300);
    }

    return () => {
      cancelAnimationFrame(raf);
      obs.disconnect();
      if (es) { es.close(); es = null; }
      if (headerFlush) { window.clearInterval(headerFlush); headerFlush = null; }
      markLineRef.current = null;
      liveBarRef.current = null;
      latestMarkRef.current = null;
      cancelAnimationFrame(badgeRaf);
      chart.remove();
      chartRef.current = null;
      seriesRef.current = null;
    };
  }, [plottedCandles, fills, currentPositionFills, position, interval]);

  if (!position) return null;

  // Effective mark for live positions: the latest streamed mark if we have
  // one, else the snapshot value the modal opened with. Drives the header
  // Mark/Notional/distance and the PNL badge so they tick in real time.
  const effMark = position.kind === 'live' ? (liveMark ?? position.markPrice) : position.closePrice;

  // PnL to display. For live positions, anchor to BULK's exact unrealized
  // PnL at open and adjust by the mark delta since (so funding/fees baked
  // into the snapshot aren't lost). Closed positions show realized PnL.
  const displayPnl =
    position.kind === 'live'
      ? position.unrealizedPnl + (position.side === 'long' ? 1 : -1) * (effMark - position.markPrice) * position.size
      : position.realizedPnl;

  // Pre-compute distance-to-liq for live positions (only meaningful while
  // the position is open). Closed positions use their realized PnL story
  // for the same horizontal screen real estate.
  const distanceToLiqPct =
    position.kind === 'live' &&
    position.liquidationPrice > 0 &&
    effMark > 0
      ? Math.abs((effMark - position.liquidationPrice) / effMark) * 100
      : null;

  return (
    <div
      // Backdrop close handling.
      //
      // Previous version used onClick={onClose} which had a subtle bug:
      // when a user drags on the chart axis (to zoom) and releases their
      // mouse outside the chart but still inside the modal, the synthetic
      // `click` event sometimes bubbles to the backdrop and closes the
      // modal — destroying their zoom gesture.
      //
      // Fix: track where the mousedown started. If it started inside the
      // panel, suppress the next click on the backdrop. Only fresh
      // backdrop-originated clicks close the modal. This is the standard
      // "drag-resistant click" pattern used by Material UI, Radix, etc.
      onMouseDown={(e) => {
        // The backdrop is the click target only if the user genuinely
        // pressed on it (not on a child). e.target === e.currentTarget
        // means the event originated on the backdrop element itself.
        mouseDownOnBackdropRef.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        // Only close when both the mousedown AND the click happened on
        // the backdrop. Clicks bubbled up from inside the panel are
        // suppressed (their mousedown was inside the panel).
        if (mouseDownOnBackdropRef.current && e.target === e.currentTarget) {
          onClose();
        }
        mouseDownOnBackdropRef.current = false;
      }}
      className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4"
    >
      <div
        // No more stopPropagation needed — the backdrop's mousedown-tracking
        // handles drag-out clicks correctly. Keeping it would also work
        // but isn't necessary; we leave it off so React can properly track
        // the click target chain.
        className="relative w-full max-w-[90vw] max-h-[90vh] bg-[var(--bg-muted)] border border-[var(--border-color)] rounded-xl flex flex-col overflow-hidden"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-4 px-5 py-4 border-b border-[var(--border-color)]">
          <div className="flex min-w-0 items-center gap-3">
            <CoinIcon symbol={position.symbol.replace(/-USD$/, '')} size={36} className="shrink-0" />
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="truncate text-[20px] font-medium leading-tight text-[var(--text-primary)]">{position.symbol}</h2>
                <span className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[12px] font-medium"
                  style={{ color: position.side === 'long' ? 'var(--pos)' : 'var(--neg)', background: `color-mix(in srgb, ${position.side === 'long' ? 'var(--pos)' : 'var(--neg)'} 14%, transparent)` }}>
                  {position.side === 'long' ? 'Long' : 'Short'}{position.leverage > 0 ? ` ${Math.round(position.leverage)}×` : ''}
                </span>
                {position.kind === 'closed' && (
                  <span className="rounded-md bg-[var(--bg-base)] px-1.5 py-0.5 text-[12px]" style={{ color: position.liquidated ? 'var(--neg)' : 'var(--text-secondary)' }}>
                    {position.liquidated ? 'Liquidated' : 'Closed'}
                  </span>
                )}
              </div>
              <div className="mt-0.5 truncate text-[12px] tabular-nums text-[var(--text-tertiary)]">
                {formatNumber(position.size, 4)} {position.symbol.replace(/-USD$/, '')}
                {position.kind === 'closed' ? (
                  <>
                    {' · '}
                    {/* BULK can report open time = close time; show the range only when it's real. */}
                    {/* UTC, like the chart's time axis, so the header and the candles agree. */}
                    {position.closedAt - position.openedAt > 60_000 && <>{new Date(position.openedAt).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'UTC' })}{' to '}</>}
                    {new Date(position.closedAt).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'UTC' })} UTC
                  </>
                ) : '· open now'}
              </div>
            </div>
          </div>
          <div className="flex items-center gap-1">
            {/* Open the full shareable trade-observer view for THIS specific
                position instance — carry its open (and close) time so the
                observer reconstructs exactly this trade, not the coin's whole
                position history. */}
            <button type="button" onClick={copyLink} title="Copy a link to this position (it unfurls into a card on X and Telegram)"
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-color)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:border-bulk-green hover:text-[var(--text-primary)]">
              {linkCopied ? <Check className="w-3.5 h-3.5 text-bulk-green" /> : <Link2 className="w-3.5 h-3.5" />}
              <span className="hidden sm:inline">{linkCopied ? 'Copied' : 'Copy link'}</span>
            </button>
            <Link
              href={observeHref}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-color)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:border-bulk-green hover:text-[var(--text-primary)]"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">More details</span>
            </Link>
            {shareCardData && (
              <button
                onClick={() => setShowShareCard(true)}
                data-tour="card-button"
                className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--accent)] bg-[color-mix(in_srgb,var(--accent)_16%,transparent)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[color-mix(in_srgb,var(--accent)_26%,transparent)]"
              >
                <ImageIcon className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Card</span>
              </button>
            )}
            <button
              onClick={onClose}
              data-tour-close="chart"
              className="p-1.5 rounded hover:bg-[var(--bg-secondary-20)]/50 transition-colors"
              aria-label="Close"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Stat strip — different stats per kind:
            - live:   Entry, Mark, Liquidation, Notional, Unrealized PnL, PnL %
            - closed: Entry, Close, Held, Notional, Realized PnL, ROI %
            Six stats fit comfortably in the wider modal - gives the
            trader a complete read on position economics without leaving
            the chart view. */}
        {position.kind === 'live' ? (
          <div className="grid grid-cols-3 sm:grid-cols-6 gap-px bg-[var(--border-color)]/40 border-b border-[var(--border-color)]">
            <Stat label="Entry" value={px$(position.entryPrice)} />
            <Stat label="Mark" value={px$(effMark)} />
            <Stat
              label="Liquidation"
              value={
                position.liquidationPrice > 0
                  ? px$(position.liquidationPrice)
                  : '-'
              }
              valueClass="text-bulk-red"
              sublabel={
                distanceToLiqPct !== null
                  ? `${distanceToLiqPct.toFixed(2)}% away`
                  : undefined
              }
            />
            {/* Notional = size × mark — the dollar exposure of the position.
                Doesn't change with PnL; complements Mark by translating
                price into "how big is this bet really". */}
            <Stat
              label="Notional"
              value={`$${formatCompact(Math.abs(position.size * effMark))}`}
              sublabel={
                position.leverage > 0
                  ? `Margin $${formatCompact(Math.abs(position.size * effMark) / position.leverage)}`
                  : undefined
              }
            />
            <Stat
              label="Unrealized PnL"
              value={signed$(displayPnl)}
              valueClass={displayPnl >= 0 ? 'text-bulk-green' : 'text-bulk-red'}
            />
            {/* PnL % = PnL / margin (true return on capital risked).
                Falls back to PnL / notional when leverage isn't known. */}
            <Stat
              label="PnL %"
              value={(() => {
                const notional = Math.abs(position.size * position.entryPrice);
                if (notional === 0) return '-';
                // Prefer return-on-margin (the leveraged ROI) since it
                // matches what traders mean when they say "this trade is
                // up X%". Falls back to return-on-notional if we don't
                // have leverage on the live snapshot.
                const denom = position.leverage > 0 ? notional / position.leverage : notional;
                const pct = (displayPnl / denom) * 100;
                return `${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%`;
              })()}
              valueClass={displayPnl >= 0 ? 'text-bulk-green' : 'text-bulk-red'}
            />
          </div>
        ) : (
          <div className="grid grid-cols-3 sm:grid-cols-5 gap-px bg-[var(--border-color)]/40 border-b border-[var(--border-color)]">
            <Stat label="Entry" value={px$(position.entryPrice)} />
            <Stat
              label="Close"
              value={px$(position.closePrice)}
              sublabel={position.entryPrice > 0 ? `${position.closePrice >= position.entryPrice ? '+' : '−'}${Math.abs((position.closePrice / position.entryPrice - 1) * 100).toFixed(2)}% from entry` : undefined}
              valueClass={
                (position.side === 'long'
                  ? position.closePrice > position.entryPrice
                  : position.closePrice < position.entryPrice)
                  ? 'text-bulk-green'
                  : 'text-bulk-red'
              }
            />
            {/* "Held" stat removed — BULK reports openTime === closeTime
                on closed positions, so duration always reads as instant.
                Restore when BULK ships the fix post-competition. */}
            {/* Notional at entry. Sublabel intentionally omitted: BULK's
                per-position fees/funding are wallet-cumulative (not
                per-position), so a "Fees $X" line here would mislead.
                Lifetime fees are surfaced on the wallet Overview rail. */}
            <Stat
              label="Notional"
              value={`$${formatCompact(Math.abs(position.size * position.entryPrice))}`}
              sublabel="at entry"
            />
            <Stat
              label="Realized PnL"
              value={signed$(position.realizedPnl)}
              valueClass={position.realizedPnl >= 0 ? 'text-bulk-green' : 'text-bulk-red'}
            />
            {/* ROI % — closed positions don't carry leverage from BULK
                (confirmed via curl 2026-05-22), so we can only show
                return-on-notional. Documented limitation; will become
                return-on-margin if BULK ever adds the field. */}
            <Stat
              label="ROI %"
              value={(() => {
                const notional = Math.abs(position.size * position.entryPrice);
                if (notional === 0) return '-';
                const pct = (position.realizedPnl / notional) * 100;
                return `${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%`;
              })()}
              valueClass={position.realizedPnl >= 0 ? 'text-bulk-green' : 'text-bulk-red'}
            />
          </div>
        )}

        {/* Interval selector */}
        <div className="flex items-center gap-1 p-3 border-b border-[var(--border-color)]/40">
          {INTERVALS.map((iv) => (
            <button
              key={iv.id}
              onClick={() => setUserInterval(iv.id)}
              className={`px-2.5 py-1 text-xs rounded transition-colors ${
                interval === iv.id
                  ? 'bg-[var(--bg-base)] text-[var(--text-primary)] border border-[var(--border-color)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              {iv.label}
            </button>
          ))}
          <div className="ml-auto text-xs text-[var(--text-tertiary)] flex items-center gap-2">
            {loading && (
              <>
                <Loader2 className="w-3 h-3 animate-spin" />
                <span>Loading…</span>
              </>
            )}
            {error && <span className="text-bulk-red">{error}</span>}
            {!loading && !error && candles && (
              <span>
                <span className="">{plottedCandles.length}</span> candles
                {/* Three states for fills, distinct from candles loading:
                    - null  → still fetching (no badge, avoid layout flicker)
                    - []    → loaded but empty (show subtle "no fills" hint
                              so the user knows nothing was hidden)
                    - >0    → render the count of fills *for this position*
                    The count uses currentPositionFills (filtered to just
                    the currently-open trade), not the raw fill history,
                    so it matches what the user sees on the chart. */}
                {fills === null ? null : currentPositionFills.length === 0 ? (
                  <span className="text-[var(--text-tertiary)] ml-2">
                    · no fills for this position
                  </span>
                ) : (
                  <>
                    {' · '}
                    <span className="">{currentPositionFills.length}</span> fill
                    {currentPositionFills.length === 1 ? '' : 's'}
                  </>
                )}
              </span>
            )}
          </div>
        </div>

        {/* Chart container. Explicit height (not flex-1) so the container
            has a measurable size before lightweight-charts is constructed.
            On large screens this is 60vh-ish; on small screens it falls
            back to 360px so the chart is always usable. */}
        <div className="h-[65vh] max-h-[720px] min-h-[420px] p-2 relative">
          <div ref={containerRef} className="w-full h-full" />
          {position.kind === 'live' && position.liquidationPrice > 0 && effMark > 0 && Math.abs(position.liquidationPrice / effMark - 1) > 0.1 && (
            <div className="pointer-events-none absolute bottom-10 left-4 z-20 rounded-md border border-[var(--border-color)] bg-[var(--bg-muted)] px-2 py-1 text-[11px] tabular-nums text-[var(--text-secondary)]">
              Liq. <span style={{ color: 'var(--neg)' }}>{px$(position.liquidationPrice)}</span> · {Math.abs((position.liquidationPrice / effMark - 1) * 100).toFixed(1)}% {position.liquidationPrice < effMark ? 'below' : 'above'}, off chart
            </div>
          )}

          {/* Candle loading overlay — animated BULK logo over the chart area. */}
          {(loading || error) && (
            <div className="absolute inset-0 z-30 flex items-center justify-center bg-[var(--bg-muted)]/70 backdrop-blur-[1px]">
              {loading && !error && <LogoLoader sizeClass="h-16" label="Loading chart" />}
              {error && <span className="text-sm text-bulk-red">{error}</span>}
            </div>
          )}

          {/* PNL / Size badge — floats on the entry line, BULK-style.
              Always mounted; positioned and shown/hidden via badgeRef in
              recomputeBadge (direct style mutation, no re-render). */}
          {(() => {
            const pnl = displayPnl;
            const positive = pnl >= 0;
            return (
              <div
                ref={badgeRef}
                className="absolute z-10 pointer-events-none hidden sm:block"
                style={{ left: '58%', top: 0, opacity: 0, willChange: 'transform, opacity' }}
              >
                <span
                  className={`inline-block rounded px-2 py-0.5 text-[11px] font-semibold tabular-nums text-white shadow-lg whitespace-nowrap ${positive ? 'bg-bulk-green' : 'bg-bulk-red'}`}
                >
                  PNL {positive ? '+' : '-'}${formatNumber(Math.abs(pnl), 2)} | Size {formatNumber(position.size, 4)}
                </span>
              </div>
            );
          })()}

          {/* B/S trade markers — filled circle with a white glyph inside, plus
              a hover tooltip ("Buy/Sell at $…"). Always mounted; positioned and
              shown/hidden via the rAF loop (markerElsRef), no re-render. The
              outer node is pointer-transparent so only the circle is hoverable. */}
          {markerData.map((m) => (
            <div
              key={m.key}
              ref={(el) => {
                if (el) markerElsRef.current.set(m.key, el);
                else markerElsRef.current.delete(m.key);
              }}
              className="absolute left-0 top-0 z-20"
              style={{ opacity: 0, pointerEvents: 'none', willChange: 'transform, opacity' }}
            >
              <div className="group relative flex items-center justify-center" style={{ pointerEvents: 'auto' }}>
                <div
                  className="flex h-[22px] w-[22px] cursor-default select-none items-center justify-center rounded-full text-[11px] font-bold leading-none text-white shadow"
                  style={{
                    backgroundColor: m.isBuy ? 'var(--pos)' : 'var(--neg)',
                    border: '2px solid var(--bg-muted)',
                  }}
                >
                  {m.isBuy ? 'B' : 'S'}
                </div>
                {/* Tooltip, to the left of the marker with a small caret. */}
                <div className="pointer-events-none absolute right-full top-1/2 mr-2 hidden -translate-y-1/2 group-hover:block">
                  <div className="relative whitespace-nowrap rounded-lg bg-white px-3 py-2 text-[13px] font-medium tabular-nums text-gray-900 shadow-xl">
                    {m.isBuy ? 'Buy' : 'Sell'} at ${formatNumber(m.price, 2)}
                    <span className="absolute left-full top-1/2 -ml-1 h-2 w-2 -translate-y-1/2 rotate-45 bg-white" />
                  </div>
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>

      {showShareCard && shareCardData && (
        <TradeShareCard data={shareCardData} onClose={() => setShowShareCard(false)} />
      )}
    </div>
  );
}

function Stat({
  label,
  value,
  valueClass,
  sublabel,
}: {
  label: string;
  value: string;
  valueClass?: string;
  sublabel?: string;
}) {
  return (
    <div className="bg-[var(--bg-muted)] px-5 py-3.5">
      <div className="text-[12px] text-[var(--text-tertiary)]">{label}</div>
      <div className={`mt-1 text-[20px] leading-tight font-medium tabular-nums ${valueClass ?? 'text-[var(--text-primary)]'}`}>
        {value}
      </div>
      <div className="mt-0.5 h-[15px] text-[11px] tabular-nums text-[var(--text-tertiary)]">{sublabel ?? ''}</div>
    </div>
  );
}
