'use client';

// Workspace state, shared site-wide: floating windows (charts, the basket, more
// later) and the basket itself. Kept in a tiny external store so windows survive
// page navigation, saved per viewer so a reload brings them back, and synced
// through storage so a popped-out window on another monitor stays in step.

import { useSyncExternalStore } from 'react';
import type { Side } from '@/lib/portfolioMargin';

export interface BasketLeg { coin: string; side: Side; weight: number }
export type WinKind = 'chart' | 'basket' | 'book' | 'wallet' | 'pair' | 'calc' | 'tape' | 'funding' | 'depth' | 'walls' | 'regime';
export interface Win {
  id: string;
  kind: WinKind;
  coin?: string;
  interval: string;
  x: number; y: number; w: number; h: number;
  z: number;
  min: boolean;
  max: boolean;
  /** Open in its own browser window (another monitor), so hidden here. */
  popped?: boolean;
  /** Chart windows: the market's order book is attached on the right, inside the window. */
  book?: boolean;
  /** Chart windows: the market's depth meter is attached on the right (shares the side panel with the book). */
  depth?: boolean;
  /** Pair chart: the second market (the line is coin / coin2). */
  coin2?: string;
  /** Wallet watch: the wallet shown. */
  address?: string;
}

/** Default sizes for the tool windows. */
const TOOL_SIZE: Record<Exclude<WinKind, 'chart' | 'basket' | 'book'>, [number, number]> = {
  wallet: [440, 640], pair: [560, 380], calc: [360, 520], tape: [500, 560], funding: [420, 560],
  depth: [400, 520], walls: [480, 580], regime: [440, 600],
};
export interface DockState {
  windows: Win[];
  /** The basket: exactly the markets with an open chart (closing a chart drops it). */
  legs: BasketLeg[];
  /** Basket size in USD notional, split across legs by weight. */
  size: number;
  leverage: number;
  autoBalance: boolean;
}

export const MAX_LEGS = 6;
/** Width an attached order book adds to its chart window. */
export const BOOK_W = 252;
const BOOK_FLOAT_W = 268;
export const MAX_WINDOWS = MAX_LEGS + 1; // every chart plus the basket
const KEY = 'bulkstats-workspace';
const INITIAL: DockState = { windows: [], legs: [], size: 10_000, leverage: 5, autoBalance: true };

let state: DockState = INITIAL;
let loaded = false;
const subs = new Set<() => void>();
const notify = () => subs.forEach((f) => f());

function read(): DockState | null {
  try { const raw = localStorage.getItem(KEY); return raw ? { ...INITIAL, ...JSON.parse(raw) } : null; } catch { return null; }
}

function load() {
  if (loaded || typeof window === 'undefined') return;
  loaded = true;
  const saved = read();
  state = saved ? { ...saved, legs: syncLegs(saved.windows, saved.legs, saved.autoBalance) } : INITIAL;
  // Popped-out windows (another browser window, maybe another monitor) share this
  // state through storage: a change in one shows in the others.
  window.addEventListener('storage', (e) => {
    if (e.key !== KEY) return;
    const next = read();
    if (next) { state = { ...next, legs: syncLegs(next.windows, next.legs, next.autoBalance) }; notify(); }
  });
}

function set(next: Partial<DockState> | ((s: DockState) => Partial<DockState>)) {
  load();
  state = { ...state, ...(typeof next === 'function' ? next(state) : next) };
  try { localStorage.setItem(KEY, JSON.stringify(state)); } catch { /* ignore */ }
  notify();
}

export function useDock(): DockState {
  return useSyncExternalStore(
    (f) => { subs.add(f); return () => subs.delete(f); },
    () => { load(); return state; },
    () => INITIAL,
  );
}

const round1 = (n: number) => Math.round(n * 10) / 10;

