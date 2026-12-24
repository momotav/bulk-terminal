'use client';
import { InfoTip } from '@/components/InfoTip';

import { useState, useEffect, useMemo } from 'react';
import { analytics, formatCompact, cn } from '@/lib/api';
import { 
  XAxis, YAxis, Tooltip, ResponsiveContainer, 
  Line, LineChart, Area, AreaChart, ReferenceLine
} from 'recharts';
import { TrendingUp, Activity, Gauge } from 'lucide-react';
import { CoinSelector } from '@/components/CoinSelector';
import { ResizableChartRow } from '@/components/ResizableChartRow';
import { ChartFrame } from '@/components/ChartFrame';
import { InteractiveRangeSlider, sliceByRange } from '@/components/InteractiveRangeSlider';
import { useCurrentNetwork } from '@/hooks/useCurrentNetwork';
import { useIsMobile } from '@/hooks/useIsMobile';
import { CoinPicker } from '@/components/CoinPicker';
import { MarginSurface } from '@/components/MarginSurface';
import { PortfolioMarginCard } from '@/components/PortfolioMarginCard';
import { LazySection } from '@/components/LazySection';
import { MarkOraclePanel } from '@/components/MarkOraclePanel';
import {
  DEFAULT_COINS,
  OTHER_KEY,
  getCoinColor,
  adaptLegacyRow,
} from '@/lib/coins';

// Legacy COLORS map kept for the non-coin entries (positive/negative/neutral
// used by regime indicators). All coin colors should come from getCoinColor()
// so BNB/DOGE/SUI/ZEC etc. render with proper distinct colors.
const COLORS = {
  BTC: 'var(--shade-2)',
  ETH: 'var(--shade-1)',
  SOL: 'var(--shade-4)',
  positive: 'var(--pos)',
  negative: 'var(--neg)',
  neutral: 'var(--accent)',
};

// Regime labels based on value
const getRegimeLabel = (regime: number): { label: string; color: string } => {
  if (regime <= -8) return { label: 'Strong Bearish', color: 'var(--neg)' };
  if (regime <= -4) return { label: 'Bearish', color: 'var(--neg)' };
  if (regime <= -1) return { label: 'Slightly Bearish', color: 'var(--neg)' };
  if (regime === 0) return { label: 'Neutral', color: '#9CA3AF' };
  if (regime <= 3) return { label: 'Slightly Bullish', color: 'var(--pos)' };
  if (regime <= 7) return { label: 'Bullish', color: 'var(--pos)' };
  return { label: 'Strong Bullish', color: 'var(--pos)' };
};

// Market Regime Gauge Component
const RegimeGauge = ({ value, symbol }: { value: number; symbol: string }) => {
  const { label, color } = getRegimeLabel(value);
  const percentage = ((value + 12) / 24) * 100;
  
  const coinColor = getCoinColor(symbol);

  return (
    <div
      className="flex flex-col items-center p-4 rounded-lg"
      style={{ backgroundColor: 'rgb(var(--p-inset))' }}
    >
      <div className="mb-2 flex items-center gap-1.5">
        <span className="h-2 w-2 rounded-full" style={{ backgroundColor: coinColor }} />
        <p className="text-sm font-medium" style={{ color: coinColor }}>{symbol}</p>
      </div>
      <div className="relative w-32 h-16 overflow-hidden">
        <div className="absolute inset-0">
          <svg viewBox="0 0 100 50" className="w-full h-full">
            <defs>
              <linearGradient id={`gauge-gradient-${symbol}`} x1="0%" y1="0%" x2="100%" y2="0%">
                <stop offset="0%" stopColor="var(--neg)" />
                <stop offset="50%" stopColor="#9CA3AF" />
                <stop offset="100%" stopColor="var(--pos)" />
              </linearGradient>
            </defs>
            <path
              d="M 10 50 A 40 40 0 0 1 90 50"
              fill="none"
              stroke="var(--border-color)"
              strokeWidth="8"
              strokeLinecap="round"
            />
            <path
              d="M 10 50 A 40 40 0 0 1 90 50"
              fill="none"
              stroke={`url(#gauge-gradient-${symbol})`}
              strokeWidth="8"
              strokeLinecap="round"
              strokeDasharray="126"
              strokeDashoffset={126 - (126 * percentage / 100)}
            />
          </svg>
        </div>
        <div 
          className="absolute bottom-0 left-1/2 w-1 h-12 origin-bottom transition-transform duration-500"
          style={{ 
            transform: `translateX(-50%) rotate(${(percentage - 50) * 1.8}deg)`,
            background: `linear-gradient(to top, ${color}, transparent)`
          }}
        />
      </div>
      <p className="text-lg font-bold mt-2" style={{ color }}>{value > 0 ? '+' : ''}{value}</p>
      <p className="text-xs text-[var(--text-tertiary)]">{label}</p>
    </div>
  );
};

