'use client';

import { useEffect, useRef } from 'react';
import type { Win } from '@/lib/basket';
import { route, type Box } from './BasketLink';

// When a tool is feeding charts, a quiet dashed line links them, like the gold basket
// line links charts: Wall watch and Market regime to every open chart (they draw walls
// and the regime tag on them), a floating depth meter to its market's chart. Neutral
// colour and no pill, so it reads as "connected", not as an action. Positions are read
// each frame straight from the windows, so the lines follow while dragging.

const linked = (tool: Win, chart: Win) =>
  tool.kind === 'walls' || tool.kind === 'regime' ? true : tool.kind === 'depth' ? tool.coin === chart.coin : false;

export function ToolLinks({ windows, below }: { windows: Win[]; below: number }) {
  const svg = useRef<SVGSVGElement | null>(null);
  const visible = (w: Win) => !w.min && !w.popped;
  const tools = windows.filter((w) => (w.kind === 'walls' || w.kind === 'regime' || w.kind === 'depth') && visible(w));
  const charts = windows.filter((w) => w.kind === 'chart' && visible(w));
  const pairs = tools.flatMap((t) => charts.filter((c) => linked(t, c)).map((c) => [t.id, c.id] as const));
  const key = pairs.map((p) => p.join('>')).join(',');

  useEffect(() => {
    let raf = 0;
    const box = (id: string): Box | null => {
      const r = document.querySelector<HTMLElement>(`[data-win-id="${id}"]`)?.getBoundingClientRect();
      return r && r.width > 0 ? { l: r.left, t: r.top, r: r.right, b: r.bottom, cx: r.left + r.width / 2, cy: r.top + r.height / 2 } : null;
    };
    const frame = () => {
      const s = svg.current;
      if (s) {
        s.querySelectorAll<SVGGElement>('g[data-pair]').forEach((g, i) => {
          const p = pairs[i]; const a = p && box(p[0]); const b = p && box(p[1]);
          const overlap = a && b && a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b;
          g.style.opacity = a && b && !overlap ? '1' : '0';
          if (!a || !b || overlap) return;
          const r = route(a, b);
          g.querySelectorAll('path').forEach((path) => path.setAttribute('d', r.d));
          const ends = g.querySelectorAll('circle');
          r.ends.forEach(([x, y], k) => { ends[k]?.setAttribute('cx', String(x)); ends[k]?.setAttribute('cy', String(y)); });
        });
      }
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!pairs.length) return null;
  return (
    <svg ref={svg} aria-hidden className="pointer-events-none fixed inset-0 h-screen w-screen basket-link-in" style={{ zIndex: below }}>
      {pairs.map((p) => (
        <g key={p.join('>')} data-pair="" style={{ transition: 'opacity 200ms' }}>
          <path fill="none" strokeWidth={1.25} strokeDasharray="4 5" style={{ stroke: 'var(--text-tertiary)', opacity: 0.75 }} className="basket-link-flow" />
          <circle r={2.5} style={{ fill: 'var(--text-tertiary)' }} />
          <circle r={2.5} style={{ fill: 'var(--text-tertiary)' }} />
        </g>
      ))}
    </svg>
  );
}
