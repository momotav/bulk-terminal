'use client';

// The "+" in the corner of every page. It opens a menu of tools (charts and the
// basket today, more later); each opens as a floating window over the page, and
// windows can pop out into their own browser window for a second monitor.
// Minimised windows sit beside the "+" as a little dock.

import { useEffect, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';
import { BookOpen, CandlestickChart, ChevronLeft, ChevronRight, Layers, Link2, Plus } from 'lucide-react';
import { cn } from '@/lib/api';
import { CoinIcon } from '@/components/CoinIcon';
import { MAX_LEGS, dock, parseBasketSpec, useDock, type Win } from '@/lib/basket';
import { FloatingWindow } from './FloatingWindow';
import { ChartView } from './ChartView';
import { BasketView } from './BasketView';
import { BookView } from './BookView';
import { useAvailableCoins } from '@/hooks/useAvailableCoins';
import { TOOL_MENU, ToolBody, isTool, openTool, toolDockName, toolIcon, toolTitle } from './tools';
import { ToolLinks } from './ToolLinks';
import { CoinSearch, useMarkets } from './parts';
import { BasketLink } from './BasketLink';

const BASE_LAYER = 60;

export function popOut(win: Win) {
  const q = `id=${encodeURIComponent(win.id)}&` + (win.kind === 'basket' ? `kind=basket&iv=${win.interval}`
    : `kind=${win.kind}&coin=${encodeURIComponent(win.coin ?? '')}&iv=${win.interval}${win.book ? '&book=1' : ''}`
      + (win.coin2 ? `&coin2=${encodeURIComponent(win.coin2)}` : '') + (win.address ? `&address=${encodeURIComponent(win.address)}` : ''));
  const w = win.kind === 'chart' ? Math.max(win.book ? 960 : 720, win.w) : win.kind === 'book' ? Math.max(300, win.w) : Math.max(420, win.w);
  const h = Math.max(520, win.h);
  // Open to the right of this browser window, where a second screen usually is.
  const left = window.screenX + window.outerWidth - Math.min(w, 200);
  const top = window.screenY + 80;
  const opened = window.open(`/window?${q}`, `bulkstats-${win.id}`, `popup=yes,width=${w},height=${h},left=${left},top=${top}`);
  if (opened) dock.popOut(win.id);
}

function useIsMobile() {
  const [m, setM] = useState(false);
  useEffect(() => {
    const q = window.matchMedia('(max-width: 639px)');
    const on = () => setM(q.matches);
    on(); q.addEventListener('change', on);
    return () => q.removeEventListener('change', on);
  }, []);
  return m;
}

export function Workspace() {
  const path = usePathname();
  const st = useDock();
  const mobile = useIsMobile();
  const [dockHover, setDockHover] = useState<number | null>(null);
  const [menu, setMenu] = useState<'closed' | 'root' | 'chart' | 'book'>('closed');
  const menuRef = useRef<HTMLDivElement | null>(null);
  const { markets } = useMarkets();

  // A shared ?basket= link opens its charts and the basket.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search).get('basket');
    if (!q) return;
    const legs = parseBasketSpec(q);
    if (legs.length) dock.loadBasket(legs);
    const url = new URL(window.location.href); url.searchParams.delete('basket');
    window.history.replaceState(window.history.state, '', url.toString());
  }, []);

  // Pages (and older code) can open a chart by event.
  useEffect(() => {
    const on = (e: Event) => { const c = (e as CustomEvent<string>).detail; if (c) dock.openChart(c); };
    window.addEventListener('bulkstats:open-chart', on);
    return () => window.removeEventListener('bulkstats:open-chart', on);
  }, []);

  useEffect(() => {
    if (menu === 'closed') return;
    const away = (e: MouseEvent) => { if (!menuRef.current?.contains(e.target as Node)) setMenu('closed'); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenu((m) => (m === 'root' ? 'closed' : m === 'closed' ? m : 'root')); };
    document.addEventListener('mousedown', away); document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', esc); };
  }, [menu]);

  const { allMarkets } = useAvailableCoins();
  // Windows outlined while a "+" menu item that would connect to them is hovered.
  const [aim, setAim] = useState<string[]>([]);
  useEffect(() => {
    const els = aim.map((id) => document.querySelector<HTMLElement>(`[data-win-id="${id}"]`)).filter(Boolean) as HTMLElement[];
    els.forEach((e) => e.classList.add('ws-link-target'));
    return () => els.forEach((e) => e.classList.remove('ws-link-target'));
  }, [aim.join(',')]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (menu === 'closed') setAim([]); }, [menu]);
  if (path?.startsWith('/window') || path?.startsWith('/wrapped/')) return null; // own windows; Wrapped is full screen

  // Stacking by z-index only: reordering the DOM while a button is pressed swallows its click.
  const rank = new Map([...st.windows].sort((a, b) => a.z - b.z).map((w, i) => [w.id, i]));
  const minimized = st.windows.filter((w) => w.min || w.popped);
  const linkIds = st.windows.filter((w) => w.kind === 'chart' && !w.min && !w.popped).map((w) => w.id);
  const full = st.windows.filter((w) => w.kind === 'chart').length >= MAX_LEGS;
  const canBasket = !st.windows.some((w) => w.kind === 'basket');
  const closedCoins = new Set(allMarkets.filter((m) => m.status === 'CLOSED' || m.status === 'SUSPENDED').map((m) => m.coin));
  // Exactly two charts on screen: the line between them also offers their pair chart.
  const two = linkIds.length === 2 ? linkIds.map((id) => st.windows.find((w) => w.id === id)?.coin ?? '') : null;
  const pairOf: [string, string] | null = two && two[0] && two[1] && two[0] !== two[1] && !two.some((c) => closedCoins.has(c))
    && !st.windows.some((w) => w.kind === 'pair' && new Set([w.coin, w.coin2]).has(two[0]) && new Set([w.coin, w.coin2]).has(two[1]))
    ? [two[0], two[1]] : null;

  // While the "+" menu is open: what each item would connect to among the open windows,
  // said quietly under the item; hovering the item outlines those windows.
  const shown = st.windows.filter((w) => !w.min && !w.popped);
  const charts = shown.filter((w) => w.kind === 'chart');
  const lastChart = [...charts].sort((a, b) => b.z - a.z)[0];
  const coinsOf = (ws: typeof charts) => ws.map((w) => w.coin).join(', ');
  const links: Record<string, { hint: string; ids: string[] } | undefined> = charts.length ? {
    chart: canBasket ? { hint: `Pairs with your ${coinsOf(charts)} chart${charts.length > 1 ? 's' : ''}`, ids: charts.map((w) => w.id) } : undefined,
    book: { hint: `Snaps into your ${lastChart.coin} chart`, ids: [lastChart.id] },
    basket: { hint: `Starts from your ${coinsOf(charts)} chart${charts.length > 1 ? 's' : ''}`, ids: charts.map((w) => w.id) },
    depth: lastChart.depth ? undefined : { hint: `Snaps into your ${lastChart.coin} chart`, ids: [lastChart.id] },
    walls: { hint: `Draws walls on your ${charts.length > 1 ? `${charts.length} charts` : `${lastChart.coin} chart`}`, ids: charts.map((w) => w.id) },
    regime: { hint: `Tags your ${charts.length > 1 ? `${charts.length} charts` : `${lastChart.coin} chart`}`, ids: charts.map((w) => w.id) },
    pair: charts.length >= 2 && charts[0].coin !== charts[1].coin ? { hint: `${charts[0].coin}/${charts[1].coin} from your charts`, ids: [charts[0].id, charts[1].id] } : undefined,
  } : {};
  const hov = (k: string) => ({ hint: links[k]?.hint, onAim: (on: boolean) => setAim(on ? links[k]?.ids ?? [] : []) });

  return (
    <>
      {st.windows.map((w) => (
        <FloatingWindow key={w.id} win={w} layer={BASE_LAYER + (rank.get(w.id) ?? 0)} mobile={mobile}
          icon={isTool(w.kind) ? toolIcon(w) : w.kind === 'basket' ? <Layers className="w-3.5 h-3.5 text-[var(--text-secondary)]" /> : <CoinIcon symbol={w.coin ?? ''} size={15} className="shrink-0" />}
          title={isTool(w.kind) ? toolTitle(w) : w.kind === 'chart' ? `${w.coin}-USD` : w.kind === 'book' ? `${w.coin} book` : `Basket${st.legs.length ? ` · ${st.legs.length}` : ''}`}
          extra={w.kind === 'book' || w.kind === 'depth' ? (
            <button type="button" onClick={() => (w.kind === 'book' ? dock.attachBook(w.id) : dock.attachDepth(w.id))} title={`Attach to the ${w.coin} chart`} aria-label={`Attach to the ${w.coin} chart`}
              className="flex items-center gap-1 h-7 px-2 rounded-md text-[11px] font-medium text-[var(--text-tertiary)] hover:bg-[var(--bg-base)] hover:text-[var(--text-primary)] transition-colors">
              <Link2 className="w-3.5 h-3.5" />Attach
            </button>
          ) : undefined}
          onPopOut={() => popOut(w)}>
          {w.kind === 'chart'
            ? <ChartView coin={w.coin ?? 'BTC'} interval={w.interval} onInterval={(v) => dock.setWinInterval(w.id, v)}
                book={!!w.book} onToggleBook={() => dock.toggleBook(w.id)} onDetachBook={mobile ? undefined : () => dock.detachBook(w.id)}
                depth={!!w.depth} onToggleDepth={() => dock.toggleDepth(w.id)} onDetachDepth={mobile ? undefined : () => dock.detachDepth(w.id)} />
            : isTool(w.kind)
              ? <ToolBody win={w} patch={(p) => dock.patchTool(w.id, p)} onInterval={(v) => dock.setWinInterval(w.id, v)} />
            : w.kind === 'book'
              ? <BookView coin={w.coin ?? 'BTC'} />
              : <BasketView interval={w.interval} onInterval={(v) => dock.setWinInterval(w.id, v)} />}
        </FloatingWindow>
      ))}

      {/* Two charts on screen and no basket yet: link them, with a way in. */}
      {!mobile && linkIds.length >= 2 && (canBasket || pairOf) && (
        <BasketLink ids={linkIds} below={BASE_LAYER - 1} above={BASE_LAYER + st.windows.length + 1} basket={canBasket} pair={pairOf} />
      )}

      {/* Tools working on charts: a quiet dashed link from Wall watch / Market regime / a
          floating depth meter to each chart it is feeding. */}
      {!mobile && <ToolLinks windows={st.windows} below={BASE_LAYER - 1} />}

      {/* Dock: minimised windows, then the "+" */}
      <div ref={menuRef} className="fixed bottom-4 right-4 z-[90] flex items-end gap-2">
        {minimized.length > 0 && (
          <div onMouseLeave={() => setDockHover(null)} className="ws-pop glass-pop flex items-end gap-1.5 rounded-2xl border border-[var(--border-color)] bg-[var(--bg-muted)] p-1.5 shadow-xl">
            {minimized.map((w, i) => {
              const name = `${isTool(w.kind) ? toolDockName(w) : w.kind === 'chart' ? `${w.coin}-USD` : w.kind === 'book' ? `${w.coin} order book` : 'Basket'}`;
              // Dock magnify: the icon under the mouse grows most, its neighbours a little.
              const d = dockHover === null ? 9 : Math.abs(i - dockHover);
              // Real size, not a transform, so the tray grows with the icon instead of
              // the icon spilling over its edge.
              const box = d === 0 ? 48 : d === 1 ? 41 : 36;
              const scale = box / 36;
              return (
                <button key={w.id} type="button"
                  onMouseEnter={() => setDockHover(i)} onFocus={() => setDockHover(i)} onBlur={() => setDockHover(null)}
                  // A popped-out window lives in its own browser window: bring that one forward.
                  onClick={() => (w.popped ? window.open('', `bulkstats-${w.id}`)?.focus() : dock.minimize(w.id, false))}
                  aria-label={`${name}${w.popped ? ' (in its own window)' : ''}`}
                  className={cn('ws-pop group relative shrink-0 rounded-xl bg-[var(--bg-base)] border flex items-center justify-center', w.popped ? 'border-dashed border-[var(--text-tertiary)]' : 'border-[var(--border-color)]', d === 0 && 'shadow-lg')}
                  style={{ width: box, height: box, transition: 'width 240ms cubic-bezier(.22,1,.36,1), height 240ms cubic-bezier(.22,1,.36,1), box-shadow 200ms ease' }}>
                  <span className="flex items-center justify-center" style={{ transform: `scale(${scale})`, transition: 'transform 240ms cubic-bezier(.22,1,.36,1)' }}>
                    {isTool(w.kind) ? toolIcon(w, 20) : w.kind === 'basket' ? <Layers className="w-4 h-4 text-[var(--text-secondary)]" /> : <CoinIcon symbol={w.coin ?? ''} size={20} />}
                  </span>
                  {w.kind === 'book' && <BookOpen className="absolute -right-1 -bottom-1 w-3.5 h-3.5 p-[1px] rounded bg-[var(--bg-muted)] text-[var(--text-secondary)]" />}
                  <span aria-hidden className="glass-pop pointer-events-none absolute bottom-full left-1/2 mb-2 whitespace-nowrap rounded-md border border-[var(--border-color)] bg-[var(--bg-muted)] px-2 py-1 text-[11px] font-medium text-[var(--text-primary)] shadow-lg"
                    style={{ opacity: d === 0 ? 1 : 0, transform: `translateX(-50%) translateY(${d === 0 ? 0 : 4}px)`, transition: 'opacity 180ms ease, transform 220ms cubic-bezier(.22,1,.36,1)' }}>
                    {name}{w.popped && <span className="text-[var(--text-tertiary)]"> · own window</span>}
                  </span>
                </button>
              );
            })}
          </div>
        )}

        <div className="relative">
          {menu !== 'closed' && (
            <div key={menu} className="ws-pop glass-pop absolute bottom-full right-0 mb-2.5 w-[280px] rounded-xl border border-[var(--border-color)] bg-[var(--bg-muted)] p-1.5 shadow-2xl">
              {menu === 'root' ? (
                <>
                  <MenuItem icon={<CandlestickChart className="w-4 h-4" />} title="Chart" sub="Candles for any market" more disabled={full} onClick={() => setMenu('chart')} {...hov('chart')} />
                  <MenuItem icon={<BookOpen className="w-4 h-4" />} title="Order book" sub="Live depth for any market" {...hov('book')}
                    more={!lastChart || !!lastChart.book} onClick={() => { if (lastChart && !lastChart.book) { dock.toggleBook(lastChart.id); setMenu('closed'); } else setMenu('book'); }} />
                  <MenuItem icon={<Layers className="w-4 h-4" />} title="Basket" sub="Long and short several markets, see the margin" {...(canBasket ? hov('basket') : {})}
                    onClick={() => { dock.openBasket(); setMenu('closed'); }} />
                  <div className="my-1 h-px bg-[var(--border-color)]" />
                  {TOOL_MENU.map((t) => (
                    <MenuItem key={t.kind} icon={t.icon} title={t.title} sub={t.sub} {...hov(t.kind)}
                      onClick={() => {
                        // With a chart open, the depth meter goes straight into it; the pair chart uses the open charts.
                        if (t.kind === 'depth' && links.depth) dock.toggleDepth(lastChart.id);
                        else if (t.kind === 'pair' && links.pair) dock.openTool('pair', { coin: charts[0].coin, coin2: charts[1].coin });
                        else openTool(t.kind);
                        setMenu('closed');
                      }} />
                  ))}
                  {st.windows.length > 0 && (
                    <>
                      <div className="my-1 h-px bg-[var(--border-color)]" />
                      <button type="button" onClick={() => { dock.closeAll(); setMenu('closed'); }}
                        className="w-full text-left px-2.5 py-1.5 rounded-md text-[12px] text-[var(--text-tertiary)] hover:bg-[var(--bg-base)] hover:text-[var(--text-primary)]">
                        Close all windows
                      </button>
                    </>
                  )}
                </>
              ) : (
                <>
                  <button type="button" onClick={() => setMenu('root')} className="flex items-center gap-1 px-1.5 py-1 mb-1 text-[12px] text-[var(--text-tertiary)] hover:text-[var(--text-primary)]">
                    <ChevronLeft className="w-3.5 h-3.5" /> {menu === 'book' ? 'Order book' : 'Chart'}
                  </button>
                  <CoinSearch markets={markets} onPick={(c) => { if (menu === 'book') dock.openBook(c); else dock.openChart(c); setMenu('closed'); }} />
                </>
              )}
            </div>
          )}
          <button type="button" onClick={() => setMenu((m) => (m === 'closed' ? 'root' : 'closed'))} aria-label="Open a tool" aria-expanded={menu !== 'closed'}
            className="group w-12 h-12 rounded-full flex items-center justify-center border border-[var(--border-color)] bg-[var(--bg-muted)] text-[var(--text-primary)] shadow-xl hover:border-[var(--accent)] hover:shadow-[0_0_0_4px_rgb(243_182_91/0.12),0_10px_30px_rgba(0,0,0,0.3)] hover:-translate-y-0.5 transition-[border-color,box-shadow,transform] duration-300">
            <Plus className={cn('w-5 h-5 transition-transform duration-300 ease-out', menu !== 'closed' ? 'rotate-45' : 'group-hover:rotate-90')} />
          </button>
        </div>
      </div>
    </>
  );
}

