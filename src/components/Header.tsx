'use client';

import { hiResAvatar } from '@/lib/avatar';
import { BulkAvatar } from '@/components/BulkAvatar';
import { useState, useEffect } from 'react';
import Link from 'next/link';
import Image from 'next/image';
import { usePathname } from 'next/navigation';
import { User, LogOut, Menu, X, ChevronDown, Wallet, Users, Mail, Search } from 'lucide-react';
import { usePrivy, useSolanaWallets } from '@privy-io/react-auth';
import { useStore } from '@/store';
import { userApi } from '@/lib/api';
import { AppearanceMenu } from './AppearanceMenu';

const navItems = [
  { href: '/', label: 'Dashboard' },
  { href: '/leaderboard', label: 'Leaderboard' },
  { href: '/analytics', label: 'Analytics' },
  { href: '/explorer', label: 'Explorer' },
];

// Raw CSS string (not JSX text) so server and client render it byte for byte: JSX text got its
// quotes escaped on the server only, which broke hydration for the whole page.
const WRAPPED_PILL_CSS = `.wrapped-pill{color:var(--text-primary);background:linear-gradient(var(--bg-base),var(--bg-base)) padding-box,linear-gradient(110deg,#E4B95B,#F6E3B0 40%,#C8912E 70%,#E4B95B) border-box;border:1px solid transparent;box-shadow:0 0 18px rgba(228,185,91,.22)} .wrapped-pill:hover{box-shadow:0 0 26px rgba(228,185,91,.38)} .wrapped-pill::after{content:"";position:absolute;inset:0;z-index:-1;background:linear-gradient(100deg,transparent 30%,rgba(228,185,91,.28) 50%,transparent 70%);transform:translateX(-120%);animation:wrapped-shine 3.2s ease-in-out infinite} @keyframes wrapped-shine{0%,35%{transform:translateX(-120%)}75%,100%{transform:translateX(120%)}} @media (prefers-reduced-motion: reduce){.wrapped-pill::after{animation:none}}`;

/** The Wrapped 2026 pill: gold edge, a slow shimmer and a live dot, so it's the first thing the eye
 *  finds in the bar. Its keyframes live here (not in globals.css) so it ships on its own. */
