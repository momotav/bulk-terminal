'use client';

import { drawAvatar } from '@/lib/bulkAvatar';
// ---------------------------------------------------------------------------
// TradeShareCard
//
// An animated, downloadable "share this trade" card in the fomo style. The
// whole card is drawn on a <canvas>, so one draw function powers the live
// preview AND a downloadable video (MediaRecorder on the capture stream).
//
// The replay is a smooth LIVE-FEED scroll: candles stream in at the right and
// older ones slide off the left (camera follows the newest bar). The PnL is
// read from the trade's reconstructed PnL curve — it stays flat at $0 until the
// position actually opens, then tracks, then snaps to realized at the close.
// Fill markers (open / add / partial-close / close) fade in and out over ~1s.
// ---------------------------------------------------------------------------

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { X, Loader2 } from 'lucide-react';
import { CardBar, Popover, Segmented, Switch, barBtn } from '@/components/share/controls';
import { analytics, formatNumber, formatCompact, formatAddress, type Candle } from '@/lib/api';
import { getCoinColor } from '@/lib/coins';
import { FREEZE_MS, drawImpact, drawLiqStamp, drawShatter, makeGlass, shakeAt } from '@/lib/liquidationFx';

export interface ShareCardEvent { t: number; price: number; buy: boolean; action: string; label: string; realized: number; units: number; liq?: 'partial' | 'full' | 'adl' | null }
export interface ShareCardData {
  address: string;
  symbol: string;        // "BTC-USD"
  coin: string;          // "BTC"
  side: 'long' | 'short';
  isOpen: boolean;
  openedAt: number;      // ms
  closedAt: number | null;
  avgEntry: number;
  size: number;          // absolute (peak) size
  leverage: number;      // 0 if unknown
  markPrice: number | null;
  exitPrice: number | null;
  pnl: number;           // life.finalPnl (realized for closed)
  events: ShareCardEvent[];        // fills → markers
  pnlCurve: { t: number; pnl: number }[]; // PnL journey over time
  /** Liquidation-price step series over the trade (widens at partial liqs).
   *  Empty when leverage is unknown → no liq line drawn. */
  liqCurve?: { t: number; price: number }[];
  /** The position ENDED in a liquidation (BULK's record, or a final liquidation fill).
   *  A trade only trimmed by partial liquidations and then closed by the trader is not
   *  one: survivors get no blast and no LIQ line. */
  liquidated?: boolean;
}

interface Props { data: ShareCardData; onClose: () => void; }

// Drawn at 3x on high-density screens: 2x went soft as soon as the card was scaled at all.
const SCALE = typeof window !== 'undefined' && (window.devicePixelRatio || 1) >= 1.5 ? 3 : 2;
const W = 440, H = 540, PAD = 20;
const FONT = "'BULK', ui-sans-serif, -apple-system, \"Segoe UI\", Roboto, sans-serif";
const VISIBLE = 22;          // candles on screen at once (the scrolling window)
const SECONDS_PER_SCREEN = 3.2; // how long a screenful takes to scroll past
const HOLD_MS = 1100;        // linger on the final frame
/** Card length: stretches or squeezes the replay (and so the video). */
const LENGTHS = [['short', 'Short', 0.55], ['normal', 'Normal', 1], ['long', 'Long', 1.9]] as const;
type Length = (typeof LENGTHS)[number][0];
const LIQ_HOLD_MS = 1500;    // the same on a liquidation card, with the embers still going
const RESUME_MAX_MS = 1600;  // playing out what happened after the blast
const FADE_SEC = 0.28;       // marker fade-in (the pop's scale runs a little longer)
const LABEL_SEC = 1.5;       // how long a fill's pop-up label stays up
const LABEL_IN_SEC = 0.32, LABEL_OUT_SEC = 0.3; // its spring in / fade out
const SCALE_TAU_MS = 110;    // y-axis glide: time constant, the same at any frame rate
// Chart band + body layout (taller chart, tighter bottom gap).
const CHART_Y = 78, CHART_H = 204;
const BODY_Y = 302, BODY_H = 206;

const IV_SECONDS: [string, number][] = [['1m', 60], ['5m', 300], ['15m', 900], ['1h', 3600], ['4h', 14400], ['1d', 86400]];
// Finest interval that keeps the trade itself under ~70 candles.
function pickInterval(tradeMs: number): [string, number] {
  for (const iv of IV_SECONDS) if (tradeMs / 1000 / iv[1] <= 70) return iv;
  return IV_SECONDS[IV_SECONDS.length - 1];
}

// BULK-themed wallet gradients — warm gold / amber / bronze family (the brand's
// signature palette), with enough tonal variety to tell wallets apart. Picked
// deterministically per wallet.
const WALLET_GRADS: [string, string][] = [
  ['#FFD27A', '#E0872E'], ['#FFC078', '#C9771F'], ['#F5C56B', '#A86A1C'],
  ['#FFB457', '#D9641A'], ['#EAB85C', '#B07722'], ['#FFDE9E', '#F2993D'],
  ['#E8A33D', '#8F5213'], ['#F7C873', '#CB8A2A'], ['#FFCC80', '#E06D1C'],
  ['#D9A441', '#7E4E14'], ['#FFE0A3', '#D98A2B'], ['#F0B24C', '#A35A17'],
];
export function avatarHues(addr: string): [string, string, string] {
  let h = 7;
  for (const c of addr) h = (h * 31 + c.charCodeAt(0)) | 0;
  const [a1, a2] = WALLET_GRADS[Math.abs(h) % WALLET_GRADS.length];
  return [a1, a2, addr.replace(/^0x/, '').slice(0, 2).toUpperCase()];
}

export function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  if (typeof (ctx as any).roundRect === 'function') { ctx.beginPath(); (ctx as any).roundRect(x, y, w, h, r); return; }
  ctx.beginPath();
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}

