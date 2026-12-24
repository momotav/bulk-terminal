'use client';

// ---------------------------------------------------------------------------
// TradeCandlePanel — the price side of the /observe view.
//
// A professional-feel OHLC chart (same lightweight-charts engine as the coin
// modal): timeframe switcher, crosshair OHLC readout, a deep candle history you
// can pan/zoom, the average-entry / liquidation / live-mark price lines, and
// every lifecycle fill marked with HTML B/S circle markers that STACK above the
// candle (de-collided) instead of piling on one spot.
//
// Replay: a ▶ button rewinds to the position's open and reveals the candles
// forward to now inside a fixed frame — the user can zoom/pan the whole time.
// ---------------------------------------------------------------------------

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  createChart, ColorType, CrosshairMode, IChartApi, ISeriesApi, LineStyle,
  type AutoscaleInfo, type CandlestickData, type UTCTimestamp,
} from 'lightweight-charts';
import { Play, Pause } from 'lucide-react';
import { analytics, marketStreamUrl, formatNumber, type Candle } from '@/lib/api';
import { LogoLoader } from '@/components/LogoLoader';
import { clampWicks } from '@/lib/candles';
import type { TradeEventPoint } from '@/lib/positionWalk';

interface Props {
  symbol: string;               // "BTC-USD"
  side: 'long' | 'short';
  avgEntry: number;
  liqPrice?: number | null;     // live only
  markPrice?: number | null;    // live snapshot; stream overrides
  events: TradeEventPoint[];
  openedAt: number;
  closedAt: number | null;
  isOpen: boolean;
  interval?: string;
  /** Reports the loaded candle set back to the parent so the PnL journey can
   *  be marked against the same prices without a second fetch. */
  onCandles?: (candles: Candle[]) => void;
  /** Orders still waiting on this market (take-profit, stop, limits): drawn as thin
   *  dashed levels so the chart shows what is queued as well as what filled. */
  orders?: { price: number; label: string }[];
}

const INTERVALS: [string, string][] = [['1m', '1m'], ['5m', '5m'], ['15m', '15m'], ['1h', '1H'], ['4h', '4H'], ['1d', '1D']];
const CANDLE_LIMIT = 5000; // BULK returns the full range for a ranged query (caps at 5000)
// How many candles the trade itself should span at the default interval.
const TRADE_BARS = 200;
// Upper bound for loading the ENTIRE history at a user-picked interval. Stays
// under BULK's ~5000 ranged cap so the full range comes back complete (e.g.
// 15m over a month ≈ 3.2k candles still shows everything).
const FULL_HISTORY_MAX_BARS = 4800;
// When even the full history is too many bars (5m/1m over weeks), load this many
// candles CENTERED on the trade instead — history on both sides of the entry.
const WINDOW_BARS = 2500;

const IV_SECONDS: [string, number][] = [['1m', 60], ['5m', 300], ['15m', 900], ['1h', 3600], ['4h', 14400], ['1d', 86400]];
const barSeconds = (iv: string): number => (IV_SECONDS.find(([n]) => n === iv)?.[1] ?? 3600);

// The chart throws, and takes the page with it, on two bars in the same second. BULK's
// still-forming candle can arrive twice across a paged fetch, so the newest copy wins.
const uniqueBars = (cs: Candle[]): Candle[] => {
  const bySec = new Map<number, Candle>();
  for (const c of cs) bySec.set(Math.floor(c.t / 1000), c);
  return Array.from(bySec.values()).sort((a, b) => a.t - b.t);
};

// Replay pacing: a whole trade plays in about this long, whatever its length.
const REPLAY_MS = 18_000;
const REPLAY_MAX_BAR_MS = 420;

/** A candle part-way through forming: open, out to one extreme, across to the other, to close. */
function formingBar(c: Candle, p: number): CandlestickData {
  const up = c.c >= c.o;
  const first = up ? c.l : c.h;
  const second = up ? c.h : c.l;
  const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
  const price = p < 0.25 ? lerp(c.o, first, p / 0.25) : p < 0.7 ? lerp(first, second, (p - 0.25) / 0.45) : lerp(second, c.c, (p - 0.7) / 0.3);
  const seen = [c.o, price, ...(p >= 0.25 ? [first] : []), ...(p >= 0.7 ? [second] : [])];
  return { time: Math.floor(c.t / 1000) as UTCTimestamp, open: c.o, high: Math.max(...seen), low: Math.min(...seen), close: price };
}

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