function WrappedPill({ active, onClick, block = false, compact = false }: { active: boolean; onClick?: () => void; block?: boolean; compact?: boolean }) {
  return (
    <Link href="/wrapped" onClick={onClick} aria-current={active ? 'page' : undefined}
      className={`wrapped-pill relative isolate inline-flex items-center gap-2 overflow-hidden rounded-full font-medium ${block ? 'w-full justify-center px-4 py-3 text-sm' : compact ? 'px-2.5 py-1 text-[13px]' : 'ml-1 px-3 py-1.5 text-sm'}`}>
      <style dangerouslySetInnerHTML={{ __html: WRAPPED_PILL_CSS }} />
      <span className="relative flex h-1.5 w-1.5"><span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[#E4B95B] opacity-70" /><span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-[#E4B95B]" /></span>
      {compact ? 'Wrapped' : 'Wrapped 2026'}
    </Link>
  );
}

export function Header() {
  const pathname = usePathname();
  const { user, setUser, logout: storeLogout, setAuthToken, following, setFollowing, claimedWallet, setClaimedWallet } = useStore();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);

  const { 
    ready, 
    authenticated, 
    login, 
    logout: privyLogout, 
    getAccessToken,
    user: privyUser,
  } = usePrivy();
  
  const { wallets: solanaWallets } = useSolanaWallets();

  const connectedWalletAddress = solanaWallets?.[0]?.address || privyUser?.wallet?.address || '';
  
  const emailAccount = privyUser?.linkedAccounts?.find(
    (account): account is any => account.type === 'email'
  );
  const userEmail = emailAccount?.address || privyUser?.email?.address;
  
  const isEmailUser = authenticated && !connectedWalletAddress && !!userEmail;
  const effectiveWallet = connectedWalletAddress || claimedWallet || user?.claimed_wallet || '';

  const twitterAccount = privyUser?.linkedAccounts?.find(
    (account): account is any => account.type === 'twitter_oauth'
  );
  
  const twitterHandle = twitterAccount?.username || user?.twitter_handle;
  const twitterName = twitterAccount?.name || user?.twitter_name;
  const twitterAvatar = hiResAvatar(twitterAccount?.profilePictureUrl || user?.twitter_avatar);

  useEffect(() => {
    async function syncAuth() {
      if (authenticated && ready) {
        try {
          const token = await getAccessToken();
          if (token) {
            setAuthToken(token);
            
            const response = await userApi.authenticate(token, connectedWalletAddress || '', userEmail) as { user?: any };
            if (response?.user) {
              setUser(response.user);
              
              if (response.user.claimed_wallet) {
                setClaimedWallet(response.user.claimed_wallet);
              }
              
              if (twitterAccount && !response.user.twitter_handle) {
                try {
                  const twitterData = {
                    twitterId: twitterAccount.subject || '',
                    twitterHandle: twitterAccount.username || '',
                    twitterName: twitterAccount.name || '',
                    twitterAvatar: twitterAccount.profilePictureUrl || '',
                  };
                  
                  const linkResponse = await userApi.linkTwitter(token, twitterData) as { user?: any };
                  if (linkResponse?.user) {
                    setUser(linkResponse.user);
                  }
                } catch (linkError) {
                  console.error('[Header] Failed to sync Twitter:', linkError);
                }
              }
            }

            const followingResponse = await userApi.getFollowing(token) as { following?: any[] };
            if (followingResponse?.following) {
              setFollowing(followingResponse.following);
            }
          }
        } catch (error) {
          console.error('Failed to sync auth:', error);
        }
      } else if (!authenticated && user) {
        storeLogout();
      }
    }

    syncAuth();
  }, [authenticated, connectedWalletAddress, userEmail, ready, twitterAccount?.username]);

  const handleLogout = async () => {
    try {
      await privyLogout();
      storeLogout();
      setClaimedWallet(null);
      setProfileMenuOpen(false);
      setMobileMenuOpen(false);
    } catch (error) {
      console.error('Logout error:', error);
    }
  };

  const formatAddress = (address: string) => {
    if (!address) return '...';
    return `${address.slice(0, 4)}...${address.slice(-4)}`;
  };

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as HTMLElement;
      if (!target.closest('.profile-menu-container')) {
        setProfileMenuOpen(false);
      }
    };

    if (profileMenuOpen) {
      document.addEventListener('click', handleClickOutside);
    }

    return () => {
      document.removeEventListener('click', handleClickOutside);
    };
  }, [profileMenuOpen]);

  // Close mobile menu on route change
  useEffect(() => {
    setMobileMenuOpen(false);
  }, [pathname]);

  // Prevent body scroll when mobile menu is open
  useEffect(() => {
    if (mobileMenuOpen) {
      document.body.style.overflow = 'hidden';
    } else {
      document.body.style.overflow = '';
    }
    return () => {
      document.body.style.overflow = '';
    };
  }, [mobileMenuOpen]);

  const displayName = twitterHandle 
    ? `@${twitterHandle}` 
    : twitterName 
      ? twitterName
      : userEmail
        ? userEmail.split('@')[0]
        : formatAddress(effectiveWallet);

  const [currentTheme, setCurrentTheme] = useState<'dark' | 'light'>('dark');
  
  useEffect(() => {
    const theme = document.documentElement.getAttribute('data-theme') as 'dark' | 'light';
    if (theme) setCurrentTheme(theme);
    
    const observer = new MutationObserver((mutations) => {
      mutations.forEach((mutation) => {
        if (mutation.attributeName === 'data-theme') {
          const newTheme = document.documentElement.getAttribute('data-theme') as 'dark' | 'light';
          if (newTheme) setCurrentTheme(newTheme);
        }
      });
    });
    
    observer.observe(document.documentElement, { attributes: true });
    return () => observer.disconnect();
  }, []);

  return (
    <>
      <header className="sticky top-0 z-50 border-b border-[var(--border-color)] bg-[var(--bg-base)]">
        {/* Shares the app container so the wordmark and profile menu line
            up with the page content beneath them rather than sitting at a
            different inset. */}
        <div className="responsive-container flex items-center justify-between h-14">
          {/* Left: Menu button (mobile) + Logo */}
          <div className="flex items-center gap-3">
            <button
              onClick={() => setMobileMenuOpen(true)}
              className="md:hidden p-2 -ml-2 rounded hover:bg-[var(--bg-muted)] text-[var(--text-secondary)]"
            >
              <Menu className="w-5 h-5" />
            </button>
            
            <Link href="/" className="flex items-center gap-2 shrink-0">
              {/* Logomark — white on dark, black on light. Always shown (on
                  phones it's the whole brand). */}
              <Image
                src={currentTheme === 'light' ? '/stats-mark-dark.png' : '/stats-mark-light.png'}
                alt="BULKSTATS"
                width={48}
                height={51}
                className="h-7 w-auto"
                priority
              />
              {/* Wordmark — hidden on phones. */}
              <Image
                src={currentTheme === 'light' ? '/bulkstats2.png' : '/bulkstats.png'}
                alt="BULK Stats"
                width={140}
                height={36}
                className="hidden h-6 w-auto sm:block"
                priority
              />
            </Link>
          </div>

          {/* Desktop Nav - centered */}
          <nav className="hidden md:flex items-center gap-1 absolute left-1/2 -translate-x-1/2">
            {navItems.map((item) => {
              const isActive =
                pathname === item.href || (item.href !== '/' && pathname.startsWith(item.href));
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-current={isActive ? 'page' : undefined}
                  className={`nav-link px-3 py-1.5 rounded text-sm font-medium transition-colors duration-200 ${
                    isActive
                      ? "nav-link-active text-bulk-accent"
                      : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {item.label}
                </Link>
              );
            })}
            <WrappedPill active={pathname.startsWith('/wrapped')} />
            {authenticated && (
              <Link
                href="/following"
                aria-current={pathname === '/following' ? 'page' : undefined}
                className={`nav-link px-3 py-1.5 rounded text-sm font-medium transition-colors duration-200 ${
                  pathname === '/following'
                    ? "nav-link-active text-bulk-accent"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                Following
                {following.length > 0 && (
                  <span className="ml-1.5 px-1.5 py-0.5 text-xs bg-bulk-accent/20 text-bulk-accent rounded">
                    {following.length}
                  </span>
                )}
              </Link>
            )}
          </nav>

          {/* Right side */}
          <div className="flex items-center gap-2 shrink-0">
            {/* Phones: the nav is in the menu, so Wrapped also sits right in the bar. */}
            <div className="md:hidden"><WrappedPill active={pathname.startsWith('/wrapped')} compact /></div>
            {/* Theme Toggle - hidden on mobile */}
            <div className="hidden sm:block">
              <AppearanceMenu />
            </div>

            {/* Global search — opens the ⌘K command palette (search pages,
                markets, wallets from anywhere). Full pill on sm+, icon on mobile. */}
            <button
              type="button"
              onClick={() => window.dispatchEvent(new Event('bulkstats:open-command'))}
              data-tour="search"
              aria-label="Search (⌘K)"
              className="flex items-center gap-2 rounded border border-[var(--border-color)] bg-[var(--bg-muted)] px-2 py-1.5 text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-secondary-20)] hover:text-[var(--text-primary)]"
            >
              <Search className="h-4 w-4" />
              <span className="hidden text-sm text-[var(--text-tertiary)] sm:inline">Search</span>
              <kbd className="hidden rounded border border-[var(--border-color)] px-1.5 py-0.5 text-[10px] font-medium sm:inline">⌘K</kbd>
            </button>

            {ready && authenticated ? (
              <div className="relative profile-menu-container">
                <button
                  onClick={() => setProfileMenuOpen(!profileMenuOpen)}
                  className="flex items-center gap-1.5 px-2 py-1.5 rounded border border-[var(--border-color)] bg-[var(--bg-muted)] hover:bg-[var(--bg-secondary-20)] transition-colors"
                >
                  {twitterAvatar ? (
                    <img src={twitterAvatar} alt="" className="w-5 h-5 rounded-full" />
                  ) : (
                    <BulkAvatar seed={user?.wallet_address || claimedWallet || String(user?.id ?? '')} size={20} round />
                  )}
                  
                  <span className="text-sm text-[var(--text-primary)] hidden sm:block max-w-[100px] truncate">
                    {displayName}
                  </span>
                  
                  <ChevronDown className={`w-3 h-3 text-[var(--text-secondary)] transition-transform ${profileMenuOpen ? "rotate-180" : ""}`} />
                </button>

                {profileMenuOpen && (
                  <div className="absolute right-0 top-full mt-2 w-64 py-2 bg-[var(--bg-muted)] border border-[var(--border-color)] rounded-lg shadow-xl z-50">
                    <div className="px-4 py-2 border-b border-[var(--border-color)]">
                      {isEmailUser ? (
                        <>
                          <p className="text-xs text-[var(--text-tertiary)]">Logged in as</p>
                          <p className="text-sm text-[var(--text-primary)]">{userEmail}</p>
                          {effectiveWallet && (
                            <>
                              <p className="text-xs text-[var(--text-tertiary)] mt-2">Claimed Wallet</p>
                              <p className="text-sm text-[var(--text-primary)] font-mono">{formatAddress(effectiveWallet)}</p>
                            </>
                          )}
                        </>
                      ) : (
                        <>
                          <p className="text-xs text-[var(--text-tertiary)]">Connected Wallet</p>
                          <p className="text-sm text-[var(--text-primary)] font-mono">{formatAddress(connectedWalletAddress)}</p>
                        </>
                      )}
                    </div>

                    <div className="py-1">
                      <Link href="/profile" onClick={() => setProfileMenuOpen(false)} className="flex items-center gap-3 px-4 py-2 text-sm text-[var(--text-primary)] hover:bg-[var(--bg-secondary-20)] transition-colors">
                        <User className="w-4 h-4 text-[var(--text-secondary)]" />
                        My Profile
                      </Link>
                      
                      {effectiveWallet && (
                        <Link href={`/wallet/${effectiveWallet}`} onClick={() => setProfileMenuOpen(false)} className="flex items-center gap-3 px-4 py-2 text-sm text-[var(--text-primary)] hover:bg-[var(--bg-secondary-20)] transition-colors">
                          <Wallet className="w-4 h-4 text-[var(--text-secondary)]" />
                          My Wallet Stats
                        </Link>
                      )}
                      
                      <Link href="/following" onClick={() => setProfileMenuOpen(false)} className="flex items-center gap-3 px-4 py-2 text-sm text-[var(--text-primary)] hover:bg-[var(--bg-secondary-20)] transition-colors">
                        <Users className="w-4 h-4 text-[var(--text-secondary)]" />
                        Following
                        {following.length > 0 && (
                          <span className="ml-auto px-1.5 py-0.5 text-xs bg-bulk-accent/20 text-bulk-accent rounded">{following.length}</span>
                        )}
                      </Link>
                    </div>

                    <div className="border-t border-[var(--border-color)] pt-1">
                      <button onClick={handleLogout} className="flex items-center gap-3 w-full px-4 py-2 text-sm text-red-400 hover:bg-[var(--bg-secondary-20)] transition-colors">
                        <LogOut className="w-4 h-4" />
                        Disconnect
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ) : ready ? (
              <button onClick={login} className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-bulk-accent hover:brightness-110 transition-all" style={{ color: 'var(--accent-text)' }}>
                <Wallet className="w-4 h-4" style={{ color: 'var(--accent-text)' }} />
                <span className="text-sm font-medium">Login</span>
              </button>
            ) : (
              <div className="w-20 h-8 bg-[var(--bg-muted)] rounded animate-pulse" />
            )}
          </div>
        </div>
      </header>

      {/* Mobile Menu Overlay */}
      {mobileMenuOpen && (
        <>
          {/* Backdrop with blur */}
          <div 
            className="fixed inset-0 z-40 bg-black/60 backdrop-blur-sm md:hidden"
            onClick={() => setMobileMenuOpen(false)}
          />
          
          {/* Slide-in menu */}
          <div className="fixed top-0 left-0 bottom-0 z-50 w-72 bg-[var(--bg-base)] border-r border-[var(--border-color)] md:hidden overflow-y-auto">
            {/* Menu Header */}
            <div className="flex items-center justify-between p-4 border-b border-[var(--border-color)]">
              <Link href="/" onClick={() => setMobileMenuOpen(false)}>
                <Image 
                  src={currentTheme === 'light' ? '/bulkstats2.png' : '/bulkstats.png'}
                  alt="BULK Stats" 
                  width={120} 
                  height={32} 
                  className="h-6 w-auto"
                />
              </Link>
              <button
                onClick={() => setMobileMenuOpen(false)}
                className="p-2 rounded hover:bg-[var(--bg-muted)] text-[var(--text-secondary)]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            
            {/* Navigation */}
            <nav className="p-4 space-y-1">
              {navItems.map((item) => {
                const isActive = pathname === item.href || (item.href !== '/' && pathname.startsWith(item.href));
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    onClick={() => setMobileMenuOpen(false)}
                    className={`block px-4 py-3 rounded-lg text-sm font-medium transition-colors ${
                      isActive
                        ? "text-bulk-accent bg-bulk-accent/10"
                        : "text-[var(--text-primary)] hover:bg-[var(--bg-muted)]"
                    }`}
                  >
                    {item.label}
                  </Link>
                );
              })}
              <div className="px-1 py-1"><WrappedPill active={pathname.startsWith('/wrapped')} onClick={() => setMobileMenuOpen(false)} block /></div>
              {authenticated && (
                <>
                  <Link
                    href="/following"
                    onClick={() => setMobileMenuOpen(false)}
                    className={`block px-4 py-3 rounded-lg text-sm font-medium transition-colors ${
                      pathname === '/following'
                        ? "text-bulk-accent bg-bulk-accent/10"
                        : "text-[var(--text-primary)] hover:bg-[var(--bg-muted)]"
                    }`}
                  >
                    Following {following.length > 0 && `(${following.length})`}
                  </Link>
                  <Link
                    href="/profile"
                    onClick={() => setMobileMenuOpen(false)}
                    className={`block px-4 py-3 rounded-lg text-sm font-medium transition-colors ${
                      pathname === '/profile'
                        ? "text-bulk-accent bg-bulk-accent/10"
                        : "text-[var(--text-primary)] hover:bg-[var(--bg-muted)]"
                    }`}
                  >
                    Profile
                  </Link>
                </>
              )}
            </nav>
            
            {/* Theme toggle in mobile menu */}
            <div className="px-4 py-3 border-t border-[var(--border-color)]">
              <div className="flex items-center justify-between px-4">
                <span className="text-sm text-[var(--text-secondary)]">Appearance</span>
                <AppearanceMenu />
              </div>
            </div>
            
            {/* Logout in mobile menu */}
            {authenticated && (
              <div className="px-4 py-3 border-t border-[var(--border-color)]">
                <button
                  onClick={handleLogout}
                  className="flex items-center gap-3 w-full px-4 py-2 text-sm text-red-400 hover:bg-[var(--bg-muted)] rounded-lg transition-colors"
                >
                  <LogOut className="w-4 h-4" />
                  Disconnect
                </button>
              </div>
            )}
          </div>
        </>
      )}
    </>
  );
}