// Heatmap Cell Component
const HeatmapCell = ({ value, label }: { value: number; label?: string }) => {
  // Value ranges from 0 to 1 for correlation
  // High (close to 1) = green, Low (close to 0) = red
  const getColor = (v: number) => {
    if (v >= 0.95) return 'bg-[var(--pos)]'; // Perfect correlation (self)
    if (v >= 0.85) return 'bg-bulk-green/90';
    if (v >= 0.75) return 'bg-bulk-green/70';
    if (v >= 0.65) return 'bg-bulk-green/60';
    if (v >= 0.55) return 'bg-[#9CA3AF]/50';
    if (v >= 0.45) return 'bg-[var(--accent)]/60';
    if (v >= 0.35) return 'bg-bulk-red/60';
    return 'bg-bulk-red/80'; // Low correlation
  };
  
  return (
    <div className={cn(
      "flex items-center justify-center p-3 rounded text-sm font-mono font-medium",
      getColor(value),
      value >= 0.9 ? "text-white" : "text-[var(--text-primary)]"
    )}>
      {label || (value >= 0 ? '+' : '')}{typeof value === 'number' ? value.toFixed(2) : value}
    </div>
  );
};

/**
 * CorrelationMatrix — N×N grid of correlation values across `assets`.
 *
 * When the number of coins is small (≤ DENSE_THRESHOLD) every cell shows its
 * numeric value inline, matching the legacy look. When the matrix gets larger
 * the text is hidden by default (cells keep their background color) and only
 * revealed on hover — mirroring common heatmap tooling like Grafana and
 * Hyperliquid's expanded correlation view. This prevents the matrix from
 * overflowing its container when the user enables many coins.
 */
const DENSE_THRESHOLD = 6;

function CorrelationMatrix({
  assets,
  matrix,
}: {
  assets: string[];
  matrix: number[][];
}) {
  const dense = assets.length > DENSE_THRESHOLD;
  // Hovered cell for the always-visible value readout under the matrix when
  // we're in dense mode. Null means no cell hovered.
  const [hover, setHover] = useState<{ row: string; col: string; value: number } | null>(null);

  // Returns the tailwind bg class for a correlation value. Kept identical to
  // HeatmapCell so the two panels stay visually consistent.
  const bgFor = (v: number): string => {
    if (!Number.isFinite(v)) return 'bg-[var(--bg-muted)]'; // not enough shared hours
    if (v >= 0.95) return 'bg-[var(--pos)]';
    if (v >= 0.85) return 'bg-bulk-green/90';
    if (v >= 0.75) return 'bg-bulk-green/70';
    if (v >= 0.65) return 'bg-bulk-green/60';
    if (v >= 0.55) return 'bg-[#9CA3AF]/50';
    if (v >= 0.45) return 'bg-[var(--accent)]/60';
    if (v >= 0.35) return 'bg-bulk-red/60';
    return 'bg-bulk-red/80';
  };

  return (
    <div className="space-y-2">
      <div
        className="grid gap-1"
        style={{ gridTemplateColumns: `auto repeat(${assets.length}, minmax(0, 1fr))` }}
      >
        {/* Header row */}
        <div />
        {assets.map(asset => (
          <div
            key={`h-${asset}`}
            className="text-center text-[11px] text-[var(--text-tertiary)] py-1 truncate"
            title={asset}
          >
            {asset}
          </div>
        ))}

        {/* Data rows. Use a React fragment with a proper key instead of the
            old `<>…</>` which couldn't carry a key attribute (that was
            generating React warnings on the legacy implementation). */}
        {assets.map((rowAsset, i) => (
          <CorrelationRow
            key={`row-${rowAsset}`}
            rowAsset={rowAsset}
            row={matrix[i]}
            assets={assets}
            dense={dense}
            bgFor={bgFor}
            onHover={setHover}
          />
        ))}
      </div>

      {/* In dense mode we dedicate a small footer row that shows the hovered
          cell's exact value. Means the user doesn't need a floating tooltip
          to learn the value, which is simpler on mobile and keyboards. */}
      {dense && (
        <div className="text-xs text-[var(--text-tertiary)] text-center min-h-[18px]">
          {hover
            ? <span>
                <span className="text-[var(--text-primary)] font-medium">{hover.row}</span>
                {' ↔ '}
                <span className="text-[var(--text-primary)] font-medium">{hover.col}</span>
                {' → '}
                <span className="font-mono text-[var(--text-primary)]">
                  {Number.isFinite(hover.value) ? `${hover.value >= 0 ? '+' : ''}${hover.value.toFixed(2)}` : '—'}
                </span>
              </span>
            : <span>Hover a cell to see its correlation value</span>}
        </div>
      )}
    </div>
  );
}

