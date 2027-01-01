// BULK Wrapped: one trader's season on BULK, worked out from the same sources as
// the wallet page (BULK's live account, its closed-position history and our
// lifetime counters). Pure maths below the fetch, so it can be checked on its own.

import { analytics, leaderboard, userApi, wallet, type ClosedPosition, type RiskEvent, type WalletData, type WalletRankData } from '@/lib/api';
import { buildPnlCurve, type PnlPoint } from '@/lib/walletMetrics';

export const SEASON_START = Date.UTC(2026, 8, 1); // mainnet, Sep 1 2026
/** Season 1 is 2026: everything from Jan 1 2027 on is left out. */
export const SEASON_END = Date.UTC(2027, 0, 1);
const DAY = 86_400_000;

export interface MarketCard { symbol: string; trades: number; notional: number; pnl: number; winRate: number; best: number | null; longShare: number }
export interface Month { key: string; label: string; trades: number; notional: number; pnl: number }
export interface Club { id: ClubId; name: string; line: string }
export type ClubId = 'sniper' | 'machine' | 'diamond' | 'contrarian' | 'scalper' | 'explorer';
export interface Shape { id: string; name: string; line: string }
export interface City { name: string; session: string; line: string }

export interface WrappedStats {
  address: string;
  name: string | null;
  joinedAt: number | null;
  daysOnBulk: number | null;
  activeDays: number;
  volume: number;
  fills: number;
  closedTrades: number;
  partialHistory: boolean;
  volumeRank: { rank: number; total: number } | null;
  pnlRank: { rank: number; total: number } | null;
  pnl: number;
  realized: number;
  unrealized: number;
  fees: number;
  funding: number;
  liquidations: number;
  /** Each liquidation this season (BULK risk history), partial fills merged. */
  liqs: { t: number; symbol: string; side: 'long' | 'short'; value: number; loss: number }[];
  winRate: number | null;
  wins: number;
  best: ClosedPosition | null;
  worst: ClosedPosition | null;
  first: ClosedPosition | null;
  /** Mark price of the first trade's market now, for "since then". */
  firstNowPrice: number | null;
  markets: MarketCard[];
  longShare: number | null;
  hours: number[];      // local
  hoursUtc: number[];
  peakHour: number | null;
  peakHourUtc: number | null;
  weekdays: number[];
  medianHoldMs: number | null;
  longestHold: ClosedPosition | null;
  bestDay: { day: string; pnl: number } | null;
  months: Month[];
  /** Traded notional per week of the season (Monday-aligned), for the volume slide. */
  weekVolume: { t: number; v: number }[];
  /** Every day of the season, Monday-aligned weeks, with trades closed that day. */
  calendar: { day: string; t: number; trades: number; pnl: number }[];
  curve: PnlPoint[];
  /** How many accounts these stats add up (1, or the master plus its sub-accounts). */
  accounts: number;
  peakPnl: number | null;
  streak: number;
  club: Club;
  shape: Shape | null;
  city: City | null;
  /** Kept for the summary card: "<when> <style>". */
  archetype: { title: string; line: string };
}

const dayKey = (t: number) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

async function retry<T>(fn: () => Promise<T>, tries = 4): Promise<T> {
  let last: unknown;
  for (let i = 0; i < tries; i++) {
    try { return await fn(); } catch (e) { last = e; await new Promise((r) => setTimeout(r, 900 * (i + 1))); }
  }
  throw last;
}

/** What a closed trade put through the book: its opening plus its closing notional. */
const tradedOf = (c: ClosedPosition) => Math.abs(c.notional ?? c.size * c.openPrice) + Math.abs(c.size * (c.closePrice || c.openPrice));

type AccountInput = { address: string; w: WalletData; rank: WalletRankData | null; closed: ClosedPosition[]; partial: boolean; risk: RiskEvent[]; name: string | null };