export function pickMime(): string {
  // Prefer WebM: Chrome/Firefox produce a VALID WebM, whereas Chrome's
  // MediaRecorder reports video/mp4 as supported but often emits a malformed,
  // unplayable MP4. Safari doesn't do WebM, so it falls through to its working
  // MP4 path.
  const cands = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm', 'video/mp4;codecs=h264', 'video/mp4'];
  if (typeof MediaRecorder === 'undefined') return '';
  for (const m of cands) { try { if (MediaRecorder.isTypeSupported(m)) return m; } catch { /* ignore */ } }
  return '';
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);
const easeOutCubic = (t: number) => 1 - (1 - clamp01(t)) ** 3;
const pad2 = (n: number) => String(n).padStart(2, '0');
// DD/MM/YYYY (local time, locale-neutral numerics)
const fmtDate = (t: number) => { const d = new Date(t); return `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}/${d.getFullYear()}`; };
// HH:MM for the scrolling time axis
const fmtTime = (t: number) => { const d = new Date(t); return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`; };

export function TradeShareCard({ data, onClose }: Props) {
  const { address, symbol, coin, side, isOpen, openedAt, closedAt, avgEntry, size, leverage } = data;
  const signedSize = side === 'long' ? size : -size;
  const notional = size * avgEntry;
  const margin = leverage > 0 ? notional / leverage : notional;

  // The liquidation story of this trade, only when it ended in one. A trade that was
  // trimmed by partial liquidations and then closed by the trader survived: it gets
  // no blast (the card used to treat it as the end, though the trade went on, often
  // to a profit). The blast lands on the last slice, earlier slices get a small hit.
  const blast = useMemo(() => {
    const slices = data.events.filter((e) => e.liq === 'full' || e.liq === 'partial');
    if (isOpen || !data.liquidated) return null;
    const last = slices[slices.length - 1];
    const t = last?.t ?? closedAt;
    const price = last?.price ?? data.exitPrice;
    if (t == null || price == null) return null;
    const units = slices.reduce((sum, e) => sum + Math.abs(e.units), 0);
    const share = slices.length && size > 0 ? Math.min(1, units / size) : null;
    const sub = share == null ? null : `${Math.max(1, Math.round(share * 100))}% of position force-closed`;
    return { t, price, sub, hits: slices.slice(0, -1) };
  }, [data.events, data.liquidated, data.exitPrice, isOpen, closedAt, size]);
  const glass = useMemo(() => makeGlass(`${address}${symbol}${openedAt}`), [address, symbol, openedAt]);
  const fxRef = useRef<number | null>(null); // ms since the blast; null before it
  const glassBuf = useRef<HTMLCanvasElement | null>(null); // scratch copy for the frosted bubble
  // The glass is in front of the chart, so damage stays where it happened on screen
  // while the candles scroll on behind it.
  const impactRef = useRef<{ x: number; y: number } | null>(null);
  const frameCopyRef = useRef<HTMLCanvasElement | null>(null);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [candles, setCandles] = useState<Candle[] | null>(null);
  const [playing, setPlaying] = useState(false);
  const [recording, setRecording] = useState(false);
  const [converting, setConverting] = useState(false);
  const [convertPct, setConvertPct] = useState(0);
  // Share options.
  const [hideWallet, setHideWallet] = useState(false);
  const [showRef, setShowRef] = useState(false);
  const [refCode, setRefCode] = useState('');
  const [length, setLength] = useState<Length>('normal');
  const [custOpen, setCustOpen] = useState(false);
  const speed = LENGTHS.find(([k]) => k === length)?.[2] ?? 1;
  const rafRef = useRef<number | null>(null);
  const holdRef = useRef<number | null>(null);
  const varsRef = useRef<Record<string, string> | null>(null);
  const scaleRef = useRef<{ lo: number; hi: number; t: number } | null>(null); // smoothed y-axis
  const logoRef = useRef<HTMLImageElement | null>(null);
  const lockupLightRef = useRef<HTMLImageElement | null>(null); // for dark cards
  const lockupDarkRef = useRef<HTMLImageElement | null>(null);  // for light cards
  const lastHeadRef = useRef(0);
  // live option values read inside the (memoised) draw closure
  const optRef = useRef({ hideWallet, showRef, refCode });
  optRef.current = { hideWallet, showRef, refCode };

  const canExport = pickMime() !== '';
  const displayH = H;

  // Preload the coin logo from /public/coins (same-origin → canvas stays clean
  // so the video export still works). Try .svg then .png; fall back to a letter.
  useEffect(() => {
    logoRef.current = null;
    const exts = ['svg', 'png'];
    let done = false;
    const tryLoad = (i: number) => {
      if (i >= exts.length || done) return;
      const img = new Image();
      img.onload = () => { if (!done) { done = true; logoRef.current = img; draw(lastHeadRef.current); } };
      img.onerror = () => tryLoad(i + 1);
      img.src = `/coins/${coin.toUpperCase()}.${exts[i]}`;
    };
    tryLoad(0);
    return () => { done = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [coin]);

  // Preload both "trade on BULK" lockups (light for dark cards, dark for light).
  useEffect(() => {
    const load = (src: string, ref: React.MutableRefObject<HTMLImageElement | null>) => {
      const img = new Image();
      img.onload = () => { ref.current = img; draw(lastHeadRef.current); };
      img.src = src;
    };
    load('/bulk-lockup-light.png', lockupLightRef);
    load('/bulk-lockup-dark.png', lockupDarkRef);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Focused window: lead-in before the entry, the trade, a little after the
  // close (or up to the latest candle for an open trade).
  useEffect(() => {
    let cancelled = false;
    const end = isOpen ? Date.now() : (closedAt ?? openedAt + 3_600_000);
    const [iv, sec] = pickInterval(Math.max(end - openedAt, 20 * 60_000));
    const bar = sec * 1000;
    (async () => {
      for (let i = 0; i < 3 && !cancelled; i++) {
        try {
          const res = await analytics.getCandles(symbol, iv, 500, { startTime: openedAt - bar * 6, endTime: end + bar * 6 });
          const cs = res.candles.filter((c) => c.o > 0 && c.h > 0 && c.l > 0 && c.c > 0);
          if (cs.length || i === 2) { if (!cancelled) setCandles(cs); return; }
        } catch { if (i === 2 && !cancelled) { setCandles([]); return; } }
        await new Promise((r) => setTimeout(r, 900 * (i + 1)));
      }
    })();
    return () => { cancelled = true; };
  }, [symbol, isOpen, openedAt, closedAt]);

  const resolveVars = useCallback(() => {
    const probe = document.createElement('span');
    probe.style.display = 'none';
    document.body.appendChild(probe);
    const get = (expr: string, fb: string) => { probe.style.color = ''; probe.style.color = expr; return getComputedStyle(probe).color || fb; };
    const v = {
      bgBase: get('var(--bg-base)', 'rgb(13,13,16)'),
      bgMuted: get('var(--bg-muted)', 'rgb(22,22,26)'),
      border: get('var(--border-color)', 'rgb(42,42,48)'),
      text: get('var(--text-primary)', 'rgb(232,232,234)'),
      text2: get('var(--text-secondary)', 'rgb(176,176,180)'),
      text3: get('var(--text-tertiary)', 'rgb(138,138,144)'),
      pos: get('var(--pos)', 'rgb(33,192,122)'),
      neg: get('var(--neg)', 'rgb(229,72,77)'),
      accent: get('var(--accent)', 'rgb(255,180,87)'),
      accentText: get('var(--accent-text)', 'rgb(255,180,87)'),
      coin: get(getCoinColor(coin), 'rgb(255,180,87)'),
    };
    document.body.removeChild(probe);
    return v;
  }, [coin]);

  // PnL at a given time, from the reconstructed curve, CALIBRATED so the journey
  // lands exactly on the authoritative final value (data.pnl — BULK's unrealized
  // for a live position / realized for a closed one). The reconstructed curve's
  // own endpoint can drift from BULK's number (different mark/avg-entry), so we
  // ramp that delta in across the trade. Flat 0 before the position opens.
  const pnlAt = useCallback((t: number): number => {
    const cv = data.pnlCurve;
    if (!cv.length) return t >= openedAt ? data.pnl : 0;
    const t0 = cv[0].t, tN = cv[cv.length - 1].t;
    const delta = data.pnl - cv[cv.length - 1].pnl; // BULK endpoint − curve endpoint
    const prog = (x: number) => (tN > t0 ? clamp01((x - t0) / (tN - t0)) : 1);
    if (t <= t0) return 0;                       // before entry → no position yet
    if (t >= tN) return data.pnl;                // land on the authoritative value
    let lo = 0, hi = cv.length - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (cv[mid].t <= t) lo = mid; else hi = mid; }
    const span = cv[hi].t - cv[lo].t || 1;
    const raw = lerp(cv[lo].pnl, cv[hi].pnl, (t - cv[lo].t) / span);
    return raw + delta * prog(t);
  }, [data.pnlCurve, data.pnl, openedAt]);

  // Liquidation price at time t — a STEP series (holds the last value), so the
  // line jumps WIDER exactly when a partial liquidation reduces the position.
  // Returns null before the first point (and when leverage is unknown → no line).
  const liqAt = useCallback((t: number): number | null => {
    const lc = data.liqCurve;
    // The LIQ line belongs on a live position, or on a trade that ended in a
    // liquidation. On a trade that survived partial cuts and was closed by the
    // trader, a red LIQ line reads as if it was liquidated there, so it's left off.
    if (!isOpen && !data.liquidated) return null;
    if (!lc || !lc.length) return null;
    if (t < lc[0].t) return null;
    let p = lc[0].price;
    for (const q of lc) { if (q.t <= t) p = q.price; else break; }
    return p;
  }, [data.liqCurve, data.liquidated, isOpen]);

  // Fractional candle index for an arbitrary timestamp (for marker placement).
  const idxAtTime = useCallback((cs: Candle[], t: number): number => {
    if (cs.length === 0) return 0;
    if (t <= cs[0].t) return 0;
    if (t >= cs[cs.length - 1].t) return cs.length - 1;
    let lo = 0, hi = cs.length - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (cs[mid].t <= t) lo = mid; else hi = mid; }
    const span = cs[hi].t - cs[lo].t || 1;
    return lo + (t - cs[lo].t) / span;
  }, []);

  // ---- the single draw function: renders the card at a given scroll head -----
  // `fxMs` is the time since the blast. Left out, a repaint keeps the last frame's.
  const draw = useCallback((headF: number, fxMs?: number | null) => {
    const canvas = canvasRef.current, cs = candles, V = varsRef.current;
    if (!canvas || !cs || !V) return;
    if (fxMs !== undefined) fxRef.current = fxMs;
    if (fxRef.current === null && headF === 0) impactRef.current = null;
    const fx = blast ? fxRef.current : null;
    const boomed = fx !== null;
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const ctx = canvas.getContext('2d');
    if (!ctx || cs.length < 2) return;
    const N = cs.length;
    const h = Math.max(0, Math.min(N - 1, headF));
    lastHeadRef.current = headF;
    const opt = optRef.current;
    const refShown = opt.showRef && opt.refCode.trim().length > 0;
    const cardH = H;
    const intHead = Math.min(N - 1, Math.floor(h));
    const frac = h - intHead;

    ctx.save();
    ctx.scale(SCALE, SCALE);
    ctx.imageSmoothingEnabled = true;
    (ctx as any).imageSmoothingQuality = 'high';
    ctx.clearRect(0, 0, W, cardH);
    roundRect(ctx, 0, 0, W, cardH, 22); ctx.fillStyle = boomed ? V.neg : V.accent; ctx.fill();
    roundRect(ctx, 3, 3, W - 6, cardH - 6, 19); ctx.fillStyle = V.bgBase; ctx.fill();

    const boomIdx = blast ? idxAtTime(cs, blast.t) : 0;
    // How close the price is to the blast, 0 until the last third of a screen.
    const tension = blast && !boomed ? clamp01(1 - (boomIdx - h) / (VISIBLE * 0.34)) : 0;
    // Each slice before the blast knocks the card as it lands.
    const hitBars = N / 90;
    const fresh = blast && !boomed ? blast.hits.map((e) => (h - idxAtTime(cs, e.t)) / hitBars).filter((age) => age >= 0 && age < 1) : [];
    const knock = fresh.length ? (1 - Math.min(...fresh)) * 3.5 : 0;
    const now = performance.now();
    const [shakeX, shakeY] = boomed ? shakeAt(fx, calm)
      : calm ? [0, 0] : [Math.sin(now * 0.09) * (tension * 1.6 + knock), Math.cos(now * 0.07) * (tension * 1.6 + knock)];
    ctx.save();
    ctx.translate(shakeX, shakeY);

    // ---- header ----  (wallet hidden → "bulker")
    // BULK-style avatar: the wallet's own colour field (hidden wallet → a neutral one).
    drawAvatar(ctx, opt.hideWallet ? 'bulker' : address, PAD, PAD, 48, 12);
    ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = V.text; ctx.font = `600 18px ${FONT}`; ctx.fillText(opt.hideWallet ? 'bulker' : formatAddress(address), PAD + 58, PAD + 18);
    // A liquidation card reads as live until the blast, so the ending isn't given away.
    const live = isOpen || (!!blast && !boomed);
    const badge = boomed ? 'LIQUIDATED' : live ? 'OPEN' : 'CLOSED';
    ctx.font = `600 11px ${FONT}`;
    const bw = ctx.measureText(badge).width + 16;
    roundRect(ctx, PAD + 58, PAD + 28, bw, 18, 5);
    ctx.fillStyle = boomed ? V.neg : live ? V.accent : V.border; ctx.globalAlpha = boomed ? 0.22 : live ? 0.18 : 0.5; ctx.fill(); ctx.globalAlpha = 1;
    ctx.fillStyle = boomed ? V.neg : live ? V.accentText : V.text3; ctx.fillText(badge, PAD + 66, PAD + 41);
    // "trade on BULK" lockup, top-right. Pick the light or dark version from the
    // card background's luminance so it's always readable in either theme.
    const bgLum = (() => { const m = V.bgBase.match(/\d+/g); if (!m) return 20; const [r, gr, b] = m.slice(0, 3).map(Number); return 0.299 * r + 0.587 * gr + 0.114 * b; })();
    const lockup = bgLum > 140 ? lockupDarkRef.current : lockupLightRef.current;
    if (lockup && lockup.complete && lockup.naturalWidth > 0) {
      const lw = 98, lh = lw * (lockup.naturalHeight / lockup.naturalWidth);
      ctx.drawImage(lockup, W - PAD - lw, PAD - 4, lw, lh);
    }

    // ---- chart (scrolling feed) ----
    const cx0 = PAD, cy0 = CHART_Y, cw = W - 2 * PAD - 58, ch = CHART_H;
    const px = (p: number) => `$${formatNumber(p, p < 10 ? 4 : p < 1000 ? 2 : 0)}`;
    const step = cw / VISIBLE;
    const headX = cx0 + cw - step * 0.6;          // newest candle sits near the right
    const bodyW = Math.max(2, step * 0.62);
    const camX = (i: number) => headX - (h - i) * step;

    const price = lerp(cs[intHead].c, cs[Math.min(N - 1, intHead + 1)].c, frac);
    const curT = lerp(cs[intHead].t, cs[Math.min(N - 1, intHead + 1)].t, frac);

    // Current liquidation price (step series) — computed here so the y-scale can
    // keep it in frame, otherwise the LIQ line sits off the top/bottom and is
    // invisible even though it's "drawn".
    const liqNow = liqAt(curT);

    // y-scale auto-fits the VISIBLE candles (so they fill the band instead of
    // bunching), smoothed frame-to-frame so it glides rather than jumps.
    const firstIdx = Math.max(0, Math.floor(h) - VISIBLE - 2);
    let vlo = Infinity, vhi = -Infinity;
    for (let i = firstIdx; i <= intHead; i++) { if (cs[i].l < vlo) vlo = cs[i].l; if (cs[i].h > vhi) vhi = cs[i].h; }
    vlo = Math.min(vlo, price); vhi = Math.max(vhi, price);
    // Keep the liq line in view, but don't let a very distant liq squash the
    // candles to a flat line — clamp its pull to ±8% beyond the candle range.
    if (liqNow != null && Number.isFinite(liqNow)) {
      const span = (vhi - vlo) || Math.max(1, vhi * 0.01);
      vlo = Math.min(vlo, Math.max(liqNow, vlo - span * 0.8));
      vhi = Math.max(vhi, Math.min(liqNow, vhi + span * 0.8));
    }
    const vpad = (vhi - vlo) * 0.12 || Math.max(1, vhi * 0.002);
    const target = { lo: vlo - vpad, hi: vhi + vpad, t: now };
    if (!scaleRef.current) scaleRef.current = target;
    else {
      // Time-based easing: a fixed 0.18 per frame glided twice as fast on a 120 Hz
      // screen as on 60 Hz, and stepped when a frame was dropped.
      const k = 1 - Math.exp(-Math.max(0, now - scaleRef.current.t) / SCALE_TAU_MS);
      scaleRef.current = { lo: lerp(scaleRef.current.lo, target.lo, k), hi: lerp(scaleRef.current.hi, target.hi, k), t: now };
    }
    const lo = scaleRef.current.lo, hi = scaleRef.current.hi;
    const range = (hi - lo) || 1;
    const yOf = (p: number) => cy0 + (1 - (p - lo) / range) * ch;
    // Right-hand price axis: about four round levels across the visible range.
    const rawStep = range / 5.5, mag = Math.pow(10, Math.floor(Math.log10(rawStep || 1)));
    const tickStep = ([1, 2, 2.5, 5, 10].map((m) => m * mag).find((v) => v >= rawStep) ?? 10 * mag);
    const levels: number[] = [];
    for (let v = Math.ceil(lo / tickStep) * tickStep; v <= hi; v += tickStep) { const y = cy0 + (1 - (v - lo) / range) * ch; if (y > cy0 + 6 && y < cy0 + ch - 4) levels.push(v); }
    // Markers sit centred on their candle, just past the wick: buys under, sells over.
    // Liquidation fills print hundreds of dollars past the market and never reach the
    // candles, so their true price would float in empty space; the label carries it.
    const MARKER_GAP = 13, MARKER_STEP = 19, MARKER_MAX = 3;
    const candleOf = (t: number) => Math.min(N - 1, Math.floor(idxAtTime(cs, t)));
    // Every marker sits ABOVE its candle (buys, sells and liquidations alike, the same
    // as the trade page chart), stacking upward. When a tall candle leaves no room for
    // the whole stack, the stack slides down to fit, so nothing ever flips under.
    const perBar = new Map<number, number>();
    for (const e of data.events) { const b = candleOf(e.t); perBar.set(b, Math.min(MARKER_MAX, (perBar.get(b) ?? 0) + 1)); }
    const markerY = (i: number, _under: boolean, stack: number) => {
      const base = yOf(cs[i].h) - MARKER_GAP;
      const top = base - ((perBar.get(i) ?? 1) - 1) * MARKER_STEP;
      const shift = Math.max(0, cy0 + 4 - top);
      return base - stack * MARKER_STEP + shift;
    };

    // clip the chart band so candles slide off cleanly at the edges
    ctx.save();
    ctx.beginPath(); ctx.rect(cx0 - 1, cy0 - 6, cw + 2, ch + 12); ctx.clip();

    // faint horizontal grid at the axis levels
    ctx.strokeStyle = V.text3; ctx.globalAlpha = 0.09; ctx.lineWidth = 1;
    for (const v of levels) { const y = Math.round(yOf(v)) + 0.5; ctx.beginPath(); ctx.moveTo(cx0, y); ctx.lineTo(cx0 + cw, y); ctx.stroke(); }
    ctx.globalAlpha = 1;

    // avg-entry reference line (muted)
    const yE = yOf(avgEntry);
    ctx.strokeStyle = V.text3; ctx.globalAlpha = 0.5; ctx.lineWidth = 1; ctx.setLineDash([1, 4]);
    ctx.beginPath(); ctx.moveTo(cx0, yE); ctx.lineTo(cx0 + cw, yE); ctx.stroke();
    ctx.setLineDash([]); ctx.globalAlpha = 1;

    for (let i = firstIdx; i <= intHead; i++) {
      const x = camX(i);
      if (x < cx0 - step || x > cx0 + cw + step) continue;
      const edge = clamp01((x - cx0) / (step * 1.5));   // fade as it slides off the left
      const c = cs[i];
      const up = c.c >= c.o;
      ctx.globalAlpha = 0.25 + 0.75 * edge;
      ctx.strokeStyle = up ? V.pos : V.neg; ctx.fillStyle = up ? V.pos : V.neg; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(x, yOf(c.h)); ctx.lineTo(x, yOf(c.l)); ctx.stroke();
      const yO = yOf(c.o), yC = yOf(c.c);
      ctx.fillRect(x - bodyW / 2, Math.min(yO, yC), bodyW, Math.max(1, Math.abs(yC - yO)));
    }
    // The forming candle: it slides in from the right and GROWS -- its body runs from
    // the open to where the price is now, its wick reaching out as the bar fills --
    // instead of the next whole candle appearing in one frame.
    if (intHead + 1 < N && frac > 0) {
      const c = cs[intHead + 1];
      const x = camX(intHead + 1);
      const grow = easeOutCubic(frac);
      const cur = price;
      const up = cur >= c.o;
      const wHi = lerp(Math.max(c.o, cur), Math.max(c.h, cur), grow);
      const wLo = lerp(Math.min(c.o, cur), Math.min(c.l, cur), grow);
      ctx.globalAlpha = easeOutCubic(frac * 2.5);
      ctx.strokeStyle = up ? V.pos : V.neg; ctx.fillStyle = up ? V.pos : V.neg; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(x, yOf(wHi)); ctx.lineTo(x, yOf(wLo)); ctx.stroke();
      const yO = yOf(c.o), yCur = yOf(cur);
      ctx.fillRect(x - bodyW / 2, Math.min(yO, yCur), bodyW, Math.max(1, Math.abs(yCur - yO)));
    }
    ctx.globalAlpha = 1;

    // liquidation-price line (red, dashed). Drawn from data.liqCurve as a STEP
    // series so it visibly WIDENS (steps away from entry) at each partial
    // liquidation, then holds as the trade recovers. Null before the first liq
    // point / when leverage is unknown.
    if (liqNow != null && Number.isFinite(liqNow)) {
      const yL = yOf(liqNow);
      ctx.strokeStyle = V.neg; ctx.globalAlpha = 0.9; ctx.lineWidth = 1.5; ctx.setLineDash([5, 3]);
      ctx.beginPath(); ctx.moveTo(cx0, yL); ctx.lineTo(cx0 + cw, yL); ctx.stroke();
      ctx.setLineDash([]); ctx.globalAlpha = 1;
      // "Liq $<price>" label on the line — the number visibly moves WIDER each
      // time a partial liquidation steps the line away from entry.
      ctx.font = `700 9.5px ${FONT}`;
      const lbl = `LIQ ${px(liqNow)}`;
      const lw = ctx.measureText(lbl).width;
      ctx.fillStyle = V.bgBase; ctx.globalAlpha = 0.85;
      roundRect(ctx, cx0 + 2, yL - 15, lw + 10, 13, 3); ctx.fill(); ctx.globalAlpha = 1;
      ctx.fillStyle = V.neg; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      ctx.fillText(lbl, cx0 + 7, yL - 8); ctx.textBaseline = 'alphabetic';
    }

    // current-price dotted line, tracking the head
    const beforeEntry = curT < (data.pnlCurve[0]?.t ?? openedAt);
    // At the last frame land exactly on the authoritative value even if the card's
    // candle window ends a touch before the curve's "now" point.
    const closeIdx = closedAt ? idxAtTime(cs, closedAt) : N - 1;
    const pnlNow = h >= N - 1 || (blast && h >= closeIdx - 0.001) ? data.pnl : pnlAt(curT);
    const positive = pnlNow >= 0;
    const tone = beforeEntry ? V.text3 : (positive ? V.pos : V.neg);
    const yC = yOf(price);
    ctx.strokeStyle = tone; ctx.lineWidth = 1; ctx.setLineDash([2, 3]);
    const lineEnd = intHead + 1 < N && frac > 0 ? Math.min(cx0 + cw, camX(intHead + 1)) : headX;
    ctx.beginPath(); ctx.moveTo(cx0, yC); ctx.lineTo(lineEnd, yC); ctx.stroke();
    ctx.setLineDash([]);

    // fill markers (fade in over ~1s on reveal, out as they exit left). Also
    // pick the most-recently-revealed fill to show a pop-up label for.
    // Timings below are in seconds of replay; `since` is in candles, so convert.
    const candlesPerSec = N / Math.max(2.5, (N / VISIBLE) * SECONDS_PER_SCREEN);
    const secOf = (bars: number) => bars / Math.max(0.01, candlesPerSec);
    const labelBars = Math.max(0.5, candlesPerSec * LABEL_SEC);
    let active: { x: number; my: number; e: ShareCardEvent; op: number; scale: number; shift: number } | null = null;
    const stacked = new Map<number, number>();
    for (const e of data.events) {
      const eIdx = idxAtTime(cs, e.t);
      if (eIdx > h) continue;                   // not revealed yet
      const bar = candleOf(e.t);
      const stack = stacked.get(bar) ?? 0;
      stacked.set(bar, stack + 1);
      if (stack >= MARKER_MAX) continue;        // a pile of fills on one candle shows the first few
      const x = camX(bar);
      if (x < cx0 - step || x > headX + step) continue;
      const since = h - eIdx;
      const age = secOf(since);
      const edge = clamp01((x - cx0) / (step * 1.5));
      const op = easeOutCubic(age / FADE_SEC) * edge;
      if (op <= 0.02) continue;
      // Markers simply fade in on their spot: no bounce, no drop, no ripple. A
      // liquidation is the same size and style as any fill, just red with an "L".
      const my = markerY(bar, e.buy, stack);
      const isLiq = !!e.liq;
      ctx.globalAlpha = op;
      ctx.beginPath(); ctx.arc(x, my, 8, 0, Math.PI * 2);
      ctx.fillStyle = isLiq ? V.neg : (e.buy ? V.pos : V.neg); ctx.fill();
      ctx.lineWidth = 1.5; ctx.strokeStyle = V.bgBase; ctx.stroke();
      ctx.fillStyle = '#fff'; ctx.font = `700 9px ${FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(isLiq ? 'L' : (e.buy ? 'B' : 'S'), x, my + 0.5);
      ctx.textBaseline = 'alphabetic';
      ctx.globalAlpha = 1;
      // the freshest fill still inside its label window owns the pop-up
      if (since <= labelBars && (!active || eIdx > idxAtTime(cs, active.e.t))) {
        // springs out of the marker, holds, then fades and sinks back toward it
        const inP = age / LABEL_IN_SEC, outP = clamp01((age - (LABEL_SEC - LABEL_OUT_SEC)) / LABEL_OUT_SEC);
        const lop = easeOutCubic(inP) * (1 - easeOutCubic(outP));
        const lscale = 1, lshift = 0; // a plain fade, no spring
        active = { x, my, e, op: lop * edge, scale: lscale, shift: lshift };
      }
    }
    ctx.restore(); // end clip

    // scrolling time axis: HH:MM ticks under the chart at fixed candle indices,
    // so they slide left with the candles as the feed scrolls.
    const tickEvery = Math.max(4, Math.round(VISIBLE / 4));
    ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic'; ctx.font = `10px ${FONT}`;
    for (let i = Math.max(0, firstIdx - (firstIdx % tickEvery)); i <= intHead; i += tickEvery) {
      const tx = camX(i);
      if (tx < cx0 + 8 || tx > cx0 + cw - 2) continue;
      ctx.globalAlpha = clamp01((tx - cx0) / (step * 1.5));
      ctx.fillStyle = V.text3; ctx.fillText(fmtTime(cs[i].t), tx, cy0 + ch + 15);
    }
    ctx.globalAlpha = 1;

    // price axis labels (the live price pill sits over them)
    // Right-aligned to the card's right edge, flush with the live price pill.
    ctx.font = `10px ${FONT}`; ctx.textAlign = 'right'; ctx.textBaseline = 'middle'; ctx.fillStyle = V.text3;
    for (const v of levels) { const y = yOf(v); if (Math.abs(y - yC) < 13) continue; ctx.fillText(px(v), cx0 + cw + 3 + 52, y); }
    ctx.textBaseline = 'alphabetic';

    // price pill (outside the clip, at the right)
    roundRect(ctx, cx0 + cw + 3, yC - 11, 52, 22, 6); ctx.fillStyle = tone; ctx.fill();
    ctx.fillStyle = '#fff'; ctx.font = `600 11px ${FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(px(price), cx0 + cw + 3 + 26, yC + 1); ctx.textBaseline = 'alphabetic';

    // pop-up fill label (speech bubble above the marker). Shows the TRUE
    // per-fill numbers from the lifecycle: exits (reduce/close/flip) show the
    // realized PnL booked by that fill (colored); entries (open/add) show the
    // size added. Never the raw notional, which read like a fake profit.
    if (active && active.op > 0.02) {
      const { e, x, my, op, scale: lscale, shift } = active;
      // The fill that closes the trade shows the WHOLE trade's result, not just what
      // that last fill booked (after partial cuts the two differ, which read as a
      // mismatch with the big number below).
      const isFinal = !isOpen && e.action === 'close' && e === data.events[data.events.length - 1];
      const top = isFinal ? 'TRADE CLOSED' : (e.label || (e.buy ? 'Buy' : 'Sell')).toUpperCase();
      const isExit = e.action === 'reduce' || e.action === 'close' || e.action === 'flip';
      const booked = isFinal ? data.pnl : e.realized;
      const val = isExit
        ? `${booked >= 0 ? '+' : '−'}$${formatCompact(Math.abs(booked))}`
        : `${formatNumber(e.units, e.units < 1 ? 4 : 2)} ${coin}`;
      const valColor = isExit ? (booked >= 0 ? V.pos : V.neg) : V.text2;
      // A liquidation reads as what was force-sold and where.
      const liqRows: [string, string][] | null = e.liq ? [['Price', px(e.price)], ['Size', `$${formatCompact(e.units * e.price)}`]] : null;
      let bw: number;
      if (liqRows) {
        ctx.font = `500 11px ${FONT}`;
        bw = Math.max(...liqRows.map(([k, v]) => ctx.measureText(k).width + ctx.measureText(v).width)) + 34;
        ctx.font = `600 9px ${FONT}`;
        bw = Math.max(bw, ctx.measureText(top).width + 20);
      } else {
        ctx.font = `600 12px ${FONT}`; const w1 = ctx.measureText(val).width;
        ctx.font = `600 9px ${FONT}`; const w0 = ctx.measureText(top).width;
        bw = Math.max(w0, w1) + 22;
      }
      const bh = liqRows ? 56 : 34;
      let bx = x - bw / 2; bx = Math.max(cx0, Math.min(cx0 + cw - bw, bx));
      // Over the marker, or under it when there's no room above the chart.
      const flip = my - 16 - bh < cy0 - 6;
      const byl = flip ? my + 16 : my - 16 - bh;
      // Scale about the tail's tip, so the bubble grows out of the marker, and sit a
      // few pixels nearer it while it springs in / fades out.
      const tipY = flip ? byl - 6 : byl + bh + 6;
      ctx.save();
      ctx.translate(x, tipY + (flip ? -shift : shift));
      ctx.scale(lscale, lscale);
      ctx.translate(-x, -tipY);
      ctx.globalAlpha = op;
      // Frosted glass: whatever is behind the bubble (candles, markers) shows through,
      // blurred, under a light tint. Browsers without canvas filters get the old solid fill.
      const tailY = flip ? byl : byl + bh;
      const bubble = () => {
        roundRect(ctx, bx, byl, bw, bh, 8);
        ctx.moveTo(x - 5, tailY); ctx.lineTo(x, tailY + (flip ? -6 : 6)); ctx.lineTo(x + 5, tailY); ctx.closePath();
      };
      const canBlur = typeof ctx.filter === 'string';
      if (canBlur) {
        const pad = 14, sx = Math.max(0, (bx - pad) * SCALE), sy = Math.max(0, (byl - pad) * SCALE);
        const sw = Math.min(ctx.canvas.width - sx, (bw + pad * 2) * SCALE), sh = Math.min(ctx.canvas.height - sy, (bh + pad * 2) * SCALE);
        const buf = (glassBuf.current ??= document.createElement('canvas'));
        if (sw > 0 && sh > 0) {
          buf.width = sw; buf.height = sh;
          buf.getContext('2d')?.drawImage(ctx.canvas, sx, sy, sw, sh, 0, 0, sw, sh);
          ctx.save();
          bubble(); ctx.clip();
          ctx.filter = `blur(${5 * SCALE}px)`;
          ctx.drawImage(buf, sx / SCALE, sy / SCALE, sw / SCALE, sh / SCALE);
          ctx.filter = 'none';
          ctx.restore();
        }
      }
      ctx.save();
      ctx.globalAlpha = op * (canBlur ? 0.55 : 1);
      bubble(); ctx.fillStyle = V.bgMuted; ctx.fill();
      ctx.restore();
      roundRect(ctx, bx, byl, bw, bh, 8); ctx.strokeStyle = V.border; ctx.lineWidth = 1; ctx.stroke();
      if (liqRows) {
        ctx.textAlign = 'left'; ctx.fillStyle = V.neg; ctx.font = `600 9px ${FONT}`; ctx.fillText(top, bx + 10, byl + 14);
        ctx.font = `500 11px ${FONT}`;
        liqRows.forEach(([k, v], i) => {
          const rowY = byl + 31 + i * 16;
          ctx.textAlign = 'left'; ctx.fillStyle = V.text3; ctx.fillText(k, bx + 10, rowY);
          ctx.textAlign = 'right'; ctx.fillStyle = V.text; ctx.fillText(v, bx + bw - 10, rowY);
        });
      } else {
        ctx.textAlign = 'center';
        ctx.fillStyle = V.text3; ctx.font = `600 9px ${FONT}`; ctx.fillText(top, bx + bw / 2, byl + 13);
        ctx.fillStyle = valColor; ctx.font = `600 12px ${FONT}`; ctx.fillText(val, bx + bw / 2, byl + 27);
      }
      ctx.textAlign = 'left'; ctx.globalAlpha = 1;
      ctx.restore();
    }

    // ---- body card ----
    const by = BODY_Y, bh = BODY_H;
    roundRect(ctx, PAD, by, W - 2 * PAD, bh, 16); ctx.fillStyle = V.bgMuted; ctx.fill();
    ctx.strokeStyle = V.border; ctx.lineWidth = 1; ctx.stroke();

    // coin row — real logo if we have one, else a colored letter disc
    const coinY = by + 26, cr = 14, ccx = PAD + 21;
    const logo = logoRef.current;
    // logoRef is only set on a successful onload, so a non-null ref means it
    // loaded. Don't gate on naturalWidth — SVGs frequently report 0 there yet
    // still render fine via drawImage with explicit dimensions.
    if (logo && logo.complete) {
      ctx.save();
      ctx.beginPath(); ctx.arc(ccx, coinY, cr, 0, Math.PI * 2); ctx.fillStyle = '#fff'; ctx.fill(); ctx.clip();
      ctx.drawImage(logo, ccx - cr, coinY - cr, cr * 2, cr * 2);
      ctx.restore();
    } else {
      ctx.beginPath(); ctx.arc(ccx, coinY, cr, 0, Math.PI * 2); ctx.fillStyle = V.coin; ctx.fill();
      ctx.fillStyle = '#fff'; ctx.font = `700 11px ${FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(coin.slice(0, 1), ccx, coinY + 1);
    }
    ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
    const pairName = `${coin}/USD`;
    ctx.fillStyle = V.text; ctx.font = `500 18px ${FONT}`; ctx.fillText(pairName, PAD + 40, coinY + 6);
    const coinW = ctx.measureText(pairName).width;
    // Side + leverage pill — "Long"/"Short" colored, leverage neutral; sized to
    // match the coin-name height, bordered like the exchange UI.
    const sideColor = side === 'long' ? V.pos : V.neg;
    const dirTxt = side === 'long' ? 'Long' : 'Short';
    // Whole number, like the positions table (BULK's live figure drifts with price).
    const levTxt = leverage > 0 ? `${Math.round(leverage)}x` : '';
    ctx.font = `500 15px ${FONT}`;
    const dirW = ctx.measureText(dirTxt).width;
    const gapW = levTxt ? 7 : 0;
    const levW = levTxt ? ctx.measureText(levTxt).width : 0;
    const padX = 12, bh2 = 26, bw2 = padX * 2 + dirW + gapW + levW;
    const badgeX = PAD + 40 + coinW + 12, badgeY = coinY - bh2 / 2;
    roundRect(ctx, badgeX, badgeY, bw2, bh2, bh2 / 2);
    ctx.fillStyle = sideColor; ctx.globalAlpha = 0.12; ctx.fill(); ctx.globalAlpha = 0.5;
    ctx.lineWidth = 1; ctx.strokeStyle = sideColor; ctx.stroke(); ctx.globalAlpha = 1;
    ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.fillStyle = sideColor; ctx.font = `500 15px ${FONT}`; ctx.fillText(dirTxt, badgeX + padX, coinY + 0.5);
    if (levTxt) { ctx.fillStyle = V.text; ctx.fillText(levTxt, badgeX + padX + dirW + gapW, coinY + 0.5); }
    ctx.textBaseline = 'alphabetic';

    // date of the candle currently in view, right-aligned on the coin row; the
    // referral code (when set) sits just under it — tiny label + the code.
    ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
    ctx.fillStyle = V.text3; ctx.font = `500 12px ${FONT}`;
    ctx.fillText(fmtDate(curT), W - PAD - 16, coinY);
    if (refShown) {
      ctx.textBaseline = 'alphabetic';
      ctx.fillStyle = V.text3; ctx.font = `400 9px ${FONT}`;
      ctx.fillText('referral code', W - PAD - 16, coinY + 20);
      let fs = 15, shown = opt.refCode.trim();
      const avail = W / 2 - PAD;
      ctx.font = `500 ${fs}px ${FONT}`;
      while (fs > 10 && ctx.measureText(shown).width > avail) { fs -= 1; ctx.font = `500 ${fs}px ${FONT}`; }
      while (shown.length > 4 && ctx.measureText(shown).width > avail) shown = shown.slice(0, -2) + '…';
      ctx.fillStyle = V.text; ctx.fillText(shown, W - PAD - 16, coinY + 36);
    }
    ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';

    // headline PnL (0 before entry) + % — no label, larger number, measured so
    // the number and percentage never overlap.
    const pctNow = margin > 0 ? (pnlNow / margin) * 100 : 0;
    const pnlTxt = `${pnlNow >= 0 ? '+' : '−'}$${Math.abs(pnlNow) >= 100000 ? formatCompact(Math.abs(pnlNow)) : formatNumber(Math.abs(pnlNow), 2)}`;
    const pctTxt = `${pnlNow >= 0 ? '▲' : '▼'} ${Math.abs(pctNow).toFixed(2)}%`;
    ctx.fillStyle = tone;
    ctx.font = `600 42px ${FONT}`;
    const pnlW = ctx.measureText(pnlTxt).width;
    // The number takes the hit too.
    const pop = boomed && !calm ? 1 + 0.2 * Math.exp(-(fx as number) / 140) : 1;
    ctx.save();
    ctx.translate(PAD + 18, by + 98);
    ctx.scale(pop, pop);
    ctx.fillText(pnlTxt, 0, 0);
    ctx.restore();
    ctx.font = `500 18px ${FONT}`;
    ctx.fillText(pctTxt, PAD + 18 + pnlW + 12, by + 98);

    // stats
    const gy = by + 124, gh = 62, gw = (W - 2 * PAD - 24) / 3, gx0 = PAD + 12;
    roundRect(ctx, gx0, gy, gw * 3, gh, 12); ctx.strokeStyle = V.border; ctx.lineWidth = 1; ctx.stroke();
    // Leverage is known only for a live position; for a closed trade BULK gives
    // no leverage, so we can't know the margin. Show the factual position size
    // (notional) instead of mislabeling notional as "Margin".
    const leverageKnown = leverage > 0;
    const stats: [string, string][] = [
      leverageKnown
        ? ['Margin', `$${formatCompact(margin)}`]
        : ['Size', `$${formatCompact(notional)}`],
      ['Avg. entry', px(avgEntry)],
      // `price` follows the chart, which runs past the close, so it isn't the exit.
      [isOpen ? 'Current' : 'Exit', px(!isOpen && data.exitPrice != null ? data.exitPrice : price)],
    ];
    stats.forEach(([label, val], i) => {
      const x = gx0 + gw * i;
      if (i > 0) { ctx.strokeStyle = V.border; ctx.beginPath(); ctx.moveTo(x, gy + 10); ctx.lineTo(x, gy + gh - 10); ctx.stroke(); }
      ctx.textAlign = 'left';
      ctx.fillStyle = V.text3; ctx.font = `11px ${FONT}`; ctx.fillText(label, x + 12, gy + 24);
      ctx.fillStyle = V.text; ctx.font = `500 16px ${FONT}`; ctx.fillText(val, x + 12, gy + 46);
    });

    // footer — site mention centered in the space below the body card.
    const footCy = (BODY_Y + BODY_H + cardH) / 2;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillStyle = V.text3; ctx.font = `500 13px ${FONT}`;
    ctx.fillText('bulkstats.com', W / 2, footCy);
    ctx.textBaseline = 'alphabetic';
    ctx.restore(); // end shake

    // ---- liquidation effects, over the whole card ----
    if (blast && boomed) {
      ctx.save();
      roundRect(ctx, 3, 3, W - 6, cardH - 6, 19); ctx.clip();
      {
        const ms = fx as number;
        if (!impactRef.current) impactRef.current = { x: camX(candleOf(blast.t)), y: yOf(cs[candleOf(blast.t)].c) };
        const { x: ox, y: oy } = impactRef.current;
        if (!frameCopyRef.current) frameCopyRef.current = document.createElement('canvas');
        const copy = frameCopyRef.current;
        if (copy.width !== canvas.width || copy.height !== canvas.height) { copy.width = canvas.width; copy.height = canvas.height; }
        copy.getContext('2d')?.drawImage(canvas, 0, 0);
        drawShatter(ctx, glass, copy, ms, ox, oy, W, cardH);
        drawImpact(ctx, glass, ms, ox, oy, W, cardH, calm);
        drawLiqStamp(ctx, ms, cx0 + cw * 0.42, cy0 + ch * 0.42, 'LIQUIDATED', blast.sub, { red: V.neg, surface: V.bgBase }, FONT);
      }
      ctx.restore();
    }
    ctx.restore();
  }, [blast, glass, candles, address, isOpen, openedAt, closedAt, avgEntry, side, leverage, margin, coin, data.exitPrice, data.events, data.pnlCurve, data.pnl, data.liqCurve, pnlAt, liqAt, idxAtTime]);

  // One smooth replay pass (steady scroll) → resolves after a short end-hold.
  const play = useCallback((): Promise<void> => {
    return new Promise((resolve) => {
      const cs = candles;
      if (!cs || cs.length < 2) { draw(cs?.length ? cs.length - 1 : 0, null); resolve(); return; }
      scaleRef.current = null; // re-init the smoothed y-axis for this pass
      const N = cs.length;
      const screens = N / VISIBLE;
      const dur = Math.max(4500, Math.min(11000, screens * SECONDS_PER_SCREEN * 1000)) * speed;
      const t0 = performance.now();

      if (blast) {
        // Scroll in, slowing for the last stretch; hold on the blast; then play out
        // whatever happened between the last slice and the close.
        const boomIdx = idxAtTime(cs, blast.t);
        const closeIdx = closedAt ? idxAtTime(cs, closedAt) : N - 1;
        const rest = Math.max(0, closeIdx - boomIdx);
        const lead = Math.max(3200 * speed, dur * (boomIdx / (N - 1)));
        const after = rest > 0.5 ? Math.min(RESUME_MAX_MS, 300 + rest * 120) : 0;
        const total = lead + FREEZE_MS + after + LIQ_HOLD_MS;
        const approach = (p: number) => (p < 0.8 ? (p / 0.8) * 0.9 : 0.9 + 0.1 * (1 - (1 - (p - 0.8) / 0.2) ** 2));
        const frame = (t: number) => {
          const e = t - t0;
          if (e < lead) draw(boomIdx * approach(e / lead), null);
          else {
            const ms = e - lead;
            const out = after ? clamp01((ms - FREEZE_MS) / after) : 0;
            draw(boomIdx + rest * out, ms);
          }
          if (e < total) rafRef.current = requestAnimationFrame(frame);
          else resolve();
        };
        rafRef.current = requestAnimationFrame(frame);
        return;
      }

      const frame = (t: number) => {
        const e = t - t0;
        if (e < dur) {
          draw((e / dur) * (N - 1)); // linear → steady live-feed scroll
          rafRef.current = requestAnimationFrame(frame);
        } else {
          draw(N - 1);
          holdRef.current = window.setTimeout(resolve, HOLD_MS);
        }
      };
      rafRef.current = requestAnimationFrame(frame);
    });
  }, [candles, draw, blast, closedAt, idxAtTime, speed]);

  const stop = useCallback(() => {
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    if (holdRef.current) clearTimeout(holdRef.current);
    rafRef.current = null; holdRef.current = null;
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !candles) return;
    canvas.width = W * SCALE; canvas.height = displayH * SCALE;
    varsRef.current = resolveVars();
    scaleRef.current = null;
    let cancelled = false;
    const start = () => {
      if (cancelled) return;
      scaleRef.current = null;
      draw(0, null);
      if (candles.length >= 2) { setPlaying(true); play().then(() => { if (!cancelled) setPlaying(false); }); }
    };
    // Make sure the BULK font is loaded so the canvas renders in it (not a
    // fallback), then start.
    const fonts = (document as any).fonts;
    if (fonts?.load) {
      Promise.all([fonts.load('400 16px BULK'), fonts.load('500 16px BULK')]).then(start).catch(start);
    } else { start(); }
    return () => { cancelled = true; stop(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [candles]);

  // Repaint the current (static) frame when a share option changes mid-pause;
  // resize the canvas backing first so the referral band appears/disappears.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !candles || playing || recording) return;
    if (canvas.height !== displayH * SCALE) { canvas.width = W * SCALE; canvas.height = displayH * SCALE; }
    draw(lastHeadRef.current || candles.length - 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hideWallet, showRef, refCode, candles, displayH]);

  const replay = () => { if (playing || recording) return; stop(); setPlaying(true); play().then(() => setPlaying(false)); };
  // A new length replays straight away, so the change is visible.
  const lengthSeen = useRef(length);
  useEffect(() => {
    if (lengthSeen.current === length) return;
    lengthSeen.current = length;
    stop(); setPlaying(true); play().then(() => setPlaying(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [length]);

  const download = async () => {
    const canvas = canvasRef.current;
    const mime = pickMime();
    if (!canvas || !mime || recording) return;
    stop(); setRecording(true);
    try {
      draw(0, null);
      const stream = (canvas as any).captureStream(30) as MediaStream;
      const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 6_000_000 });
      const chunks: BlobPart[] = [];
      rec.ondataavailable = (ev) => { if (ev.data && ev.data.size) chunks.push(ev.data); };
      const stopped = new Promise<void>((res) => { rec.onstop = () => res(); });
      rec.start();
      await play();
      rec.stop();
      await stopped;
      let outBlob = new Blob(chunks, { type: mime });
      let ext = mime.includes('mp4') ? 'mp4' : 'webm';
      // Chrome can only record valid WebM — transcode it to a real MP4 so the
      // user always gets a universally-playable .mp4. Falls back to the WebM if
      // the (lazy, in-browser) conversion ever fails.
      if (ext !== 'mp4') {
        setRecording(false);
        setConverting(true); setConvertPct(0);
        try {
          const { webmToMp4 } = await import('@/lib/webmToMp4');
          outBlob = await webmToMp4(outBlob, (r) => setConvertPct(Math.round(r * 100)));
          ext = 'mp4';
        } catch { /* keep the WebM */ }
        finally { setConverting(false); }
      }
      const url = URL.createObjectURL(outBlob);
      const a = document.createElement('a');
      a.href = url; a.download = `bulkstats-${coin}-${new Date(isOpen ? Date.now() : (closedAt ?? openedAt)).toISOString().slice(0, 10)}.${ext}`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
    } finally { setRecording(false); setConverting(false); }
  };

  const busy = playing || recording || converting;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
      onClick={(e) => { if (e.target === e.currentTarget && !recording) onClose(); }}
    >
      <div data-card-root className="relative flex flex-col items-center gap-3">
        <button onClick={onClose} aria-label="Close" data-tour-close="card" className="absolute -top-3 -right-3 z-10 rounded-full border border-[var(--border-color)] bg-[var(--bg-muted)] p-1.5 text-[var(--text-secondary)] shadow-lg transition-colors hover:text-[var(--text-primary)]">
          <X className="h-4 w-4" />
        </button>
        <canvas ref={canvasRef} style={{ width: W, maxWidth: 'calc(100vw - 32px)', height: 'auto', aspectRatio: `${W} / ${displayH}` }} className="rounded-[22px] shadow-2xl cursor-pointer" onClick={replay} title="Click to replay" />
        {!candles && <div className="absolute inset-0 grid place-items-center"><Loader2 className="h-6 w-6 animate-spin text-[var(--role-content-subtle)]" /></div>}

        <div className="w-full max-w-[440px]" data-tour="card-options">
          <CardBar
            canvas={() => canvasRef.current}
            shareText={`${side === 'long' ? 'Long' : 'Short'} $${coin} on @bulktrade`}
            shareUrl={`https://www.bulkstats.com/observe/${address}/${coin}?from=${Math.floor(openedAt)}${closedAt ? `&to=${Math.floor(closedAt)}` : ''}`}
            onReplay={replay} onDownload={download} busy={busy} recording={recording} converting={converting} convertPct={convertPct} canExport={canExport}
            left={
              <Popover open={custOpen} onOpenChange={setCustOpen} width={300}
                trigger={<button type="button" className={barBtn} onClick={() => setCustOpen((v) => !v)}>Customise</button>}>
                <Switch label="Hide wallet" checked={hideWallet} onChange={setHideWallet} disabled={recording || converting} />
                <Switch label="Referral code" checked={showRef} onChange={setShowRef} disabled={recording || converting} />
                {showRef && (
                  <input value={refCode} onChange={(e) => setRefCode(e.target.value)} placeholder="Your referral code" maxLength={48} autoFocus
                    className="mb-1 w-full rounded-lg border border-[var(--border-color)] bg-[var(--bg-base)] px-2.5 py-2 text-[13px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]" />
                )}
                <div className="flex items-center justify-between gap-3 pt-2 text-[13px] text-[var(--text-primary)]">
                  <span>Video length</span>
                  <Segmented value={length} onChange={setLength} disabled={recording || converting} options={LENGTHS.map(([k, label]) => [k, label] as [Length, string])} />
                </div>
              </Popover>
            }
          />
        </div>
      </div>
    </div>
  );
}