/** Equal weights, longs and shorts together summing to 100. */
function balanced(legs: BasketLeg[]): BasketLeg[] {
  if (!legs.length) return legs;
  const w = round1(100 / legs.length);
  return legs.map((l, i) => ({ ...l, weight: i === legs.length - 1 ? round1(100 - w * (legs.length - 1)) : w }));
}

const topZ = (ws: Win[]) => ws.reduce((m, w) => Math.max(m, w.z), 0);

/** Where a new window lands: the first free spot in a left-to-right, top-to-bottom
 *  sweep with a gap between windows, so open charts sit side by side (and the
 *  basket link between them shows). Cascades only when the screen is full. */
function placement(ws: Win[], w: number, h: number) {
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
  const open = ws.filter((x) => !x.min && !x.max);
  const GAP = 48;
  const free = (x: number, y: number) => open.every((o) => x + w + GAP / 2 <= o.x || o.x + o.w + GAP / 2 <= x || y + h + GAP / 2 <= o.y || o.y + o.h + GAP / 2 <= y);
  for (let y = 76; y + h <= vh - 8; y += 40) {
    for (let x = Math.min(240, vw - w - 8); x + w <= vw - 8; x += 40) if (free(x, y)) return { x, y };
  }
  const k = open.length;
  return { x: Math.max(8, Math.min(vw - w - 8, 240 + k * 32)), y: Math.max(64, Math.min(vh - h - 8, 90 + k * 32)) };
}

/** The basket follows the open charts: legs without a chart go, charts without a leg join (long). */
function syncLegs(ws: Win[], legs: BasketLeg[], auto: boolean): BasketLeg[] {
  const charts = ws.filter((w) => w.kind === 'chart' && w.coin).map((w) => w.coin as string);
  let next = legs.filter((l) => charts.includes(l.coin));
  for (const c of charts) if (!next.some((l) => l.coin === c)) next = [...next, { coin: c, side: 'long', weight: 0 }];
  const changed = next.length !== legs.length || next.some((l, i) => l.coin !== legs[i]?.coin);
  return changed && (auto || next.some((l) => l.weight === 0)) ? balanced(next) : next;
}

function addLeg(legs: BasketLeg[], coin: string, side: Side, auto: boolean): BasketLeg[] {
  if (legs.some((l) => l.coin === coin) || legs.length >= MAX_LEGS) return legs;
  const next = [...legs, { coin, side, weight: 0 }];
  return auto || legs.length === 0 ? balanced(next) : next;
}

const patchWin = (id: string, p: Partial<Win>) => set((s) => ({ windows: s.windows.map((w) => (w.id === id ? { ...w, ...p } : w)) }));

