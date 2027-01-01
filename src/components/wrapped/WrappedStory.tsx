'use client';

// BULK Wrapped: a trader's season as full-screen story slides with a generated
// soundtrack. Tap or use the arrow keys to move, hold to pause. The last slide is
// a card to download or post, and a way to go head to head with another wallet.
//
// Colours are BULK's own: the cream / parchment shell, BULK green and red for
// gains and losses only, and the cream shade ramp for everything else. Light and
// dark follow the site, and can be flipped here.

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { AnimatePresence, animate, motion, useMotionValue, useReducedMotion, useTransform } from 'framer-motion';
import { toPng } from 'html-to-image';
import { X, Download, RotateCcw, Pause, Play, Volume2, VolumeX, Sun, Moon } from 'lucide-react';
import { analytics, formatAddress, formatCompact, type Candle, type ClosedPosition } from '@/lib/api';
import { BulkAvatar } from '@/components/BulkAvatar';
import { CoinIcon } from '@/components/CoinIcon';
import { formatPx } from '@/lib/walletFormat';
import { CLUB_ORDER, CLUBS, SEASON_END, SEASON_START, holdText, hourText, percentile, type ClubId, type WrappedStats } from '@/lib/wrapped';
import { WrappedMusic, type Sfx, type SfxOpts } from '@/lib/wrappedAudio';
import { exportSlideVideo } from '@/lib/slideExport';

// ── BULK palette ──────────────────────────────────────────────────────────────

interface Pal {
  mode: 'dark' | 'light';
  stage: string; card: string; raise: string;
  ink: string; ink2: string; ink3: string; line: string;
  pos: string; neg: string; chrome: string; chromeText: string;
  shades: string[];
  paper: string; paperInk: string;
  glow: (tone: Tone, a?: number) => string;
  dust: (tone: Tone) => string;
  mark: string;
}
type Tone = 'pos' | 'neg' | 'neutral';
const POS = '#21C07A', NEG = '#E5484D';
const DARK: Pal = {
  mode: 'dark', stage: '#141310', card: '#1B1A13', raise: 'rgba(255,254,239,0.05)',
  ink: '#FFFEEF', ink2: '#C6B6BA', ink3: '#807678', line: 'rgba(198,182,186,0.2)',
  pos: POS, neg: NEG, chrome: '#E8E4E4', chromeText: '#1B1A14',
  shades: ['#EFEBD8', '#C7BEA2', '#968D74', '#746C57', '#5C5441'],
  paper: '#FFFEEF', paperInk: '#1B1A14',
  glow: (t, a = 0.26) => (t === 'pos' ? `rgba(33,192,122,${a})` : t === 'neg' ? `rgba(229,72,77,${a})` : `rgba(255,254,239,${a * 0.55})`),
  dust: (t) => (t === 'pos' ? POS : t === 'neg' ? NEG : '#FFFEEF'),
  mark: '/stats-mark-light.png',
};
const LIGHT: Pal = {
  mode: 'light', stage: '#EDECE3', card: '#F9F8ED', raise: 'rgba(27,26,20,0.04)',
  ink: '#1B1A14', ink2: '#736A6C', ink3: '#9C9092', line: 'rgba(115,106,108,0.22)',
  pos: POS, neg: NEG, chrome: '#554B4C', chromeText: '#F9F8ED',
  shades: ['#554B4C', '#736A6C', '#9C9092', '#B9AEAF', '#D4CBC9'],
  paper: '#FFFEEF', paperInk: '#1B1A14',
  glow: (t, a = 0.2) => (t === 'pos' ? `rgba(33,192,122,${a * 0.8})` : t === 'neg' ? `rgba(229,72,77,${a * 0.8})` : `rgba(115,106,108,${a * 0.6})`),
  dust: (t) => (t === 'pos' ? POS : t === 'neg' ? NEG : '#736A6C'),
  mark: '/stats-mark-dark.png',
};
// The sound effects player, set while sound is on (null when muted).
let FX: WrappedMusic | null = null;
/** Plays effects when it mounts, timed to the animations around it. Renders nothing. */
function Fx({ play }: { play: [Sfx, number, SfxOpts?][] }) {
  useEffect(() => { play.forEach(([n, d, o]) => FX?.sfx(n, d, o)); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}

// The active palette. Set by the player at the top of each render, before any
// child renders, so every piece below reads the same theme in one pass.
let C: Pal = DARK;

const EASE = [0.16, 1, 0.3, 1] as const;
const coin = (s: string) => s.replace(/-USD$/i, '');
const usd = (v: number) => `$${formatCompact(Math.abs(v))}`;
const signedUsd = (v: number) => `${v >= 0 ? '+' : '−'}${usd(v)}`;
const fullDate = (t: number) => new Date(t).toLocaleDateString('en-US', { month: 'long', day: 'numeric' });
const px = (p: number) => p.toLocaleString('en-US', { maximumFractionDigits: p >= 100 ? 0 : p >= 1 ? 2 : 5 });
const WEEK = ['Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays', 'Sundays'];
const SOUND_KEY = 'bulkstats:wrapped-sound';
const tone = (v: number): Tone => (v > 0 ? 'pos' : v < 0 ? 'neg' : 'neutral');

// ── motion pieces ─────────────────────────────────────────────────────────────

/** Phones (touch screens, or narrow ones): the story drops its costliest effects there (animated
 *  blur filters, the film grain, blended fireworks), which a phone's GPU can't repaint at 60fps.
 *  Safe to read at load: the story only renders in the browser, after the wallet has loaded. */
const LITE = typeof window !== 'undefined' && (window.matchMedia?.('(pointer: coarse)').matches || window.innerWidth < 640);
const rise = (i: number) => (LITE
  ? { initial: { opacity: 0, y: 22 }, animate: { opacity: 1, y: 0 }, transition: { delay: 0.15 + i * 0.16, duration: 0.7, ease: EASE } }
  : { initial: { opacity: 0, y: 22, filter: 'blur(8px)' }, animate: { opacity: 1, y: 0, filter: 'blur(0px)' }, transition: { delay: 0.15 + i * 0.16, duration: 0.7, ease: EASE } });

/** Text that arrives word by word, each one sharpening out of a blur. */
function Words({ text, delay = 0 }: { text: string; delay?: number }) {
  const words = text.split(' ');
  return (
    <span>
      {words.map((w, i) => (
        <motion.span key={i} className="inline-block whitespace-pre" initial={LITE ? { opacity: 0, y: '0.35em' } : { opacity: 0, y: '0.35em', filter: 'blur(10px)' }} animate={LITE ? { opacity: 1, y: 0 } : { opacity: 1, y: 0, filter: 'blur(0px)' }}
          transition={{ delay: delay + i * 0.07, duration: 0.6, ease: EASE }}>{w}{i < words.length - 1 ? ' ' : ''}</motion.span>
      ))}
    </span>
  );
}

/** A number that counts up. */
function Count({ to, format, delay = 0.25, onDone }: { to: number; format: (v: number) => string; delay?: number; onDone?: () => void }) {
  const v = useMotionValue(0);
  const text = useTransform(v, (x) => format(x));
  useEffect(() => { const a = animate(v, to, { duration: 1.6, delay, ease: EASE, onComplete: onDone }); return () => a.stop(); }, [to, v, delay]); // eslint-disable-line react-hooks/exhaustive-deps
  return <motion.span>{text}</motion.span>;
}

/** Slot-machine digits: each digit rolls into place, left to right. */
function Odometer({ value, delay = 0.3 }: { value: string; delay?: number }) {
  let d = 0;
  const digits = value.replace(/\D/g, '').length;
  return (
    <span className="inline-flex overflow-hidden leading-[1.05]">
      <Fx play={[['roll', delay, { dur: 1.3 + digits * 0.12 }], ['ding', delay + 1.5 + digits * 0.12, { pitch: 0.6 }]]} />
      {value.split('').map((ch, i) => {
        if (!/\d/.test(ch)) return <motion.span key={i} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: delay + 0.2 }}>{ch}</motion.span>;
        const n = Number(ch); const k = d++;
        return (
          <span key={i} className="relative inline-block h-[1.05em] overflow-hidden">
            <motion.span className="flex flex-col" initial={{ y: 0 }} animate={{ y: `-${(10 + n) * 1.05}em` }} transition={{ delay: delay + k * 0.12, duration: 1.4 + k * 0.1, ease: [0.2, 0.9, 0.25, 1] }}>
              {Array.from({ length: 20 }, (_, j) => <span key={j} className="h-[1.05em]">{j % 10}</span>)}
            </motion.span>
          </span>
        );
      })}
    </span>
  );
}

/**
 * The living background: three soft colour fields that drift on long loops (the
 * slide's tone sets their colour), with a fine film grain over the top.
 */
function Backdrop({ t }: { t: Tone }) {
  const reduce = useReducedMotion();
  const dark = C.mode === 'dark';
  const fields = [
    { c: C.glow(t, dark ? (t === 'neutral' ? 0.34 : 0.55) : (t === 'neutral' ? 0.3 : 0.42)), w: 85, x: [40, 10, 35], y: [-25, -5, -15], d: 19 },
    { c: C.glow('neutral', dark ? 0.26 : 0.22), w: 75, x: [-30, -5, -20], y: [55, 35, 65], d: 23 },
    { c: C.glow(t === 'neutral' ? 'neutral' : t, dark ? 0.2 : 0.18), w: 60, x: [55, 30, 60], y: [60, 80, 45], d: 29 },
  ];
  // Soft glows that drift. Each is a radial gradient (soft edge built in, no blur filter) parked
  // at the top-left and moved with transforms, so the GPU just slides an already-painted layer.
  // (They used to be blur(70px) circles moved by left/top, which re-laid-out and re-blurred all
  // three every frame: fine on a laptop, a stutter on a phone.) Moves are in % of the glow's own
  // size, converted from the old % of the card (the card is about 1.8x taller than wide).
  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden">
      {fields.map((f, k) => {
        const X = f.x.map((v) => `${(v / f.w) * 100}%`), Y = f.y.map((v) => `${((v * 1.8) / f.w) * 100}%`);
        return (
          <motion.div key={k} className="absolute left-0 top-0 rounded-full" style={{ width: `${f.w * 1.5}%`, aspectRatio: '1', marginLeft: `-${f.w * 0.25}%`, marginTop: `-${f.w * 0.25}%`, willChange: 'transform' }}
            initial={{ x: X[0], y: Y[0] }}
            animate={reduce ? { background: `radial-gradient(closest-side, ${f.c}, transparent)` } : { x: X, y: Y, background: `radial-gradient(closest-side, ${f.c}, transparent)` }}
            transition={{ x: { duration: f.d, repeat: Infinity, repeatType: 'mirror', ease: 'easeInOut' }, y: { duration: f.d * 0.8, repeat: Infinity, repeatType: 'mirror', ease: 'easeInOut' }, background: { duration: 1.4 } }} />
        );
      })}
      {!LITE && <div className="wr-grain absolute inset-[-20%]" style={{ opacity: dark ? 0.14 : 0.1 }} />}
    </div>
  );
}

function Kicker({ children, i = 0 }: { children: ReactNode; i?: number }) {
  return <motion.div {...rise(i)} className="text-[12px] uppercase tracking-[0.22em]" style={{ color: C.ink2 }}>{children}</motion.div>;
}
function Big({ children, i = 1, color, size = 64 }: { children: ReactNode; i?: number; color?: string; size?: number | string }) {
  return <motion.div {...rise(i)} className="font-medium leading-[0.98] tracking-[-0.02em] tabular-nums" style={{ fontSize: size, color: color ?? C.ink }}>{children}</motion.div>;
}
function Line({ children, delay = 0.55 }: { children: string; delay?: number }) {
  return <p className="text-[18px] leading-snug" style={{ color: C.ink2 }}><Words text={children} delay={delay} /></p>;
}
/** BULK-style chip: solid chrome, with a light sweep across it. */
function Pill({ children, i = 4 }: { children: ReactNode; i?: number }) {
  return (
    <motion.span {...rise(i)} className="relative inline-flex w-fit items-center overflow-hidden rounded-full px-3.5 py-1.5 text-[13px] font-medium" style={{ background: C.chrome, color: C.chromeText }}>
      {children}
      <motion.span className="pointer-events-none absolute inset-y-0 w-10 -skew-x-12" style={{ background: `linear-gradient(90deg, transparent, ${C.mode === 'dark' ? 'rgba(255,255,255,0.7)' : 'rgba(255,255,255,0.35)'}, transparent)` }}
        initial={{ left: '-30%' }} animate={{ left: '130%' }} transition={{ delay: 1.4, duration: 1.1, ease: 'easeInOut' }} />
    </motion.span>
  );
}

// ── charts ────────────────────────────────────────────────────────────────────