async function fetchAccount(address: string, withRank = true): Promise<AccountInput> {
  const [w, rank, closedRes, profile, risk] = await Promise.all([
    retry(() => wallet.getWallet(address)),
    withRank ? leaderboard.getWalletRank(address).catch(() => null) : Promise.resolve(null),
    retry(() => wallet.getClosedPositions(address, { limit: 10000, deep: true })).catch(() => ({ positions: [] as ClosedPosition[], partial: false })),
    userApi.getWalletProfile(address).catch(() => null),
    wallet.getLiquidations(address, { limit: 5000, type: 'liquidation' }).then((r) => r.events ?? []).catch(() => [] as RiskEvent[]),
  ]);
  const p = (profile as { profile?: { username?: string; display_name?: string; twitter_username?: string } } | null)?.profile;
  // The deep read can come back cut short when BULK drops a page mid-way (it happened under the
  // load right after Wrapped was posted: 400 trades instead of 1,874). Then the wallet page's
  // normal read is asked too, and whichever reaches further back is used.
  let closed = closedRes.positions ?? [], partial = !!closedRes.partial;
  if (partial) {
    const normal = await wallet.getClosedPositions(address, { limit: 10000 }).catch(() => null);
    if (normal && (normal.positions?.length ?? 0) > closed.length) { closed = normal.positions; partial = !!normal.partial; }
  }
  return { address, w, rank, closed, partial, risk, name: p?.display_name || p?.username || p?.twitter_username || null };
}

async function markPrices(): Promise<Record<string, number>> {
  const tickers = await analytics.getTickersBulk().catch(() => null);
  const prices: Record<string, number> = {};
  tickers?.tickers.forEach((t) => { const v = Number(t.markPrice) || Number(t.lastPrice); if (v > 0) prices[t.symbol] = v; });
  return prices;
}

export async function loadWrapped(address: string): Promise<WrappedStats> {
  const [a, prices] = await Promise.all([fetchAccount(address), markPrices()]);
  return computeWrapped({ address, wallet: a.w, rank: a.rank, closed: a.closed, partialHistory: a.partial, prices, risk: a.risk, name: a.name });
}

/** The master and its sub-accounts, from any member (a sub-account resolves to its master).
 *  Null when the wallet has no sub-accounts. */
export async function familyOf(address: string): Promise<string[] | null> {
  const own = await wallet.getHierarchy(address).catch(() => null);
  if (!own) return null;
  const top = own.kind === 'SubAccount' && own.parent ? await wallet.getHierarchy(own.parent).catch(() => null) : own;
  if (!top || top.kind !== 'MasterEOA' || !top.subAccounts.length) return null;
  return [top.address, ...top.subAccounts.map((x) => x.pubkey)];
}

/** Several PnL curves added up: at every moment, each account's latest value (0 before it
 *  started), summed. */
function sumCurves(curves: PnlPoint[][]): PnlPoint[] {
  const ts = [...new Set(curves.flatMap((c) => c.map((p) => p.t)))].sort((a, b) => a - b);
  const step = Math.max(1, Math.ceil(ts.length / 800));
  const times = ts.filter((_, k) => k % step === 0 || k === ts.length - 1);
  const idx = curves.map(() => -1);
  return times.map((t) => {
    let v = 0;
    curves.forEach((c, n) => { while (idx[n] + 1 < c.length && c[idx[n] + 1].t <= t) idx[n]++; if (idx[n] >= 0) v += c[idx[n]].v; });
    return { ...curves.find((c) => c.length)![0], t, v };
  });
}

/** The whole portfolio: a master and its sub-accounts as one trader. Trades, liquidations,
 *  PnL, fees, funding, volume and fills are added up; the PnL curve is the accounts' curves
 *  summed; leaderboard ranks are left out (they rank single wallets). */