export const dock = {
  /** Open a coin's chart window (it also joins the basket). Already open: bring it forward. */
  openChart(coin: string, side: Side = 'long') {
    const c = coin.replace(/-USD$/i, '').toUpperCase();
    set((s) => {
      const have = s.windows.find((w) => w.kind === 'chart' && w.coin === c);
      if (have) return { windows: s.windows.map((w) => (w.id === have.id ? { ...w, min: false, z: topZ(s.windows) + 1 } : w)) };
      if (s.windows.filter((w) => w.kind === 'chart').length >= MAX_LEGS) return {};
      const w = 560; const h = 360;
      const ws: Win[] = [...s.windows, { id: `chart-${c}`, kind: 'chart', coin: c, interval: '1h', ...placement(s.windows, w, h), w, h, z: topZ(s.windows) + 1, min: false, max: false }];
      return { legs: addLeg(s.legs, c, side, s.autoBalance), windows: ws };
    });
  },
  openBasket() {
    set((s) => {
      const have = s.windows.find((w) => w.kind === 'basket');
      if (have) return { windows: s.windows.map((w) => (w.id === have.id ? { ...w, min: false, z: topZ(s.windows) + 1 } : w)) };
      const w = 380; const h = Math.min(640, (typeof window !== 'undefined' ? window.innerHeight : 800) - 90);
      return { windows: [...s.windows, { id: 'basket', kind: 'basket', interval: '1h', ...placement(s.windows, w, h), w, h, z: topZ(s.windows) + 1, min: false, max: false }] };
    });
  },
  close: (id: string) => set((s) => {
    const windows = s.windows.filter((w) => w.id !== id);
    return { windows, legs: syncLegs(windows, s.legs, s.autoBalance) };
  }),
  closeAll: () => set({ windows: [], legs: [] }),
  /** Moved into its own browser window: hide it here, keep it in the basket. */
  popOut: (id: string) => patchWin(id, { popped: true }),
  /** Its browser window closed: it comes back here, minimised. */
  unpop: (id: string) => patchWin(id, { popped: false, min: true }),
  focus: (id: string) => set((s) => {
    const top = topZ(s.windows);
    const w = s.windows.find((x) => x.id === id);
    return w && w.z === top ? {} : { windows: s.windows.map((x) => (x.id === id ? { ...x, z: top + 1 } : x)) };
  }),
  minimize: (id: string, min = true) => set((s) => ({ windows: s.windows.map((w) => (w.id === id ? { ...w, min, z: min ? w.z : topZ(s.windows) + 1 } : w)) })),
  toggleMax: (id: string) => set((s) => ({ windows: s.windows.map((w) => (w.id === id ? { ...w, max: !w.max, z: topZ(s.windows) + 1 } : w)) })),
  move: (id: string, x: number, y: number) => patchWin(id, { x, y }),
  resize: (id: string, w: number, h: number) => patchWin(id, { w, h }),
  setWinInterval: (id: string, interval: string) => patchWin(id, { interval }),

  // Tools (wallet watch, pair chart, calculator, live tape, funding board)
  /** Open a tool window; one per kind (+ market or wallet), so asking again brings it forward. */
  openTool(kind: Exclude<WinKind, 'chart' | 'basket' | 'book'>, opts: { coin?: string; coin2?: string; address?: string } = {}) {
    const id = kind === 'pair' ? `pair-${opts.coin}-${opts.coin2}` : kind === 'wallet' ? `wallet-${opts.address ?? 'new'}` : kind === 'depth' ? `depth-${opts.coin ?? 'BTC'}` : kind;
    set((s) => {
      const have = s.windows.find((w) => w.id === id);
      if (have) return { windows: s.windows.map((w) => (w.id === id ? { ...w, min: false, z: topZ(s.windows) + 1 } : w)) };
      const [w, h0] = TOOL_SIZE[kind];
      const h = Math.min(h0, (typeof window !== 'undefined' ? window.innerHeight : 800) - 90);
      return { windows: [...s.windows, { id, kind, coin: opts.coin, coin2: opts.coin2, address: opts.address, interval: '1h', ...placement(s.windows, w, h), w, h, z: topZ(s.windows) + 1, min: false, max: false }] };
    });
  },
  /** Change what a tool window shows (pair markets, watched wallet...). */
  patchTool: (id: string, p: Partial<Pick<Win, 'coin' | 'coin2' | 'address'>>) => patchWin(id, p),

  // Order books
  /** Show or hide the book attached to a chart. A floating book of the same market snaps in. */
  toggleBook: (chartId: string) => set((s) => {
    const c = s.windows.find((w) => w.id === chartId);
    if (!c || c.kind !== 'chart') return {};
    if (c.book) return { windows: s.windows.map((w) => (w.id === chartId ? { ...w, book: false, w: w.depth ? w.w : Math.max(300, w.w - BOOK_W) } : w)) };
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const grow = c.depth ? c.w : Math.min(c.w + BOOK_W, vw - 16);
    return {
      windows: s.windows
        .filter((w) => !(w.kind === 'book' && w.coin === c.coin))
        .map((w) => (w.id === chartId ? { ...w, book: true, w: grow, x: Math.min(w.x, vw - grow - 8) } : w)),
    };
  }),
  /** Pull a chart's book out into its own window, right next to the chart. */
  detachBook: (chartId: string) => set((s) => {
    const c = s.windows.find((w) => w.id === chartId);
    if (!c || !c.book || !c.coin) return {};
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const cw = Math.max(300, c.w - BOOK_W);
    const x = c.x + cw + 12 + BOOK_FLOAT_W <= vw - 8 ? c.x + cw + 12 : Math.max(8, c.x + cw - BOOK_FLOAT_W - 24);
    const book: Win = { id: `book-${c.coin}`, kind: 'book', coin: c.coin, interval: c.interval, x, y: c.y + (x < c.x + cw ? 24 : 0), w: BOOK_FLOAT_W, h: c.h, z: topZ(s.windows) + 1, min: false, max: false };
    return { windows: [...s.windows.filter((w) => w.id !== book.id).map((w) => (w.id === chartId ? { ...w, book: false, w: w.depth ? w.w : cw } : w)), book] };
  }),
  /** Snap a floating book back into its market's chart (opening the chart if needed). */
  attachBook: (bookId: string) => {
    const b = state.windows.find((w) => w.id === bookId);
    if (!b?.coin) return;
    if (!state.windows.some((w) => w.kind === 'chart' && w.coin === b.coin)) dock.openChart(b.coin);
    const c = state.windows.find((w) => w.kind === 'chart' && w.coin === b.coin);
    if (c && !c.book) dock.toggleBook(c.id);
    else set((s) => ({ windows: s.windows.filter((w) => w.id !== bookId) }));
  },
  // Depth meters
  /** Show or hide the depth meter in a chart's side panel. A floating meter of the same market snaps in. */
  toggleDepth: (chartId: string) => set((s) => {
    const c = s.windows.find((w) => w.id === chartId);
    if (!c || c.kind !== 'chart') return {};
    if (c.depth) return { windows: s.windows.map((w) => (w.id === chartId ? { ...w, depth: false, w: w.book ? w.w : Math.max(300, w.w - BOOK_W) } : w)) };
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const grow = c.book ? c.w : Math.min(c.w + BOOK_W, vw - 16);
    return {
      windows: s.windows
        .filter((w) => !(w.kind === 'depth' && w.coin === c.coin))
        // Tall enough for the whole meter, depth curve included.
        .map((w) => {
          if (w.id !== chartId) return w;
          const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
          const h = Math.min(Math.max(w.h, 560), vh - 96);
          return { ...w, depth: true, w: grow, h, x: Math.min(w.x, vw - grow - 8), y: Math.min(w.y, Math.max(72, vh - h - 16)) };
        }),
    };
  }),
  /** Pull a chart's depth meter out into its own window, next to the chart. */
  detachDepth: (chartId: string) => {
    const c = state.windows.find((w) => w.id === chartId);
    if (!c?.depth || !c.coin) return;
    dock.toggleDepth(chartId);
    dock.openTool('depth', { coin: c.coin });
  },
  /** Snap a floating depth meter into its market's chart (opening the chart if needed). */
  attachDepth: (winId: string) => {
    const d = state.windows.find((w) => w.id === winId);
    if (!d?.coin) return;
    if (!state.windows.some((w) => w.kind === 'chart' && w.coin === d.coin)) dock.openChart(d.coin);
    const c = state.windows.find((w) => w.kind === 'chart' && w.coin === d.coin);
    if (c && !c.depth) dock.toggleDepth(c.id);
    else set((s) => ({ windows: s.windows.filter((w) => w.id !== winId) }));
  },

  /** Open a market's book on its own (from the "+" menu). */
  openBook(coin: string) {
    const c = coin.replace(/-USD$/i, '').toUpperCase();
    set((s) => {
      const attached = s.windows.find((w) => w.kind === 'chart' && w.coin === c && w.book);
      const have = attached ?? s.windows.find((w) => w.kind === 'book' && w.coin === c);
      if (have) return { windows: s.windows.map((w) => (w.id === have.id ? { ...w, min: false, z: topZ(s.windows) + 1 } : w)) };
      const h = Math.min(560, (typeof window !== 'undefined' ? window.innerHeight : 800) - 100);
      return { windows: [...s.windows, { id: `book-${c}`, kind: 'book', coin: c, interval: '1h', ...placement(s.windows, BOOK_FLOAT_W, h), w: BOOK_FLOAT_W, h, z: topZ(s.windows) + 1, min: false, max: false }] };
    });
  },

  // Basket
  /** Adding a market to the basket opens its chart: the two always match. */
  addLeg: (coin: string, side: Side) => dock.openChart(coin, side),
  removeLeg: (coin: string) => set((s) => {
    const windows = s.windows.filter((w) => !(w.kind === 'chart' && w.coin === coin));
    return { windows, legs: syncLegs(windows, s.legs, s.autoBalance) };
  }),
  clearLegs: () => set((s) => ({ windows: s.windows.filter((w) => w.kind !== 'chart'), legs: [] })),
  setSize: (size: number) => set({ size }),
  setLeverage: (leverage: number) => set({ leverage }),
  setAutoBalance: (autoBalance: boolean) => set((s) => ({ autoBalance, legs: autoBalance ? balanced(s.legs) : s.legs })),
  setSide: (coin: string, side: Side) => set((s) => ({ legs: s.legs.map((l) => (l.coin === coin ? { ...l, side } : l)) })),
  setWeight: (coin: string, weight: number) => set((s) => ({ autoBalance: false, legs: s.legs.map((l) => (l.coin === coin ? { ...l, weight: Math.max(0, Math.min(100, weight)) } : l)) })),
  /** Load a whole basket, as from a shared link: its charts and the basket window. */
  loadBasket(legs: BasketLeg[]) {
    set({ legs: [], autoBalance: false, windows: [] });
    for (const l of legs.slice(0, MAX_LEGS)) dock.openChart(l.coin, l.side);
    set((s) => ({ legs: legs.slice(0, MAX_LEGS).filter((l) => s.windows.some((w) => w.coin === l.coin)), autoBalance: false }));
    dock.openBasket();
  },
};