// One row of the matrix — its own component so the `assets.map(... <>...</>)`
// anti-pattern (fragments can't carry keys) is replaced with a proper
// keyable element. Tiny but keeps React's reconciler happy.
function CorrelationRow({
  rowAsset,
  row,
  assets,
  dense,
  bgFor,
  onHover,
}: {
  rowAsset: string;
  row: number[];
  assets: string[];
  dense: boolean;
  bgFor: (v: number) => string;
  onHover: (h: { row: string; col: string; value: number } | null) => void;
}) {
  return (
    <>
      <div className="text-[11px] text-[var(--text-tertiary)] flex items-center pr-2 truncate" title={rowAsset}>
        {rowAsset}
      </div>
      {row.map((val, j) => {
        const colAsset = assets[j];
        const classes = cn(
          'flex items-center justify-center rounded font-mono font-medium transition-colors',
          bgFor(val),
          val >= 0.9 ? 'text-white' : 'text-[var(--text-primary)]',
          // In dense mode cells are smaller and hide the text (revealed on hover).
          dense ? 'aspect-square text-[10px]' : 'p-3 text-sm'
        );
        return (
          <div
            key={`${rowAsset}-${colAsset}`}
            className={classes}
            onMouseEnter={() => onHover({ row: rowAsset, col: colAsset, value: val })}
            onMouseLeave={() => onHover(null)}
            title={dense ? `${rowAsset} and ${colAsset}: ${Number.isFinite(val) ? `${val >= 0 ? '+' : ''}${val.toFixed(2)}` : 'not enough data'}` : undefined}
          >
            {/* In dense mode the value is hidden unless the cell is hovered —
                matches common heatmap behavior and keeps the grid compact. */}
            {dense ? (
              <span className="opacity-0 hover:opacity-100 transition-opacity">
                {Number.isFinite(val) ? `${val >= 0 ? '+' : ''}${val.toFixed(2)}` : '—'}
              </span>
            ) : (
              <>{Number.isFinite(val) ? `${val >= 0 ? '+' : ''}${val.toFixed(2)}` : '—'}</>
            )}
          </div>
        );
      })}
    </>
  );
}

// Custom tooltip
const ChartTooltip = ({ active, payload, label }: any) => {
  if (!active || !payload?.length) return null;
  
  const formatDate = (ts: string) => {
    const date = new Date(ts);
    return date.toLocaleString('en-US', { 
      month: 'short', 
      day: 'numeric', 
      hour: '2-digit', 
      minute: '2-digit' 
    });
  };

  return (
    <div className="bg-[var(--bg-muted)] border border-[var(--border-color)] rounded-lg p-3 shadow-xl min-w-[160px]">
      <p className="text-xs text-[var(--text-tertiary)] mb-2">{formatDate(label)}</p>
      {payload.map((entry: any, i: number) => (
        <div key={i} className="flex items-center gap-2 text-sm">
          <div className="w-2 h-2 rounded-full" style={{ backgroundColor: entry.color }} />
          <span className="text-[var(--text-secondary)]">{entry.name}:</span>
          <span className="text-[var(--text-primary)] font-medium">
            {entry.name.includes('Price') ? `$${formatCompact(entry.value)}` : 
             entry.name.includes('bps') || entry.name.includes('Spread') ? `${entry.value.toFixed(2)} bps` :
             formatCompact(entry.value)}
          </span>
        </div>
      ))}
    </div>
  );
};