export async function loadWrappedFamily(addresses: string[]): Promise<WrappedStats> {
  const [members, prices] = await Promise.all([Promise.all(addresses.map((a, k) => fetchAccount(a, k === 0))), markPrices()]);
  const num = (x: unknown) => Number(x) || 0;
  const margin = (m: AccountInput) => ((m.w as unknown as { live?: { margin?: Record<string, number> } }).live?.margin ?? {});
  const tracked = (m: AccountInput) => ((m.w as unknown as { tracked?: Record<string, string | number | null> }).tracked ?? {});
  const sum = (f: (m: AccountInput) => number) => members.reduce((t, m) => t + f(m), 0);
  const firstSeen = members.map((m) => tracked(m).first_seen).filter(Boolean).map((x) => new Date(String(x)).getTime()).sort((a, b) => a - b)[0];
  const merged = {
    live: { margin: { realizedPnl: sum((m) => num(margin(m).realizedPnl)), unrealizedPnl: sum((m) => num(margin(m).unrealizedPnl)), fees: sum((m) => num(margin(m).fees)), funding: sum((m) => num(margin(m).funding)) } },
    tracked: {
      total_volume: sum((m) => num(tracked(m).total_volume)), total_trades: sum((m) => num(tracked(m).total_trades)),
      total_liquidations: sum((m) => num(tracked(m).total_liquidations)), first_seen: firstSeen ? new Date(firstSeen).toISOString() : null,
    },
    snapshots: [], history: [],
  } as unknown as WalletData;
  // Each account's own curve (from its own snapshots), then added up.
  const curves = members.map((m) => computeWrapped({ address: m.address, wallet: m.w, rank: null, closed: m.closed, prices, risk: [], name: null }).curve);
  const master = members[0];
  return computeWrapped({
    address: master.address, wallet: merged, rank: null, name: master.name, prices, accounts: members.length,
    closed: members.flatMap((m) => m.closed), risk: members.flatMap((m) => m.risk), partialHistory: members.some((m) => m.partial),
    curve: sumCurves(curves.filter((c) => c.length)),
  });
}