/** Open a chart window from anywhere on the site. */
export function openChart(coin: string) { dock.openChart(coin); }

// ── BULK's share format ──────────────────────────────────────────────────────
// app.bulk.trade/s/SNDK:25+SOL:25-BTC:25+MU:25 : longs joined by "+", then "-"
// and the shorts joined by "+". Weights are percents of the whole basket.

const fmtW = (w: number) => String(round1(w));

export function basketSpec(legs: BasketLeg[]): string {
  const part = (side: Side) => legs.filter((l) => l.side === side && l.weight > 0).map((l) => `${l.coin}:${fmtW(l.weight)}`).join('+');
  const longs = part('long'); const shorts = part('short');
  return shorts ? `${longs}-${shorts}` : longs;
}

export function parseBasketSpec(spec: string): BasketLeg[] {
  const s = decodeURIComponent(spec).replace(/ /g, '+').trim();
  const cut = s.indexOf('-');
  const read = (txt: string, side: Side): BasketLeg[] => txt.split('+').filter(Boolean).flatMap((p) => {
    const [coin, w] = p.split(':');
    const weight = Number(w);
    return coin && /^[A-Z0-9]{1,16}$/i.test(coin) && Number.isFinite(weight) && weight > 0 ? [{ coin: coin.toUpperCase(), side, weight }] : [];
  });
  return cut < 0 ? read(s, 'long') : [...read(s.slice(0, cut), 'long'), ...read(s.slice(cut + 1), 'short')];
}

export const bulkBasketUrl = (legs: BasketLeg[], autoBalance: boolean) =>
  `https://app.bulk.trade/s/${basketSpec(legs)}?autoBalance=${autoBalance ? 'on' : 'off'}`;
