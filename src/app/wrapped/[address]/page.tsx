'use client';

import { Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { familyOf, loadWrapped, loadWrappedFamily, type WrappedStats } from '@/lib/wrapped';
import { WrappedStory } from '@/components/wrapped/WrappedStory';

function Wrapped() {
  const { address } = useParams<{ address: string }>();
  const router = useRouter();
  // ?all=1: the whole portfolio, the master and every sub-account added up.
  const all = useSearchParams().get('all') === '1';
  const [stats, setStats] = useState<WrappedStats | null>(null);
  const [family, setFamily] = useState<string[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    setStats(null); setFailed(false);
    (async () => {
      const fam = await familyOf(address);
      if (!alive) return;
      setFamily(fam);
      const s = all && fam ? await loadWrappedFamily(fam) : await loadWrapped(address);
      if (alive) setStats(s);
    })().catch(() => { if (alive) setFailed(true); });
    return () => { alive = false; };
  }, [address, all]);

  const portfolio = family ? { size: family.length, all, toggle: () => router.replace(`/wrapped/${address}${all ? '' : '?all=1'}`) } : null;
  if (stats) return <WrappedStory key={`${address}-${all}`} stats={stats} portfolio={portfolio} />;
  return (
    <div className="fixed inset-0 z-[70] flex flex-col items-center justify-center gap-4 bg-[var(--bg-base)] text-center">
      {failed ? (
        <>
          <p className="text-[15px] text-[var(--text-secondary)]">Couldn&apos;t load this wallet&apos;s season. BULK may be busy, try again in a moment.</p>
          <Link href="/wrapped" className="text-[14px] text-[var(--text-primary)] underline underline-offset-4 hover:underline">Try another wallet</Link>
        </>
      ) : (
        <>
          <div className="h-10 w-10 animate-spin rounded-full border-2 border-[var(--border-color)] border-t-[var(--text-primary)]" />
          <p className="text-[14px] text-[var(--text-tertiary)]">{all ? 'Adding up all your accounts…' : 'Rewinding your season…'}</p>
        </>
      )}
    </div>
  );
}

export default function WrappedWalletPage() {
  return <Suspense fallback={null}><Wrapped /></Suspense>;
}
