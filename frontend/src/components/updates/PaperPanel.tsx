'use client';

import { useState } from 'react';
import { watchApi } from '@/lib/api';
import { sourceLabel, type PaperMeta } from '@/lib/paper';

// Pagine già rese in questa sessione: tornare indietro non riscarica
const pages = new Map<string, { url: string; total: number }>();

function PdfPreview({ itemId }: { itemId: string }) {
  const [shown, setShown] = useState<{ page: number; url: string; total: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function show(page: number) {
    const key = `${itemId}:${page}`;
    const hit = pages.get(key);
    if (hit) {
      setShown({ page, url: hit.url, total: hit.total });
      setError('');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const { blob, total } = await watchApi.itemPdfPage(itemId, page);
      const url = URL.createObjectURL(blob);
      pages.set(key, { url, total });
      setShown({ page, url, total });
    } catch (err) {
      setError((err as Error).message || 'Anteprima non disponibile');
    } finally {
      setBusy(false);
    }
  }

  if (!shown) {
    return (
      <div className="paper-pdf">
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => show(1)} disabled={busy}>
          {busy ? 'Preparo la prima pagina…' : 'Anteprima del PDF'}
        </button>
        {error && <p className="text-xs mt-2" role="alert" style={{ color: 'var(--danger)' }}>{error}</p>}
      </div>
    );
  }

  const atEnd = shown.page >= shown.total;
  return (
    <figure className="paper-pdf">
      {/* Pagina resa dal backend: è un'immagine, non il file */}
      <img src={shown.url} alt={`Pagina ${shown.page} del PDF`} />
      <figcaption>
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => show(shown.page - 1)} disabled={busy || shown.page <= 1}>
          Pagina precedente
        </button>
        <span>Pagina {shown.page} di {shown.total}</span>
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => show(shown.page + 1)} disabled={busy || atEnd}>
          {busy ? 'Preparo…' : 'Pagina successiva'}
        </button>
      </figcaption>
      {error && <p className="text-xs mt-2" role="alert" style={{ color: 'var(--danger)' }}>{error}</p>}
    </figure>
  );
}

/**
 * Notizie del paper, prima di qualunque download. L'anteprima del PDF parte solo dal pulsante.
 */
export default function PaperPanel({ itemId, paper, abstractText }: { itemId: string; paper: PaperMeta; abstractText: string }) {
  return (
    <div className="paper-panel">
      <p className="paper-kicker">
        <span>{sourceLabel(paper.source)}</span>
        {paper.id && <span className="paper-id">{paper.id}</span>}
      </p>
      {paper.categories.length > 0 && (
        <p className="paper-cats">
          {paper.categories.map((c) => <span key={c} className="pill">{c}</span>)}
        </p>
      )}
      {paper.authors.length > 0 && <p className="paper-authors">{paper.authors.join(', ')}</p>}
      <p className="paper-abstract">{abstractText}</p>
      {paper.pdfUrl
        ? <PdfPreview itemId={itemId} />
        : <p className="text-sm text-fg-muted mt-4">Il PDF non è disponibile: resta l’abstract.</p>}
    </div>
  );
}