export function computeWrapped(input: { address: string; wallet: WalletData; rank: WalletRankData | null; closed: ClosedPosition[]; partialHistory?: boolean; name: string | null; accounts?: number; curve?: PnlPoint[]; prices?: Record<string, number>; risk?: RiskEvent[]; now?: number }): WrappedStats {
  const { address, wallet: w, rank, name } = input;
  const now = Math.min(input.now ?? Date.now(), SEASON_END);
  const after = input.closed.filter((c) => c.closedAt >= SEASON_END); // 2027 trades, taken back out of live totals
  const closed = input.closed.filter((c) => c.closedAt >= SEASON_START && c.closedAt < SEASON_END).sort((a, b) => (a.openedAt || a.closedAt) - (b.openedAt || b.closedAt));
  const live = (w as unknown as { live?: { margin?: Record<string, number> } }).live;
  const tracked = (w as unknown as { tracked?: Record<string, string | number | null> }).tracked;
  const m = live?.margin ?? {};
  // BULK's totals are live; trades closed after the season are taken back out.
  const realized = (Number(m.realizedPnl) || 0) - after.reduce((a, c) => a + c.realizedPnl, 0);
  const unrealized = Number(m.unrealizedPnl) || 0;

  // Markets, with a card's worth of stats each.
  const byMarket = new Map<string, { symbol: string; trades: number; notional: number; pnl: number; wins: number; best: number | null; longs: number }>();
  for (const c of closed) {
    const r = byMarket.get(c.symbol) ?? { symbol: c.symbol, trades: 0, notional: 0, pnl: 0, wins: 0, best: null, longs: 0 };
    r.trades++; r.notional += tradedOf(c); r.pnl += c.realizedPnl;
    if (c.realizedPnl > 0) r.wins++;
    if (c.side === 'long') r.longs++;
    if (r.best === null || c.realizedPnl > r.best) r.best = c.realizedPnl;
    byMarket.set(c.symbol, r);
  }
  const markets: MarketCard[] = [...byMarket.values()].sort((a, b) => b.notional - a.notional)
    .map((r) => ({ symbol: r.symbol, trades: r.trades, notional: r.notional, pnl: r.pnl, winRate: r.wins / r.trades, best: r.best, longShare: r.longs / r.trades }));

  // Habits.
  const hours = Array(24).fill(0) as number[];
  const hoursUtc = Array(24).fill(0) as number[];
  const weekdays = Array(7).fill(0) as number[];
  const days = new Map<string, number>();
  const dayTrades = new Map<string, number>();
  const months = new Map<string, Month>();
  // Weekly traded notional, Monday-aligned from the season start.
  const wk0 = (() => { const d = new Date(SEASON_START); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return d.getTime(); })();
  const WEEK = 7 * 86_400_000;
  const weekVol = new Map<number, number>();
  let longs = 0, wins = 0;
  const holds: number[] = [];
  let best: ClosedPosition | null = null, worst: ClosedPosition | null = null, longestHold: ClosedPosition | null = null;
  for (const c of closed) {
    const t = c.openedAt > 0 ? c.openedAt : c.closedAt;
    const d = new Date(t);
    hours[d.getHours()]++; hoursUtc[d.getUTCHours()]++;
    weekdays[(d.getDay() + 6) % 7]++;
    const k = dayKey(c.closedAt); days.set(k, (days.get(k) ?? 0) + c.realizedPnl); dayTrades.set(k, (dayTrades.get(k) ?? 0) + 1);
    const cd = new Date(c.closedAt);
    const mk = `${cd.getFullYear()}-${String(cd.getMonth() + 1).padStart(2, '0')}`;
    const mo = months.get(mk) ?? { key: mk, label: cd.toLocaleDateString('en-US', { month: 'short' }), trades: 0, notional: 0, pnl: 0 };
    mo.trades++; mo.notional += tradedOf(c); mo.pnl += c.realizedPnl; months.set(mk, mo);
    if (c.closedAt >= wk0) { const w = wk0 + Math.floor((c.closedAt - wk0) / WEEK) * WEEK; weekVol.set(w, (weekVol.get(w) ?? 0) + tradedOf(c)); }
    if (c.side === 'long') longs++;
    if (c.realizedPnl > 0) wins++;
    if (c.realizedPnl > 0 && (!best || c.realizedPnl > best.realizedPnl)) best = c;
    if (c.realizedPnl < 0 && (!worst || c.realizedPnl < worst.realizedPnl)) worst = c;
    const hold = c.closedAt - c.openedAt;
    // BULK sometimes reports open = close; a sub-second hold is missing data.
    if (c.openedAt > 0 && hold >= 1000) {
      holds.push(hold);
      if (!longestHold || hold > longestHold.closedAt - longestHold.openedAt) longestHold = c;
    }
  }
  // Every month of the season, even quiet ones, so the time line has no holes.
  const monthList: Month[] = [];
  for (let d = new Date(SEASON_START); d.getTime() < now; d = new Date(d.getFullYear(), d.getMonth() + 1, 1)) {
    const mk = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    monthList.push(months.get(mk) ?? { key: mk, label: d.toLocaleDateString('en-US', { month: 'short' }), trades: 0, notional: 0, pnl: 0 });
  }
  // The season as a calendar, padded back to a Monday so the weeks line up.
  const calendar: WrappedStats['calendar'] = [];
  const startDay = new Date(SEASON_START); startDay.setHours(12, 0, 0, 0);
  startDay.setDate(startDay.getDate() - ((startDay.getDay() + 6) % 7));
  for (let d = new Date(startDay); d.getTime() < now; d.setDate(d.getDate() + 1)) {
    const k = dayKey(d.getTime());
    calendar.push({ day: k, t: d.getTime(), trades: d.getTime() < SEASON_START - DAY ? -1 : dayTrades.get(k) ?? 0, pnl: days.get(k) ?? 0 });
  }
  holds.sort((a, b) => a - b);
  const medianHoldMs = holds.length * 2 >= closed.length && holds.length ? holds[Math.floor(holds.length / 2)] : null;
  const peakHour = closed.length ? hours.indexOf(Math.max(...hours)) : null;
  const peakHourUtc = closed.length ? hoursUtc.indexOf(Math.max(...hoursUtc)) : null;
  const bestDayEntry = [...days.entries()].sort((a, b) => b[1] - a[1])[0];
  const bestDay = bestDayEntry && bestDayEntry[1] > 0 ? { day: bestDayEntry[0], pnl: bestDayEntry[1] } : null;

  // Longest run of consecutive trading days.
  let streak = 0, run = 0, prev: number | null = null;
  for (const k of [...days.keys()].sort()) {
    const t = new Date(`${k}T12:00:00`).getTime();
    run = prev !== null && Math.round((t - prev) / DAY) === 1 ? run + 1 : 1;
    streak = Math.max(streak, run); prev = t;
  }

  // PnL over the season.
  const snapshots = ((w as unknown as { snapshots?: { timestamp: string; pnl: number; unrealized_pnl: number }[] }).snapshots) ?? [];
  const history = ((w as unknown as { history?: { timestamp: string; pnl: number }[] }).history) ?? [];
  const curve = input.curve ?? buildPnlCurve({ snapshots, history, realizedNow: realized, unrealizedNow: unrealized, now }).points.filter((p) => p.t >= SEASON_START && p.t <= SEASON_END);
  const peakPnl = curve.length ? Math.max(...curve.map((p) => p.v)) : null;

  const firstSeen = tracked?.first_seen ? new Date(String(tracked.first_seen)).getTime() : null;
  const first = closed[0] ?? null;
  const firstTrade = first ? (first.openedAt || first.closedAt) : null;
  const joinedAt = [firstSeen, firstTrade].filter((x): x is number => !!x && x >= SEASON_START - DAY).sort((a, b) => a - b)[0] ?? null;

  // One liquidation per liquidation fill, the same count the wallet page shows. (BULK liquidates in
  // steps, so one bad move can be several of these; we used to merge them, which made Wrapped's
  // count disagree with bulkstats.)
  const liqs: WrappedStats['liqs'] = [];
  for (const e of [...(input.risk ?? [])].sort((a, b) => a.timestamp - b.timestamp)) {
    if (e.eventType !== 'liquidation' || e.timestamp < SEASON_START || e.timestamp >= SEASON_END) continue;
    liqs.push({ t: e.timestamp, symbol: e.symbol, side: e.side, value: Math.abs(e.value || 0), loss: Math.min(0, e.marginDelta || 0) });
  }
  const longShare = closed.length ? longs / closed.length : null;
  const stats = rank?.stats;
  // Volume straight from the wallet's own BULK trades (opening plus closing notional of
  // every closed trade), unless our recorded total is higher. Our database only knows
  // what it saw, so for a wallet it started tracking late, its numbers are too low.
  const tradedOwn = closed.reduce((a, c) => a + tradedOf(c), 0);
  const dbVolume = Math.max(0, (Number(stats?.total_volume ?? tracked?.total_volume) || 0) - after.reduce((a, c) => a + tradedOf(c), 0));
  const volume = Math.max(dbVolume, tradedOwn);
  // Our own fill counter can miss fills for some wallets (it once read 2 fills against 145 trades).
  // A fill count below the number of closed trades is impossible, so it's dropped rather than shown.
  const rawFills = Number(stats?.total_trades ?? tracked?.total_trades) || 0;
  const fills = rawFills >= closed.length ? rawFills : 0;
  // A rank is only worth showing when it is ranking the real number.
  const sane = (r?: { rank: number; total: number } | null) => !!r && r.total > 0 && r.rank >= 1 && r.rank <= r.total;
  const daysOnBulk = joinedAt ? Math.max(1, Math.ceil((now - joinedAt) / DAY)) : null;
  const winRate = closed.length ? wins / closed.length : null;

  const base = {
    address, name, joinedAt, daysOnBulk, activeDays: days.size, volume, fills, closedTrades: closed.length,
    weekVolume: (() => { const out: { t: number; v: number }[] = []; for (let w = wk0; w < now; w += WEEK) out.push({ t: w, v: weekVol.get(w) ?? 0 }); return out; })(),
    // BULK's history was cut short (or longer than 10,000 trades): the slides say so rather than pass a slice off as the year.
    partialHistory: !!input.partialHistory || input.closed.length >= 10000,
    volumeRank: sane(rank?.rankings?.volume) && dbVolume >= tradedOwn * 0.9 ? { rank: rank!.rankings!.volume!.rank, total: rank!.rankings!.volume!.total } : null,
    pnlRank: sane(rank?.rankings?.pnl) && realized + unrealized > 0 ? { rank: rank!.rankings!.pnl!.rank, total: rank!.rankings!.pnl!.total } : null,
    pnl: realized + unrealized, realized, unrealized,
    // Signed, as BULK reports it: negative when paid, positive for a maker earning rebates
    // (Gd5 earned +$54K; Math.abs showed it as "fees paid").
    fees: Number(m.fees) || 0, funding: Number(m.funding) || 0,
    liquidations: liqs.length || Number(stats?.total_liquidations ?? tracked?.total_liquidations) || 0,
    liqs,
    winRate, wins, best, worst, first,
    firstNowPrice: first ? input.prices?.[first.symbol] ?? null : null,
    markets, longShare, hours, hoursUtc, peakHour, peakHourUtc, weekdays, medianHoldMs, longestHold, bestDay,
    months: monthList, calendar, curve, peakPnl, streak, accounts: input.accounts ?? 1,
  };
  return {
    ...base,
    club: clubOf({ ...base, fillsPerDay: days.size ? (fills || closed.length) / days.size : 0 }),
    shape: shapeOf(curve),
    city: cityOf(peakHourUtc),
    archetype: archetypeOf(base),
  };
}

