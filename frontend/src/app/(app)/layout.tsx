'use client';

import { useEffect } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { useAuth } from '@/contexts/AuthContext';
import { SearchProvider } from '@/contexts/SearchContext';
import AppHeader from '@/components/layout/AppHeader';
import CommandPalette from '@/components/CommandPalette';
import SelectionTagger from '@/components/updates/SelectionTagger';
import { rememberViewerReturn, useViewerReturn } from '@/lib/viewer-return';

export default function AppLayout({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const { user, loading } = useAuth();

  // Tornando dal viewer remoto, ripristina lo scroll dove si era aperto (vedi lib/viewer-return).
  useViewerReturn();

  // Qualunque link apra il viewer (/viewer/view?...&back=...): prima di uscire memorizza lo scroll
  // corrente sotto il suo back, così al ritorno la pagina si riposiziona. In cattura, prima della
  // navigazione. Le aperture non via <a> chiamano rememberViewerReturn direttamente.
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0) return;
      const a = (e.target as HTMLElement | null)?.closest?.('a');
      const href = a?.getAttribute('href');
      if (!href || !href.includes('/viewer/view')) return;
      try {
        const back = new URL(href, window.location.origin).searchParams.get('back');
        if (back) rememberViewerReturn(back);
      } catch {
        /* href non interpretabile: nessun ritorno preciso */
      }
    };
    document.addEventListener('click', onClick, true);
    return () => document.removeEventListener('click', onClick, true);
  }, []);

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
