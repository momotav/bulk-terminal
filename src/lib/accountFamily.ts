'use client';

import { useEffect, useState } from 'react';
import { wallet, type HierarchyResponse, type HierarchySummary } from '@/lib/api';

// A master wallet and its sub-accounts, resolved the same way whichever member
// you start from: a sub-account looks up its master and takes the master's view,
// so every page in the family sees the same list, names and summaries.

export interface FamilyAccount {
  pubkey: string;
  name: string;
  isMaster: boolean;
  /** master, ordinary sub-account, or an isolated-margin (ISO) account for one market. */
  kind?: 'master' | 'sub' | 'iso';
  /** ISO accounts: their market and the account they belong to. */
  symbol?: string;
  parent?: string;
  summary?: HierarchySummary;
}

export interface AccountFamily {
  master: string;
  /** The master and its sub-accounts: the accounts whose history the family view loads. */
  accounts: FamilyAccount[];
  /** Isolated-margin pools (BULK v1.0.35). Isolated is a margin mode, not an account:
   *  each pool's figures are already added into the account that owns it, and its
   *  positions sit in that account's positions (marked iso). Kept only to name the
   *  market a pool belongs to (e.g. a transfer into it). */
  iso: FamilyAccount[];
  /** Some accounts came back without a summary (BULK hiccup), so totals are low. */
  partial: boolean;
}

export interface FamilyTotals {
  balance: number;
  value: number;
  realized: number;
  unrealized: number;
  pnl: number;
  notional: number;
  positions: number;
}

const TTL = 60_000;
const cache = new Map<string, { at: number; p: Promise<HierarchyResponse | null> }>();

function hierarchy(address: string): Promise<HierarchyResponse | null> {
  const hit = cache.get(address);
  if (hit && Date.now() - hit.at < TTL) return hit.p;
  const p = (async () => {
    for (let attempt = 0; attempt < 3; attempt++) {
      try { return await wallet.getHierarchy(address); } catch { await new Promise((r) => setTimeout(r, 700 * (attempt + 1))); }
    }
    cache.delete(address);
    return null;
  })();
  cache.set(address, { at: Date.now(), p });
  return p;
}

/** The accounts to show and total: the master and its sub-accounts (isolated margin is inside them). */
export function familyPools(f: AccountFamily): FamilyAccount[] {
  return f.accounts;
}

/** An account's own figures plus its isolated-margin pools', so its value is what it really holds. */
function withIso(own: HierarchySummary | undefined, pools: (HierarchySummary | undefined)[]): HierarchySummary | undefined {
  const add = pools.filter((x): x is HierarchySummary => !!x);
  if (!own || !add.length) return own;
  const out = { ...own };
  for (const x of add) {
    out.totalBalance += x.totalBalance; out.availableBalance += x.availableBalance; out.marginUsed += x.marginUsed;
    out.notional += x.notional; out.unrealizedPnl += x.unrealizedPnl; out.realizedPnl += x.realizedPnl; out.positionsCount += x.positionsCount;
  }
  return out;
}

export const accountValue = (s?: HierarchySummary) => (s ? s.totalBalance + s.unrealizedPnl : 0);

export function familyTotals(accounts: FamilyAccount[]): FamilyTotals {
  const t: FamilyTotals = { balance: 0, value: 0, realized: 0, unrealized: 0, pnl: 0, notional: 0, positions: 0 };
  for (const a of accounts) {
    const s = a.summary;
    if (!s) continue;
    t.balance += s.totalBalance;
    t.value += accountValue(s);
    t.realized += s.realizedPnl;
    t.unrealized += s.unrealizedPnl;
    t.notional += Math.abs(s.notional);
    t.positions += s.positionsCount;
  }
  t.pnl = t.realized + t.unrealized;
  return t;
}

export function useAccountFamily(address: string) {
  const [state, setState] = useState<{ loading: boolean; kind: HierarchyResponse['kind'] | null; family: AccountFamily | null; isoSymbols: Record<string, string> }>({ loading: true, kind: null, family: null, isoSymbols: {} });

  useEffect(() => {
    if (!address) return;
    let cancelled = false;
    setState({ loading: true, kind: null, family: null, isoSymbols: {} });
    (async () => {
      const own = await hierarchy(address);
      if (cancelled) return;
      if (!own) { setState({ loading: false, kind: null, family: null, isoSymbols: {} }); return; }
      const top = own.kind === 'SubAccount' && own.parent ? await hierarchy(own.parent) : own;
      if (cancelled) return;
      const iso = top?.isoAccounts ?? [];
      // Every isolated-margin pool's market, so a transfer into one can be named.
      const isoSymbols = Object.fromEntries(iso.map((a) => [a.pubkey, a.symbol]));
      if (!top || top.kind !== 'MasterEOA' || top.subAccounts.length === 0) {
        setState({ loading: false, kind: own.kind, family: null, isoSymbols });
        return;
      }
      const isoAdded = (pk: string) => withIso(top.summaries[pk], iso.filter((a) => a.parent === pk).map((a) => top.summaries[a.pubkey]));
      const accounts: FamilyAccount[] = [
        { pubkey: top.address, name: 'Master', isMaster: true, kind: 'master', summary: isoAdded(top.address) },
        ...top.subAccounts.map((s, i) => ({
          pubkey: s.pubkey,
          name: s.name?.trim() || `Sub-account ${i + 1}`,
          isMaster: false,
          kind: 'sub' as const,
          summary: isoAdded(s.pubkey),
        })),
      ];
      const isoAccounts: FamilyAccount[] = iso.map((a) => ({
        pubkey: a.pubkey, name: `${a.symbol.replace(/-USD$/i, '') || ''} isolated margin`.trim(), isMaster: false,
        kind: 'iso', symbol: a.symbol, parent: a.parent, summary: top.summaries[a.pubkey],
      }));
      setState({ loading: false, kind: own.kind, isoSymbols, family: { master: top.address, accounts, iso: isoAccounts, partial: accounts.some((a) => !a.summary) } });
    })();
    return () => { cancelled = true; };
  }, [address]);

  return state;
}
