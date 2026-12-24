'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

/**
 * A small "i" that holds an explanation, so sections can stay short. Opens on hover
 * (desktop) or tap (phone). The note floats in frosted glass to the RIGHT of the icon,
 * level with it, so it never covers the text it explains (it flips to the left only
 * when there's no room), and it fades and slides in.
 */
const GAP = 10;
const FADE_MS = 160;

export function InfoTip({ children, label = 'More info', width = 300 }: { children: ReactNode; label?: string; width?: number }) {
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [shown, setShown] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number; side: 'right' | 'left' } | null>(null);
  const btn = useRef<HTMLButtonElement | null>(null);
  const panel = useRef<HTMLDivElement | null>(null);
  const closeT = useRef<number | null>(null);

  const place = () => {
    const r = btn.current?.getBoundingClientRect(); if (!r) return;
    const w = Math.min(width, window.innerWidth - 16);
    const right = r.right + GAP + w <= window.innerWidth - 8;
    const left = right ? r.right + GAP : Math.max(8, r.left - GAP - w);
    // Level with the icon: the panel's first line sits at the icon's height.
    const top = Math.max(8, r.top + r.height / 2 - 18);
    setPos({ left, top, side: right ? 'right' : 'left' });
  };

  // Open: mount, place, then fade in on the next frame. Close: fade out, then unmount.
  useEffect(() => {
    if (closeT.current) { window.clearTimeout(closeT.current); closeT.current = null; }
    if (open) {
      place(); setMounted(true);
      const f = requestAnimationFrame(() => requestAnimationFrame(() => setShown(true)));
      return () => cancelAnimationFrame(f);
    }
    setShown(false);
    closeT.current = window.setTimeout(() => setMounted(false), FADE_MS);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!btn.current?.contains(e.target as Node) && !panel.current?.contains(e.target as Node)) setOpen(false); };
    const off = () => setOpen(false);
    document.addEventListener('mousedown', close); window.addEventListener('scroll', off, true); window.addEventListener('resize', off);
    return () => { document.removeEventListener('mousedown', close); window.removeEventListener('scroll', off, true); window.removeEventListener('resize', off); };
  }, [open]);

  const nudge = pos?.side === 'left' ? 6 : -6;
  return (
    <>
      <button ref={btn} type="button" aria-label={label} aria-expanded={open}
        onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)} onClick={() => setOpen((o) => !o)}
        className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-[var(--role-surface-raised)] align-middle text-[var(--text-tertiary)] transition-colors hover:bg-[var(--border-color)] hover:text-[var(--text-primary)]">
        <svg viewBox="0 0 16 16" width="10" height="10" aria-hidden><circle cx="8" cy="3.6" r="1.3" fill="currentColor" /><rect x="6.9" y="6.3" width="2.2" height="7" rx="1.1" fill="currentColor" /></svg>
      </button>
      {mounted && pos && typeof document !== 'undefined' && createPortal(
        <div ref={panel} role="tooltip" onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)}
          className="glass-tooltip fixed z-[200] px-3.5 py-3 text-[12px] font-normal not-italic leading-relaxed tracking-normal text-[var(--text-secondary)]"
          style={{
            left: pos.left, top: pos.top, width: Math.min(width, window.innerWidth - 16),
            opacity: shown ? 1 : 0,
            transform: shown ? 'translateX(0) scale(1)' : `translateX(${nudge}px) scale(0.98)`,
            transformOrigin: pos.side === 'right' ? 'left center' : 'right center',
            transition: `opacity ${FADE_MS}ms ease-out, transform ${FADE_MS + 60}ms cubic-bezier(.22,1,.36,1)`,
          }}>
          {children}
        </div>,
        document.body,
      )}
    </>
  );
}