export const CLUBS: Record<ClubId, { name: string; line: string }> = {
  sniper: { name: 'The Sniper', line: 'Few shots, most of them land. You wait for the setup and take it.' },
  machine: { name: 'The Machine', line: 'Always in the book. Volume is your love language.' },
  diamond: { name: 'Diamond Hands', line: 'You open a position and let it breathe. Days, not minutes.' },
  contrarian: { name: 'The Contrarian', line: 'When everyone is long, you look for the short.' },
  scalper: { name: 'The Scalper', line: 'In and out before most people read the candle.' },
  explorer: { name: 'The Explorer', line: 'Crypto, stocks, everything in between. You traded the whole board.' },
};
export const CLUB_ORDER: ClubId[] = ['sniper', 'machine', 'diamond', 'contrarian', 'scalper', 'explorer'];

/** One of six clubs, by the trait that stands out most. */
export function clubOf(s: { closedTrades: number; winRate: number | null; medianHoldMs: number | null; longShare: number | null; markets: unknown[]; fillsPerDay: number }): Club {
  const scores: [ClubId, number][] = [
    ['sniper', s.winRate !== null && s.closedTrades >= 5 ? (s.winRate - 0.5) * 4 - s.closedTrades / 400 : -1],
    ['machine', Math.log10(Math.max(1, s.fillsPerDay)) - 1.6],
    ['diamond', s.medianHoldMs ? Math.log10(s.medianHoldMs / (2 * DAY)) * 1.5 : -1],
    ['contrarian', s.longShare !== null && s.closedTrades >= 5 ? (0.45 - s.longShare) * 5 : -1],
    ['scalper', s.medianHoldMs ? Math.log10((20 * 60_000) / s.medianHoldMs) * 1.5 : -1],
    ['explorer', (s.markets.length - 7) / 4],
  ];
  const [id] = scores.sort((a, b) => b[1] - a[1])[0];
  return { id, ...CLUBS[id] };
}

