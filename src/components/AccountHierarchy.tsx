'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Check, ChevronDown, Copy, PieChart, Wallet } from 'lucide-react';
import { BulkAvatar } from '@/components/BulkAvatar';
import { CoinIcon } from '@/components/CoinIcon';
import { cn } from '@/lib/api';
import { coinOf, money, pnlColor, signed } from '@/lib/walletFormat';
import { accountValue, familyPools, familyTotals, useAccountFamily, type FamilyAccount } from '@/lib/accountFamily';

// The account switcher in the wallet header, in BULK's own style: a plain text
// button ("Master account ⌄") that becomes a filled pill while open, and a frosted
// panel with an "All accounts" row on top, a rounded card per account (the one
// you're on outlined), and a soft wide button at the bottom.
//
// Isolated-margin accounts get their own card right after the account that owns
// them, with their market's coin as the tile. They have no page of their own, so
// their card opens the Accounts tab instead of navigating.

const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;

export function AccountHierarchy({ address, onOpenPortfolio }: { address: string; onOpenPortfolio?: () => void; inline?: boolean }) {
  const router = useRouter();
  const { loading, family } = useAccountFamily(address);
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', down);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('mousedown', down); document.removeEventListener('keydown', key); };
  }, [open]);

  if (loading) return <div className="h-9 w-32 rounded-lg bg-[var(--role-surface-raised)] animate-pulse" />;
  if (!family) return null;

  const me = family.accounts.find((a) => a.pubkey === address);
  const pools = familyPools(family);
  const totals = familyTotals(pools); // isolated accounts included
  const label = !me ? 'Accounts' : me.isMaster ? 'Master' : me.name;

  const copy = (e: React.MouseEvent, pk: string) => {
    e.stopPropagation();
    navigator.clipboard?.writeText(pk).then(() => { setCopied(pk); window.setTimeout(() => setCopied((c) => (c === pk ? null : c)), 1200); }).catch(() => {});
  };
  const go = (a: FamilyAccount) => {
    setOpen(false);
    if (a.kind === 'iso') { onOpenPortfolio?.(); return; }
    if (a.pubkey !== address) router.push(`/wallet/${a.pubkey}`);
  };

  const Tile = ({ a }: { a: FamilyAccount }) => (
    <span className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-[10px] bg-[var(--role-surface-raised)] text-[var(--role-content-muted)]">
      {a.isMaster ? <Wallet className="h-[18px] w-[18px]" strokeWidth={1.6} />
        : a.kind === 'iso' && a.symbol ? <CoinIcon symbol={coinOf(a.symbol)} size={22} />
        : <BulkAvatar seed={a.pubkey} size={40} />}
    </span>
  );

  return (
    <div className="relative shrink-0" ref={ref}>
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-haspopup="dialog"
        className={cn('inline-flex h-8 max-w-[120px] items-center gap-1 rounded-lg px-2.5 text-[13px] transition-colors',
          open ? 'bg-[var(--bg-base)] text-[var(--role-content)] shadow-[inset_0_0_0_1px_var(--border-color)]' : 'text-[var(--role-content)] hover:bg-[var(--role-surface-raised)]')}>
        <span className="truncate">{label}</span>
        <ChevronDown className={cn('h-3.5 w-3.5 shrink-0 text-[var(--role-content-muted)] transition-transform', open && 'rotate-180')} />
      </button>

      {open && (
        <div role="dialog" aria-label="Accounts"
          className="glass-pop absolute right-0 z-50 mt-2 w-[min(300px,calc(100vw-32px))] overflow-hidden rounded-2xl border border-[var(--border-color)] bg-[var(--role-surface)]/90 p-2 shadow-[0_22px_56px_-14px_rgb(0_0_0/0.55)] backdrop-blur-xl animate-[ws-pop_.14s_ease-out]">
          {/* Everything together */}
          <button type="button" onClick={() => { setOpen(false); onOpenPortfolio?.(); }}
            className="flex w-full items-center gap-3 rounded-xl px-3 py-3 text-left transition-colors hover:bg-[var(--role-surface-raised)]">
            <PieChart className="h-[18px] w-[18px] text-[var(--role-content-muted)]" strokeWidth={1.6} />
            <span className="flex-1 text-[14px] text-[var(--role-content)]">All accounts</span>
            <span className="text-right">
              <span className="block text-[13px] tabular-nums text-[var(--role-content-muted)]">{money(totals.value)}</span>
              <span className="block text-[11px] tabular-nums" style={{ color: pnlColor(totals.pnl) }}>{signed(totals.pnl)}</span>
            </span>
          </button>

          <div className="mt-1 max-h-[360px] space-y-1.5 overflow-y-auto">
            {family.accounts.map((a) => {
              const here = a.pubkey === address;
              const s = a.summary;
              const pnl = s ? s.realizedPnl + s.unrealizedPnl : null;
              return (
                <div key={a.pubkey} role="button" tabIndex={0} onClick={() => go(a)} onKeyDown={(e) => { if (e.key === 'Enter') go(a); }}
                  className={cn('flex cursor-pointer items-center gap-3 rounded-xl border px-2.5 py-2.5 transition-colors',
                    here ? 'border-[var(--role-content)] bg-[var(--role-surface-raised)]' : 'border-transparent bg-[var(--role-surface-raised)]/50 hover:bg-[var(--role-surface-raised)]')}>
                  <Tile a={a} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[14px] text-[var(--role-content)]">{a.isMaster ? 'Master account' : a.name}</span>
                    <span className="flex items-center gap-1 text-[12px] text-[var(--role-content-subtle)]">
                      {a.kind === 'iso' ? <span>Isolated margin</span> : (
                        <>
                          <span>{short(a.pubkey)}</span>
                          <button type="button" onClick={(e) => copy(e, a.pubkey)} aria-label="Copy address" className="rounded p-0.5 hover:text-[var(--role-content)]">
                            {copied === a.pubkey ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                          </button>
                        </>
                      )}
                    </span>
                  </span>
                  <span className="shrink-0 text-right">
                    <span className={cn('block text-[14px] tabular-nums', here ? 'text-[var(--role-content)]' : 'text-[var(--role-content-muted)]')}>{s ? money(accountValue(s)) : '—'}</span>
                    {pnl !== null && <span className="block text-[12px] tabular-nums" style={{ color: pnlColor(pnl) }}>{signed(pnl)}</span>}
                  </span>
                </div>
              );
            })}
          </div>

          {onOpenPortfolio && (
            <button type="button" onClick={() => { setOpen(false); onOpenPortfolio(); }}
              className="mt-2 flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-[var(--role-surface-raised)] text-[14px] text-[var(--role-content)] transition-colors hover:brightness-110">
              <PieChart className="h-4 w-4" strokeWidth={1.6} />Family portfolio
            </button>
          )}
        </div>
      )}
    </div>
  );
}
