'use client';

import { useEffect, useState } from 'react';
import { Archive, ExternalLink, Inbox, MonitorSmartphone, X } from 'lucide-react';
import { bookmarks as bookmarksApi } from '@/lib/api';
import { useViewerAvailable, viewerBookmarkHref } from '@/lib/viewer';
import type { Bookmark } from '@/types/api';

interface Props {
  bookmark: Bookmark;
  onClose: () => void;
  onToggleRead?: (id: string, isRead: boolean) => void;
}

const fmtDate = new Intl.DateTimeFormat('it-IT', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
});

/**
 * Anteprima della copia salvata (contentMarkdown / metadati OpenGraph)
 * per leggere un segnalibro anche se il sito originale non risponde più.
 */
export default function BookmarkPreview({ bookmark, onClose, onToggleRead }: Props) {
  const [full, setFull] = useState<Bookmark>(bookmark);
  const [loading, setLoading] = useState(bookmark.contentMarkdown === undefined);
  const viewerAvailable = useViewerAvailable();

  useEffect(() => {
    let cancelled = false;
    setFull(bookmark);
    if (bookmark.contentMarkdown !== undefined) {
      setLoading(false);
      return;
    }
    setLoading(true);
    bookmarksApi
      .get(bookmark.id)
      .then((b) => {
        if (!cancelled) setFull(b);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [bookmark]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const domain = (() => {
    try {
      return new URL(full.url).hostname.replace(/^www\./, '');
    } catch {
      return '';
    }
  })();

  const tags = full.tags?.map((t) => t.tag.name) ?? [];
  const broken = full.httpStatus !== null && (full.httpStatus === 0 || full.httpStatus >= 400);

  return (
    <aside className="item-preview" aria-label="Copia salvata del segnalibro">
      <div className="item-preview-bar">
        <span className="text-xs text-fg-faint truncate flex-1">{domain || 'Segnalibro'}</span>
        {viewerAvailable && (
          <a
            href={viewerBookmarkHref(full.id)}
            className="icon-btn"
            aria-label="Apri nel viewer remoto"
            title="Apri nel viewer remoto"
          >
            <MonitorSmartphone size={16} aria-hidden="true" />
          </a>
        )}
        <a
          href={full.url}
          target="_blank"
          rel="noopener noreferrer"
          className="icon-btn"
          aria-label="Apri sul sito"
          title="Apri sul sito"
        >
          <ExternalLink size={16} aria-hidden="true" />
        </a>
        {onToggleRead && (
          <button
            type="button"
            className="icon-btn"
            onClick={() => onToggleRead(full.id, !full.isRead)}
            aria-label={full.isRead ? 'Sposta in Da leggere' : 'Sposta in Archivio'}
            title={full.isRead ? 'Sposta in Da leggere' : 'Sposta in Archivio'}
          >
            {full.isRead ? <Inbox size={16} aria-hidden="true" /> : <Archive size={16} aria-hidden="true" />}
          </button>
        )}
        <button
          type="button"
          className="icon-btn"
          onClick={onClose}
          aria-label="Chiudi anteprima"
          title="Chiudi (Esc)"
        >
          <X size={16} aria-hidden="true" />
        </button>
      </div>

      <div className="item-preview-body">
        <h2 className="text-lg font-semibold text-fg-strong leading-snug">
          <a href={full.url} target="_blank" rel="noopener noreferrer" className="hover:underline">
            {full.title || full.url}
          </a>
        </h2>

        <div className="flex flex-wrap items-center gap-2 text-xs text-fg-faint mt-1.5">
          {full.folder?.name && <span>{full.folder.name} ·</span>}
          <time dateTime={full.createdAt}>Salvato il {fmtDate.format(new Date(full.createdAt))}</time>
          {broken && (
            <span className="chip" style={{ background: 'var(--danger-soft)', color: 'var(--danger)' }}>
              {full.httpStatus === 0 ? 'Sito irraggiungibile' : `HTTP ${full.httpStatus}`}
            </span>
          )}
        </div>

        {tags.length > 0 && (
          <div className="flex flex-wrap gap-1.5 mt-2.5">
            {tags.map((name) => (
              <span key={name} className="chip">
                #{name}
              </span>
            ))}
          </div>
        )}

        {full.imageUrl && (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={full.imageUrl}
            alt=""
            className="item-preview-cover"
            referrerPolicy="no-referrer"
            loading="lazy"
          />
        )}

        {full.description && (
          <blockquote className="mt-4 text-sm text-fg-muted border-l-2 border-line-strong pl-3">
            {full.description}
          </blockquote>
        )}

        {loading ? (
          <div className="flex justify-center py-10" aria-busy="true">
            <div className="spinner" aria-label="Caricamento del testo salvato…" />
          </div>
        ) : full.contentMarkdown?.trim() ? (
          <div className="item-preview-content whitespace-pre-wrap text-sm leading-relaxed mt-4">
            {full.contentMarkdown}
          </div>
        ) : (
          <p className="text-sm text-fg-muted mt-6">
            Nessun testo salvato per questa pagina. Puoi aprirla direttamente sul sito o nel viewer remoto.
          </p>
        )}
      </div>
    </aside>
  );
}