export default function RiskPage() {

  // useAvailableCoins is still available here if any future section needs the
  // full market list, but the Fair Spread picker now uses <CoinPicker> which
  // fetches the list internally, so we don't destructure it at the page level.

  // Regime data
  const [regimeData, setRegimeData] = useState<{
    aggregateRegime: number;
    markets: { symbol: string; regime: number; regimeDt: number; regimeVol: number; fairBookPx: number; markPrice: number }[];
  } | null>(null);
  // Active network — included in fetch deps below so switching networks
  // immediately refetches every chart with the new network's data (otherwise
  // the chart keeps the old network's series until the timeframe is toggled).
  const { network } = useCurrentNetwork();
  const isMobile = useIsMobile();

  // Market Regime coin selection — capped at 4 via CoinSelector's maxCount so
  // the gauge grid stays visually manageable. Aggregate card + up to 4 coins
  // fits one row on desktop. The asset table below the gauges is filtered to
  // the same set.
  // Four by default: fills the gauge row next to the Aggregate card.
  const [regimeCoins, setRegimeCoins] = useState<string[]>(Array.from(new Set([...DEFAULT_COINS, 'HYPE'])).slice(0, 4));

  // Volatility Heatmap / Correlation Matrix coin selection — no cap, but
  // matrix switches to hover-to-reveal values when > ~6 coins so the UI
  // doesn't overflow.
  const [heatmapCoins, setHeatmapCoins] = useState<string[]>([...DEFAULT_COINS]);

  // Volatility chart
  const [volatilityHours, setVolatilityHours] = useState(24);
  const [volatilityData, setVolatilityData] = useState<{ timestamp: string; BTC: number; ETH: number; SOL: number }[]>([]);
  const [volatilityCoins, setVolatilityCoins] = useState<string[]>([...DEFAULT_COINS, OTHER_KEY]);
  
  // Fair spread chart
  const [fairSpreadHours, setFairSpreadHours] = useState(24);
  const [fairSpreadSymbol, setFairSpreadSymbol] = useState('BTC-USD');
  const [fairSpreadData, setFairSpreadData] = useState<{ timestamp: string; markPrice: number; fairPrice: number; spreadBps: number }[]>([]);

  // Timeline brushes — pick an exact window within the coarse preset range.
  // Reset when the preset (hours) or the selected coin(s) change so the brush
  // never points at a window that no longer exists.
  const [volBrush, setVolBrush] = useState<[number, number]>([0, 100]);
  useEffect(() => { setVolBrush([0, 100]); }, [volatilityHours]);
  const [fairSpreadBrush, setFairSpreadBrush] = useState<[number, number]>([0, 100]);
  useEffect(() => { setFairSpreadBrush([0, 100]); }, [fairSpreadHours, fairSpreadSymbol]);

  // Volatility rows normalized to {timestamp, <coin>: bps, …} for the chart and
  // the brush preview; sliced to the brush window for the visible chart.
  const volChartData = useMemo(() => volatilityData.map(row => {
    const anyRow = row as any;
    const dict = (anyRow.coins && typeof anyRow.coins === 'object')
      ? anyRow.coins as Record<string, number>
      : adaptLegacyRow(anyRow).coins;
    const out: Record<string, unknown> = { timestamp: row.timestamp };
    for (const coin of volatilityCoins) {
      if (coin === OTHER_KEY) continue;
      if (typeof dict[coin] === 'number') out[coin] = dict[coin] * 100;
    }
    return out;
  }), [volatilityData, volatilityCoins]);
  const volSliced = useMemo(() => sliceByRange(volChartData, volBrush[0], volBrush[1]), [volChartData, volBrush]);
  const fairSpreadSliced = useMemo(() => sliceByRange(fairSpreadData, fairSpreadBrush[0], fairSpreadBrush[1]), [fairSpreadData, fairSpreadBrush]);
  const volLineCoins = volatilityCoins.filter(c => c !== OTHER_KEY);

  // Fetch regime data (live)
  useEffect(() => {
    const fetchRegime = async () => {
      try {
        const data = await analytics.getRegimeData();
        setRegimeData(data);
      } catch (error) {
        console.error('Failed to fetch regime:', error);
      }
    };
    
    fetchRegime();
    const interval = setInterval(fetchRegime, 10000);
    return () => clearInterval(interval);
  }, [network]);

  // Fetch volatility chart
  useEffect(() => {
    const fetchVolatility = async () => {
      try {
        const data = await analytics.getVolatilityChart(volatilityHours);
        setVolatilityData(data.data || []);
      } catch (error) {
        console.error('Failed to fetch volatility:', error);
      }
    };
    fetchVolatility();
  }, [volatilityHours, network]);

  // Fetch fair spread chart
  useEffect(() => {
    const fetchFairSpread = async () => {
      try {
        const data = await analytics.getFairSpreadChart(fairSpreadSymbol, fairSpreadHours);
        setFairSpreadData(data.data || []);
      } catch (error) {
        console.error('Failed to fetch fair spread:', error);
      }
    };
    fetchFairSpread();
  }, [fairSpreadHours, fairSpreadSymbol, network]);

  // (A fixed 1s skeleton used to sit here; the page now shows as soon as the
  // regime data lands, see fetchRegime.)

  const timeRanges = [
    { label: '1D', hours: 24 },
    { label: 'W', hours: 168 },
    { label: 'M', hours: 720 },
  ];

  const formatDateForChart = (ts: string, hours: number) => {
    const date = new Date(ts);
    if (hours <= 24) {
      return date.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false });
    } else if (hours <= 168) {
      return date.toLocaleDateString('en-US', { weekday: 'short', hour: '2-digit', hour12: false });
    }
    return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  };

  // Note: the legacy local `CoinToggle` was removed. The volatility chart now
  // uses the shared `<CoinSelector>` which supports BTC/ETH/SOL defaults plus
  // a dropdown to add any other coin BULK has listed.

  // Calculate heatmap data from regime data — filtered to the coins the user
  // currently has selected for the Volatility Heatmap / Correlation Matrix.
  // The matrix dimensions are exactly `heatmapCoins` × `heatmapCoins`, so
  // selecting 3 coins yields a 3x3 matrix, 8 coins yields 8x8, etc.
  // Hourly closes for the selected coins (last 7 days), for real return correlations.
  const [closes, setCloses] = useState<Record<string, Map<number, number>>>({});
  useEffect(() => {
    let alive = true;
    const end = Date.now(), start = end - 7 * 86_400_000;
    Promise.all(heatmapCoins.map((c) => analytics.getCandles(c, '1h', 200, { startTime: start, endTime: end })
      .then((r) => [c, new Map((r.candles ?? []).filter((k) => k.c > 0).map((k) => [k.t, k.c]))] as const)
      .catch(() => [c, new Map<number, number>()] as const)))
      .then((pairs) => { if (alive) setCloses(Object.fromEntries(pairs)); });
    return () => { alive = false; };
  }, [heatmapCoins.join(',')]); // eslint-disable-line react-hooks/exhaustive-deps

  const heatmapData = useMemo(() => {
    if (!regimeData?.markets) return null;

    // Build a lookup from coin (e.g. "BTC") → market record.
    const byCoin = new Map<string, typeof regimeData.markets[number]>();
    for (const m of regimeData.markets) {
      byCoin.set(m.symbol.replace('-USD', ''), m);
    }

    // Keep only coins the user has enabled AND for which we have data.
    const assets = heatmapCoins.filter(c => byCoin.has(c));
    const volData = assets.map(c => byCoin.get(c)!.regimeVol);

    // Normalize volatility to 0-1 scale for color intensity
    const maxVol = Math.max(...volData, 10);
    const normalizedVol = volData.map(v => v / maxVol);

    // Real correlation of hourly log returns over the last 7 days (Pearson), on the hours
    // both markets have. It used to be a made-up "1 - |vol difference|" clamped to 0.3-0.95.
    const returns = (m: Map<number, number> | undefined) => {
      const out = new Map<number, number>();
      if (!m) return out;
      const ts = Array.from(m.keys()).sort((a, b) => a - b);
      for (let k = 1; k < ts.length; k++) if (ts[k] - ts[k - 1] === 3_600_000) out.set(ts[k], Math.log(m.get(ts[k])! / m.get(ts[k - 1])!));
      return out;
    };
    const rets = assets.map((c) => returns(closes[c]));
    const corr = (a: Map<number, number>, b: Map<number, number>) => {
      const xs: number[] = [], ys: number[] = [];
      a.forEach((v, t) => { const w = b.get(t); if (w !== undefined) { xs.push(v); ys.push(w); } });
      if (xs.length < 24) return NaN;
      const mx = xs.reduce((s, v) => s + v, 0) / xs.length, my = ys.reduce((s, v) => s + v, 0) / ys.length;
      let sxy = 0, sxx = 0, syy = 0;
      for (let k = 0; k < xs.length; k++) { const dx = xs[k] - mx, dy = ys[k] - my; sxy += dx * dy; sxx += dx * dx; syy += dy * dy; }
      return sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : NaN;
    };
    const matrix: number[][] = assets.map((_, i) => assets.map((__, j) => (i === j ? 1 : corr(rets[i], rets[j]))));

    return { assets, matrix, normalizedVol };
  }, [regimeData, heatmapCoins, closes]);

  // Filtered list of markets for the Market Regime gauge grid and asset table.
  // Only shows the coins the user picked via the regime coin selector.
  const regimeMarkets = useMemo(() => {
    if (!regimeData?.markets) return [];
    const enabledSet = new Set(regimeCoins);
    return regimeData.markets.filter(m => enabledSet.has(m.symbol.replace('-USD', '')));
  }, [regimeData, regimeCoins]);

  return (
    <div className="min-h-screen flex flex-col bg-[var(--bg-base)]">
      <main className="flex-1 w-full px-3 sm:px-6 lg:px-10 py-6">
        <h1 className="page-title text-[var(--text-primary)] mb-6">Risk</h1>

        {/* No page-wide loading gate: each section shows its own placeholder, so the
            page doesn't sit blank waiting for the slowest request. Sections below
            the fold mount (and fetch) as you scroll toward them. */}
          <div className="space-y-6">
            {/* Market Regime Section */}
            <div className="bg-[var(--role-surface)] rounded-lg border border-[var(--border-color)] p-6">
              <div className="flex items-start justify-between gap-4 mb-4 flex-wrap">
                <div className="flex items-center gap-2">
                  <h2 className="text-lg font-semibold text-[var(--text-primary)]">Market Regime</h2>
                </div>
                {/* Coin picker for the regime section — capped at 4 via
                    maxCount so the gauge grid stays 1 row (Aggregate card + 4
                    coins). omitOther because regime is per-coin - an "Others"
                    aggregate regime wouldn't make sense. */}
                <CoinSelector
                  enabled={regimeCoins}
                  onChange={setRegimeCoins}
                  maxCount={4}
                  omitOther
                  compact
                />
              </div>

              {regimeData ? (
                <div className="space-y-4">
                  <div className="grid grid-cols-2 md:grid-cols-5 gap-3 md:gap-4">
                    <div className="col-span-2 md:col-span-1 flex flex-col items-center justify-center p-4 rounded-lg" style={{ backgroundColor: 'rgb(var(--p-inset))' }}>
                      <p className="text-sm text-[var(--text-tertiary)] mb-2">Aggregate</p>
                      <p className="text-4xl font-bold" style={{ color: getRegimeLabel(Math.round(regimeData.aggregateRegime)).color }}>
                        {regimeData.aggregateRegime > 0 ? '+' : ''}{regimeData.aggregateRegime.toFixed(1)}
                      </p>
                      <p className="text-sm text-[var(--text-tertiary)] mt-1">
                        {getRegimeLabel(Math.round(regimeData.aggregateRegime)).label}
                      </p>
                    </div>

                    {/* Up to 4 gauge cards from the user-selected coins. */}
                    {regimeMarkets.map(market => (
                      <RegimeGauge
                        key={market.symbol}
                        value={market.regime}
                        symbol={market.symbol.replace('-USD', '')}
                      />
                    ))}
                  </div>

                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="border-b border-[var(--border-color)]">
                          <th className="text-left py-2 px-3 text-[var(--text-tertiary)] font-medium">Asset</th>
                          <th className="text-right py-2 px-3 text-[var(--text-tertiary)] font-medium">Mark Price</th>
                          <th className="text-right py-2 px-3 text-[var(--text-tertiary)] font-medium">Fair Price</th>
                          <th className="text-right py-2 px-3 text-[var(--text-tertiary)] font-medium">Spread</th>
                          <th className="text-right py-2 px-3 text-[var(--text-tertiary)] font-medium">Volatility</th>
                          <th className="text-right py-2 px-3 text-[var(--text-tertiary)] font-medium">Regime Duration</th>
                        </tr>
                      </thead>
                      <tbody>
                        {regimeMarkets.map(market => {
                          const spread = market.fairBookPx > 0 
                            ? ((market.markPrice - market.fairBookPx) / market.fairBookPx) * 10000 
                            : 0;
                          const durationMins = Math.floor(market.regimeDt / 60);
                          const durationHrs = Math.floor(durationMins / 60);
                          const durationStr = durationHrs > 0 
                            ? `${durationHrs}h ${durationMins % 60}m` 
                            : `${durationMins}m`;
                          
                          return (
                            <tr key={market.symbol} className="border-b border-[var(--border-color)] last:border-b-0 hover:bg-[var(--bg-muted)]/50">
                              <td className="py-2 px-3">
                                <div className="flex items-center gap-2">
                                  <div 
                                    className="w-2 h-2 rounded-full" 
                                    style={{ backgroundColor: getCoinColor(market.symbol.replace('-USD', '')) }} 
                                  />
                                  <span className="font-medium text-[var(--text-primary)]">{market.symbol.replace('-USD', '')}</span>
                                </div>
                              </td>
                              <td className="text-right py-2 px-3 text-[var(--text-primary)] font-mono">
                                ${market.markPrice.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                              </td>
                              <td className="text-right py-2 px-3 text-[var(--text-secondary)] font-mono">
                                ${market.fairBookPx.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                              </td>
                              <td className={cn(
                                "text-right py-2 px-3 font-mono",
                                spread >= 0 ? "text-[var(--pos)]" : "text-[var(--neg)]"
                              )}>
                                {spread >= 0 ? '+' : ''}{spread.toFixed(2)} bps
                              </td>
                              <td className="text-right py-2 px-3 text-[var(--text-primary)] font-mono">
                                {market.regimeVol.toFixed(2)}%
                              </td>
                              <td className="text-right py-2 px-3 text-[var(--text-secondary)]">
                                {durationStr}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-3 md:grid-cols-5 md:gap-4">
                  {Array.from({ length: 5 }, (_, i) => <div key={i} className="h-[170px] animate-pulse rounded-lg bg-[var(--bg-base)]" />)}
                </div>
              )}
            </div>

            {/* Row 1.5: Margin Surface — full width.
                Sits between Market Regime ("what regime are we in?") and the
                rest of the risk panels because it answers "what does that
                regime mean for your margin?" - the natural follow-up
                question after seeing the regime score. */}
            <LazySection minHeight={620}><MarginSurface /></LazySection>

            {/* Row 1.6: Portfolio Margining explainer — full width.
                Follows the margin surface ("what does one position cost?")
                with "what does a HEDGE cost?" - the cross-asset netting that
                the single-coin surface can't show on its own. */}
            <LazySection minHeight={640}><PortfolioMarginCard /></LazySection>

            {/* Mark vs oracle: where BULK prices each market against Pyth spot. */}
            <LazySection minHeight={420}><MarkOraclePanel /></LazySection>

            {/* Row 2: Fair vs Mark Spread + Volatility History (side-by-side). */}
            <LazySection minHeight={380}>
            <ResizableChartRow storageKey="risk-spread-vol" defaultHeight={250}>
              {/* Fair vs Mark Spread (moved up from Row 3 to Row 2-left). */}
              <div className="bg-[var(--role-surface)] rounded-lg border border-[var(--border-color)] p-4 h-full flex flex-col">
                <div className="flex items-center justify-between gap-3 mb-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <h3 className="text-lg font-semibold text-[var(--text-primary)] whitespace-nowrap">Mark vs fair price</h3>
                      {/* Not a bid/ask spread: that is on the Order book page, and is far tighter. */}
                      <InfoTip label="About mark vs fair price">Gap between BULK&apos;s mark and fair price, in bps. Not the order-book spread.</InfoTip>
                    </div>
                  </div>
                  <div className="flex items-center gap-0.5 bg-[var(--bg-muted)] rounded-lg p-0.5">
                    {timeRanges.map(r => (
                      <button
                        key={r.label}
                        onClick={() => setFairSpreadHours(r.hours)}
                        className={cn(
                          "px-3 py-1 text-xs font-medium rounded transition-colors",
                          fairSpreadHours === r.hours
                            ? "bg-[var(--bg-base)] text-[var(--text-primary)] border border-[var(--border-color)]"
                            : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        )}
                      >
                        {r.label}
                      </button>
                    ))}
                  </div>
                </div>
                {/* Single-coin picker — shares visual design with every other
                    coin picker on the site (<CoinPicker>). State is stored as
                    "BTC-USD" but the picker works in bare coin names, so we
                    adapt at the boundary. */}
                <div className="mb-4">
                  <CoinPicker
                    value={fairSpreadSymbol.replace('-USD', '')}
                    onChange={(coin) => setFairSpreadSymbol(`${coin}-USD`)}
                  />
                </div>

                {fairSpreadData.length > 0 ? (
                  <div className="flex-1 min-h-0" style={{ minHeight: 'var(--chart-h, 250px)' }}>
                    <ChartFrame title="Mark vs fair price" className="h-full" yLabel="Gap (bps)" legend={[{ label: 'Positive', color: 'var(--pos)' }, { label: 'Negative', color: 'var(--neg)' }]}>
                    <ResponsiveContainer width="100%" height="100%">
                      <AreaChart data={fairSpreadSliced}>
                        <defs>
                          <linearGradient id="spreadGradientPos" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="5%" stopColor="var(--pos)" stopOpacity={0.3}/>
                            <stop offset="95%" stopColor="var(--pos)" stopOpacity={0}/>
                          </linearGradient>
                          <linearGradient id="spreadGradientNeg" x1="0" y1="1" x2="0" y2="0">
                            <stop offset="5%" stopColor="var(--neg)" stopOpacity={0.3}/>
                            <stop offset="95%" stopColor="var(--neg)" stopOpacity={0}/>
                          </linearGradient>
                        </defs>
                        <XAxis
                          dataKey="timestamp"
                          tickFormatter={(ts) => formatDateForChart(ts, fairSpreadHours)}
                          tick={{ fill: 'var(--text-secondary)', fontSize: 12 }}
                          axisLine={{ stroke: 'var(--border-color)' }}
                          tickLine={false}
                          interval="preserveStartEnd"
                          minTickGap={isMobile ? 30 : 12}
                        />
                        <YAxis
                          tickFormatter={(v) => `${v.toFixed(1)}`}
                          tick={{ fill: 'var(--text-secondary)', fontSize: 12 }}
                          axisLine={{ stroke: 'var(--border-color)' }}
                          tickLine={false}
                          domain={['auto', 'auto']}
                        />
                        <Tooltip content={<ChartTooltip />} />
                        <ReferenceLine y={0} stroke="var(--text-tertiary)" strokeDasharray="3 3" />
                        <Area
                          type="monotone"
                          dataKey="spreadBps"
                          name="Gap (bps)"
                          stroke={fairSpreadSliced[fairSpreadSliced.length - 1]?.spreadBps >= 0 ? 'var(--pos)' : 'var(--neg)'}
                          fill={fairSpreadSliced[fairSpreadSliced.length - 1]?.spreadBps >= 0 ? 'url(#spreadGradientPos)' : 'url(#spreadGradientNeg)'}
                          strokeWidth={2}
                        />
                      </AreaChart>
                    </ResponsiveContainer>
                    </ChartFrame>
                  </div>
                ) : (
                  <div className="flex-1 min-h-0 flex items-center justify-center text-[var(--text-tertiary)]" style={{ minHeight: 'var(--chart-h, 250px)' }}>
                    <p className="text-sm">No spread data yet. Data will appear as it&apos;s collected.</p>
                  </div>
                )}
                {fairSpreadData.length > 1 && (
                  <InteractiveRangeSlider
                    data={fairSpreadData}
                    chartType="area"
                    color="var(--accent)"
                    dataKeys={['spreadBps']}
                    rangeStart={fairSpreadBrush[0]}
                    rangeEnd={fairSpreadBrush[1]}
                    onRangeChange={(s, e) => setFairSpreadBrush([s, e])}
                  />
                )}
              </div>

              {/* Volatility History. */}
              <div className="bg-[var(--role-surface)] rounded-lg border border-[var(--border-color)] p-4 h-full flex flex-col">
                <div className="flex items-center justify-between gap-3 mb-3">
                  <div className="flex items-center gap-2">
                    <h3 className="text-lg font-semibold text-[var(--text-primary)] whitespace-nowrap">Volatility History</h3>
                  </div>
                  <div className="flex items-center gap-0.5 bg-[var(--bg-muted)] rounded-lg p-0.5">
                    {timeRanges.map(r => (
                      <button
                        key={r.label}
                        onClick={() => setVolatilityHours(r.hours)}
                        className={cn(
                          "px-3 py-1 text-xs font-medium rounded transition-colors",
                          volatilityHours === r.hours
                            ? "bg-[var(--bg-base)] text-[var(--text-primary)] border border-[var(--border-color)]"
                            : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        )}
                      >
                        {r.label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="mb-4">
                  <CoinSelector enabled={volatilityCoins} onChange={setVolatilityCoins} omitOther />
                </div>

                {volatilityData.length > 0 ? (
                  <div className="flex-1 min-h-0 relative" style={{ minHeight: 'var(--chart-h, 250px)' }}>
                    <ChartFrame title="Volatility" className="h-full" yLabel="Volatility (bps)" legend={volatilityCoins.filter(c => c !== OTHER_KEY).map(c => ({ label: c, color: getCoinColor(c) }))}>
                    <ResponsiveContainer width="100%" height="100%">
                      <LineChart data={volSliced}>
                        <XAxis
                          dataKey="timestamp"
                          tickFormatter={(ts) => formatDateForChart(ts, volatilityHours)}
                          tick={{ fill: 'var(--text-secondary)', fontSize: 12 }}
                          axisLine={{ stroke: 'var(--border-color)' }}
                          tickLine={false}
                          interval="preserveStartEnd"
                          minTickGap={isMobile ? 30 : 12}
                        />
                        <YAxis
                          tick={{ fill: 'var(--text-secondary)', fontSize: 12 }}
                          axisLine={{ stroke: 'var(--border-color)' }}
                          tickLine={false}
                          tickFormatter={(v) => formatCompact(v)}
                          width={isMobile ? 40 : 60}
                        />
                        <Tooltip content={<ChartTooltip />} />
                        {volatilityCoins
                          .filter(coin => coin !== OTHER_KEY)
                          .map(coin => (
                            <Line
                              key={coin}
                              type="monotone"
                              dataKey={coin}
                              stroke={getCoinColor(coin)}
                              strokeWidth={2}
                              dot={false}
                            />
                          ))}
                      </LineChart>
                    </ResponsiveContainer>
                    </ChartFrame>
                  </div>
                ) : (
                  <div className="flex-1 min-h-0 flex items-center justify-center text-[var(--text-tertiary)]" style={{ minHeight: 'var(--chart-h, 250px)' }}>
                    <p className="text-sm">No volatility data yet. Data will appear as it&apos;s collected.</p>
                  </div>
                )}
                {volChartData.length > 1 && (
                  <InteractiveRangeSlider
                    data={volChartData}
                    chartType="line"
                    color={volLineCoins[0] ? getCoinColor(volLineCoins[0]) : 'var(--accent)'}
                    dataKeys={volLineCoins}
                    colors={Object.fromEntries(volLineCoins.map(c => [c, getCoinColor(c)]))}
                    rangeStart={volBrush[0]}
                    rangeEnd={volBrush[1]}
                    onRangeChange={(s, e) => setVolBrush([s, e])}
                  />
                )}
              </div>
            </ResizableChartRow>
            </LazySection>

            {/* Row 3: Volatility Heatmap + Correlation Matrix (side-by-side).
                Both are driven by the same `heatmapCoins` state so the two
                panels are always in sync. */}
            <LazySection minHeight={420}>
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {/* Volatility Heatmap. */}
              <div className="bg-[var(--role-surface)] rounded-lg border border-[var(--border-color)] p-4">
                <div className="flex items-center justify-between gap-3 mb-3">
                  <div className="flex items-center gap-2">
                    <h3 className="text-lg font-semibold text-[var(--text-primary)] whitespace-nowrap">Volatility Heatmap</h3>
                  </div>
                </div>
                {/* omitOther because the heatmap is per-coin; no max because
                    the bars are vertically stacked and can handle many rows. */}
                <div className="mb-4">
                  <CoinSelector enabled={heatmapCoins} onChange={setHeatmapCoins} omitOther />
                </div>

                {heatmapData && heatmapData.assets.length > 0 ? (
                  <div className="space-y-3">
                    {heatmapData.assets.map((asset, i) => {
                      // Look up the current volatility for THIS asset from
                      // regimeData, not from positional indexing — the old
                      // code assumed heatmapData.assets and regimeData.markets
                      // were in lockstep, but now they're filtered independently.
                      const market = regimeData?.markets.find(m => m.symbol.replace('-USD', '') === asset);
                      const vol = market?.regimeVol || 0;
                      const maxVol = 15; // Assume max 15% vol for scaling
                      const width = Math.min(100, (vol / maxVol) * 100);
                      return (
                        <div key={asset} className="space-y-1">
                          <div className="flex justify-between text-sm">
                            <div className="flex items-center gap-2">
                              <div
                                className="w-3 h-3 rounded-sm"
                                style={{ backgroundColor: getCoinColor(asset) }}
                              />
                              <span className="text-[var(--text-primary)]">{asset}</span>
                            </div>
                            <span className="text-[var(--text-secondary)] font-mono">{vol.toFixed(2)}%</span>
                          </div>
                          <div className="h-3 bg-[var(--bg-muted)] rounded-full overflow-hidden">
                            <div
                              className="h-full rounded-full transition-all duration-500"
                              style={{
                                width: `${width}%`,
                                backgroundColor: getCoinColor(asset),
                              }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="h-[300px] flex items-center justify-center text-[var(--text-tertiary)]">
                    {heatmapCoins.length === 0
                      ? 'Select at least one coin above.'
                      : 'Loading heatmap data...'}
                  </div>
                )}
              </div>

              {/* Correlation Matrix. Shares heatmapCoins so picking in either
                  panel updates both. When many coins are selected, cell values
                  are hidden by default and only revealed on hover, so the
                  matrix doesn't overflow the card. */}
              <div className="bg-[var(--role-surface)] rounded-lg border border-[var(--border-color)] p-4">
                <div className="flex items-center justify-between gap-3 mb-3">
                  <div className="flex items-center gap-2">
                    <h3 className="text-lg font-semibold text-[var(--text-primary)] whitespace-nowrap">Correlation Matrix</h3>
                    <InfoTip>How closely two markets move together: the correlation of their hourly price returns over the last 7 days. +1 moves in step, 0 unrelated, -1 opposite.</InfoTip>
                  </div>
                </div>

                {heatmapData && heatmapData.assets.length > 0 ? (
                  <CorrelationMatrix
                    assets={heatmapData.assets}
                    matrix={heatmapData.matrix}
                  />
                ) : (
                  <div className="h-[300px] flex items-center justify-center text-[var(--text-tertiary)]">
                    {heatmapCoins.length === 0
                      ? 'Select at least one coin in the Volatility Heatmap panel.'
                      : 'Loading correlation data...'}
                  </div>
                )}
              </div>
            </div>
            </LazySection>
          </div>
      </main>
    </div>
  );
}
