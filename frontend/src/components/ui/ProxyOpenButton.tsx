'use client';

import { useEffect, useRef, useState } from 'react';
import { VenetianMask } from 'lucide-react';
import { openViaProxy, PROXY_SITES } from '@/lib/proxy-sites';

interface Props {
  url: string;
  /** Dopo l'apertura (es. segnare come letto) */
  onOpen?: () => void;
  size?: number;
  className?: string;
}

/** Pulsante "Apri tramite sito proxy": menu con i servizi disponibili, la pagina si apre in una nuova scheda. */
export default function ProxyOpenButton({ url, onOpen, size = 15, className = 'icon-btn' }: Props) {
  const [open, setOpen] = useState(false);
  // Posizione del menu sullo schermo: le liste hanno overflow nascosto e lo taglierebbero
  const [pos, setPos] = useState<React.CSSProperties | undefined>();
  const ref = useRef<HTMLSpanElement>(null);

  function toggle() {
    if (open) { setOpen(false); return; }
    const r = ref.current?.getBoundingClientRect();
    // Su telefono il menu è un pannello a tutta larghezza (.menu-sheet)
    setPos(r && window.innerWidth >= 768 ? { position: 'fixed', top: r.bottom + 6, right: window.innerWidth - r.right, marginTop: 0 } : undefined);
    setOpen(true);
  }

  // Chiusura con click esterno o Esc
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); } };
    // Il menu è fisso sullo schermo: scorrendo resterebbe staccato dal pulsante
    const onScroll = (e: Event) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('scroll', onScroll, { capture: true, passive: true });
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('scroll', onScroll, { capture: true });
    };
  }, [open]);

  return (
    // Clic nel menu: non arrivano alla riga (che aprirebbe l'anteprima)
    <span className="relative inline-flex" ref={ref} onClick={(e) => e.stopPropagation()}>
      <button
        type="button"
        className={className}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="Apri tramite sito proxy"
        title="Apri tramite sito proxy"
        onClick={toggle}
      >
        <VenetianMask size={size} aria-hidden="true" />
      </button>
      {open && (
        <div className="menu menu-sheet right-0 mt-2" role="menu" style={{ minWidth: 240, ...pos }}>
          <div className="px-2.5 py-1.5 text-xs text-fg-faint">Apri in una nuova scheda tramite</div>
          {PROXY_SITES.map((site) => (
            <button
              key={site.id}
              type="button"
              role="menuitem"
              className="menu-item"
              onClick={() => { openViaProxy(url, site); setOpen(false); onOpen?.(); }}
            >
              <span className="flex flex-col items-start">
                <span>{site.name}</span>
                <span className="text-xs text-fg-faint">{site.hint}</span>
              </span>
            </button>
          ))}
        </div>
      )}
    </span>
  );
}
