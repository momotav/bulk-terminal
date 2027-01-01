'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowRight } from 'lucide-react';

// Entry to BULK Wrapped: paste a wallet, watch its season.
export default function WrappedLanding() {
  const router = useRouter();
  const [addr, setAddr] = useState('');
  const valid = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(addr.trim());

  return (
    <div className="relative flex min-h-[calc(100vh-57px)] items-center justify-center overflow-hidden px-4">
      <div className="pointer-events-none absolute inset-0" style={{ background: 'radial-gradient(50% 45% at 70% 20%, rgb(var(--pos-rgb) / 0.14), transparent 70%), radial-gradient(45% 40% at 20% 90%, rgb(var(--p-text) / 0.06), transparent 70%)' }} />
      <div className="relative w-full max-w-[560px] text-center">
        <div className="text-[12px] uppercase tracking-[0.22em] text-[var(--text-secondary)]">BULK · Season 1</div>
        <h1 className="mt-4 text-[64px] font-medium leading-none tracking-[-0.02em] text-[var(--text-primary)] sm:text-[84px]">Wrapped<span className="text-[var(--pos)]">.</span></h1>
        <p className="mx-auto mt-5 max-w-[420px] text-[16px] leading-relaxed text-[var(--text-secondary)]">Your season on BULK: the volume, your market, your hour, your best trade. Paste a wallet to watch it.</p>
        <form className="mt-8 flex items-center gap-2" onSubmit={(e) => { e.preventDefault(); if (valid) router.push(`/wrapped/${addr.trim()}`); }}>
          <input value={addr} onChange={(e) => setAddr(e.target.value)} placeholder="Wallet address" spellCheck={false} autoFocus
            className="h-12 min-w-0 flex-1 rounded-full border border-[var(--border-color)] bg-[var(--bg-muted)] px-5 text-[14px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-tertiary)] focus:border-[var(--text-tertiary)]" />
          <button type="submit" disabled={!valid} className="flex h-12 items-center gap-2 rounded-full bg-[var(--text-primary)] px-5 text-[14px] font-medium text-[var(--bg-base)] disabled:opacity-40">Play<ArrowRight className="h-4 w-4" /></button>
        </form>
      </div>
    </div>
  );
}