function MenuItem({ icon, title, sub, onClick, more, disabled, hint, onAim }: {
  icon: React.ReactNode; title: string; sub: string; onClick: () => void; more?: boolean; disabled?: boolean;
  /** What it would connect to among the open windows, said quietly. */ hint?: string; onAim?: (on: boolean) => void;
}) {
  return (
    <button type="button" onClick={onClick} disabled={disabled}
      onMouseEnter={() => onAim?.(true)} onMouseLeave={() => onAim?.(false)} onFocus={() => onAim?.(true)} onBlur={() => onAim?.(false)}
      className="w-full flex items-center gap-3 px-2.5 py-2 rounded-lg text-left hover:bg-[var(--bg-base)] disabled:opacity-40">
      <span className="w-8 h-8 rounded-lg flex items-center justify-center bg-[var(--bg-base)] border border-[var(--border-color)] text-[var(--text-primary)] shrink-0">{icon}</span>
      <span className="flex-1 min-w-0">
        <span className="block text-[13px] font-medium text-[var(--text-primary)]">{title}</span>
        <span className="block text-[12px] text-[var(--text-tertiary)] truncate">{sub}</span>
        {hint && (
          <span className="mt-0.5 flex items-center gap-1 text-[11px] text-[var(--accent)] opacity-80 ws-pop">
            <Link2 className="h-3 w-3 shrink-0" /><span className="truncate">{hint}</span>
          </span>
        )}
      </span>
      {more && <ChevronRight className="w-4 h-4 text-[var(--text-tertiary)]" />}
    </button>
  );
}