// Default interval: the finest one that shows the trade in a readable number of bars.
// Sizing it to the market's whole history turned a 4-hour trade into a single candle.
function tradeInterval(tradeMs: number): string {
  for (const [name, sec] of IV_SECONDS) {
    if (tradeMs / 1000 / sec <= TRADE_BARS) return name;
  }
  return '1d';
}

export function TradeCandlePanel({ symbol, side, avgEntry, liqPrice, markPrice, events, openedAt, closedAt, isOpen, interval, onCandles, orders }: Props) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const liveBarRef = useRef<{ time: number; open: number; high: number; low: number; close: number } | null>(null);
  const ohlcRef = useRef<HTMLDivElement | null>(null);
  // B/S marker overlays, glued to (time, price) each frame. markerLayoutRef
  // carries the de-collision layout (snapped bar, bar-high anchor, stack index).
  const markerElsRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const markerDataRef = useRef<{ key: string; timeSec: number; price: number; buy: boolean; label: string; liq: boolean }[]>([]);
  const markerLayoutRef = useRef<Map<string, { sec: number; high: number; stack: number }>>(new Map());
  // Replay plumbing.
  const plottedRef = useRef<Candle[]>([]);
  const replayTimerRef = useRef<number | null>(null);
  const replayCutoffRef = useRef<number>(Infinity); // ms — markers/candles after this are hidden
  const replayingRef = useRef(false);
  // Held still during replay: a price axis that rescales on every new high is most of
  // what makes a replay feel jerky.
  const scaleFrozenRef = useRef(false);
  const scaleRef = useRef<AutoscaleInfo | null>(null); // the axis's last range before freezing
  // Lazy back-fill plumbing: displayRef holds EVERY candle currently on the
  // series (the initial window + any older chunks paged in as the user scrolls
  // left), so even at 1m/5m the whole history is reachable despite BULK's
  // 5000-per-request cap. Survives re-renders (unlike `plotted`, which is the
  // initial window only).
  const displayRef = useRef<Candle[]>([]);
  const loadingOlderRef = useRef(false);
  const histStartRef = useRef<number | null>(null);

  const [userInterval, setUserInterval] = useState<string | null>(null);
  // The market's earliest available candle (its listing). Probed once per symbol
  // so the default view can span the WHOLE history, first candle → now.
  const [histStart, setHistStart] = useState<number | null>(null);
  const endT = isOpen ? Date.now() : (closedAt ?? openedAt + 3_600_000);
  // Default interval = the finest one where the entire history (listing → now)
  // still fits in FIT_BARS. Falls back to 1h until the probe resolves.
  const iv = userInterval ?? interval ?? tradeInterval(endT - openedAt);

  const [candles, setCandles] = useState<Candle[] | null>(null);
  // The interval the current `candles` were actually fetched with. The chart
  // keys off THIS, not the pending `iv`, so changing timeframe rebuilds the
  // chart exactly once (when the new candles land) — not twice (old candles +
  // new interval, which snapped markers to the last bar and jumped the zoom).
  const [loadedIv, setLoadedIv] = useState<string>(iv);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [replaying, setReplaying] = useState(false);
  replayingRef.current = replaying;

  const markerData = useMemo(
    () => events.map((e, i) => ({
      key: `${i}-${e.t}`,
      timeSec: Math.floor(e.t / 1000),
      price: e.price,
      buy: e.sizeDelta > 0,
      label: e.actionLabel,
      liq: e.liq === 'partial' || e.liq === 'full',
    })),
    [events],
  );
  markerDataRef.current = markerData;

  // Probe the market's earliest candle once per symbol (a cheap daily pull from
  // epoch 0 — BULK returns from the listing forward). Gives us the real history
  // start so the default view can cover first candle → now.
  useEffect(() => {
    let cancelled = false;
    setHistStart(null);
    analytics
      .getCandles(symbol, '1d', 1000, { startTime: 0, endTime: Date.now() })
      .then((res) => { if (!cancelled) setHistStart(res.candles[0]?.t ?? openedAt); })
      .catch(() => { if (!cancelled) setHistStart(openedAt); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [symbol]);

  // Candle history. Load the WHOLE history (listing → now) whenever it fits
  // inside BULK's ranged cap (~5000 candles). Only when the interval is so fine
  // that the full history would exceed that (5m/1m over weeks) do we fall back
  // to a large window CENTERED on the trade — so there's always plenty of price
  // action on BOTH sides of the entry, never just "from the trade's open".
  useEffect(() => {
    if (histStart == null) { setLoading(true); return; }
    let cancelled = false;
    setLoading(true);
    setError(null);
    setReplaying(false);
    const now = Date.now();
    const tradeEnd = isOpen ? now : (closedAt ?? openedAt + 3_600_000);
    const bar = barSeconds(iv) * 1000;
    const pad = bar * 6;
    const fullBars = (now - histStart) / bar;
    let startTime: number, endTime: number;
    if (fullBars <= FULL_HISTORY_MAX_BARS) {
      // Whole history fits under BULK's cap — show first candle → now.
      startTime = Math.max(0, histStart - pad);
      endTime = now + bar * 4;
    } else {
      // Too many bars for the full range — center a large window on the trade.
      const mid = (openedAt + tradeEnd) / 2;
      const half = (WINDOW_BARS * bar) / 2;
      startTime = Math.max(histStart, mid - half);
      // Spend the full bar budget forward from wherever the start landed (if it
      // clamped to histStart, this still loads a complete window), bounded by now.
      endTime = Math.min(now + bar * 4, startTime + WINDOW_BARS * bar);
    }
    analytics
      .getCandles(symbol, iv, CANDLE_LIMIT, { startTime, endTime })
      .then((res) => { if (!cancelled) { setCandles(res.candles); setLoadedIv(iv); onCandles?.(res.candles); } })
      .catch(() => { if (!cancelled) setError('Could not load price chart'); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [symbol, iv, histStart, openedAt, closedAt, isOpen]);

  const plotted = useMemo(
    () => clampWicks(uniqueBars((candles ?? []).filter((c) =>
      Number.isFinite(c.o) && c.o > 0 && Number.isFinite(c.h) && c.h > 0 &&
      Number.isFinite(c.l) && c.l > 0 && Number.isFinite(c.c) && c.c > 0)),
      // The trader's own fills are real prints: their wicks always stay.
      events.map((e) => ({ t: e.t, price: e.price }))),
    [candles, events],
  );
  plottedRef.current = plotted;
  histStartRef.current = histStart;

  const toLW = (c: Candle): CandlestickData => ({ time: Math.floor(c.t / 1000) as UTCTimestamp, open: c.o, high: c.h, low: c.l, close: c.c });

  // ---- main chart build -----------------------------------------------------
  useEffect(() => {
    if (!candles || !containerRef.current) return;
    const container = containerRef.current;
    if (chartRef.current) { chartRef.current.remove(); chartRef.current = null; seriesRef.current = null; }

    const isLight = typeof document !== 'undefined' &&
      !document.documentElement.classList.contains('dark') &&
      document.documentElement.getAttribute('data-theme') !== 'dark';
    const grid = isLight ? 'rgba(115,106,108,0.10)' : 'rgba(84,74,76,0.12)';
    const border = isLight ? 'rgba(115,106,108,0.35)' : 'rgba(84,74,76,0.35)';
    const text = isLight ? '#736A6C' : '#807678';
    const pos = resolveColor('var(--pos)', '#21C07A');
    const neg = resolveColor('var(--neg)', '#E5484D');
    const accent = resolveColor('var(--accent)', '#FFB457');

    const chart = createChart(container, {
      width: container.clientWidth || 800,
      height: container.clientHeight || 360,
      localization: { locale: 'en-US' },
      layout: { background: { type: ColorType.Solid, color: 'transparent' }, textColor: text, fontSize: 11, fontFamily: getComputedStyle(document.body).fontFamily },
      grid: { vertLines: { color: grid }, horzLines: { color: grid } },
      crosshair: { mode: CrosshairMode.Normal, vertLine: { visible: false } },
      rightPriceScale: { borderColor: border },
      timeScale: { borderColor: border, timeVisible: true, secondsVisible: false, rightOffset: 4 },
    });
    chartRef.current = chart;

    const series = chart.addCandlestickSeries({
      upColor: pos, downColor: neg, borderUpColor: pos, borderDownColor: neg, wickUpColor: pos, wickDownColor: neg,
      // A closed trade has no live price to flag: the tag would just show today's.
      priceLineVisible: isOpen, lastValueVisible: isOpen,
      autoscaleInfoProvider: (original: () => AutoscaleInfo | null) => {
        if (scaleFrozenRef.current && scaleRef.current) return scaleRef.current;
        const base = original();
        // Keep nearby waiting orders (within 6% of the last price) on screen; a far-off
        // stop would squash the candles, so those only show as an axis label.
        const last = plotted[plotted.length - 1]?.c ?? 0;
        const near = (orders ?? []).map((o) => o.price).filter((p) => p > 0 && last > 0 && Math.abs(p / last - 1) <= 0.06);
        if (base?.priceRange && near.length) {
          base.priceRange = { minValue: Math.min(base.priceRange.minValue, ...near), maxValue: Math.max(base.priceRange.maxValue, ...near) };
        }
        scaleRef.current = base;
        return scaleRef.current;
      },
    });
    seriesRef.current = series;
    series.setData(plotted.map(toLW));
    if (plotted.length > 0) {
      const lc = plotted[plotted.length - 1];
      liveBarRef.current = { time: Math.floor(lc.t / 1000), open: lc.o, high: lc.h, low: lc.l, close: lc.c };
    }

    // Price lines.
    series.createPriceLine({ price: avgEntry, color: side === 'long' ? pos : neg, lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: true, title: 'Entry' });
    let markLine: ReturnType<typeof series.createPriceLine> | null = null;
    if (isOpen && markPrice && markPrice > 0) {
      markLine = series.createPriceLine({ price: markPrice, color: accent, lineWidth: 1, lineStyle: LineStyle.Dotted, axisLabelVisible: true, title: 'Mark' });
    }
    if (isOpen && liqPrice && liqPrice > 0) {
      series.createPriceLine({ price: liqPrice, color: neg, lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: true, title: 'Liq.' });
    }
    // Waiting orders: quiet, so the entry and liquidation levels stay the loud ones.
    const orderColor = resolveColor('var(--role-content-subtle)', '#8a8478');
    for (const o of orders ?? []) {
      if (o.price > 0) series.createPriceLine({ price: o.price, color: orderColor, lineWidth: 1, lineStyle: LineStyle.SparseDotted, axisLabelVisible: true, title: o.label });
    }

    // Marker de-collision layout: snap each fill onto the nearest bar, anchor it
    // above that bar's HIGH, and stack multiple fills on the same bar upward.
    const secs = plotted.map((c) => Math.floor(c.t / 1000));
    const highBySec = new Map(plotted.map((c) => [Math.floor(c.t / 1000), c.h]));
    const snap = (sec: number): number => {
      if (!secs.length) return sec;
      let best = secs[0]; let bd = Math.abs(best - sec);
      for (const s of secs) { const d = Math.abs(s - sec); if (d < bd) { bd = d; best = s; } }
      return best;
    };
    // One marker per kind per candle: a busy trade has thousands of fills, and a tower
    // of identical dots says less than one dot with a count.
    const perBar = new Map<number, number>();
    const lead = new Map<string, { key: string; count: number }>();
    const layout = new Map<string, { sec: number; high: number; stack: number }>();
    for (const m of markerData) {
      const s = snap(m.timeSec);
      const kind = `${s}:${m.liq ? 'L' : m.buy ? 'B' : 'S'}`;
      const first = lead.get(kind);
      if (first) { first.count += 1; continue; }
      lead.set(kind, { key: m.key, count: 1 });
      const stack = perBar.get(s) ?? 0;
      perBar.set(s, stack + 1);
      layout.set(m.key, { sec: s, high: highBySec.get(s) ?? m.price, stack });
    }
    for (const { key, count } of lead.values()) {
      markerElsRef.current.get(key)?.setAttribute('title', count > 1 ? `${count} fills on this candle` : '');
    }
    for (const m of markerData) {
      const node = markerElsRef.current.get(m.key);
      if (node) node.style.display = layout.has(m.key) ? '' : 'none';
    }
    markerLayoutRef.current = layout;

    // Crosshair OHLC readout.
    chart.subscribeCrosshairMove((param) => {
      const el = ohlcRef.current; if (!el) return;
      const d = param.seriesData.get(series) as CandlestickData | undefined;
      if (!d || param.time == null) { el.textContent = ''; return; }
      const dp = d.close < 10 ? 4 : 2;
      el.textContent = `O ${d.open.toFixed(dp)}  H ${d.high.toFixed(dp)}  L ${d.low.toFixed(dp)}  C ${d.close.toFixed(dp)}`;
      el.style.color = d.close >= d.open ? pos : neg;
    });

    // Show the full loaded range by default: on the auto interval that's the
    // whole history (first candle → now); on a fine interval it's the trade
    // window. Either way, everything loaded is on screen — zoom in to the trade
    // via the markers, or switch to 1m/5m for minute detail at the entry.
    // Open on the trade with some context either side; the rest is a scroll away.
    const tradeEnd = isOpen ? Date.now() : (closedAt ?? openedAt);
    const barMsNow = barSeconds(loadedIv) * 1000;
    const margin = Math.max((tradeEnd - openedAt) * 0.3, barMsNow * 16);
    try {
      chart.timeScale().setVisibleRange({
        from: Math.floor((openedAt - margin) / 1000) as UTCTimestamp,
        to: Math.floor((tradeEnd + (isOpen ? barMsNow * 4 : margin)) / 1000) as UTCTimestamp,
      });
    } catch { chart.timeScale().fitContent(); }

    // ---- lazy back-fill: page older candles in as the user scrolls left ------
    // The initial window is a slice (full history for coarse intervals, a
    // trade-centered window for fine ones). As the left edge comes into view we
    // fetch the next older chunk (BULK caps each request at 5000) and prepend it,
    // keeping the viewport fixed — so the whole history is reachable at ANY
    // timeframe, 1m included, just by scrolling back.
    displayRef.current = [...plotted];
    loadingOlderRef.current = false;
    const barMs = barSeconds(loadedIv) * 1000;
    const loadOlder = async () => {
      if (loadingOlderRef.current) return;
      const buf = displayRef.current;
      if (buf.length === 0) return;
      const earliest = buf[0].t;
      const hs = histStartRef.current;
      if (hs != null && earliest - barMs <= hs) return; // reached the listing
      loadingOlderRef.current = true;
      try {
        const CHUNK = 3000;
        const startTime = Math.max(hs ?? 0, earliest - CHUNK * barMs);
        const endTime = earliest - 1;
        if (endTime <= startTime) return;
        const res = await analytics.getCandles(symbol, loadedIv, 5000, { startTime, endTime });
        const older = (res.candles || []).filter(
          (c) => c.t < earliest && Number.isFinite(c.o) && c.o > 0 && Number.isFinite(c.h) && c.h > 0 && Number.isFinite(c.l) && c.l > 0 && Number.isFinite(c.c) && c.c > 0,
        );
        const s = seriesRef.current, c = chartRef.current;
        if (!older.length || !s || !c) return;
        const merged = clampWicks(uniqueBars([...older, ...buf]));
        displayRef.current = merged;
        if (replayingRef.current) return; // the buffer has it; replay restores from there
        const vis = c.timeScale().getVisibleRange(); // time-based → stable across prepend
        s.setData(merged.map(toLW));
        if (vis) { try { c.timeScale().setVisibleRange(vis); } catch { /* out of range */ } }
      } catch { /* ignore — the user can scroll again to retry */ }
      finally { loadingOlderRef.current = false; }
    };
    // Symmetric forward-fill: page NEWER candles in when scrolling right toward
    // the present (so a fine-interval window reaches "to the last candle" too).
    const loadNewer = async () => {
      if (loadingOlderRef.current) return;
      const buf = displayRef.current;
      if (buf.length === 0) return;
      const latest = buf[buf.length - 1].t;
      const now = Date.now();
      if (latest + barMs >= now) return; // already at the present
      loadingOlderRef.current = true;
      try {
        const CHUNK = 3000;
        const startTime = latest + 1;
        const endTime = Math.min(now + barMs * 2, latest + CHUNK * barMs);
        const res = await analytics.getCandles(symbol, loadedIv, 5000, { startTime, endTime });
        const newer = (res.candles || []).filter(
          (c) => c.t > latest && Number.isFinite(c.o) && c.o > 0 && Number.isFinite(c.h) && c.h > 0 && Number.isFinite(c.l) && c.l > 0 && Number.isFinite(c.c) && c.c > 0,
        );
        const s = seriesRef.current, c = chartRef.current;
        if (!newer.length || !s || !c) return;
        const merged = clampWicks(uniqueBars([...buf, ...newer]));
        displayRef.current = merged;
        if (replayingRef.current) return; // the buffer has it; replay restores from there
        const vis = c.timeScale().getVisibleRange();
        s.setData(merged.map(toLW));
        if (vis) { try { c.timeScale().setVisibleRange(vis); } catch { /* out of range */ } }
      } catch { /* ignore */ }
      finally { loadingOlderRef.current = false; }
    };
    const onRange = (range: { from: number; to: number } | null) => {
      if (!range || replayingRef.current) return;
      if (range.from < 12) loadOlder();
      else if (range.to > displayRef.current.length - 12) loadNewer();
    };
    chart.timeScale().subscribeVisibleLogicalRangeChange(onRange);

    const resize = () => {
      if (!containerRef.current) return;
      const w = containerRef.current.clientWidth; const h = containerRef.current.clientHeight;
      if (w > 0 && h > 0) chart.applyOptions({ width: w, height: h });
    };
    const raf = requestAnimationFrame(resize);
    const obs = new ResizeObserver(resize);
    obs.observe(container);

    // Marker positioning loop — stacked above the bar high, hidden past the
    // replay cutoff.
    const positionMarkers = () => {
      const c = chartRef.current, s = seriesRef.current, cont = containerRef.current;
      if (!c || !s || !cont) return;
      const ts = c.timeScale();
      const w = cont.clientWidth, h = cont.clientHeight;
      for (const m of markerDataRef.current) {
        // This runs every frame, so fills folded into another marker cost nothing here.
        const L = markerLayoutRef.current.get(m.key);
        if (!L) continue;
        const node = markerElsRef.current.get(m.key);
        if (!node) continue;
        if (m.timeSec * 1000 > replayCutoffRef.current + 1) { node.style.opacity = '0'; continue; }
        const x = ts.timeToCoordinate(L.sec as UTCTimestamp);
        const yHigh = s.priceToCoordinate(L.high);
        if (x == null || yHigh == null) { node.style.opacity = '0'; continue; }
        const y = (yHigh as number) - 14 - L.stack * 19;
        const vis = (x as number) >= 0 && (w === 0 || (x as number) <= w) && y >= -10 && (h === 0 || y <= h + 10);
        if (vis) {
          node.style.transform = `translate(${Math.round(x as number)}px, ${Math.round(y)}px) translate(-50%, -50%)`;
          node.style.opacity = '1';
        } else {
          node.style.opacity = '0';
        }
      }
    };
    let markerRaf = requestAnimationFrame(function loop() { positionMarkers(); markerRaf = requestAnimationFrame(loop); });

    // Live candle extension (gated off during replay).
    let es: EventSource | null = null;
    if (isOpen) {
      const bucket = barSeconds(loadedIv);
      es = new EventSource(marketStreamUrl(symbol));
      es.onmessage = (ev) => {
        if (replayingRef.current) return;
        let msg: { price: number; kind: string; ts: number };
        try { msg = JSON.parse(ev.data); } catch { return; }
        const price = Number(msg.price);
        if (!(price > 0)) return;
        const s = seriesRef.current; if (!s) return;
        const tSec = Math.floor((msg.ts || Date.now()) / 1000);
        const bStart = Math.floor(tSec / bucket) * bucket;
        const bar = liveBarRef.current;
        if (!bar || bStart > bar.time) {
          const nb = { time: bStart, open: price, high: price, low: price, close: price };
          liveBarRef.current = nb;
          s.update({ time: nb.time as UTCTimestamp, open: nb.open, high: nb.high, low: nb.low, close: nb.close });
        } else if (bStart === bar.time) {
          bar.close = price; if (price > bar.high) bar.high = price; if (price < bar.low) bar.low = price;
          s.update({ time: bar.time as UTCTimestamp, open: bar.open, high: bar.high, low: bar.low, close: bar.close });
        }
        if (msg.kind === 'mark' && markLine) markLine.applyOptions({ price });
      };
      es.onerror = () => { /* EventSource auto-reconnects */ };
    }

    return () => {
      cancelAnimationFrame(raf);
      cancelAnimationFrame(markerRaf);
      obs.disconnect();
      if (es) es.close();
      liveBarRef.current = null;
      chart.remove();
      chartRef.current = null;
      seriesRef.current = null;
    };
  }, [plotted, candles, events, avgEntry, liqPrice, markPrice, side, isOpen, symbol, loadedIv, orders]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- replay ---------------------------------------------------------------
  useEffect(() => {
    const s = seriesRef.current;
    // Use the full displayed buffer (initial window + any back-filled older
    // candles) so stopping replay doesn't wipe history the user scrolled in.
    const data = displayRef.current.length ? displayRef.current : plottedRef.current;
    if (!s || data.length < 2) return;

    const chart = chartRef.current;
    if (!replaying) {
      const held = chart?.timeScale().getVisibleLogicalRange();
      replayCutoffRef.current = Infinity;
      s.setData(data.map(toLW)); // restore the full series
      scaleFrozenRef.current = false;
      if (held) chart?.timeScale().setVisibleLogicalRange(held);
      return;
    }
    if (!chart) return;

    // The replay plays inside the view you were already looking at: same frame, same
    // price range, so the only thing moving on screen is the new candles.
    const view = chart.timeScale().getVisibleLogicalRange();
    const from = Math.max(0, Math.floor(view?.from ?? 0));
    const to = Math.min(data.length - 1, Math.ceil(view?.to ?? data.length - 1));
    scaleFrozenRef.current = true;

    let idx = data.findIndex((c) => c.t >= openedAt);
    if (idx < 1) idx = Math.max(1, from);
    // Up to the frame's right edge: bars past it restore off-screen, so nothing pops in.
    const last = Math.max(idx + 1, to);
    const hold = () => { if (view) chart.timeScale().setVisibleLogicalRange(view); };
    chart.timeScale().applyOptions({ shiftVisibleRangeOnNewBar: false });
    s.setData(data.slice(0, idx).map(toLW));
    hold();

    const barMs = Math.min(REPLAY_MAX_BAR_MS, REPLAY_MS / (last - idx + 1));
    const barSpan = barSeconds(loadedIv) * 1000;
    const start = performance.now();
    let drawn = idx; // the bar being formed
    const frame = (now: number) => {
      const series = seriesRef.current;
      if (!series) return;
      const at = (now - start) / barMs;
      const target = idx + Math.floor(at);
      // Bars the clock has passed land finished. On a long trade that's several a frame.
      while (drawn < target && drawn <= last) { series.update(toLW(data[drawn])); drawn += 1; }
      if (drawn > last) { setReplaying(false); return; }
      const p = at - Math.floor(at);
      series.update(formingBar(data[drawn], p));
      replayCutoffRef.current = data[drawn].t + barSpan * p;
      replayTimerRef.current = requestAnimationFrame(frame);
    };
    replayCutoffRef.current = data[idx].t;
    replayTimerRef.current = requestAnimationFrame(frame);

    return () => {
      if (replayTimerRef.current) { cancelAnimationFrame(replayTimerRef.current); replayTimerRef.current = null; }
      chart.timeScale().applyOptions({ shiftVisibleRangeOnNewBar: true });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [replaying, openedAt, loadedIv]);

  const canReplay = plotted.length >= 3;

  return (
    <div className="flex h-full w-full flex-col">
      {/* Toolbar */}
      <div className="flex items-center gap-2 sm:gap-3 px-3 sm:px-5 min-h-12 py-2 border-b border-[var(--border-color)]">
        <span className="hidden sm:block text-[15px] text-[var(--role-content)]">Price</span>
        <div ref={ohlcRef} className="hidden sm:block min-w-0 truncate text-[12px] tabular-nums text-[var(--role-content-subtle)]" />
        <div className="ml-auto flex items-center rounded-lg border border-[var(--border-color)] p-0.5 text-[12px]">
          {INTERVALS.map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => { setReplaying(false); setUserInterval(id); }}
              className={`px-2 sm:px-2.5 py-1 rounded-md transition-colors ${
                iv === id ? 'text-[var(--role-content)] bg-[var(--role-surface-raised)]' : 'text-[var(--role-content-muted)] hover:text-[var(--role-content)]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={() => canReplay && setReplaying((r) => !r)}
          disabled={!canReplay}
          title={replaying ? 'Pause replay' : 'Replay from open'}
          className="inline-flex shrink-0 items-center gap-1.5 h-8 px-2.5 sm:px-3 rounded-lg border border-[var(--border-color)] text-[12px] text-[var(--role-content)] hover:bg-[var(--role-surface-raised)] transition-colors disabled:opacity-40"
        >
          {replaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
          <span className="hidden sm:inline">{replaying ? 'Pause' : 'Replay'}</span>
        </button>
      </div>

      {/* Chart + markers */}
      <div className="relative min-h-0 flex-1">
        <div ref={containerRef} className="h-full w-full" />

        {markerData.map((m) => (
          <div
            key={m.key}
            ref={(el) => { if (el) markerElsRef.current.set(m.key, el); else markerElsRef.current.delete(m.key); }}
            className="absolute left-0 top-0 z-20"
            style={{ opacity: 0, pointerEvents: 'none', willChange: 'transform, opacity', transition: 'opacity 200ms ease-out' }}
          >
            <div className="group relative flex items-center justify-center" style={{ pointerEvents: 'auto' }}>
              <div
                className="flex h-[18px] w-[18px] cursor-default select-none items-center justify-center rounded-full text-[9px] font-medium leading-none text-white"
                style={{ backgroundColor: m.buy && !m.liq ? 'var(--pos)' : 'var(--neg)', border: `2px solid ${m.liq ? '#fff' : 'var(--role-surface)'}` }}
              >
                {m.liq ? 'L' : m.buy ? 'B' : 'S'}
              </div>
              <div className="pointer-events-none absolute bottom-full left-1/2 mb-2 hidden -translate-x-1/2 group-hover:block">
                <div className="glass-tooltip whitespace-nowrap rounded-lg px-2.5 py-1.5 text-[12px] tabular-nums text-[var(--role-content)]">
                  <span style={m.liq ? { color: 'var(--neg)' } : undefined}>{m.label}</span> · ${formatNumber(m.price, 2)}
                </div>
              </div>
            </div>
          </div>
        ))}

        {(loading || error) && (
          <div className="absolute inset-0 z-30 flex items-center justify-center bg-[var(--bg-base)]/70 backdrop-blur-[1px]">
            {loading && !error && <LogoLoader sizeClass="h-14" label="Loading price" />}
            {error && <span className="text-[12px] text-[var(--neg)]">{error}</span>}
          </div>
        )}
      </div>
    </div>
  );
}
