'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { ArrowUpRight } from 'lucide-react';
import { cn, formatNumber, wallet, type WalletData } from '@/lib/api';
import { accountValue, familyTotals, type AccountFamily, type FamilyAccount } from '@/lib/accountFamily';
import { coinOf, formatPx, money, pnlColor, signed } from '@/lib/walletFormat';
import { BulkAvatar } from '@/components/BulkAvatar';
import { StatStrip } from '@/components/wallet/WalletPanels';
import { Chip, MarketCell, levChip } from '@/components/wallet/BulkRow';

// A master wallet and its sub-accounts, laid out like BULK's own tables: one row
// per account (value, PnL, exposure, share of the total), then every open
// position with the account it sits in. Isolated margin is a margin mode, not an
// account: its collateral is counted in the account that owns it, and its
// positions carry an "Isolated" chip.

type Position = NonNullable<WalletData['live']>['positions'][number] & { iso?: boolean };
type Row = Position & { account: FamilyAccount };

const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;

export function FamilyPortfolio({ family, current }: { family: AccountFamily; current: string }) {
  const [scope, setScope] = useState<'all' | string>('all');
  const [positions, setPositions] = useState<Record<string, Position[] | null>>({});
  const accounts = family.accounts;

  // Positions only for accounts that hold any, two at a time.
  useEffect(() => {
    let cancelled = false;
    const todo = accounts.filter((a) => (a.summary?.positionsCount ?? 0) > 0).map((a) => a.pubkey);
    const empty: Record<string, Position[] | null> = {};
    accounts.forEach((a) => { if (!todo.includes(a.pubkey)) empty[a.pubkey] = []; });
    setPositions(empty);
    const run = async () => {
      while (todo.length && !cancelled) {
        const pk = todo.shift()!;
        let got: Position[] | null = null;
        for (let attempt = 0; attempt < 3 && !cancelled && got === null; attempt++) {
          try { got = ((await wallet.getWallet(pk)).live?.positions ?? []) as Position[]; }
          catch { await new Promise((r) => setTimeout(r, 800 * (attempt + 1))); }
        }
        if (!cancelled) setPositions((p) => ({ ...p, [pk]: got ?? [] }));
      }
    };
    run(); run();
    return () => { cancelled = true; };
  }, [accounts]);

  const inScope = scope === 'all' ? accounts : accounts.filter((a) => a.pubkey === scope);
  const totals = familyTotals(inScope);
  const allTotals = familyTotals(accounts);
  const one = scope === 'all' ? null : inScope[0];
  const sorted = useMemo(() => [...accounts].sort((a, b) => Number(b.isMaster) - Number(a.isMaster) || accountValue(b.summary) - accountValue(a.summary)), [accounts]);

  const rows: Row[] = inScope
    .flatMap((a) => (positions[a.pubkey] ?? []).map((p) => ({ ...p, account: a })))
    .sort((x, y) => Math.abs(y.notional) - Math.abs(x.notional));
  const loadingPositions = inScope.some((a) => positions[a.pubkey] === undefined);
  const pick = (pk: string) => setScope((cur) => (cur === pk ? 'all' : pk));

  return (
    <div className="flex flex-col">
      <StatStrip items={[
        { label: 'Account value', hint: one ? one.name : `All ${accounts.length} accounts`, value: money(totals.value) },
        { label: 'Total PnL', hint: `${signed(totals.realized)} realized`, value: signed(totals.pnl), color: pnlColor(totals.pnl) },
        { label: 'Unrealized PnL', hint: `${totals.positions} open position${totals.positions === 1 ? '' : 's'}`, value: signed(totals.unrealized), color: pnlColor(totals.unrealized) },
        { label: 'Exposure', hint: totals.value > 0 && totals.notional > 0 ? `${(totals.notional / totals.value).toFixed(2)}x leverage` : 'Nothing open', value: money(totals.notional) },
      ]} />

      {family.partial && (
        <div className="px-5 py-2 text-[12px] text-[var(--role-content-subtle)] border-b border-[var(--border-color)]">Some accounts didn&apos;t load, so these totals are low. They refresh on the next visit.</div>
      )}

      <section className="border-b border-[var(--border-color)]">
        <SectionHead title="Accounts" count={accounts.length}
          right={scope !== 'all' && <button type="button" onClick={() => setScope('all')} className="text-[12px] text-[var(--role-content-muted)] hover:text-[var(--role-content)]">Show all</button>} />
        <div className="overflow-x-auto">
          <table className="w-full min-w-[680px] text-[14px] whitespace-nowrap">
            <thead>
              <tr className="text-[12px] text-[var(--role-content-muted)] border-b border-[var(--border-color)]">
                <th className="text-left font-normal px-5 py-2">Account</th>
                <th className="text-right font-normal px-3 py-2">Value</th>
                <th className="text-right font-normal px-3 py-2">Total PnL</th>
                <th className="text-right font-normal px-3 py-2">Unrealized</th>
                <th className="text-right font-normal px-3 py-2">Exposure</th>
                <th className="text-right font-normal px-3 py-2">Positions</th>
                <th className="text-right font-normal px-5 py-2">Share</th>
              </tr>
            </thead>
            <tbody>
              {sorted.map((a) => {
                const s = a.summary;
                const v = accountValue(s);
                const pnl = s ? s.realizedPnl + s.unrealizedPnl : null;
                const share = s && allTotals.value > 0 ? Math.max(0, v / allTotals.value) : 0;
                const on = scope === a.pubkey;
                const empty = !!s && Math.abs(v) < 0.01 && Math.abs(pnl ?? 0) < 0.01 && s.positionsCount === 0;
                const dash = <span className="text-[var(--role-content-subtle)]">—</span>;
                return (
                  <tr key={a.pubkey} onClick={() => pick(a.pubkey)} aria-selected={on} title={on ? 'Click again to show every account' : 'Show only this account’s positions'}
                    className={cn('cursor-pointer transition-colors tabular-nums', on ? 'bg-[var(--role-surface-raised)]' : 'hover:bg-[var(--role-surface-raised)]/50', empty && 'opacity-60')}>
                    <td className="px-5 py-2.5">
                      <span className="flex items-center gap-2.5">
                        <BulkAvatar seed={a.pubkey} size={20} round />
                        <span className="text-[var(--role-content)]">{a.isMaster ? 'Master' : a.name}</span>
                        <span className="text-[12px] text-[var(--role-content-subtle)]">{short(a.pubkey)}</span>
                        {a.pubkey === current && <Chip>Viewing</Chip>}
                      </span>
                    </td>
                    <td className="px-3 py-2.5 text-right text-[var(--role-content)]">{s ? money(v) : dash}</td>
                    <td className="px-3 py-2.5 text-right" style={{ color: pnl === null || empty ? undefined : pnlColor(pnl) }}>{pnl === null || empty ? dash : signed(pnl)}</td>
                    <td className="px-3 py-2.5 text-right" style={{ color: s && s.unrealizedPnl ? pnlColor(s.unrealizedPnl) : undefined }}>{s && s.unrealizedPnl ? signed(s.unrealizedPnl) : dash}</td>
                    <td className="px-3 py-2.5 text-right text-[var(--role-content)]">{s && s.notional ? money(Math.abs(s.notional)) : dash}</td>
                    <td className="px-3 py-2.5 text-right text-[var(--role-content)]">{s ? s.positionsCount : dash}</td>
                    <td className="px-5 py-2.5">
                      <span className="flex items-center justify-end gap-2">
                        <span className="h-1 w-16 rounded-full bg-[var(--role-surface-raised)] overflow-hidden">
                          <span className="block h-full rounded-full bg-[var(--accent)]" style={{ width: `${Math.max(share > 0 ? 4 : 0, share * 100)}%` }} />
                        </span>
                        <span className="w-12 text-right text-[12px] text-[var(--role-content-muted)]">{(share * 100).toFixed(1)}%</span>
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {one && one.pubkey !== current && (
          <div className="px-5 py-3 border-t border-[var(--border-color)]">
            <Link href={`/wallet/${one.pubkey}`} className="inline-flex items-center gap-1 h-8 px-3 rounded-lg border border-[var(--border-color)] text-[13px] text-[var(--role-content)] hover:bg-[var(--role-surface-raised)] transition-colors">
              Open {one.isMaster ? 'master account' : one.name} <ArrowUpRight className="w-3.5 h-3.5" />
            </Link>
          </div>
        )}
      </section>

      <section>
        <SectionHead title="Open positions" count={rows.length || undefined}
          right={rows.length > 0 && one && <span className="text-[12px] text-[var(--role-content-subtle)]">{one.isMaster ? 'Master' : one.name} only</span>} />
        {rows.length === 0 ? (
          <div className="py-10 text-center text-[13px] text-[var(--role-content-muted)] border-t border-[var(--border-color)]">
            {loadingPositions ? 'Loading positions…' : one ? 'No open positions in this account.' : 'No open positions in any account.'}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] whitespace-nowrap text-[14px]">
              <thead>
                <tr className="text-[12px] text-[var(--role-content-muted)] border-b border-[var(--border-color)]">
                  <th className="text-left font-normal px-5 py-2">Market</th>
                  <th className="text-right font-normal px-3 py-2">Size</th>
                  <th className="text-right font-normal px-3 py-2">Value</th>
                  <th className="text-right font-normal px-3 py-2">Entry</th>
                  <th className="text-right font-normal px-3 py-2">Mark</th>
                  <th className="text-right font-normal px-3 py-2">PnL (ROE%)</th>
                  <th className="text-right font-normal px-5 py-2">Liq. Price</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--role-line-subtle)]">
                {rows.map((r) => {
                  const long = r.size > 0;
                  const margin = r.leverage > 0 ? Math.abs(r.notional) / r.leverage : null;
                  return (
                    <tr key={`${r.account.pubkey}:${r.symbol}:${r.iso ? 'i' : 'c'}`} className="font-medium tabular-nums">
                      <td className="px-5 py-2.5">
                        <MarketCell symbol={r.symbol} long={long} chips={[
                          levChip(r.leverage),
                          r.iso && <Chip title="Isolated margin: this position has its own collateral">Isolated</Chip>,
                          scope === 'all' && (r.account.isMaster ? 'Master' : r.account.name),
                        ]} />
                      </td>
                      <td className="px-3 py-2.5 text-right" style={{ color: long ? 'var(--pos)' : 'var(--neg)' }}>{formatNumber(Math.abs(r.size), 4)} {coinOf(r.symbol)}</td>
                      <td className="px-3 py-2.5 text-right text-[var(--role-content)]">{money(Math.abs(r.notional))}</td>
                      <td className="px-3 py-2.5 text-right text-[var(--role-content)]">{formatPx(r.price)}</td>
                      <td className="px-3 py-2.5 text-right text-[var(--role-content)]">{r.fairPrice ? formatPx(r.fairPrice) : '—'}</td>
                      <td className="px-3 py-2.5 text-right" style={{ color: pnlColor(r.unrealizedPnl) }}>{signed(r.unrealizedPnl)}{margin ? <span className="text-[13px]"> ({((r.unrealizedPnl / margin) * 100).toFixed(2)}%)</span> : null}</td>
                      <td className="px-5 py-2.5 text-right text-[var(--role-content)]">{r.liquidationPrice > 0 ? formatPx(r.liquidationPrice) : '—'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

/** Section title with a muted count, and an optional control on the right. */
function SectionHead({ title, count, right }: { title: string; count?: number; right?: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 px-5 pt-4 pb-2.5">
      <h3 className="text-[15px] text-[var(--role-content)]">{title}{count !== undefined && <span className="ml-1.5 text-[var(--role-content-subtle)] tabular-nums">{count}</span>}</h3>
      {right}
    </div>
  );
}
