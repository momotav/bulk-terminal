'use client';

import { useEffect, useState } from 'react';
import { analytics, type BookWall } from '@/lib/api';

// Shared live feeds for the workspace: walls and regimes. One poll per feed for the
// whole page, however many windows read it (the Wall watch window and every chart
// drawing its walls share the same fetch). A feed runs only while something reads it.

type Feed<T> = { data: T | null; subs: Set<(d: T | null) => void>; timer: number | null; load: () => Promise<T> ; every: number };

function makeFeed<T>(load: () => Promise<T>, every: number): Feed<T> {
  return { data: null, subs: new Set(), timer: null, load, every };
}
function start<T>(f: Feed<T>) {
  const tick = () => f.load().then((d) => { f.data = d; f.subs.forEach((s) => s(d)); }).catch(() => {});
  tick();
  f.timer = window.setInterval(tick, f.every);
}
function useFeed<T>(f: Feed<T>, enabled: boolean): T | null {
  const [d, setD] = useState<T | null>(f.data);
  useEffect(() => {
    if (!enabled) return;
    f.subs.add(setD);
    if (f.subs.size === 1) start(f); else setD(f.data);
    return () => {
      f.subs.delete(setD);
      if (f.subs.size === 0 && f.timer !== null) { window.clearInterval(f.timer); f.timer = null; }
    };
  }, [f, enabled]);
  return enabled ? d : null;
}

export type RegimeRow = { symbol: string; regime: number; regimeVol: number; markPrice: number };

const walls = makeFeed<{ live: BookWall[]; ended: BookWall[] }>(() => analytics.getWalls(), 2000);
const regimes = makeFeed<RegimeRow[]>(() => analytics.getRegimeData().then((d) => d.markets as RegimeRow[]), 10_000);

/** Live walls and the latest gone ones; null until the first answer (or when disabled). */
export const useWallsFeed = (enabled = true) => useFeed(walls, enabled);
/** Every market's live regime; null until the first answer (or when disabled). */
export const useRegimeFeed = (enabled = true) => useFeed(regimes, enabled);

export const regimeLabel = (r: number) =>
  r <= -8 ? 'Strong bearish' : r <= -4 ? 'Bearish' : r <= -1 ? 'Slightly bearish' : r === 0 ? 'Neutral' : r <= 3 ? 'Slightly bullish' : r <= 7 ? 'Bullish' : 'Strong bullish';
export const regimeTone = (r: number) => (r < 0 ? 'var(--neg)' : r > 0 ? 'var(--pos)' : 'var(--text-secondary)');
