'use client';

import { useEffect, useState } from 'react';
import { RefreshCw, ExternalLink } from 'lucide-react';
import Modal from '@/components/ui/Modal';
import { watchApi } from '@/lib/api';
import { asPaper, escapeHtml } from '@/lib/paper';
import type { WatchItem } from '@/types/api';

// Brief già richiesti in questa pagina: riaprendo la finestra non si rigenera
const cache = new Map<string, string>();

interface Props {
  item: WatchItem;
  onClose: () => void;
  /** "Apri l'articolo": passa alla lettura completa (anteprima). */
  onOpenArticle?: () => void;
}

/**
 * Finestra con un riassunto brevissimo ("di cosa tratta", 1-2 frasi), su richiesta
 * e senza aprire l'articolo: giusto per decidere se leggerlo. Il brief resta salvato
 * sul server, separato dal riassunto a punti dell'anteprima.
 */
export default function SummaryModal({ item, onClose, onOpenArticle }: Props) {
  const paper = asPaper(item.paper);
  const [brief, setBrief] = useState<string | null>(cache.get(item.id) ?? null);
  const [loading, setLoading] = useState(!cache.has(item.id));
  const [error, setError] = useState('');

  async function load(force = false) {
    setLoading(true);
    setError('');
    try {
      const html = paper ? `<p>${escapeHtml(paper.abstract)}</p>` : undefined;
      const res = await watchApi.itemBrief(item.id, html, force);
      cache.set(item.id, res.brief);
      setBrief(res.brief);
    } catch (err) {
      setError((err as Error).message || 'Riassunto non riuscito');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!cache.has(item.id)) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item.id]);

  return (
    <Modal
      title="Riassunto"
      onClose={onClose}
      width={560}
      footer={
        <>
          {brief && (
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => load(true)} disabled={loading}>
              <RefreshCw size={14} aria-hidden="true" className={loading ? 'animate-spin' : undefined} />
              <span>Rifai</span>
            </button>
          )}
          <span className="flex-1" />
          {onOpenArticle && (
            <button type="button" className="btn btn-primary btn-sm" onClick={onOpenArticle}>
              <ExternalLink size={14} aria-hidden="true" />
              <span>Apri l’articolo</span>
            </button>
          )}
        </>
      }
    >
      <p className="summary-modal-head">{item.title}</p>

      {loading && (
        <div className="flex items-center gap-2 py-6 justify-center" aria-busy="true">
          <span className="spinner" aria-hidden="true" />
          <span className="text-sm text-fg-muted">{paper ? 'Preparo il riassunto dall’abstract…' : 'Sto leggendo l’articolo e preparo il riassunto…'}</span>
        </div>
      )}

      {error && !loading && (
        <div className="py-2">
          <p className="text-sm" role="alert" style={{ color: 'var(--danger)' }}>Riassunto non riuscito: {error}</p>
          <button type="button" className="btn btn-secondary btn-sm mt-2" onClick={() => load()}>Riprova</button>
        </div>
      )}

      {brief && !loading && (
        <p className="summary-modal-lead">{brief}</p>
      )}
    </Modal>
  );
}