/** The season's PnL curve, read like a chart pattern. */
export function shapeOf(curve: PnlPoint[]): Shape | null {
  if (curve.length < 8) return null;
  const vs = curve.map((p) => p.v);
  const f = vs[vs.length - 1], hi = Math.max(...vs), lo = Math.min(...vs);
  const range = hi - lo || 1;
  let dd = 0, peak = vs[0], jump = 0, turns = 0, dir = 0;
  const step = Math.max(1, Math.floor(vs.length / 60));
  for (let i = step; i < vs.length; i += step) {
    peak = Math.max(peak, vs[i]); dd = Math.max(dd, peak - vs[i]);
    const d = vs[i] - vs[i - step];
    jump = Math.max(jump, d);
    const nd = Math.sign(d);
    if (nd && dir && nd !== dir && Math.abs(d) > range * 0.08) turns++;
    if (nd) dir = nd;
  }
  const loAt = vs.indexOf(lo) / vs.length;
  if (f < 0 && f <= lo + range * 0.15) return { id: 'headwind', name: 'Headwind', line: 'The tape fought you this season. Every great run starts somewhere.' };
  if (lo < -range * 0.25 && loAt > 0.15 && f > hi - range * 0.25) return { id: 'v', name: 'V-Recovery', line: 'Down hard, then all the way back. The comeback was the story.' };
  if (hi > 0 && f < hi * 0.45) return { id: 'roundtrip', name: 'Round Trip', line: 'A big run up, then the market asked for some of it back.' };
  if (jump > range * 0.35) return { id: 'breakout', name: 'Breakout', line: 'Quiet, quiet, then one move that changed the whole season.' };
  if (turns >= 6) return { id: 'coaster', name: 'Rollercoaster', line: 'Up, down, up again. You rode every swing.' };
  if (dd < range * 0.2 && f >= hi - range * 0.15) return { id: 'climb', name: 'Steady Climb', line: 'No drama, just up and to the right.' };
  return { id: 'grind', name: 'The Grind', line: 'Trade by trade, you built it.' };
}

