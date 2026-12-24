'use client';

// Coin logo with graceful fallbacks, tried in order:
//   1) /coins/<SYMBOL>.svg (BULK's own icons, see LOCAL) then /coins/<SYMBOL>.png
//   2) the cryptocurrency-icons CDN (covers the majors automatically)
//   3) a colored monogram (first letter on the coin's palette colour)
//
// So majors light up with zero setup; drop a file into public/coins to add or
// override any coin; anything still missing shows a tidy monogram, never a
// broken image.

import { useMemo, useState } from 'react';
import { getCoinColor } from '@/lib/coins';

// Symbols the cryptocurrency-icons CDN is known to carry (BULK's current list
// + common majors). Others skip the CDN and fall straight to the monogram so
// we don't fire a request that's guaranteed to 404.
const CDN_HAS = new Set([
  'BTC', 'BNB', 'XRP',
  'LINK', 'AVAX', 'ADA', 'LTC', 'DOT', 'UNI', 'ATOM', 'XLM', 'TRX', 'BCH', 'ETC', 'FIL',
]);

// BULK's own coin icons (app.bulk.trade/assets/coins/<SYMBOL>.svg, fetched
// 2026-11-10), one per listed market, so logos match the exchange exactly. Each
// SVG carries its own shape (crypto round, stocks rounded-square), so they're
// drawn unclipped. XAU is hidden on BULK and keeps its older file.
const LOCAL: Record<string, string> = {
  AAVE: '/coins/AAVE.svg', BNB: '/coins/BNB.svg', BTC: '/coins/BTC.svg', CRCL: '/coins/CRCL.svg', DOGE: '/coins/DOGE.svg',
  ENA: '/coins/ENA.svg', ETH: '/coins/ETH.svg', FARTCOIN: '/coins/FARTCOIN.svg', HYPE: '/coins/HYPE.svg', JTO: '/coins/JTO.svg',
  JUP: '/coins/JUP.svg', LIT: '/coins/LIT.svg', MEGA: '/coins/MEGA.svg', MON: '/coins/MON.svg', MSTR: '/coins/MSTR.svg',
  MU: '/coins/MU.svg', NEAR: '/coins/NEAR.svg', NVDA: '/coins/NVDA.svg', PAPER: '/coins/PAPER.svg', PAXG: '/coins/PAXG.svg',
  PUMP: '/coins/PUMP.svg', SKHYNIX: '/coins/SKHYNIX.svg', SNDK: '/coins/SNDK.svg', SOL: '/coins/SOL.svg', SPACEX: '/coins/SPACEX.svg', SOXL: '/coins/SOXL.svg', QQQ: '/coins/QQQ.svg',
  SUI: '/coins/SUI.svg', TAO: '/coins/TAO.svg', TSLA: '/coins/TSLA.svg', US500: '/coins/US500.svg', XPL: '/coins/XPL.svg',
  XRP: '/coins/XRP.svg', ZEC: '/coins/ZEC.svg',
  ANT: '/coins/ANT.svg', AAPL: '/coins/AAPL.svg', META: '/coins/META.svg',
  NET: '/coins/NET.svg', VAR: '/coins/VAR.svg', BRENT: '/coins/BRENT.svg', WTI: '/coins/WTI.svg', NGAS: '/coins/NGAS.svg', SILVER: '/coins/SILVER.svg',
  XAU: '/coins/XAU.png',
};

const coinOf = (symbol: string) => symbol.replace(/-USD$/i, '').toUpperCase();

export function CoinIcon({ symbol, size = 20, className = '' }: { symbol: string; size?: number; className?: string }) {
  const coin = coinOf(symbol);
  const sources = useMemo(() => {
    if (LOCAL[coin]) return [LOCAL[coin]];
    if (CDN_HAS.has(coin)) return [`https://cdn.jsdelivr.net/npm/cryptocurrency-icons@0.18.1/svg/color/${coin.toLowerCase()}.svg`];
    // Unknown coin: try drop-in files (public/coins/<SYMBOL>.svg|png), then monogram.
    return [`/coins/${coin}.svg`, `/coins/${coin}.png`];
  }, [coin]);
  const [idx, setIdx] = useState(0);

  if (idx >= sources.length) {
    return (
      <span
        aria-hidden
        className={`inline-flex shrink-0 items-center justify-center rounded-full font-bold leading-none text-white ${className}`}
        style={{ width: size, height: size, fontSize: Math.round(size * 0.44), background: getCoinColor(coin) }}
      >
        {coin.slice(0, 1)}
      </span>
    );
  }

  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      key={sources[idx]}
      src={sources[idx]}
      alt={coin}
      width={size}
      height={size}
      loading="lazy"
      onError={() => setIdx((i) => i + 1)}
      // BULK's files bring their own shape; anything else is clipped to a circle.
      className={`shrink-0 ${LOCAL[coin] && LOCAL[coin].endsWith('.svg') ? '' : 'rounded-full'} ${className}`}
      style={{ width: size, height: size }}
    />
  );
}
