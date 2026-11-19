'use client';

import { useEffect } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { useAuth } from '@/contexts/AuthContext';
import { SearchProvider } from '@/contexts/SearchContext';
import AppHeader from '@/components/layout/AppHeader';
import CommandPalette from '@/components/CommandPalette';
import SelectionTagger from '@/components/updates/SelectionTagger';

export default function AppLayout({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const { user, loading } = useAuth();

  useEffect(() => {
    if (!loading && !user) {
      const next = encodeURIComponent(window.location.pathname + window.location.search);
      router.replace(`/login?next=${next}`);
    }
  }, [user, loading, router]);

  if (loading || !user) {
    return (
      <div className="min-h-screen flex items-center justify-center" aria-busy="true">
        <div className="spinner" aria-label="Caricamento…" />
      </div>
    );
  }

  return (
    <SearchProvider>
      <AppHeader />
      <main id="main">{children}</main>
      {/* Ricerca rapida (Ctrl+K) da ogni pagina; Segnalibri ha la sua, con cartelle e tag già caricati */}
      {!pathname.startsWith('/bookmarks') && <CommandPalette />}
      {/* Parola selezionata in un aggiornamento → tag e chip di ricerca */}
      {pathname.startsWith('/updates') && <SelectionTagger />}
    </SearchProvider>
  );
}