/** The trading session that is open at someone's peak hour (UTC). */
export function cityOf(h: number | null): City | null {
  if (h === null) return null;
  if (h < 7) return { name: 'Tokyo', session: 'Asia session', line: 'Your busiest hour lands while Tokyo and Hong Kong trade.' };
  if (h < 12) return { name: 'London', session: 'Europe session', line: 'Your busiest hour lands in the heart of the London session.' };
  if (h < 21) return { name: 'New York', session: 'US session', line: 'Your busiest hour lands while Wall Street is open.' };
  return { name: 'Sydney', session: 'Pacific session', line: 'Your busiest hour lands as Sydney opens the next day.' };
}

/** A two-word read on how someone trades: when, and how long they hold. */
export function archetypeOf(s: { peakHour: number | null; medianHoldMs: number | null; longShare: number | null; closedTrades: number }): { title: string; line: string } {
  if (!s.closedTrades) return { title: 'The Observer', line: 'Watching the tape, waiting for the right moment.' };
  const h = s.peakHour ?? 12;
  const when = h < 5 ? 'Night Owl' : h < 11 ? 'Early Riser' : h < 17 ? 'Day Shift' : 'Late Session';
  const hold = s.medianHoldMs;
  const style = hold === null ? 'Trader' : hold < 15 * 60_000 ? 'Scalper' : hold < 8 * 3_600_000 ? 'Day Trader' : hold < 4 * DAY ? 'Swing Trader' : 'Position Trader';
  const bias = s.longShare === null ? '' : s.longShare >= 0.7 ? 'Mostly long, rarely doubting.' : s.longShare <= 0.3 ? 'Mostly short, always sceptical.' : 'Long or short, whatever the tape says.';
  const whenLine = h < 5 ? 'Your best work happens after midnight.' : h < 11 ? 'You trade before most people check the news.' : h < 17 ? 'You trade the heart of the session.' : 'You come alive when the day winds down.';
  return { title: `${when} ${style}`, line: `${whenLine} ${bias}`.trim() };
}

/** Head to head: who takes each category. */
export function compare(a: WrappedStats, b: WrappedStats) {
  const rows: { k: string; a: number | null; b: number | null; fmt: 'usd' | 'pct' | 'int' | 'signed' }[] = [
    { k: 'Volume', a: a.volume, b: b.volume, fmt: 'usd' },
    { k: 'PnL', a: a.pnl, b: b.pnl, fmt: 'signed' },
    { k: 'Win rate', a: a.winRate, b: b.winRate, fmt: 'pct' },
    { k: 'Best trade', a: a.best?.realizedPnl ?? null, b: b.best?.realizedPnl ?? null, fmt: 'signed' },
    { k: 'Trades', a: a.closedTrades, b: b.closedTrades, fmt: 'int' },
    { k: 'Markets', a: a.markets.length, b: b.markets.length, fmt: 'int' },
    { k: 'Longest streak', a: a.streak, b: b.streak, fmt: 'int' },
  ];
  const scored = rows.map((r) => ({ ...r, winner: r.a === null || r.b === null || r.a === r.b ? null : r.a > r.b ? 'a' as const : 'b' as const }));
  return { rows: scored, a: scored.filter((r) => r.winner === 'a').length, b: scored.filter((r) => r.winner === 'b').length };
}

export const percentile = (r: { rank: number; total: number } | null) => {
  if (!r || !r.total) return null;
  if (r.rank > r.total) return null;
  const p = (r.rank / r.total) * 100;
  return p < 0.1 ? 'Top 0.1%' : p < 1 ? `Top ${p.toFixed(1)}%` : `Top ${Math.ceil(p)}%`;
};

export const holdText = (ms: number) => {
  const m = ms / 60_000;
  if (m < 1) return `${Math.round(ms / 1000)}s`;
  if (m < 60) return `${Math.round(m)} min`;
  const h = m / 60;
  if (h < 48) return `${h < 10 ? h.toFixed(1) : Math.round(h)} h`;
  return `${Math.round(h / 24)} days`;
};

export const hourText = (h: number) => `${((h + 11) % 12) + 1}${h < 12 ? 'am' : 'pm'}`;