function curvePath(points: { t: number; v: number }[], W: number, H: number) {
  const t0 = points[0].t, t1 = points[points.length - 1].t || t0 + 1;
  const vs = points.map((p) => p.v); const lo = Math.min(0, ...vs), hi = Math.max(0, ...vs);
  const x = (t: number) => ((t - t0) / Math.max(1, t1 - t0)) * W;
  const y = (v: number) => H - ((v - lo) / Math.max(1e-9, hi - lo)) * H;
  const step = Math.max(1, Math.floor(points.length / 160));
  const pts = points.filter((_, i) => i % step === 0 || i === points.length - 1);
  return { d: pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`).join(' '), zero: y(0), bottom: y(lo), end: { x: x(pts[pts.length - 1].t), y: y(pts[pts.length - 1].v) } };
}

/** The season's PnL as a line that draws itself, a glowing head riding its tip. */
function Curve({ points, height = 120 }: { points: { t: number; v: number }[]; height?: number }) {
  const W = 400, H = height;
  const { d, zero, bottom } = curvePath(points, W, H);
  const col = points[points.length - 1].v >= 0 ? C.pos : C.neg;
  const pathRef = useRef<SVGPathElement>(null);
  const prog = useMotionValue(0);
  const [head, setHead] = useState<{ x: number; y: number } | null>(null);
  useEffect(() => {
    const a = animate(prog, 1, { delay: 0.6, duration: 2.2, ease: [0.65, 0, 0.35, 1], onUpdate: (v) => {
      const p = pathRef.current; if (!p) return;
      const pt = p.getPointAtLength(p.getTotalLength() * v); setHead({ x: pt.x, y: pt.y });
    } });
    return () => a.stop();
  }, [prog]);
  return (
    <motion.svg {...rise(2)} viewBox={`0 0 ${W} ${H}`} className="w-full overflow-visible" style={{ height: H }}>
      <Fx play={[['glide', 0.6, { dur: 2.2, pitch: col === C.pos ? 1 : 0 }], ['ding', 2.85, { pitch: col === C.pos ? 0.8 : 0.2 }]]} />
      <defs>
        <linearGradient id="wr-cf" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stopColor={col} stopOpacity="0.28" /><stop offset="1" stopColor={col} stopOpacity="0" /></linearGradient>
        <filter id="wr-glow" x="-200%" y="-200%" width="500%" height="500%"><feGaussianBlur stdDeviation="4" /></filter>
      </defs>
      <line x1={0} x2={W} y1={zero} y2={zero} stroke={C.line} strokeDasharray="4 5" />
      <motion.path d={`${d} L${W},${bottom} L0,${bottom} Z`} fill="url(#wr-cf)" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 2.2, duration: 0.8 }} />
      <motion.path ref={pathRef} d={d} fill="none" stroke={col} strokeWidth={2.5} strokeLinejoin="round" strokeLinecap="round"
        initial={{ pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ delay: 0.6, duration: 2.2, ease: [0.65, 0, 0.35, 1] }} />
      {head && <><circle cx={head.x} cy={head.y} r={9} fill={col} opacity={0.45} filter="url(#wr-glow)" /><circle cx={head.x} cy={head.y} r={3.5} fill={C.ink} /></>}
    </motion.svg>
  );
}

const IVS: [string, number][] = [['1m', 60e3], ['5m', 3e5], ['15m', 9e5], ['1h', 36e5], ['4h', 144e5], ['1d', 864e5]];

/**
 * One trade on real BULK candles: the candles grow in, the time the position was
 * open is shaded, and entry and exit are marked and joined.
 */
function TradeChart({ trade, wallet, height = 190, delay = 0.4 }: { trade: ClosedPosition; wallet: string; height?: number; delay?: number }) {
  const [candles, setCandles] = useState<Candle[] | null>(null);
  const open = trade.openedAt > 0 && trade.closedAt - trade.openedAt >= 1000 ? trade.openedAt : trade.closedAt - 30 * 60_000;
  const close = trade.closedAt;
  useEffect(() => {
    let alive = true;
    // At least ~3 hours on screen, so a quick trade still sits inside a readable chart.
    const span = Math.max(close - open, 60_000);
    const pad = Math.max(span * 0.45, (3 * 3_600_000 - span) / 2);
    const want = (span + pad * 2) / 64;
    const [iv, ms] = IVS.find(([, m]) => m >= want) ?? IVS[IVS.length - 1];
    analytics.getCandles(trade.symbol, iv, 300, { startTime: Math.floor((open - pad) / ms) * ms, endTime: Math.min(Date.now(), close + pad) })
      .then((r) => { if (alive) setCandles((r.candles ?? []).filter((c) => c.h > 0)); })
      .catch(() => { if (alive) setCandles([]); });
    return () => { alive = false; };
  }, [trade.symbol, open, close]);

  const W = 400, H = height, PAD_Y = 14;
  if (!candles) return <div className="w-full animate-pulse rounded-xl" style={{ height: H, background: C.raise }} />;
  if (candles.length < 3) return null;
  const lo = Math.min(...candles.map((c) => c.l), trade.openPrice, trade.closePrice);
  const hi = Math.max(...candles.map((c) => c.h), trade.openPrice, trade.closePrice);
  const t0 = candles[0].t, t1 = candles[candles.length - 1].T || candles[candles.length - 1].t;
  const x = (t: number) => ((t - t0) / Math.max(1, t1 - t0)) * W;
  const y = (p: number) => PAD_Y + (1 - (p - lo) / Math.max(1e-9, hi - lo)) * (H - PAD_Y * 2);
  const cw = Math.max(1.2, (W / candles.length) * 0.62);
  const win = trade.realizedPnl >= 0;
  const col = win ? C.pos : C.neg;
  const ex = { x: x(open), y: y(trade.openPrice) }, xx = { x: x(close), y: y(trade.closePrice) };
  // The candles grow in left to right over ~1.8s (it used to be 0.3s, over before you could see it).
  const step = 1.8 / candles.length;
  const markerDelay = delay + candles.length * step + 0.2;
  const ticks: [Sfx, number, SfxOpts?][] = candles.filter((_, k) => k % 3 === 0).map((_, j) => ['tick', delay + j * 3 * step, { pitch: j / (candles.length / 3), vol: 0.3 }]);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full overflow-visible" style={{ height: H }}>
      <Fx play={[...ticks, ['pop', markerDelay, { pitch: 0.4 }], ['glide', markerDelay + 0.3, { dur: 0.9, pitch: win ? 1 : 0, vol: 0.8 }], ['pop', markerDelay + 0.9, { pitch: win ? 0.9 : 0.1 }]]} />
      <motion.rect x={ex.x} y={0} width={Math.max(2, xx.x - ex.x)} height={H} rx={6} fill={col} initial={{ opacity: 0 }} animate={{ opacity: 0.1 }} transition={{ delay: markerDelay, duration: 0.6 }} />
      {candles.map((c, k) => {
        const up = c.c >= c.o, cx = x(c.t + (c.T - c.t) / 2 || c.t);
        const inTrade = c.t + (c.T - c.t) >= open && c.t <= close;
        return (
          <motion.g key={c.t} initial={{ opacity: 0, scaleY: 0 }} animate={{ opacity: inTrade ? 1 : 0.45, scaleY: 1 }} style={{ transformBox: 'fill-box', transformOrigin: '50% 50%' }}
            transition={{ delay: delay + k * step, duration: 0.5, ease: EASE }}>
            <line x1={cx} x2={cx} y1={y(c.h)} y2={y(c.l)} stroke={up ? C.pos : C.neg} strokeWidth={1} />
            <rect x={cx - cw / 2} y={y(Math.max(c.o, c.c))} width={cw} height={Math.max(1, Math.abs(y(c.o) - y(c.c)))} fill={up ? C.pos : C.neg} rx={0.6} />
          </motion.g>
        );
      })}
      <motion.line x1={ex.x} y1={ex.y} x2={xx.x} y2={xx.y} stroke={C.ink} strokeWidth={1.5} strokeDasharray="5 4" initial={{ pathLength: 0, opacity: 0 }} animate={{ pathLength: 1, opacity: 0.85 }} transition={{ delay: markerDelay + 0.3, duration: 0.9, ease: EASE }} />
      {[{ p: ex, label: 'Entry', d: 0, below: false }, { p: xx, label: 'Exit', d: 0.9, below: Math.hypot(xx.x - ex.x, xx.y - ex.y) < 34 }].map(({ p, label, d, below }) => (
        <motion.g key={label} initial={{ opacity: 0, scale: 0 }} animate={{ opacity: 1, scale: 1 }} style={{ transformOrigin: `${p.x}px ${p.y}px` }} transition={{ delay: markerDelay + d, type: 'spring', stiffness: 420, damping: 16 }}>
          <circle cx={p.x} cy={p.y} r={9} fill={C.card} stroke={label === 'Exit' ? col : C.ink} strokeWidth={2} />
          <foreignObject x={p.x - 7} y={p.y - 7} width={14} height={14}><div style={{ width: 14, height: 14, borderRadius: 99, overflow: 'hidden' }}><BulkAvatar seed={wallet} size={14} round /></div></foreignObject>
          <text x={p.x} y={below || p.y < 26 ? p.y + 22 : p.y - 14} textAnchor="middle" fontSize="10" fill={C.ink2} letterSpacing="0.5">{label}</text>
        </motion.g>
      ))}
    </svg>
  );
}

const CLUB_GLYPH: Record<ClubId, ReactNode> = {
  sniper: <><circle cx="12" cy="12" r="7" /><circle cx="12" cy="12" r="2" /><path d="M12 2v4M12 18v4M2 12h4M18 12h4" /></>,
  machine: <><path d="M4 16l4-6 4 3 4-7 4 5" /><path d="M4 20h16" /></>,
  diamond: <><path d="M6 4h12l3 5-9 11L3 9z" /><path d="M3 9h18M9 4l3 16 3-16" /></>,
  contrarian: <><path d="M7 4v14M3 14l4 4 4-4" /><path d="M17 20V6M13 10l4-4 4 4" /></>,
  scalper: <><path d="M13 2L4 14h7l-1 8 9-12h-7z" /></>,
  explorer: <><circle cx="12" cy="12" r="9" /><path d="M15.5 8.5l-2 5-5 2 2-5z" /></>,
};
function ClubBadge({ id, active, delay }: { id: ClubId; active: boolean; delay: number }) {
  return (
    <>
    <Fx play={active ? [['pop', delay, { pitch: 0.7 }], ['ding', delay + 0.12, { pitch: 0.5 }]] : [['tick', delay, { pitch: CLUB_ORDER.indexOf(id) / 6, vol: 0.6 }]]} />
    <motion.div initial={{ opacity: 0, scale: 0.6 }} animate={{ opacity: active ? 1 : 0.55, scale: active ? 1.08 : 1 }} transition={{ delay, duration: 0.6, ease: EASE }}
      className="flex flex-col items-center gap-2 rounded-2xl px-2 py-3" style={{ background: active ? C.chrome : C.raise, border: `1px solid ${active ? C.chrome : C.line}` }}>
      <svg viewBox="0 0 24 24" className="h-7 w-7" fill="none" stroke={active ? C.chromeText : C.ink2} strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round">{CLUB_GLYPH[id]}</svg>
      <span className="text-center text-[11px] leading-tight" style={{ color: active ? C.chromeText : C.ink3 }}>{CLUBS[id].name}</span>
    </motion.div>
    </>
  );
}

/** A 24-hour dial with the trading sessions and the trader's peak hour (UTC). */
function SessionDial({ peak, hours }: { peak: number; hours: number[] }) {
  const R = 92, cx = 110, cy = 110, max = Math.max(...hours, 1);
  const at = (h: number, r: number) => { const a = (h / 24) * Math.PI * 2 - Math.PI / 2; return [cx + Math.cos(a) * r, cy + Math.sin(a) * r]; };
  const arc = (h0: number, h1: number, r: number) => { const [x0, y0] = at(h0, r), [x1, y1] = at(h1, r); return `M${x0},${y0} A${r},${r} 0 ${h1 - h0 > 12 ? 1 : 0} 1 ${x1},${y1}`; };
  const sessions: [number, number, string][] = [[0, 7, 'Asia'], [7, 12, 'London'], [12, 21, 'New York']];
  return (
    <motion.svg {...rise(2)} viewBox="0 0 220 220" className="mx-auto aspect-square w-[78%] max-w-[320px] overflow-visible">
      <Fx play={[['whoosh', 0.5, { dur: 0.8 }], ...Array.from({ length: 12 }, (_, k): [Sfx, number, SfxOpts] => ['tick', 0.9 + k * 0.06, { pitch: k / 12, vol: 0.4 }]), ['ding', 1.75, { pitch: 0.7 }]]} />
      {sessions.map(([a, b, name], i) => {
        const [lx, ly] = at((a + b) / 2, R + 22);
        const anchor = lx < cx - 20 ? 'end' : lx > cx + 20 ? 'start' : 'middle';
        const on = peak >= a && peak < b;
        return (
          <g key={name}>
            <motion.path d={arc(a + 0.15, b - 0.15, R + 10)} fill="none" stroke={on ? C.ink : C.shades[2]} strokeWidth={on ? 4 : 2.5} strokeLinecap="round" initial={{ pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ delay: 0.5 + i * 0.2, duration: 0.8 }} />
            <motion.text x={lx} y={ly + 3} textAnchor={anchor} fontSize="9" fill={on ? C.ink : C.ink3} letterSpacing="1" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 1 + i * 0.2 }}>{name.toUpperCase()}</motion.text>
          </g>
        );
      })}
      {hours.map((n, h) => {
        const [x0, y0] = at(h + 0.5, 50), [x1, y1] = at(h + 0.5, 50 + Math.max(0.08, n / max) * (R - 60));
        return <motion.line key={h} x1={x0} y1={y0} x2={x1} y2={y1} stroke={h === peak ? C.ink : C.shades[3]} strokeWidth={h === peak ? 5 : 3.5} strokeLinecap="round"
          initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 0.9 + h * 0.03 }} />;
      })}
      <text x={cx} y={cy - 2} textAnchor="middle" fontSize="20" fill={C.ink}>{String(peak).padStart(2, '0')}:00</text>
      <text x={cx} y={cy + 14} textAnchor="middle" fontSize="9" fill={C.ink3} letterSpacing="1.5">UTC</text>
    </motion.svg>
  );
}

/** One of the top-market cards: dealt face down, then flipped. */
function MarketCardView({ m, rank, i }: { m: WrappedStats['markets'][number]; rank: number; i: number }) {
  const rot = [-7, 0, 7][i] ?? 0;
  const face = C.mode === 'dark' ? 'linear-gradient(160deg, #24221A, #17160F)' : 'linear-gradient(160deg, #FFFEF6, #F1EFE2)';
  // Everything inside is sized against the card's own width (cqw), so on a phone the
  // card shrinks as one piece. The front face sits in flow and sets the height; the
  // back is laid over it for the flip.
  const row = (k: string, v: string, color?: string) => (
    <div className="flex items-baseline justify-between gap-1"><span style={{ color: C.ink3 }}>{k}</span><span className="truncate" style={{ color: color ?? C.ink }}>{v}</span></div>
  );
  return (
    <>
    <Fx play={[['deal', 0.3 + i * 0.15], ['flip', 1.2 + i * 0.35, { vol: 0.9 }]]} />
    <motion.div className="relative w-[31%] max-w-[150px] [perspective:900px]" style={{ containerType: 'inline-size' }}
      initial={{ y: 80, opacity: 0, rotate: 0 }} animate={{ y: i === 1 ? -14 : 0, opacity: 1, rotate: rot }} transition={{ delay: 0.3 + i * 0.15, duration: 0.7, ease: EASE }}>
      <motion.div className="relative w-full [transform-style:preserve-3d]" initial={{ rotateY: 180 }} animate={{ rotateY: 0 }} transition={{ delay: 1.1 + i * 0.35, duration: 0.8, ease: EASE }}>
        <div className="relative flex flex-col rounded-[12cqw] [backface-visibility:hidden]" style={{ padding: '9cqw', background: face, border: `1px solid ${rank === 1 ? C.ink : C.line}`, boxShadow: C.mode === 'dark' ? '0 12px 30px rgba(0,0,0,0.35)' : '0 12px 30px rgba(84,74,76,0.15)' }}>
          <div className="flex items-center justify-between" style={{ fontSize: '8.5cqw', color: rank === 1 ? C.ink : C.ink3 }}><span>#{rank}</span><span>{Math.round(m.winRate * 100)}% wins</span></div>
          <div className="flex justify-center" style={{ marginTop: '10cqw' }}>
            <span className="block" style={{ width: '38cqw', height: '38cqw' }}><CoinIconFill symbol={coin(m.symbol)} /></span>
          </div>
          <div className="text-center font-medium" style={{ marginTop: '6cqw', fontSize: '15cqw', color: C.ink }}>{coin(m.symbol)}</div>
          <div className="tabular-nums" style={{ marginTop: '10cqw', fontSize: '8.5cqw', lineHeight: 1.55 }}>
            {row('Traded', usd(m.notional))}
            {row('Trades', String(m.trades))}
            {row('PnL', signedUsd(m.pnl), m.pnl >= 0 ? C.pos : C.neg)}
          </div>
        </div>
        <div className="absolute inset-0 flex items-center justify-center rounded-[12cqw] [backface-visibility:hidden] [transform:rotateY(180deg)]" style={{ background: C.mode === 'dark' ? 'repeating-linear-gradient(45deg, #1E1C15 0 8px, #191812 8px 16px)' : 'repeating-linear-gradient(45deg, #EFEDE0 0 8px, #E7E4D6 8px 16px)', border: `1px solid ${C.line}` }}>
          <img src={C.mark} alt="" style={{ height: '22cqw' }} />
        </div>
      </motion.div>
    </motion.div>
    </>
  );
}

/** Where the volume went: one bar split by market, growing in segment by segment, with each top
 *  market's share as a big number under it. */
function MarketShare({ markets }: { markets: WrappedStats['markets'] }) {
  const total = markets.reduce((a, m) => a + m.notional, 0) || 1;
  const top = markets.slice(0, 3).map((m) => ({ key: m.symbol, label: coin(m.symbol), share: m.notional / total, icon: true }));
  const rest = 1 - top.reduce((a, t) => a + t.share, 0);
  const segs = rest > 0.005 ? [...top, { key: 'other', label: `${markets.length - 3} more`, share: rest, icon: false }] : top;
  const fills = [C.ink, C.shades[3], C.shades[2], C.line];
  let acc = 0;
  return (
    <div>
      <Fx play={segs.map((_, k): [Sfx, number, SfxOpts] => ['pop', 0.5 + k * 0.3, { pitch: 1 - k / 4 }])} />
      <div className="relative h-3 w-full overflow-hidden rounded-full" style={{ background: C.raise }}>
        {segs.map((g, k) => {
          const left = acc; acc += g.share;
          return (
            <motion.span key={g.key} className="absolute inset-y-0" style={{ left: `${left * 100}%`, background: fills[k], borderRight: k < segs.length - 1 ? `2px solid ${C.card}` : undefined }}
              initial={{ width: 0 }} animate={{ width: `${g.share * 100}%` }} transition={{ delay: 0.5 + k * 0.3, duration: 0.6, ease: EASE }} />
          );
        })}
      </div>
      <div className="mt-4 grid gap-3" style={{ gridTemplateColumns: `repeat(${segs.length}, minmax(0, 1fr))` }}>
        {segs.map((g, k) => (
          <motion.div key={g.key} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.6 + k * 0.3, duration: 0.5, ease: EASE }}>
            <div className="flex items-center gap-1.5 text-[12px]" style={{ color: C.ink3 }}>
              <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: fills[k] }} />
              <span className="truncate">{g.label}</span>
            </div>
            <div className="mt-1 font-medium leading-none tabular-nums" style={{ color: k === 0 ? C.ink : C.ink2, fontSize: k === 0 ? 30 : 22 }}>
              <Count to={g.share * 100} format={(v) => `${Math.round(v)}%`} />
            </div>
          </motion.div>
        ))}
      </div>
    </div>
  );
}

/** One trade, laid out like the wallet page's trade rows: a side bar, the coin, "SOL-USD" and a
 *  Long/Short chip on the left; the trade's PnL with entry and exit on the right. */
function TradeRow({ t, i = 2, extra }: { t: ClosedPosition; i?: number; extra?: ReactNode }) {
  const long = t.side === 'long';
  const pnl = t.realizedPnl;
  return (
    <motion.div {...rise(i)} className="flex items-center gap-3 border-t pt-4" style={{ borderColor: C.line }}>
      <span aria-hidden className="h-9 w-[2px] shrink-0 rounded-full" style={{ background: long ? C.pos : C.neg }} />
      <CoinIcon symbol={coin(t.symbol)} size={30} />
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          <span className="whitespace-nowrap text-[17px] font-medium" style={{ color: C.ink }}>{coin(t.symbol)}-USD</span>
          <span className="rounded-md px-1.5 py-0.5 text-[11px] font-medium" style={{ color: long ? C.pos : C.neg, background: long ? 'rgba(33,192,122,0.12)' : 'rgba(229,72,77,0.12)' }}>{long ? 'Long' : 'Short'}</span>
          {extra}
        </div>
        <div className="mt-0.5 text-[12px] tabular-nums" style={{ color: C.ink3 }}>{usd(Math.abs(t.notional ?? t.size * t.openPrice))} size</div>
      </div>
      <div className="ml-auto text-right tabular-nums">
        <div className="text-[17px] font-medium" style={{ color: pnl >= 0 ? C.pos : C.neg }}>{signedUsd(pnl)}</div>
        <div className="mt-0.5 text-[12px]" style={{ color: C.ink3 }}>{formatPx(t.openPrice)} to {formatPx(t.closePrice)}</div>
      </div>
    </motion.div>
  );
}

/** Never liquidated: every closed trade as a square, filling in on a wave. None is forced, so
 *  none is red. Past 600 trades each square stands for several (the note says how many). */
function CleanRecord({ trades }: { trades: number }) {
  const per = Math.max(1, Math.ceil(trades / 600));
  const n = Math.max(1, Math.ceil(trades / per));
  const cols = n <= 60 ? 10 : n <= 200 ? 16 : n <= 400 ? 22 : 28;
  const rows = Math.ceil(n / cols);
  return (
    <div>
      <Fx play={[...Array.from({ length: 10 }, (_, k): [Sfx, number, SfxOpts] => ['tick', 0.5 + k * 0.16, { pitch: k / 10, vol: 0.35 }]), ['ding', 2.3, { pitch: 0.9 }]]} />
      <div className="grid" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, gap: cols > 20 ? 3 : 5 }}>
        {Array.from({ length: n }, (_, k) => {
          const r = Math.floor(k / cols), c = k % cols;
          return (
            <motion.span key={k} className="block aspect-square" style={{ borderRadius: cols > 20 ? 2 : 4, background: C.pos }}
              initial={{ opacity: 0, scale: 0.3 }} animate={{ opacity: 0.35 + 0.55 * ((k * 37) % 11) / 10, scale: 1 }}
              transition={{ delay: 0.4 + ((r + c) / (rows + cols)) * 1.8, duration: 0.45, ease: EASE }} />
          );
        })}
      </div>
      <motion.div {...rise(6)} className="mt-3 flex items-center justify-between text-[12px]" style={{ color: C.ink3 }}>
        <span>{per > 1 ? `Each square, ${per} trades` : 'Each square, one trade'}</span>
        <span style={{ color: C.pos }}>0 forced closes</span>
      </motion.div>
    </div>
  );
}

/** Renders something at its box's pixel width (for components that take a pixel size). */
function Fill({ children }: { children: (size: number) => ReactNode }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [size, setSize] = useState(40);
  useEffect(() => {
    const el = ref.current?.parentElement; if (!el) return;
    const ro = new ResizeObserver(() => setSize(Math.max(8, Math.round(el.clientWidth))));
    ro.observe(el); return () => ro.disconnect();
  }, []);
  return <span ref={ref} className="block">{children(size)}</span>;
}
const CoinIconFill = ({ symbol }: { symbol: string }) => <Fill>{(n) => <CoinIcon symbol={symbol} size={n} />}</Fill>;

/** The season, itemised, printing out of the top of the screen. */
function Receipt({ s }: { s: WrappedStats }) {
  const rows: [string, string][] = [
    ['Volume traded', usd(s.volume)],
    ...(s.fills > 0 ? [['Fills', s.fills.toLocaleString('en-US')] as [string, string]] : []),
    ['Closed trades', s.closedTrades.toLocaleString('en-US')],
    ['Markets', String(s.markets.length)],
    [s.fees > 0 ? 'Fee rebates' : 'Fees paid', `${s.fees > 0 ? '+' : '−'}${usd(Math.abs(s.fees))}`],
    ['Funding', `${s.funding >= 0 ? '+' : '−'}${usd(s.funding)}`],
    ['Realized PnL, after fees', signedUsd(s.realized)],
    ['Open positions', signedUsd(s.unrealized)],
  ];
  return (
    <motion.div className="relative mx-auto w-full max-w-[330px]" initial={{ clipPath: 'inset(0 0 100% 0)' }} animate={{ clipPath: 'inset(0 0 0% 0)' }} transition={{ delay: 0.3, duration: 2.4, ease: [0.4, 0, 0.2, 1] }}
      style={{ filter: C.mode === 'light' ? 'drop-shadow(0 10px 18px rgba(84,74,76,0.18))' : undefined }}>
      <Fx play={[['print', 0.35, { dur: 2.3 }], ['ding', 0.6 + rows.length * 0.22 + 0.1, { pitch: s.pnl >= 0 ? 0.8 : 0.3 }]]} />
      <div className="px-5 pb-6 pt-5 font-mono text-[12.5px]" style={{ background: C.paper, color: C.paperInk, WebkitMaskImage: 'linear-gradient(#000,#000), conic-gradient(from -45deg at bottom, #0000, #000 1deg 89deg, #0000 90deg)', WebkitMaskSize: '100% calc(100% - 8px), 16px 8px', WebkitMaskPosition: 'top, bottom', WebkitMaskRepeat: 'no-repeat, repeat-x' }}>
        <div className="text-center text-[13px] font-bold tracking-[0.2em]">BULK SEASON 1</div>
        <div className="mt-1 flex justify-between text-[10px] opacity-60"><span>{formatAddress(s.address)}</span><span>{new Date(Math.min(Date.now(), SEASON_END - 1)).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}</span></div>
        <div className="my-3 border-t border-dashed" style={{ borderColor: 'rgba(27,26,20,0.4)' }} />
        {rows.map(([k, v], i) => (
          <motion.div key={k} className="flex justify-between py-[3px]" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 0.6 + i * 0.22 }}>
            <span>{k}</span><span className="tabular-nums">{v}</span>
          </motion.div>
        ))}
        <div className="my-3 border-t border-dashed" style={{ borderColor: 'rgba(27,26,20,0.4)' }} />
        <motion.div className="flex justify-between text-[15px] font-bold" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 0.6 + rows.length * 0.22 }}>
          <span>TOTAL PNL</span><span className="tabular-nums" style={{ color: s.pnl >= 0 ? '#15965E' : '#C8353A' }}>{signedUsd(s.pnl)}</span>
        </motion.div>
        <div className="mt-4 text-center text-[10px] tracking-[0.18em] opacity-60">THANK YOU FOR TRADING</div>
        <div className="mx-auto mt-2 h-7 w-44" style={{ background: 'repeating-linear-gradient(90deg, #1B1A14 0 2px, transparent 2px 4px, #1B1A14 4px 5px, transparent 5px 8px)' }} />
      </div>
    </motion.div>
  );
}

// ── the slides ────────────────────────────────────────────────────────────────

interface Slide { key: string; tone: Tone; mood: number; ms: number; body: ReactNode; accent?: boolean; scene?: 'newyear' }

/** Every slide uses the full card: label on top, the moment in the middle, the detail at the bottom. */
function Frame({ top, children, bottom }: { top: ReactNode; children: ReactNode; bottom?: ReactNode }) {
  return (
    <div className="flex h-full min-h-[560px] flex-col">
      <div className="space-y-3">{top}</div>
      <div className="flex flex-1 flex-col justify-center py-5">{children}</div>
      {bottom && <div className="space-y-4">{bottom}</div>}
    </div>
  );
}

/**
 * A row of figures on hairlines, BULK-panel style: no boxes, a rule on top and a
 * thin divider between columns, the number doing the talking.
 */
function StatRow({ items, i = 3 }: { items: { k: string; v: string; color?: string }[]; i?: number }) {
  return (
    <motion.div {...rise(i)} className="grid border-t" style={{ gridTemplateColumns: `repeat(${items.length}, minmax(0, 1fr))`, borderColor: C.line }}>
      {items.map((it, k) => (
        <div key={it.k} className={k ? 'border-l pl-4 pt-4' : 'pr-4 pt-4'} style={{ borderColor: C.line }}>
          <div className="truncate text-[11px] uppercase tracking-[0.12em]" style={{ color: C.ink3 }}>{it.k}</div>
          <div className="mt-1.5 truncate text-[22px] font-medium tabular-nums leading-none" style={{ color: it.color ?? C.ink }}>{it.v}</div>
        </div>
      ))}
    </motion.div>
  );
}

/** Volume week by week, from the trader's first week on BULK to the end of the season: bars grow
 *  left to right, the busiest week is called out. */
function WeekVolume({ weeks: all, height = 240 }: { weeks: WrappedStats['weekVolume']; height?: number }) {
  const firstWeek = Math.max(0, all.findIndex((w) => w.v > 0));
  const weeks = all.slice(firstWeek);
  const W = 400, H = height, base = H - 18;
  const max = Math.max(1, ...weeks.map((w) => w.v));
  const bw = W / Math.max(1, weeks.length);
  const top = weeks.reduce((a, w, i) => (w.v > weeks[a].v ? i : a), 0);
  // A short history gets dated weeks (at most ~6 labels); a long one gets months.
  const months: number[] = [];
  const short = weeks.length <= 14;
  if (short) { const every = Math.ceil(weeks.length / 6); weeks.forEach((_, i) => { if (i % every === 0) months.push(i); }); }
  else weeks.forEach((w, i) => { const d = new Date(w.t); const prev = i ? new Date(weeks[i - 1].t) : null; if (!prev || prev.getMonth() !== d.getMonth()) months.push(i); });
  const label = (i: number) => new Date(weeks[i].t).toLocaleDateString('en-US', short ? { month: 'short', day: 'numeric' } : { month: 'short' });
  // A few bars grow one by one; many keep a quick rhythm.
  const at = (i: number) => 1.6 + i * Math.min(0.28, 2.4 / weeks.length);
  const tx = (top + 0.5) * bw, ty = base - (weeks[top].v / max) * (base - 34);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="mt-8 w-full overflow-visible" style={{ height: H }}>
      <Fx play={weeks.map((w, i): [Sfx, number, SfxOpts] => ['tick', at(i), { pitch: w.v / max, vol: w.v ? 0.45 : 0.15 }])} />
      <line x1={0} x2={W} y1={base} y2={base} stroke={C.line} />
      {weeks.map((w, i) => {
        const h = w.v ? Math.max(3, (w.v / max) * (base - 34)) : 0;
        return (
          <motion.rect key={w.t} x={i * bw + bw * 0.16} width={bw * 0.68} rx={Math.min(3, bw * 0.2)} y={base - h} height={h}
            fill={i === top ? C.ink : C.ink3} opacity={i === top ? 0.95 : 0.55}
            initial={{ scaleY: 0 }} animate={{ scaleY: 1 }} style={{ transformBox: 'fill-box', transformOrigin: 'bottom' }}
            transition={{ delay: at(i), type: 'spring', stiffness: 160, damping: 16 }} />
        );
      })}
      {months.map((i) => <text key={i} x={short ? (i + 0.5) * bw : i * bw + 2} y={H - 3} fontSize="10" fill={C.ink3} textAnchor={short ? 'middle' : 'start'}>{label(i)}</text>)}
      <motion.g initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: at(weeks.length) + 0.4, duration: 0.5 }}>
        <text x={Math.min(W - 4, Math.max(4, tx))} y={Math.max(12, ty - 16)} fontSize="12" fill={C.ink} textAnchor={tx > W * 0.7 ? 'end' : tx < W * 0.3 ? 'start' : 'middle'} style={{ fontWeight: 500 }}>
          {`Busiest week, ${usd(weeks[top].v)}`}
        </text>
      </motion.g>
    </svg>
  );
}

/** The liquidation slide is long (it carries its own song): each liquidation slams onto a pile as a
 *  card (coin, side, amount, date), the season timeline lights up where it happened, a running total
 *  counts up, and at the end the three biggest fan out on top. */
const LIQ_START = 2.2;

type Liq = WrappedStats['liqs'][number];
const liqDate = (t: number) => new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

/** One liquidation as a small card. */
function LiqCard({ l, big }: { l: Liq; big?: boolean }) {
  const dark = C.mode === 'dark';
  return (
    <div className="flex items-center gap-3 rounded-2xl px-4 py-2.5"
      style={{ width: 300, background: dark ? 'linear-gradient(160deg, #2A1D1E, #1A1414)' : 'linear-gradient(160deg, #FFFDF4, #F3ECE4)', border: `1px solid ${big ? C.neg : C.line}`,
        boxShadow: dark ? '0 14px 30px rgba(0,0,0,0.45)' : '0 14px 30px rgba(84,74,76,0.18)' }}>
      <CoinIcon symbol={coin(l.symbol)} size={26} />
      <div className="min-w-0 flex-1">
        <div className="text-[15px] font-medium" style={{ color: C.ink }}>{coin(l.symbol)} <span style={{ color: C.ink2 }}>{l.side === 'long' ? 'Long' : 'Short'}</span></div>
        <div className="text-[12px]" style={{ color: C.ink3 }}>{liqDate(l.t)}</div>
      </div>
      <div className="text-right">
        <div className="text-[17px] font-medium tabular-nums" style={{ color: C.neg }}>{usd(l.value)}</div>
        <div className="text-[11px]" style={{ color: C.ink3 }}>liquidated</div>
      </div>
    </div>
  );
}

/** Every liquidation of the season, one card at a time: a "lost so far" number and its line step
 *  down with each hit (the line runs across the season, so it's the timeline too), while the card for
 *  that liquidation slams onto a pile. At the end the three biggest fan out. */
function LiqChart({ liqs }: { liqs: Liq[] }) {
  const W = 400, CH = 92, top = 6, bot = CH - 18;
  const sorted = useMemo(() => [...liqs].sort((a, b) => a.t - b.t), [liqs]);
  // The axis starts at the month of the first liquidation, so a burst in one month isn't squeezed
  // into the right edge of the season.
  const first = new Date(sorted[0]?.t ?? SEASON_START);
  const t0 = Math.max(SEASON_START, new Date(first.getFullYear(), first.getMonth(), 1).getTime()), t1 = SEASON_END;
  const x = (t: number) => Math.max(0, Math.min(W, ((t - t0) / (t1 - t0)) * W));
  const n = Math.max(1, sorted.length);
  const max = Math.max(...sorted.map((l) => l.value), 1);
  // What each hit took: the margin lost if BULK reported it, otherwise the size liquidated.
  const useLoss = sorted.some((l) => l.loss < 0);
  const hit = (l: Liq) => (useLoss ? Math.abs(l.loss) : l.value);
  const total = Math.max(1e-9, sorted.reduce((t, l) => t + hit(l), 0));
  const y = (v: number) => top + (v / total) * (bot - top); // 0 at the top, the season's total at the bottom
  // About a second per card, 5 to 18 seconds in all: a few land slowly, many keep a rhythm.
  const spread = Math.min(18, Math.max(5, n * 0.9));
  const months: number[] = [];
  for (let d = new Date(t0); d.getTime() <= t1; d = new Date(d.getFullYear(), d.getMonth() + 1, 1)) months.push(d.getTime());
  // Within a single month, label weeks instead.
  const ticks = months.length >= 3 ? months.map((m) => ({ t: m, label: new Date(m).toLocaleDateString('en-US', { month: 'short' }) }))
    : Array.from({ length: Math.ceil((t1 - t0) / (7 * 864e5)) }, (_, k) => t0 + k * 7 * 864e5).map((t) => ({ t, label: liqDate(t) }));

  // Every liquidation lands, however many. Past ~90 they land a few at a time (one tick can carry
  // several), so a wallet with hundreds still finishes on time; the counts and totals stay exact.
  const TICKS = Math.min(sorted.length, 90);
  const many = sorted.length > 90;
  // Lots of liquidations: cards only for the 8 biggest (they land in time order as the count
  // passes them); the rest still count, step the line and add to the total. Cards flashing by
  // hundreds at a time just read as noise.
  const spotlight = useMemo(() => {
    if (sorted.length <= 12) return null;
    return new Set([...sorted.keys()].sort((a, b) => sorted[b].value - sorted[a].value).slice(0, 8));
  }, [sorted]);
  const [landed, setLanded] = useState(0);
  useEffect(() => {
    const ts = Array.from({ length: TICKS }, (_, j) => window.setTimeout(() => setLanded(Math.round(((j + 1) / TICKS) * sorted.length)), (LIQ_START + (j / Math.max(1, TICKS)) * spread) * 1000));
    return () => ts.forEach((t) => window.clearTimeout(t));
  }, [sorted]); // eslint-disable-line react-hooks/exhaustive-deps
  const done = landed >= sorted.length;
  const soFar = sorted.slice(0, landed).reduce((t, l) => t + hit(l), 0);
  const top3 = [...sorted].sort((a, b) => b.value - a.value).slice(0, 3);

  // The step line: flat until each liquidation, then a drop.
  const pts = useMemo(() => {
    let cum = 0; const out: { x: number; y0: number; y1: number }[] = [];
    for (const l of sorted) { const y0 = y(cum); cum += hit(l); out.push({ x: x(l.t), y0, y1: y(cum) }); }
    return out;
  }, [sorted]); // eslint-disable-line react-hooks/exhaustive-deps
  // A big hit shakes the pile.
  const last = landed > 0 ? sorted[landed - 1] : null;
  const heavy = last ? last.value / max : 0;
  const pile = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (pile.current && heavy > 0.5 && landed < sorted.length) animate(pile.current, { x: [0, -6, 5, -3, 0] }, { duration: 0.35 });
  }, [landed]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div>
      <div className="flex items-end justify-between">
        <div>
          <div className="text-[11px] uppercase tracking-[0.18em]" style={{ color: C.ink3 }}>{useLoss ? (done ? 'Margin lost' : 'Margin lost so far') : (done ? 'Liquidated in all' : 'Liquidated so far')}</div>
          <motion.div key={landed} className="mt-1 text-[28px] font-medium leading-none tabular-nums" style={{ color: C.neg }}
            initial={{ y: landed ? -8 : 0, opacity: landed ? 0.4 : 1 }} animate={{ y: 0, opacity: 1 }} transition={{ type: 'spring', stiffness: 500, damping: 18 }}>
            {soFar > 0 ? '−' : ''}{usd(soFar)}
          </motion.div>
        </div>
        <div className="pb-0.5 text-right text-[12px] tabular-nums" style={{ color: C.ink3 }}>{done ? `${sorted.length} liquidations` : `${landed} of ${sorted.length}`}</div>
      </div>
      <svg viewBox={`0 0 ${W} ${CH}`} className="mt-2 w-full overflow-visible" style={{ height: CH }}>
        <defs>
          <linearGradient id="liq-fill" gradientUnits="userSpaceOnUse" x1="0" x2="0" y1={top} y2={bot}><stop offset="0" stopColor={C.neg} stopOpacity={0.05} /><stop offset="1" stopColor={C.neg} stopOpacity={0.28} /></linearGradient>
        </defs>
        <line x1={0} x2={W} y1={y(0)} y2={y(0)} stroke={C.line} strokeDasharray="2 4" />
        {ticks.map((m) => (
          <g key={m.t}>
            <line x1={x(m.t)} x2={x(m.t)} y1={bot + 2} y2={bot + 6} stroke={C.line} />
            <text x={x(m.t) + 3} y={CH - 2} fontSize="10" fill={C.ink3}>{m.label}</text>
          </g>
        ))}
        {/* The line grows one step per liquidation, like the trade charts draw in: a flat run to the
            day it happened, then the drop, then the dot pops. */}
        {many && landed > 0 && (() => {
          // Hundreds of steps: one line and plain dots (hundreds of animated pieces would stutter).
          const shown = pts.slice(0, landed);
          const line = shown.reduce((d, p) => `${d} H${p.x} V${p.y1}`, `M0,${y(0)}`) + (done ? ` H${W}` : '');
          const area = `${line} V${top} H0 Z`;
          return (
            <g>
              <path d={area} fill="url(#liq-fill)" />
              <path d={line} fill="none" stroke={C.neg} strokeWidth={2} strokeLinejoin="round" />
              {shown.map((p, k) => <circle key={k} cx={p.x} cy={p.y1} r={2} fill={C.neg} />)}
            </g>
          );
        })()}
        {!many && pts.slice(0, landed).map((p, k) => {
          const px = k ? pts[k - 1].x : 0;
          return (
            <g key={k}>
              {/* the loss so far, shaded only as far as the line has grown */}
              <motion.rect x={p.x} y={top} height={Math.max(0, p.y1 - top)} fill="url(#liq-fill)"
                initial={{ width: 0 }} animate={{ width: Math.max(0, (k + 1 < landed ? pts[k + 1].x : done ? W : p.x) - p.x) }} transition={{ duration: 0.5, ease: EASE }} />
              <motion.path d={`M${px},${p.y0} H${p.x} V${p.y1}`} fill="none" stroke={C.neg} strokeWidth={2} strokeLinejoin="round"
                initial={{ pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ duration: 0.4, ease: EASE }} />
              <motion.circle cx={p.x} cy={p.y1} r={3.6} fill={C.neg} stroke={C.mode === 'dark' ? '#1B1A14' : '#F9F8ED'} strokeWidth={1.5}
                initial={{ scale: 0 }} animate={{ scale: 1 }} style={{ transformOrigin: `${p.x}px ${p.y1}px` }}
                transition={{ delay: 0.35, type: 'spring', stiffness: 420, damping: 14 }} />
            </g>
          );
        })}
        {!many && done && pts.length > 0 && (
          <motion.path d={`M${pts[pts.length - 1].x},${pts[pts.length - 1].y1} H${W}`} fill="none" stroke={C.neg} strokeWidth={2}
            initial={{ pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ duration: 1.6, ease: 'easeInOut' }} />
        )}
      </svg>
      <Fx play={Array.from({ length: Math.min(60, TICKS) }, (_, k): [Sfx, number, SfxOpts] => { const l = sorted[Math.min(n - 1, Math.floor((k / Math.min(60, TICKS)) * n))]; return ['thud', LIQ_START + (k / Math.min(60, TICKS)) * spread, { pitch: Math.sqrt(l.value / max), vol: 0.55 }]; })} />
      <div className="relative mx-auto mt-3" style={{ width: 300, height: 176 }}>
        <motion.div className="absolute left-0 top-0 text-[11px] uppercase tracking-[0.18em]" style={{ color: C.ink3 }}
          animate={{ opacity: done ? 1 : 0 }} transition={{ delay: done ? 1 : 0, duration: 0.4 }}>Biggest</motion.div>
        <div ref={pile} className="absolute inset-x-0 bottom-0" style={{ top: 20 }}>
          {!done && (() => {
            // The cards in play: every liquidation landed so far, or only the biggest ones.
            const shown = [...Array(landed).keys()].filter((k) => !spotlight || spotlight.has(k));
            return shown.slice(-5).map((k, idx, arr) => ({ k, l: sorted[k], dd: arr.length - 1 - idx }));
          })().map(({ k, l, dd }) => {
            return (
              <motion.div key={k} className="absolute left-0 right-0 top-0" style={{ zIndex: 10 - dd }}
                initial={many && !spotlight ? { x: 40, y: -16, rotate: 6, scale: 1.06, opacity: 0 } : { x: 260, y: -40, rotate: 14, scale: 1.15, opacity: 0 }}
                animate={{ x: 0, y: dd * 11, rotate: dd === 0 ? 0 : (k % 2 ? 1 : -1) * (2 + dd), scale: 1 - dd * 0.05, opacity: dd === 4 ? 0 : 1 - dd * 0.18 }}
                transition={many && !spotlight ? { type: 'spring', stiffness: 900, damping: 40 } : { type: 'spring', stiffness: 420, damping: 26 }}>
                <LiqCard l={l} />
                {dd === 0 && (
                  <motion.span className="pointer-events-none absolute inset-0 rounded-2xl" style={{ boxShadow: `0 0 0 2px ${C.neg}` }}
                    initial={{ opacity: 0.9, scale: 1 }} animate={{ opacity: 0, scale: 1.12 }} transition={{ duration: 0.6 }} />
                )}
              </motion.div>
            );
          })}
          {done && top3.map((l, k) => (
            <motion.div key={`top-${k}`} className="absolute left-0 right-0" style={{ top: k * 50, zIndex: 10 - k }}
              initial={{ opacity: 0, y: 30, rotate: 0 }} animate={{ opacity: 1, y: 0, rotate: [-1.5, 1, -0.8][k] }}
              transition={{ delay: 0.2 + k * 0.3, type: 'spring', stiffness: 260, damping: 22 }}>
              <LiqCard l={l} big={k === 0} />
            </motion.div>
          ))}
        </div>
      </div>
    </div>
  );
}

// ── New Year ─────────────────────────────────────────────────────────────────

/** The New Year slide's own ink: cream on the night sky, or dark ink on the light (parchment) sky. */
const XC_DARK = { cream: '#F6EEDC', cream2: 'rgba(246,238,220,0.72)', cream3: 'rgba(246,238,220,0.45)', line: 'rgba(246,238,220,0.22)', row: 'rgba(246,238,220,0.08)' };
const XC_LIGHT = { cream: '#2A2114', cream2: 'rgba(42,33,20,0.72)', cream3: 'rgba(42,33,20,0.48)', line: 'rgba(42,33,20,0.18)', row: 'rgba(255,252,240,0.6)' };
let XC = XC_DARK;

/** New Year fireworks: bursts of gold and cream sparks that rise, open, fall and fade. */
function Fireworks() {
  const ref = useRef<HTMLCanvasElement>(null);
  const reduce = useReducedMotion();
  const light = C.mode === 'light';
  useEffect(() => {
    const cv = ref.current; if (!cv) return;
    const ctx = cv.getContext('2d'); if (!ctx) return;
    let w = 0, h = 0, raf = 0, next = 0;
    const dpr = Math.min(LITE ? 1.25 : 2, window.devicePixelRatio || 1);
    const resize = () => { w = cv.offsetWidth; h = cv.offsetHeight; cv.width = w * dpr; cv.height = h * dpr; ctx.setTransform(dpr, 0, 0, dpr, 0, 0); };
    resize();
    const COLORS = light ? ['#B8862B', '#D4A23C', '#C8353A', '#8E6A2A'] : ['#F6EEDC', '#E4B95B', '#F3C98B', '#E5484D'];
    type P = { x: number; y: number; vx: number; vy: number; life: number; max: number; c: string; r: number };
    const sparks: P[] = [];
    const burst = (x: number, y: number) => {
      const c = COLORS[Math.floor(Math.random() * COLORS.length)], n = 46 + Math.floor(Math.random() * 30), speed = 1.6 + Math.random() * 1.6;
      for (let k = 0; k < n; k++) {
        const a = (k / n) * Math.PI * 2, v = speed * (0.6 + Math.random() * 0.5);
        sparks.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: 0, max: 60 + Math.random() * 40, c: Math.random() < 0.18 ? (light ? '#E4B95B' : '#F6EEDC') : c, r: 1.1 + Math.random() * 1.1 });
      }
    };
    // Time comes from performance.now() and the sparks move in 60Hz steps, so they keep the same
    // speed at any frame rate, and the slide-video export (which steps that clock) gets them right.
    let last = performance.now();
    const draw = () => {
      const t = performance.now();
      const steps = Math.min(8, Math.round((t - last) / (1000 / 60)));
      last += steps * (1000 / 60);
      // A clean canvas every frame; each spark draws its own short streak, so nothing is left behind.
      ctx.globalCompositeOperation = 'source-over';
      ctx.clearRect(0, 0, w, h);
      if (!reduce && t > next) { burst(w * (0.15 + Math.random() * 0.7), h * (0.33 + Math.random() * 0.1)); next = t + 650 + Math.random() * 900; }
      ctx.globalCompositeOperation = light ? 'source-over' : 'lighter';
      for (let k = sparks.length - 1; k >= 0; k--) {
        const p = sparks[k];
        for (let st = 0; st < steps; st++) { p.life++; p.vy += 0.03; p.vx *= 0.985; p.vy *= 0.985; p.x += p.vx; p.y += p.vy; }
        const a = Math.max(0, 1 - p.life / p.max);
        if (a <= 0) { sparks.splice(k, 1); continue; }
        ctx.globalAlpha = a; ctx.strokeStyle = p.c; ctx.lineWidth = p.r * 1.6; ctx.lineCap = 'round';
        ctx.beginPath(); ctx.moveTo(p.x - p.vx * 5, p.y - p.vy * 5); ctx.lineTo(p.x, p.y); ctx.stroke();
      }
      ctx.globalAlpha = 1;
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    window.addEventListener('resize', resize);
    return () => { cancelAnimationFrame(raf); window.removeEventListener('resize', resize); };
  }, [reduce, light]);
  return <canvas ref={ref} className="pointer-events-none absolute inset-0 h-full w-full" style={{ mixBlendMode: LITE ? undefined : C.mode === 'light' ? 'multiply' : 'screen' }} />;
}

/** The New Year room: a warm dark night, a low golden glow, vignette, grain and fireworks. */
function NewYearBackdrop() {
  const light = C.mode === 'light';
  return (
    <motion.div className="pointer-events-none absolute inset-0 overflow-hidden" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 1.1 }}
      style={{ background: light ? 'radial-gradient(80% 60% at 50% 30%, #FFF8E6 0%, #F6EDD6 55%, #EADFC3 100%)' : 'radial-gradient(80% 60% at 50% 30%, #2C2416 0%, #17130D 55%, #0B0907 100%)' }}>
      <motion.div className="absolute inset-0" style={{ background: light ? 'radial-gradient(50% 30% at 50% 78%, rgba(212,162,60,0.28), transparent 70%)' : 'radial-gradient(50% 30% at 50% 78%, rgba(228,185,91,0.22), transparent 70%)' }}
        animate={{ opacity: [0.55, 0.85, 0.65, 0.9, 0.6] }} transition={{ duration: 4.5, repeat: Infinity, ease: 'easeInOut' }} />
      <Fireworks />
      <div className="absolute inset-0" style={{ background: light ? 'radial-gradient(120% 90% at 50% 45%, transparent 60%, rgba(140,110,60,0.18))' : 'radial-gradient(120% 90% at 50% 45%, transparent 55%, rgba(6,4,3,0.6))' }} />
      {!LITE && <div className="wr-grain absolute inset-[-20%]" style={{ opacity: 0.2 }} />}
    </motion.div>
  );
}

/** "✦ BULK": BULK's lockup with the "trade on" line cut off (public/bulk-word-*.png, cropped
 *  exactly to the star and the word), so it's a plain image with no crop box to go wrong. */
function BulkMark({ height = 22 }: { height?: number }) {
  return <img src={C.mode === 'light' ? '/bulk-word-dark.png' : '/bulk-word-light.png'} alt="BULK" className="block w-auto max-w-none shrink-0" style={{ height }} />;
}

/** Three wishes for next season, written from this season's numbers. */
function wishlist(s: WrappedStats): string[] {
  const green = s.calendar.filter((d) => d.trades > 0 && d.pnl > 0).length;
  const red = s.calendar.filter((d) => d.trades > 0 && d.pnl < 0).length;
  const out: string[] = [];
  if (s.pnl < 0) out.push(`Turn ${signedUsd(s.pnl)} green`);
  if (s.liquidations > 0) out.push(`Zero liquidations (you had ${s.liquidations})`);
  if (red >= green && green + red > 0) out.push(`More green days than red (${green} vs ${red})`);
  else if (green > 0) out.push(`Even more green days (${green} this season)`);
  if (s.winRate !== null && s.winRate < 0.5) out.push(`Win rate over 50% (yours: ${Math.round(s.winRate * 100)}%)`);
  if (s.volume > 0) out.push(`Beat ${usd(s.volume)} in volume`);
  if (s.streak > 1) out.push(`A streak longer than ${s.streak} days`);
  return out.slice(0, 3);
}

/** Big numbers scale with the card. */
const huge = (cqw: number, max: number) => `min(${cqw}cqw, ${max}px)`;
/** Like huge(), but never wider than the card: long figures ("$344.33K") get a smaller size. */
const fit = (text: string, cqw: number, max: number) => huge(Math.min(cqw, 84 / (Math.max(1, text.length) * 0.6)), max);

/** The season as a calendar: one column per week, a cell per day, lit on days you traded. */
function SeasonCalendar({ days }: { days: WrappedStats['calendar'] }) {
  const weeks: WrappedStats['calendar'][] = [];
  for (let k = 0; k < days.length; k += 7) weeks.push(days.slice(k, k + 7));
  const max = Math.max(1, ...days.map((d) => d.trades));
  const today = days[days.length - 1]?.day;
  return (
    <div>
      <Fx play={weeks.map((_, c): [Sfx, number, SfxOpts] => ['tick', 0.5 + c * 0.06, { pitch: c / weeks.length, vol: 0.55 }])} />
      <div className="grid gap-[5px]" style={{ gridTemplateColumns: `repeat(${weeks.length}, minmax(0, 1fr))` }}>
        {weeks.map((w, c) => (
          <div key={c} className="grid grid-rows-7 gap-[5px]">
            {Array.from({ length: 7 }, (_, r) => {
              const d = w[r];
              if (!d || d.trades < 0) return <span key={r} className="aspect-square" />;
              const on = d.trades > 0;
              const col = !on ? C.raise : d.pnl > 0 ? C.pos : d.pnl < 0 ? C.neg : C.ink2;
              return (
                <motion.span key={r} className="aspect-square rounded-[4px]" title={`${d.day}: ${d.trades} trade${d.trades === 1 ? '' : 's'}`}
                  style={{ background: col, opacity: on ? 0.45 + 0.55 * Math.min(1, d.trades / max) : 1, border: on ? 'none' : `1px solid ${C.line}`, boxShadow: d.day === today ? `0 0 0 1.5px ${C.ink}` : undefined }}
                  initial={{ scale: 0, opacity: 0 }} animate={{ scale: 1, opacity: on ? 0.45 + 0.55 * Math.min(1, d.trades / max) : 1 }}
                  transition={{ delay: 0.5 + c * 0.06 + r * 0.015, type: 'spring', stiffness: 420, damping: 22 }} />
              );
            })}
          </div>
        ))}
      </div>
      <div className="mt-2 grid text-[11px]" style={{ gridTemplateColumns: `repeat(${weeks.length}, minmax(0, 1fr))`, color: C.ink3 }}>
        {weeks.map((w, c) => {
          const first = w.find((d) => d.trades >= 0 && d.day.endsWith('-01')) ?? (c === 0 ? w.find((d) => d.trades >= 0) : undefined);
          return <span key={c} className="whitespace-nowrap">{first ? new Date(first.t).toLocaleDateString('en-US', { month: 'short' }) : ''}</span>;
        })}
      </div>
    </div>
  );
}

/** Where a trader sits among everyone, on one full-width track. */
function RankTrack({ rank, total, label }: { rank: number; total: number; label: string }) {
  const pos = Math.max(0.02, Math.min(0.98, 1 - rank / total));
  return (
    <motion.div {...rise(3)} className="pt-7">
      <Fx play={[['glide', 0.9, { dur: 1.5, pitch: pos }], ['pop', 2.45, { pitch: pos }]]} />
      <div className="relative h-2 rounded-full" style={{ background: `linear-gradient(90deg, ${C.shades[4]}, ${C.shades[1]})`, opacity: 0.9 }}>
        <motion.div className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2" initial={{ left: '0%' }} animate={{ left: `${pos * 100}%` }} transition={{ delay: 0.9, duration: 1.6, ease: EASE }}>
          <span className={`absolute bottom-[14px] whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium ${pos > 0.85 ? 'right-[-4px]' : pos < 0.15 ? 'left-[-4px]' : 'left-1/2 -translate-x-1/2'}`} style={{ background: C.chrome, color: C.chromeText }}>You are #{rank.toLocaleString('en-US')}</span>
          <span className="block h-4 w-4 rounded-full" style={{ background: C.card, border: `3px solid ${C.ink}` }} />
        </motion.div>
      </div>
      <div className="mt-2 flex justify-between text-[11px]" style={{ color: C.ink3 }}><span>{total.toLocaleString('en-US')} traders</span><span>{label}</span></div>
    </motion.div>
  );
}

function slidesFor(s: WrappedStats, onAccent: () => void): Slide[] {
  const out: Slide[] = [];
  const pctVol = percentile(s.volumeRank);
  const pctPnl = percentile(s.pnlRank);

  if (s.first) {
    const f = s.first;
    const since = s.firstNowPrice && f.openPrice ? ((s.firstNowPrice - f.openPrice) / f.openPrice) * 100 : null;
    out.push({ key: 'first', tone: 'neutral', mood: 0.2, ms: 9000, body: (
      <Frame top={<><Kicker>Where it began</Kicker><Big size={huge(15, 72)}><Words text={fullDate(f.openedAt || f.closedAt)} delay={0.3} /></Big></>}
        bottom={<>
          <TradeRow t={f} />
          <Line delay={1.6}>{since !== null ? `Your very first trade on BULK. ${coin(f.symbol)} has moved ${since >= 0 ? '+' : '−'}${Math.abs(since).toFixed(1)}% since.` : 'Your very first trade on BULK.'}</Line>
        </>}>
        <TradeChart trade={f} wallet={s.address} height={330} delay={0.6} />
      </Frame>
    ) });
  }

  if (s.joinedAt) out.push({ key: 'joined', tone: 'neutral', mood: 0.3, ms: 8000, body: (
    <Frame top={<Kicker>Since then</Kicker>}
      bottom={<>
        <Line delay={1.4}>{s.activeDays ? `You traded on ${s.activeDays} of them. Green days you closed up, red days down.` : 'Every day of the season so far.'}</Line>
        {s.streak > 1 && <Pill i={6}>{s.streak} days in a row, your longest streak</Pill>}
      </>}>
      <div className="space-y-6">
        <Big size={huge(34, 170)}><Count to={s.daysOnBulk ?? 0} format={(v) => `${Math.round(v)}`} /><span style={{ fontSize: huge(7, 34), color: C.ink2 }}> days on BULK</span></Big>
        <SeasonCalendar days={s.calendar} />
      </div>
    </Frame>
  ) });

  if (s.volume > 0) out.push({ key: 'volume', tone: 'neutral', mood: 0.6, ms: 8000, accent: true, body: (
    <Frame top={<><Kicker>You traded</Kicker><Big size={huge(Math.min(34, 100 / (`$${formatCompact(s.volume)}`.length * 0.6)), 190)}><Odometer value={`$${formatCompact(s.volume)}`} /></Big></>}
      bottom={<>{s.partialHistory && (
        <motion.div {...rise(4)} className="text-[12px] leading-snug" style={{ color: C.ink3 }}>
          {s.first && s.joinedAt && (s.first.openedAt || s.first.closedAt) - s.joinedAt < 7 * 86_400_000
            // History reaches back to the start, with a gap BULK couldn't serve somewhere in it.
            ? 'A small part of your history couldn\'t be read from BULK, so a few trades may be missing from the trade-by-trade slides.'
            : `BULK only returned your latest ${s.closedTrades.toLocaleString('en-US')} closed trades, so the trade-by-trade slides start from ${s.first ? fullDate(s.first.openedAt || s.first.closedAt) : 'there'}.`}
        </motion.div>
      )}<StatRow items={[
        ...(s.fills > 0 ? [{ k: 'Fills', v: s.fills.toLocaleString('en-US') }] : []),
        { k: 'Trades', v: s.closedTrades.toLocaleString('en-US') },
        { k: 'Daily average', v: s.activeDays ? usd(s.volume / s.activeDays) : '—' },
      ]} /></>}>
      {s.volumeRank && <RankTrack rank={s.volumeRank.rank} total={s.volumeRank.total} label={pctVol ? `${pctVol} by volume` : ''} />}
      {s.weekVolume.some((w) => w.v > 0) && <WeekVolume weeks={s.weekVolume} height={360} />}
    </Frame>
  ) });

  if (s.markets.length) {
    const top = s.markets.slice(0, 3);
    const order = top.length === 3 ? [1, 0, 2] : top.map((_, k) => k); // the favourite in the middle
    out.push({ key: 'markets', tone: 'neutral', mood: 0.5, ms: 9000, body: (
      <Frame top={<><Kicker>Your top markets</Kicker><Big size={huge(15, 72)}><Words text={`${coin(top[0].symbol)} was yours`} delay={2.2} /></Big></>}
        bottom={<Line delay={2.6}>{`${Math.round((top[0].notional / (s.markets.reduce((a, m) => a + m.notional, 0) || 1)) * 100)}% of everything you traded${s.markets.length > 3 ? `, across ${s.markets.length} markets` : ''}.`}</Line>}>
        <div className="space-y-12">
          <MarketShare markets={s.markets} />
          <div className="flex items-end justify-center gap-[3%]">
            {order.map((k, pos) => <MarketCardView key={top[k].symbol} m={top[k]} rank={k + 1} i={pos} />)}
          </div>
        </div>
      </Frame>
    ) });
  }

  if (s.peakHourUtc !== null && s.city && s.closedTrades >= 3) {
    const favDay = s.weekdays.indexOf(Math.max(...s.weekdays));
    out.push({ key: 'city', tone: 'neutral', mood: 0.35, ms: 8000, body: (
      <Frame top={<><Kicker>Your trading city</Kicker><Big size={huge(18, 90)}><Words text={s.city.name} delay={0.3} /></Big></>}
        bottom={<Line delay={1.6}>{`${s.city.line} ${s.peakHour !== null ? `That's ${hourText(s.peakHour)} your time.` : ''} ${WEEK[favDay]} were your busiest.`}</Line>}>
        <SessionDial peak={s.peakHourUtc} hours={s.hoursUtc} />
      </Frame>
    ) });
  }

  out.push({ key: 'club', tone: 'neutral', mood: 0.55, ms: 8000, accent: true, body: (
    <Frame top={<><Kicker>You belong to</Kicker><Big size={huge(15, 72)}><Words text={s.club.name} delay={1.6} /></Big></>}
      bottom={<>
        <Line delay={2.1}>{s.club.line}</Line>
        <StatRow items={[
          ...(s.medianHoldMs !== null ? [{ k: 'Avg hold', v: holdText(s.medianHoldMs) }] : []),
          ...(s.longShare !== null ? [{ k: 'Long', v: `${Math.round(s.longShare * 100)}%`, color: C.pos }, { k: 'Short', v: `${100 - Math.round(s.longShare * 100)}%`, color: C.neg }] : []),
        ]} />
      </>}>
      <div className="grid grid-cols-3 gap-2.5">
        {CLUB_ORDER.map((id, k) => <ClubBadge key={id} id={id} active={id === s.club.id} delay={0.3 + k * 0.12 + (id === s.club.id ? 0.9 : 0)} />)}
      </div>
    </Frame>
  ) });

  if (s.best) {
    const b = s.best;
    const move = b.openPrice > 0 ? ((b.closePrice - b.openPrice) / b.openPrice) * (b.side === 'long' ? 1 : -1) * 100 : null;
    out.push({ key: 'best', tone: 'pos', mood: 0.8, ms: 9500, accent: true, body: (
      <Frame top={<><Kicker>Your best trade</Kicker><Big size={fit(`+$${formatCompact(b.realizedPnl)}`, 20, 100)} color={C.pos}><Count to={b.realizedPnl} format={(v) => `+$${formatCompact(v)}`} onDone={onAccent} /></Big></>}
        bottom={<>
          <TradeRow t={b} extra={move !== null ? <span className="rounded-md px-1.5 py-0.5 text-[11px] font-medium tabular-nums" style={{ background: 'rgba(33,192,122,0.12)', color: C.pos }}>{move >= 0 ? '+' : '−'}{Math.abs(move).toFixed(1)}%</span> : undefined} />
          <Line delay={1.8}>{`${b.openedAt > 0 && b.closedAt - b.openedAt >= 1000 ? `Held ${holdText(b.closedAt - b.openedAt)}, closed` : 'Closed'} ${fullDate(b.closedAt)}.`}</Line>
        </>}>
        <TradeChart trade={b} wallet={s.address} height={330} delay={0.7} />
      </Frame>
    ) });
  }

  if (s.months.some((m) => m.trades > 0)) {
    const max = Math.max(...s.months.map((m) => m.notional), 1);
    const bestM = [...s.months].sort((a, b) => b.pnl - a.pnl)[0];
    const busiest = [...s.months].sort((a, b) => b.notional - a.notional)[0];
    const green = bestM.pnl > 0;
    const star = green ? bestM : busiest;
    const monthName = (k: string) => new Date(`${k}-15`).toLocaleDateString('en-US', { month: 'long' });
    out.push({ key: 'months', tone: 'neutral', mood: 0.45, ms: 8000, body: (
      <Frame top={<><Kicker>Month by month</Kicker><Big size={huge(15, 72)}><Words text={green ? `${monthName(star.key)} was yours` : `${monthName(star.key)} was your busiest`} delay={1.6} /></Big></>}
        bottom={<Line delay={1.9}>{green ? `${signedUsd(bestM.pnl)} over ${bestM.trades} trades. Bar height is what you traded each month.` : `${usd(busiest.notional)} traded over ${busiest.trades} trades. Bar height is what you traded each month.`}</Line>}>
        <div className="flex h-[300px] items-end gap-3">
          <Fx play={s.months.map((m, k): [Sfx, number, SfxOpts] => ['pop', 0.45 + k * 0.2, { pitch: m.notional / max }])} />
          {s.months.map((m, k) => (
            <div key={m.key} className="flex h-full flex-1 flex-col items-center justify-end gap-2">
              <motion.span className="text-[12px] tabular-nums" style={{ color: m.pnl >= 0 ? C.pos : C.neg }} initial={{ opacity: 0 }} animate={{ opacity: m.trades ? 1 : 0 }} transition={{ delay: 1 + k * 0.2 }}>{m.trades ? signedUsd(m.pnl) : ''}</motion.span>
              <motion.span className="w-full rounded-t-xl" style={{ background: m.key === star.key ? C.ink : C.shades[3] }}
                initial={{ height: 0 }} animate={{ height: `${Math.max(2, (m.notional / max) * 100)}%` }} transition={{ delay: 0.4 + k * 0.2, duration: 0.9, ease: EASE }} />
              <span className="text-[13px]" style={{ color: C.ink2 }}>{m.label}</span>
            </div>
          ))}
        </div>
      </Frame>
    ) });
  }

  out.push({ key: 'shape', tone: tone(s.pnl), mood: 0.7, ms: 8500, accent: true, body: (
    <Frame top={<><Kicker>{s.shape ? 'Your season was a' : 'Your season PnL'}</Kicker>{s.shape && <Big size={huge(15, 72)}><Words text={s.shape.name} delay={0.3} /></Big>}</>}
      bottom={<>
        <Line delay={1.8}>{[s.shape?.line, s.peakPnl !== null && s.peakPnl > 0 ? `Peak at ${signedUsd(s.peakPnl)}.` : ''].filter(Boolean).join(' ')}</Line>
        {pctPnl && <Pill i={6}>{pctPnl} of traders by PnL</Pill>}
      </>}>
      <div className="space-y-4">
        {s.curve.length > 2 && <Curve points={s.curve} height={200} />}
        <Big i={3} size={fit(signedUsd(s.pnl), 18, 90)} color={s.pnl >= 0 ? C.pos : C.neg}><Count to={s.pnl} format={signedUsd} delay={1} /></Big>
      </div>
    </Frame>
  ) });

  {
    const liqs = s.liqs;
    const lost = liqs.reduce((acc, l) => acc + l.loss, 0);
    const notional = liqs.reduce((acc, l) => acc + l.value, 0);
    const byMkt = new Map<string, number>(); liqs.forEach((l) => byMkt.set(l.symbol, (byMkt.get(l.symbol) ?? 0) + 1));
    const worstMkt = [...byMkt.entries()].sort((p, q) => q[1] - p[1])[0];
    const longs = liqs.filter((l) => l.side === 'long').length;
    out.push({ key: 'survival', tone: s.liquidations ? 'neg' : 'pos', mood: 0.4, ms: s.liquidations ? Math.round(Math.max(16000, Math.min(30000, (LIQ_START + Math.min(18, Math.max(5, s.liqs.length * 0.9)) + 9) * 1000))) : 8500, body: s.liquidations === 0 ? (
      <Frame top={<><Kicker>Liquidations</Kicker><Big size={huge(34, 170)}>0</Big></>}
        bottom={<>
          <Line delay={2.6}>{`Not once. All ${s.closedTrades.toLocaleString('en-US')} of your trades closed on your terms.`}</Line>
          <StatRow items={[{ k: 'Trades', v: s.closedTrades.toLocaleString('en-US') }, { k: s.fees > 0 ? 'Rebates' : 'Fees', v: `${s.fees > 0 ? '+' : ''}${usd(Math.abs(s.fees))}`, color: s.fees > 0 ? C.pos : undefined }, { k: 'Funding', v: `${s.funding >= 0 ? '+' : '−'}${usd(s.funding)}`, color: s.funding >= 0 ? C.pos : C.neg }]} />
        </>}>
        <CleanRecord trades={s.closedTrades} />
      </Frame>
    ) : (
      <Frame top={<><Kicker>Liquidations</Kicker><Big size={huge(34, 170)}><Count to={s.liquidations} format={(v) => String(Math.round(v))} /></Big></>}
        bottom={<>
          <Line delay={1.6}>{`${s.liquidations === 1 ? 'One time' : `${s.liquidations} times`} the market won a round${worstMkt ? `, most often on ${coin(worstMkt[0])}` : ''}. You kept playing.`}</Line>
          <StatRow i={5} items={[
            { k: 'Liquidated', v: liqs.length ? usd(notional) : '—' },
            { k: 'Lost', v: liqs.length ? usd(lost) : '—', color: C.neg },
            { k: 'Long / short', v: liqs.length ? `${longs} / ${liqs.length - longs}` : '—' },
          ]} />
        </>}>
        {liqs.length > 0 ? <LiqChart liqs={liqs} /> : null}
      </Frame>
    ) });
  }

  out.push({ key: 'receipt', tone: 'neutral', mood: 0.5, ms: 9500, body: (
    <Frame top={<Kicker>Your season, itemised</Kicker>}>
      <Receipt s={s} />
    </Frame>
  ) });

  {
    const wishes = wishlist(s);
    const green = s.pnl >= 0;
    out.push({ key: 'newyear', scene: 'newyear', tone: 'neutral', mood: 0.8, ms: 16000, body: (
      <div className="flex h-full min-h-[560px] flex-col" style={{ color: XC.cream }}>
        <div className="whitespace-nowrap font-medium leading-[0.95] tracking-[-0.02em]" style={{ fontSize: huge(20, 104), textShadow: C.mode === 'light' ? '0 0 30px rgba(212,162,60,0.35)' : '0 0 30px rgba(228,185,91,0.35)' }}>
          <Fx play={[...'Happy 2027'.split('').filter((ch) => ch !== ' ').map((_, k): [Sfx, number, SfxOpts] => ['pop', 0.3 + k * 0.09, { pitch: k / 9 }]), ...wishes.map((_, k): [Sfx, number, SfxOpts] => ['check', 2.7 + k * 0.45, {}])]} />
          {'Happy 2027'.split('').map((ch, k) => (
            <motion.span key={k} className="inline-block" initial={{ y: '-0.8em', opacity: 0, rotate: k % 2 ? 8 : -8 }} animate={{ y: 0, opacity: 1, rotate: 0 }}
              transition={{ delay: 0.3 + k * 0.09, type: 'spring', stiffness: 380, damping: 14 }}>{ch === ' ' ? '\u00a0' : ch}</motion.span>
          ))}
        </div>
        <p className="mt-4 text-[19px] leading-snug" style={{ color: XC.cream2 }}>
          <Words delay={1.2} text={green ? 'You finished the year green. Next year, even bigger.' : 'This year tested you. Next year is gonna be better.'} />
        </p>
        <div className="flex flex-1 flex-col justify-center py-6">
          <motion.div {...rise(5)} className="text-[11px] uppercase tracking-[0.2em]" style={{ color: XC.cream3 }}>Your 2027 wishlist</motion.div>
          <div className="mt-3 space-y-2.5">
            {wishes.map((w, k) => (
              <motion.div key={w} className="flex items-center gap-3 rounded-xl px-4 py-3 text-[15px]" style={{ background: XC.row, border: `1px solid ${XC.line}` }}
                initial={{ opacity: 0, x: -24, rotate: -2 }} animate={{ opacity: 1, x: 0, rotate: 0 }} transition={{ delay: 2.2 + k * 0.45, type: 'spring', stiffness: 220, damping: 20 }}>
                <svg viewBox="0 0 20 20" className="h-5 w-5 shrink-0" fill="none" stroke={XC.cream} strokeWidth={1.5}>
                  <rect x="2.5" y="2.5" width="15" height="15" rx="4" opacity={0.6} />
                  <motion.path d="M6 10.5l2.6 2.6L14.5 7" strokeLinecap="round" strokeLinejoin="round" initial={{ pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ delay: 2.7 + k * 0.45, duration: 0.5 }} />
                </svg>
                <span>{w}</span>
              </motion.div>
            ))}
          </div>
        </div>
        <motion.div {...rise(8)} className="flex items-end justify-between">
          <span className="text-[15px]" style={{ color: XC.cream2 }}>Happy New Year from bulkstats. Here&apos;s to a green 2027.</span>
          <BulkMark height={20} />
        </motion.div>
      </div>
    ) });
  }
  return out;
}

// ── summary card ──────────────────────────────────────────────────────────────

function SummaryCard({ s, cardRef }: { s: WrappedStats; cardRef: React.RefObject<HTMLDivElement> }) {
  const name = s.name ?? formatAddress(s.address);
  const pct = percentile(s.volumeRank);
  const cells: [string, string, string?][] = [
    ['Volume', usd(s.volume)],
    ['Win rate', s.winRate !== null ? `${Math.round(s.winRate * 100)}%` : '—'],
    ['Liqs', String(s.liquidations), s.liquidations ? C.neg : undefined],
    ['Top market', s.markets[0] ? coin(s.markets[0].symbol) : '—'],
    ['Best trade', s.best ? signedUsd(s.best.realizedPnl) : '—', s.best ? C.pos : undefined],
    pct ? ['Rank', pct] : ['Trades', s.closedTrades.toLocaleString('en-US')],
  ];
  const cp = s.curve.length > 2 ? curvePath(s.curve, 400, 110) : null;
  const col = s.pnl >= 0 ? C.pos : C.neg;
  const q = (n: number) => `${n}cqw`; // the card is laid out on a 100-unit-wide grid
  const chip = (text: string) => <span className="rounded-full font-medium" style={{ padding: `${q(1)} ${q(2.6)}`, fontSize: q(2.7), border: `1px solid ${C.line}`, color: C.ink2 }}>{text}</span>;
  return (
    <div style={{ containerType: 'inline-size' }}>
      <div ref={cardRef} className="relative flex aspect-[4/5] w-full flex-col overflow-hidden"
        style={{ borderRadius: q(4), background: `radial-gradient(70% 45% at 88% 6%, ${C.mode === 'light' ? 'rgba(212,162,60,0.22)' : 'rgba(228,185,91,0.16)'}, transparent 70%), radial-gradient(120% 60% at 0% 100%, ${C.glow(tone(s.pnl), 0.22)}, transparent 60%), ${C.card}`, border: `1px solid ${C.line}` }}>
        {/* A huge bulkstats mark, barely there, running off the card. */}
        <img src={C.mark} alt="" aria-hidden className="pointer-events-none absolute max-w-none select-none" style={{ width: '150%', right: '-58%', top: '4%', opacity: C.mode === 'light' ? 0.06 : 0.05 }} />
        <div className="relative flex items-center justify-between" style={{ padding: `${q(6)} ${q(6)} 0` }}>
          <div className="flex min-w-0 items-center" style={{ gap: q(2.6) }}>
            <span className="block shrink-0 overflow-hidden rounded-full" style={{ width: q(8.5), height: q(8.5), boxShadow: `0 0 0 1.5px ${C.ink}` }}><Fill>{(n) => <BulkAvatar seed={s.address} size={n} round />}</Fill></span>
            <span className="truncate font-medium" style={{ fontSize: q(3.9), color: C.ink }}>{name}</span>
          </div>
          <img src={C.mark} alt="" style={{ height: q(3.8) }} />
        </div>
        <div className="relative" style={{ padding: `${q(5.5)} ${q(6)} 0` }}>
          <div className="font-medium leading-none" style={{ fontSize: q(7.5), letterSpacing: '-0.02em', color: C.ink }}>My 2026 on BULK</div>
          <div className="uppercase" style={{ marginTop: q(4), fontSize: q(2.6), letterSpacing: '0.2em', color: C.ink3 }}>PnL for the year</div>
          <div className="font-medium leading-none tabular-nums" style={{ marginTop: q(1.2), fontSize: q(11), letterSpacing: '-0.02em', color: col }}>{signedUsd(s.pnl)}</div>
          <div className="flex flex-wrap" style={{ marginTop: q(3), gap: q(1.4) }}>{s.accounts > 1 && chip(`All ${s.accounts} accounts`)}{chip(s.club.name)}{s.shape && chip(s.shape.name)}</div>
        </div>
        <div className="mt-auto">
          {cp && (
            <svg viewBox="0 0 400 110" preserveAspectRatio="none" className="block w-full" style={{ height: q(23) }}>
              <defs><linearGradient id="wr-sf" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stopColor={col} stopOpacity="0.3" /><stop offset="1" stopColor={col} stopOpacity="0" /></linearGradient></defs>
              <path d={`${cp.d} L400,110 L0,110 Z`} fill="url(#wr-sf)" />
              <path d={cp.d} fill="none" stroke={col} strokeWidth={2} vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
            </svg>
          )}
        </div>
        <div className="relative grid grid-cols-3" style={{ padding: `${q(4.5)} ${q(4)} ${q(5)}`, rowGap: q(4.5), columnGap: q(3) }}>
          {cells.map(([k, v, color]) => (
            <div key={k} className="min-w-0 text-center">
              <div className="truncate" style={{ fontSize: q(2.7), color: C.ink3 }}>{k}</div>
              <div className="truncate font-medium leading-tight tabular-nums" style={{ marginTop: q(0.8), fontSize: q(5), letterSpacing: '-0.01em', color: color ?? C.ink }}>{v}</div>
            </div>
          ))}
        </div>
        <div className="flex items-center justify-between border-t" style={{ padding: `${q(2.8)} ${q(6)}`, fontSize: q(2.6), borderColor: C.line, color: C.ink3 }}>
          <span style={{ color: C.ink2 }}>Happy 2027</span>
          <span>bulkstats.com/wrapped</span>
        </div>
      </div>
    </div>
  );
}

// ── the player ────────────────────────────────────────────────────────────────

export type Portfolio = { size: number; all: boolean; toggle: () => void } | null;

export function WrappedStory({ stats, portfolio = null }: { stats: WrappedStats; portfolio?: Portfolio }) {
  const music = useRef<WrappedMusic | null>(null);
  const [theme, setTheme] = useState<'dark' | 'light'>('dark');
  C = theme === 'light' ? LIGHT : DARK;
  XC = theme === 'light' ? XC_LIGHT : XC_DARK;
  const [sound, setSound] = useState(true);
  const [started, setStarted] = useState(false);
  const [starting, setStarting] = useState(false);
  const cardEl = useRef<HTMLDivElement>(null);
  const [replay, setReplay] = useState(0);
  // Slide video export (see lib/slideExport): progress 0..1 per phase while it runs.
  const [exporting, setExporting] = useState<{ p: number } | null>(null);
  const [canExport, setCanExport] = useState(false);
  useEffect(() => { setCanExport(typeof MediaRecorder !== 'undefined' && typeof HTMLCanvasElement.prototype.captureStream === 'function'); }, []);
  // Big screens (2K/4K): the story scales up as one piece instead of sitting small in the middle.
  const [zoom, setZoom] = useState(1);
  useEffect(() => {
    const fit = () => setZoom(window.innerWidth < 640 ? 1 : Math.max(1, Math.min((window.innerHeight * 0.92) / 860, (window.innerWidth - 48) / 480)));
    fit(); window.addEventListener('resize', fit); return () => window.removeEventListener('resize', fit);
  }, []);
  const accent = useCallback(() => music.current?.accent(true), []);
  const slides = useMemo(() => slidesFor(stats, accent), [stats, accent, theme]); // eslint-disable-line react-hooks/exhaustive-deps
  const total = slides.length + 2; // intro + slides + summary
  const [i, setI] = useState(0);
  const [paused, setPaused] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [busy, setBusy] = useState(false);
  const cardRef = useRef<HTMLDivElement>(null);
  const onIntro = i === 0, onSummary = i === total - 1;
  const slide = !onIntro && !onSummary ? slides[i - 1] : null;

  useEffect(() => {
    try { setSound(localStorage.getItem(SOUND_KEY) !== 'off'); } catch { /* ignore */ }
    setTheme(document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark');
  }, []);
  useEffect(() => () => { music.current?.dispose(); FX = null; }, []);

  const begin = async (withSound: boolean) => {
    setSound(withSound);
    try { localStorage.setItem(SOUND_KEY, withSound ? 'on' : 'off'); } catch { /* ignore */ }
    if (withSound) {
      music.current ??= new WrappedMusic(); await music.current.start(); FX = music.current; music.current.newScene();
      // The intro gets its song, and waits: the user starts the story when they're ready.
      void music.current.playClip(INTRO_SONG);
      setStarting(true);
      return;
    }
    setStarted(true); setI(1); setElapsed(0);
  };
  const go1 = () => { setStarting(false); FX?.sfx('whoosh', 0, { dur: 0.45, vol: 0.6 }); setStarted(true); setI(1); setElapsed(0); };
  const toggleSound = async () => {
    const next = !sound; setSound(next);
    try { localStorage.setItem(SOUND_KEY, next ? 'on' : 'off'); } catch { /* ignore */ }
    if (next) { music.current ??= new WrappedMusic(); await music.current.start(); FX = music.current; syncClip(true); } else { music.current?.stop(); FX = null; }
  };

  // Each slide has its own song, played over the soundtrack (which ducks under it); leaving the
  // slide or turning the sound off fades it out. Clips are cut in public/wrapped/ from the song's
  // chosen start (see the note beside each).
  const songFor = useCallback((key: string | undefined, summary: boolean): string | null => {
    if (summary) return '/wrapped/summary.mp3';                 // Ice Cube, You Know How We Do It, from 0:06
    switch (key) {
      case 'first': return '/wrapped/first.mp3';                // Buckshot & Fakemink, Fever, from 0:00
      case 'joined': return '/wrapped/joined.mp3';              // The Police, Every Breath You Take, from 2:58
      case 'volume': return '/wrapped/volume.mp3';              // Kendrick Lamar, Money Trees, from 3:55
      case 'markets': return '/wrapped/markets.mp3';            // Manu Chao, Me Gustas Tu, from 0:20
      case 'city': return '/wrapped/city.mp3';                  // World Hold On, Children of the Sky, from 2:25
      case 'club': return '/wrapped/club.mp3';                  // Chris Isaak, Wicked Game, from 0:00
      case 'best': return '/wrapped/best.mp3';                  // Sade, Smooth Operator, from 1:08
      case 'months': return '/wrapped/months.mp3';              // Santigold, Disparate Youth, from 4:15
      // "Your season was": a down year gets Boys Don't Cry (from 0:40), a green one Flashing Lights (from 0:24).
      case 'shape': return stats.pnl < 0 ? '/wrapped/season-red.mp3' : '/wrapped/season-green.mp3';
      // Liquidated: its own song; never liquidated: What a Wonderful World, from 0:00.
      case 'survival': return stats.liquidations > 0 ? '/wrapped/liq.mp3' : '/wrapped/noliq.mp3';
      case 'receipt': return '/wrapped/receipt.mp3';            // Make You Whole (radio edit), from 0:00
      case 'newyear': return '/wrapped/newyear.mp3';            // ABBA, Happy New Year, from 0:46
      default: return null;
    }
  }, [stats.pnl, stats.liquidations]);
  const INTRO_SONG = '/wrapped/intro.mp3';                      // Dire Straits, Sultans of Swing, from 0:00
  const slideKey = slide?.key;
  const syncClip = useCallback((on: boolean) => {
    const m = music.current; if (!m) return;
    const url = on ? songFor(slideKey, onSummary) : null;
    if (url) void m.playClip(url, slideKey === 'city' && !onSummary ? 0.4 : undefined); // the city song runs loud, so it plays quieter
    else if (!(on && onIntro)) m.stopClip();
  }, [slideKey, onSummary, onIntro, songFor]);
  useEffect(() => { syncClip(sound); }, [i, sound]); // eslint-disable-line react-hooks/exhaustive-deps

  // The music follows the story: brighter on big reveals, a bell when one lands.
  useEffect(() => {
    if (!music.current) return;
    music.current.mood(slide ? slide.mood : onSummary ? 0.65 : 0.15);
    music.current.festive(false); // sleigh bells were for BULKmas; New Year keeps the groove clean
    if (slide?.accent) { const t = window.setTimeout(() => music.current?.accent(true), 900); return () => window.clearTimeout(t); }
  }, [i]); // eslint-disable-line react-hooks/exhaustive-deps

  // Every slide change starts a fresh sound scene (cutting the last slide's
  // effects) before the new slide mounts and schedules its own.
  const go = useCallback((d: number) => {
    setI((x) => {
      const n = Math.max(started ? 1 : 0, Math.min(total - 1, x + d));
      if (n !== x) { music.current?.newScene(); FX?.sfx('whoosh', 0, { dur: 0.35, vol: 0.5 }); }
      return n;
    });
    setElapsed(0);
  }, [total, started]);

  // Auto-advance; the intro and summary wait.
  useEffect(() => {
    if (paused || !slide) return;
    let last = performance.now(), raf = 0;
    const tick = (now: number) => {
      setElapsed((e) => { const n = e + (now - last); if (n >= slide.ms) { go(1); return 0; } return n; });
      last = now; raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [paused, slide, go]);

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === 'INPUT') return;
      if (!started) { if (e.key === 'Enter' || e.key === 'ArrowRight') void begin(sound); return; }
      if (e.key === 'ArrowRight') go(1);
      else if (e.key === 'ArrowLeft') go(-1);
      else if (e.key === ' ') { e.preventDefault(); setPaused((p) => !p); }
      else if (e.key === 'm') void toggleSound();
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [go, started, sound]); // eslint-disable-line react-hooks/exhaustive-deps

  const download = async () => {
    if (!cardRef.current) return;
    setBusy(true);
    try {
      const url = await toPng(cardRef.current, { pixelRatio: 1080 / cardRef.current.offsetWidth, cacheBust: true });
      const a = document.createElement('a'); a.href = url; a.download = `bulk-wrapped-${stats.address.slice(0, 6)}.png`; a.click();
    } finally { setBusy(false); }
  };
  const shareText = `My BULK Wrapped: ${usd(stats.volume)} traded${stats.markets[0] ? `, mostly ${coin(stats.markets[0].symbol)}` : ''}. ${stats.club.name}${stats.shape ? `, a ${stats.shape.name} season` : ''}.`;
  // Always the public site (a share from localhost or a preview deploy used to post that address).
  const shareUrl = `https://www.bulkstats.com/wrapped/${stats.address}${stats.accounts > 1 ? '?all=1' : ''}`;

  // Hold to pause, tap the left third to go back, anywhere else to go on.
  const down = useRef<{ t: number; x: number } | null>(null);
  const onDown = (e: React.PointerEvent) => { down.current = { t: Date.now(), x: e.clientX }; setPaused(true); };
  const onUp = (e: React.PointerEvent) => {
    const d = down.current; down.current = null; setPaused(false);
    if (!d || Date.now() - d.t > 350) return;
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    go(e.clientX - r.left < r.width / 3 ? -1 : 1);
  };

  const t: Tone = slide ? slide.tone : onSummary ? tone(stats.pnl) : 'neutral';
  const xmas = slide?.scene === 'newyear'; // the night scene: cream chrome over the dark backdrop
  const chrome = xmas ? XC.cream2 : C.ink2;
  const blur = () => (document.activeElement as HTMLElement | null)?.blur();

  // Save the current slide as a video with its song: replayed on a controlled clock and drawn
  // frame by frame, like "Save image" (no screen recording, no permission prompt).
  // Pausing the story pauses its song too (and unpausing carries on where it stopped).
  useEffect(() => { if (!exporting) music.current?.hold(paused); }, [paused, exporting]);

  const saveSlideVideo = async () => {
    if (exporting || (!slide && !onSummary) || !cardEl.current) return;
    const key = slide?.key ?? 'summary';
    const wasPaused = paused;
    setPaused(true);
    music.current?.stopClip(0.2);
    const fx = FX; FX = null; // sound effects stay out of the export (and off the speakers while it runs)
    setExporting({ p: 0 });
    try {
      const out = await exportSlideVideo({
        node: cardEl.current,
        ms: (slide ? slide.ms : 8000) - 300,
        restart: () => { setElapsed(0); setReplay((n) => n + 1); },
        filter: (n) => !n.dataset?.exportHide,
        song: songFor(slide?.key, onSummary),
        songVolume: slide?.key === 'city' ? 0.4 : 0.7,
        onProgress: (p) => setExporting({ p }),
      });
      if (out) {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(out.blob);
        a.download = `bulk-wrapped-${key}.${out.ext}`;
        a.click();
        window.setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
      }
    } finally {
      FX = fx;
      setExporting(null);
      setPaused(wasPaused);
      setElapsed(0); setReplay((n) => n + 1);
      syncClip(sound);
    }
  };
  const iconBtn = 'flex h-8 w-8 items-center justify-center rounded-full outline-none transition-colors focus-visible:ring-1 focus-visible:ring-current';

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center" style={{ background: C.stage }}>
      <motion.div className="pointer-events-none absolute inset-0" animate={{ background: `radial-gradient(60% 50% at 50% 40%, ${C.glow(t, 0.18)}, transparent 70%)` }} transition={{ duration: 1.2 }} />
      <div className="w-full sm:w-auto" style={{ zoom }}>
      <div ref={cardEl} className="relative flex h-[100dvh] w-full flex-col overflow-hidden sm:h-[min(92dvh,860px)] sm:w-[min(100vw,480px)] sm:rounded-[28px]"
        style={{ background: C.card, border: `1px solid ${C.line}`, boxShadow: C.mode === 'light' ? '0 30px 80px rgba(84,74,76,0.18)' : '0 30px 80px rgba(0,0,0,0.5)' }}>
        <Backdrop t={t} />
        <AnimatePresence>{xmas && <NewYearBackdrop key="newyear" />}</AnimatePresence>
        <div data-export-hide="1" className="relative z-10 flex gap-1 px-4 pt-4">
          {Array.from({ length: total - 1 }, (_, k0) => { const k = k0 + 1; return (
            <span key={k} className="h-[3px] flex-1 overflow-hidden rounded-full" style={{ background: xmas ? XC.line : C.line }}>
              <span className="block h-full rounded-full" style={{ background: xmas ? XC.cream : C.ink, width: k < i ? '100%' : k === i ? (onSummary ? '100%' : `${slide ? (elapsed / slide.ms) * 100 : 0}%`) : '0%' }} />
            </span>
          ); })}
        </div>
        <div data-export-hide="1" className="relative z-10 flex items-center justify-between px-4 pt-3">
          <div className="flex items-center gap-2 text-[13px]" style={{ color: chrome }}>
            <span className="flex h-6 w-6 overflow-hidden rounded-full"><BulkAvatar seed={stats.address} size={24} round /></span>
            {stats.name ?? formatAddress(stats.address)}
          </div>
          <div className="flex items-center gap-1" style={{ color: chrome }}>
            {canExport && started && (slide || onSummary) && <button type="button" onClick={() => { void saveSlideVideo(); blur(); }} disabled={!!exporting} aria-label="Download this slide as a video" title="Download this slide as a video, with its song" className={iconBtn}><Download className="h-4 w-4" /></button>}
            <button type="button" onClick={() => { setTheme((x) => (x === 'dark' ? 'light' : 'dark')); blur(); }} aria-label="Switch theme" className={iconBtn}>{theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}</button>
            {started && <button type="button" onClick={() => { void toggleSound(); blur(); }} aria-label={sound ? 'Mute' : 'Sound on'} className={iconBtn}>{sound ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4" />}</button>}
            {slide && <button type="button" onClick={() => { setPaused((p) => !p); blur(); }} aria-label={paused ? 'Play' : 'Pause'} className={iconBtn}>{paused ? <Play className="h-4 w-4" /> : <Pause className="h-4 w-4" />}</button>}
            <Link href={`/wallet/${stats.address}`} aria-label="Close" className={iconBtn}><X className="h-4 w-4" /></Link>
          </div>
        </div>

        <div className="relative z-10 min-h-0 flex-1 select-none overflow-y-auto px-7 pb-7 pt-6" style={{ containerType: 'inline-size' }} onPointerDown={slide ? onDown : undefined} onPointerUp={slide ? onUp : undefined} onPointerCancel={() => setPaused(false)}>
          <AnimatePresence mode="wait">
            <motion.div key={`${onIntro ? 'intro' : onSummary ? 'summary' : slide!.key}-${theme}-${replay}`} className="h-full"
              initial={LITE ? { opacity: 0, scale: 1.03 } : { opacity: 0, scale: 1.04, filter: 'blur(14px)' }} animate={LITE ? { opacity: 1, scale: 1 } : { opacity: 1, scale: 1, filter: 'blur(0px)' }}
              exit={LITE ? { opacity: 0, scale: 0.98, transition: { duration: 0.25 } } : { opacity: 0, scale: 0.97, filter: 'blur(10px)', transition: { duration: 0.25 } }} transition={{ duration: 0.55, ease: EASE }}>
              {onIntro ? (
                <div className="flex h-full flex-col justify-between">
                  <div />
                  <div className="space-y-5">
                    <div className="font-medium leading-[0.95] tracking-[-0.03em]" style={{ color: C.ink, fontSize: huge(26, 130) }}>
                      <Words text="Wrapped" delay={0.2} />
                    </div>
                    <Line delay={0.8}>{stats.accounts > 1
                      ? `${stats.name ?? formatAddress(stats.address)}, this is your whole portfolio on BULK: ${stats.accounts} accounts added up, every trade from mainnet day one to the end of 2026.`
                      : `${stats.name ?? formatAddress(stats.address)}, this is your season on BULK. Every trade, from mainnet day one to the end of 2026.`}</Line>
                    {portfolio && !starting && (
                      <motion.div {...rise(3)} className="inline-flex rounded-full p-1 text-[13px]" style={{ background: C.raise, border: `1px solid ${C.line}` }}>
                        {[{ on: !portfolio.all, label: 'This account' }, { on: portfolio.all, label: `All ${portfolio.size} accounts` }].map((o) => (
                          <button key={o.label} type="button" onClick={() => { if (!o.on) portfolio.toggle(); }} className="rounded-full px-3.5 py-1.5 font-medium transition-colors"
                            style={{ background: o.on ? C.chrome : 'transparent', color: o.on ? C.chromeText : C.ink2 }}>{o.label}</button>
                        ))}
                      </motion.div>
                    )}
                  </div>
                  {starting ? (
                    <motion.div {...rise(0)} className="space-y-3">
                      <button type="button" onClick={go1} className="flex h-12 w-full items-center justify-center gap-2 rounded-full text-[15px] font-medium" style={{ background: C.chrome, color: C.chromeText }}>
                        <Play className="h-4 w-4" />Start my 2026
                      </button>
                      <div className="h-10 text-center text-[13px] leading-10" style={{ color: C.ink3 }}>Take your time, the music&apos;s on</div>
                    </motion.div>
                  ) : (
                  <motion.div {...rise(5)} className="space-y-3">
                    <button type="button" onClick={() => void begin(true)} className="flex h-12 w-full items-center justify-center gap-2 rounded-full text-[15px] font-medium" style={{ background: C.chrome, color: C.chromeText }}><Volume2 className="h-4 w-4" />Play with sound</button>
                    <button type="button" onClick={() => void begin(false)} className="h-10 w-full text-[13px]" style={{ color: C.ink3 }}>Play without sound</button>
                  </motion.div>
                  )}
                </div>
              ) : onSummary ? (
                <div className="flex h-full flex-col justify-center gap-4">
                  <motion.div initial={{ y: 40, rotate: -2, opacity: 0 }} animate={{ y: 0, rotate: 0, opacity: 1 }} transition={{ delay: 0.15, type: 'spring', stiffness: 160, damping: 18 }}>
                    <Fx play={[['thud', 0.25, { pitch: 0.3, vol: 0.5 }], ['ding', 0.4, { pitch: 0.7 }]]} />
                    <SummaryCard s={stats} cardRef={cardRef} />
                  </motion.div>
                  <div className="flex items-center gap-2">
                    <button type="button" onClick={download} disabled={busy} className="flex h-11 flex-1 items-center justify-center gap-2 rounded-full text-[14px] font-medium disabled:opacity-60" style={{ background: C.chrome, color: C.chromeText }}><Download className="h-4 w-4" />{busy ? 'Saving…' : 'Save image'}</button>
                    <a href={`https://x.com/intent/post?text=${encodeURIComponent(shareText)}&url=${encodeURIComponent(shareUrl)}`} target="_blank" rel="noopener" className="flex h-11 flex-1 items-center justify-center rounded-full text-[14px]" style={{ border: `1px solid ${C.line}`, color: C.ink }}>Post on X</a>
                    <button type="button" onClick={() => { music.current?.newScene(); setI(1); setElapsed(0); }} aria-label="Watch again" className="flex h-11 w-11 items-center justify-center rounded-full" style={{ border: `1px solid ${C.line}`, color: C.ink2 }}><RotateCcw className="h-4 w-4" /></button>
                  </div>
                </div>
              ) : slide!.body}
            </motion.div>
          </AnimatePresence>
        </div>
      </div>
      </div>
      {exporting && (
        // Covers the story while the video is drawn frame by frame underneath (that stepping
        // is what ends up in the file, not something to watch).
        <div className="fixed inset-0 z-[80] flex items-center justify-center px-6" style={{ background: C.stage }}>
          <div className="w-full max-w-[320px] text-center">
            <div className="text-[18px] font-medium" style={{ color: C.ink }}>Making your video</div>
            <div className="mt-1 text-[13px]" style={{ color: C.ink3 }}>{slide ? 'This slide, with its song' : 'Your card, with its song'}</div>
            <div className="mt-5 h-1.5 overflow-hidden rounded-full" style={{ background: C.line }}>
              <div className="h-full rounded-full transition-[width] duration-200" style={{ width: `${exporting.p * 100}%`, background: C.ink }} />
            </div>
            <div className="mt-2 text-[12px] tabular-nums" style={{ color: C.ink3 }}>{Math.round(exporting.p * 100)}%</div>
          </div>
        </div>
      )}
    </div>
  );
}
