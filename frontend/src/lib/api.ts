import type { AuthResponse, Bookmark, BookmarkFilters, BookmarkListResponse, CreateBookmarkDto, UpdateBookmarkDto, Folder, ImportResult, Tag, CreateWatchSourceDto, WatchItem, ItemTag, SearchChip, WatchItemContent, SimilarResponse, AiStatus, MagazineResponse, NotificationSettings, WatchItemListResponse, WatchPreview, WatchSource, UpdateWatchSourceDto, SiteCredential, DomainMove, DomainMoveResult, CredentialVerification, SaveCredentialDto, ExtensionStatus, FetchedPage, SessionInfo, ProCon, SearchResponse, AnalysisResponse, AnalysisReport, SearchResult, WebImage, SearchHistoryEntry, SavedAnalysisEntry, SimpleExplanation, AnalysisFollowup, FollowupResponse, ImagesResponse, PdfResponse, VideosResponse, SocialResponse, OnionResponse } from '@/types/api';

const BASE = '/api/v1';

// ── Token storage ──────────────────────────────────────────────────────────────

/**
 * Token di sblocco delle sezioni nascoste. Sta in sessionStorage: vale solo per questa
 * scheda/sessione del browser, così le sezioni tornano nascoste chiudendo o riaprendo.
 */
export const hiddenUnlock = {
  get(): string | null {
    try { return sessionStorage.getItem('linko_hidden_unlock'); } catch { return null; }
  },
  set(token: string) {
    try { sessionStorage.setItem('linko_hidden_unlock', token); } catch { /* storage non disponibile */ }
  },
  clear() {
    try { sessionStorage.removeItem('linko_hidden_unlock'); } catch { /* storage non disponibile */ }
  },
  get active(): boolean { return !!this.get(); },
};

export const tokens = {
  get access(): string | null {
    if (typeof window === 'undefined') return null;
    return localStorage.getItem('linko_access');
  },
  get refresh(): string | null {
    if (typeof window === 'undefined') return null;
    return localStorage.getItem('linko_refresh');
  },
  set(access: string, refresh: string) {
    localStorage.setItem('linko_access', access);
    localStorage.setItem('linko_refresh', refresh);
  },
  clear() {
    localStorage.removeItem('linko_access');
    localStorage.removeItem('linko_refresh');
    localStorage.removeItem('linko_user');
  },
};

// ── Core fetch wrapper ─────────────────────────────────────────────────────────

let isRefreshing = false;
let refreshQueue: Array<(token: string | null) => void> = [];

/** La sessione è davvero finita (token rifiutato dal server): si torna al login. */
function endSession(): never {
  tokens.clear();
  if (typeof window !== 'undefined' && !window.location.pathname.startsWith('/login')) {
    const next = encodeURIComponent(window.location.pathname + window.location.search);
    window.location.href = `/login?next=${next}`;
  }
  throw new Error('Sessione scaduta');
}

/**
 * Rinnova l'access token. Le schede aperte si coordinano con un lock: se nel
 * frattempo un'altra scheda ha già ruotato il refresh token, si usa il suo.
 * Errori di rete o del server (backend che si riavvia, 502…) NON fanno uscire:
 * solo un rifiuto esplicito del token (401/403) chiude la sessione.
 */
async function doRefresh(): Promise<string> {
  const used = tokens.refresh;
  const run = async (): Promise<string> => {
    const current = tokens.refresh;
    if (!current) endSession();
    if (current !== used && tokens.access) return tokens.access!;
    const raw = await fetch(`${BASE}/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken: current }),
    });
    if (raw.status === 401 || raw.status === 403) endSession();
    if (!raw.ok) throw new Error('Server non raggiungibile, riprova tra poco');
    const data: AuthResponse = await raw.json();
    tokens.set(data.accessToken, data.refreshToken);
    return data.accessToken;
  };
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
  return locks ? locks.request('linko-refresh', run) : run();
}

async function authorizedFetch(
  path: string,
  options: RequestInit = {},
  retry = true,
): Promise<Response> {
  const headers: Record<string, string> = {
    ...(options.headers as Record<string, string>),
  };

  if (!(options.body instanceof FormData)) {
    headers['Content-Type'] = 'application/json';
  }

  const access = tokens.access;
  if (access) headers['Authorization'] = `Bearer ${access}`;

  // Sblocco delle sezioni nascoste (per la sessione del browser): il backend le include
  const unlock = hiddenUnlock.get();
  if (unlock) headers['X-Hidden-Unlock'] = unlock;

  const res = await fetch(`${BASE}${path}`, { ...options, headers });

  // Su questi endpoint un 401 è la risposta attesa (password sbagliata, token
  // rifiutato): ritentare dopo il rinnovo non ha senso. Per gli altri endpoint
  // di /auth (sessioni…) un 401 può essere solo un access token scaduto: riprova.
  const noAuthRetry = ['/auth/login', '/auth/register', '/auth/refresh', '/auth/logout', '/auth/change-password'];
  if (res.status === 401 && retry && tokens.refresh && !noAuthRetry.some((p) => path.startsWith(p))) {
    let newToken: string | null;
    if (isRefreshing) {
      newToken = await new Promise<string | null>((resolve) => { refreshQueue.push(resolve); });
      if (!newToken) throw new Error('Server non raggiungibile, riprova tra poco');
    } else {
      isRefreshing = true;
      try {
        newToken = await doRefresh();
      } catch (err) {
        refreshQueue.forEach((cb) => cb(null));
        refreshQueue = [];
        throw err;
      } finally {
        isRefreshing = false;
      }
      refreshQueue.forEach((cb) => cb(newToken));
      refreshQueue = [];
    }
    headers['Authorization'] = `Bearer ${newToken}`;
    return authorizedFetch(path, { ...options, headers }, false);
  }

  return res;
}

async function request<T>(
  path: string,
  options: RequestInit = {},
  retry = true,
): Promise<T> {
  const res = await authorizedFetch(path, options, retry);

  if (res.status === 204) return undefined as T;

  // Il proxy di Next risponde in testo semplice («Internal Server Error») se il backend non arriva
  const body = await res.json().catch(() => ({ error: res.ok ? 'Risposta non valida dal server' : `Il server non ha risposto (HTTP ${res.status}): riprova` }));
  if (!res.ok) {
    const err = new Error(body.error ?? body.message ?? 'Errore sconosciuto') as Error & {
      status: number;
    };
    err.status = res.status;
    throw err;
  }

  return body as T;
}

/** Risposta binaria (l'anteprima PDF è un'immagine): stesso rinnovo del token di request. */
export async function requestBlob(path: string): Promise<{ blob: Blob; headers: Headers }> {
  const res = await authorizedFetch(path);
  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: `Il server non ha risposto (HTTP ${res.status}): riprova` }));
    const err = new Error(body.error ?? body.message ?? 'Errore sconosciuto') as Error & { status: number };
    err.status = res.status;
    throw err;
  }
  return { blob: await res.blob(), headers: res.headers };
}

// ── Auth ───────────────────────────────────────────────────────────────────────

export const auth = {
  register: (email: string, password: string) =>
    request<AuthResponse>('/auth/register', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    }),

  login: (email: string, password: string) =>
    request<AuthResponse>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    }),

  logout: () =>
    request<void>('/auth/logout', {
      method: 'POST',
      body: JSON.stringify({ refreshToken: tokens.refresh }),
    }).finally(() => tokens.clear()),

  /** Cambia la password; le altre sessioni vengono disconnesse (questa resta). */
  changePassword: (currentPassword: string, newPassword: string) =>
    request<{ ok: boolean }>('/auth/change-password', {
      method: 'POST',
      body: JSON.stringify({ currentPassword, newPassword, keepSessionToken: tokens.refresh ?? undefined }),
    }),

  /** Sessioni attive; il refresh token nell'header serve a riconoscere quella corrente */
  sessions: () =>
    request<SessionInfo[]>('/auth/sessions', {
      headers: { 'X-Refresh-Token': tokens.refresh ?? '' },
    }),

  revokeSession: (id: string) =>
    request<void>(`/auth/sessions/${id}`, {
      method: 'DELETE',
      headers: { 'X-Refresh-Token': tokens.refresh ?? '' },
    }),

  /** Disconnette tutti gli altri dispositivi, questa sessione resta attiva */
  revokeOtherSessions: () =>
    request<{ revoked: number }>('/auth/sessions', {
      method: 'DELETE',
      headers: { 'X-Refresh-Token': tokens.refresh ?? '' },
    }),
};

// ── Bookmarks ──────────────────────────────────────────────────────────────────

export const bookmarks = {
  list: (filters: BookmarkFilters = {}) => {
    const params = new URLSearchParams();
    Object.entries(filters).forEach(([k, v]) => {
      if (v !== undefined && v !== '' && v !== null)
        params.set(k, String(v));
    });
    const qs = params.toString();
    return request<BookmarkListResponse>(`/bookmarks${qs ? `?${qs}` : ''}`);
  },

  /**
   * Tutti i segnalibri, senza tetto massimo: pagine a cursore da 1000.
   * (La paginazione offset saltava gli inserimenti fatti durante lo scaricamento
   * e si fermava comunque a 2000 per pagina.)
   */
  listAll: async (): Promise<Bookmark[]> => {
    const all: Bookmark[] = [];
    let cursor: string | null = 'start';
    for (let guard = 0; guard < 500; guard++) { // guardia anti-loop
      const res = await bookmarks.list({ limit: 1000, cursor });
      all.push(...res.data);
      cursor = res.meta.nextCursor ?? null;
      if (!cursor) break;
    }
    return all;
  },

  /**
   * Ricerca server-side (stessa sintassi: "parole #tag"): filtra il DB, il
   * riordino per rilevanza e l'evidenziazione restano al client.
   */
  search: (q: string, limit = 300) =>
    request<Bookmark[]>(`/bookmarks/search?q=${encodeURIComponent(q)}&limit=${limit}`),

  get: (id: string) => request<Bookmark>(`/bookmarks/${id}`),

  bulkUpdate: (ids: string[], dto: { folderId?: string | null; isRead?: boolean }) =>
    request<{ count: number }>('/bookmarks/bulk', {
      method: 'PATCH',
      body: JSON.stringify({ ids, ...dto }),
    }),

  create: (dto: CreateBookmarkDto) =>
    request<Bookmark>('/bookmarks', {
      method: 'POST',
      body: JSON.stringify(dto),
    }),

  update: (id: string, dto: UpdateBookmarkDto) =>
    request<Bookmark>(`/bookmarks/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(dto),
    }),

  delete: (id: string) =>
    request<void>(`/bookmarks/${id}`, { method: 'DELETE' }),

  trash: () =>
    request<Bookmark[]>('/bookmarks/trash'),

  restore: (id: string) =>
    request<Bookmark>(`/bookmarks/${id}/restore`, { method: 'PATCH' }),

  emptyTrash: () =>
    request<void>('/bookmarks/trash', { method: 'DELETE' }),

  exportHtml: async () => {
    const access = tokens.access;
    const headers: Record<string, string> = access ? { 'Authorization': `Bearer ${access}` } : {};
    const res = await fetch(`${BASE}/bookmarks/export/html`, { headers });
    if (!res.ok) throw new Error('Errore durante export');
    const blob = await res.blob();
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'linko_bookmarks.html';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.URL.revokeObjectURL(url);
  },
};

// ── Folders ────────────────────────────────────────────────────────────────────

export const folders = {
  list: () => request<Folder[]>('/folders'),

  create: (name: string, parentId?: string) =>
    request<Folder>('/folders', {
      method: 'POST',
      body: JSON.stringify({ name, parentId }),
    }),

  update: (id: string, name: string) =>
    request<Folder>(`/folders/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ name }),
    }),

  delete: (id: string) =>
    request<void>(`/folders/${id}`, { method: 'DELETE' }),
};

// ── Tags ───────────────────────────────────────────────────────────────────────

export const tags = {
  list: () => request<Tag[]>('/tags'),
  delete: (id: string) => request<void>(`/tags/${id}`, { method: 'DELETE' }),
};

// ── Import ─────────────────────────────────────────────────────────────────────

export const importApi = {
  upload: (file: File) => {
    const fd = new FormData();
    fd.append('file', file);
    return request<ImportResult>('/import', { method: 'POST', body: fd });
  },
};

// ── Notifiche (Telegram, parole chiave, riepilogo) ─────────────────────────────

export const notificationsApi = {
  get: () => request<NotificationSettings>('/notifications'),
  update: (dto: { keywords?: string; digestHour?: number }) =>
    request<NotificationSettings>('/notifications', { method: 'PATCH', body: JSON.stringify(dto) }),
  setTelegramToken: (token: string) =>
    request<NotificationSettings>('/notifications/telegram', { method: 'PUT', body: JSON.stringify({ token }) }),
  linkTelegram: () => request<NotificationSettings>('/notifications/telegram/link', { method: 'POST' }),
  testTelegram: () => request<{ ok: boolean }>('/notifications/telegram/test', { method: 'POST' }),
  removeTelegram: () => request<NotificationSettings>('/notifications/telegram', { method: 'DELETE' }),
};

// ── Avvisi in-app (campanella) e push ─────────────────────────────────────────

export interface AppNotification {
  id: string;
  kind: string;
  title: string;
  body: string;
  url: string | null;
  readAt: string | null;
  createdAt: string;
}

export const appNotificationsApi = {
  list: () => request<{ items: AppNotification[]; unread: number }>('/app-notifications'),
  markRead: (id: string) => request<{ ok: boolean }>(`/app-notifications/${encodeURIComponent(id)}/read`, { method: 'POST' }),
  markAllRead: () => request<{ ok: boolean }>('/app-notifications/read-all', { method: 'POST' }),
  pushKey: () => request<{ publicKey: string }>('/app-notifications/push/key'),
  subscribe: (sub: { endpoint: string; keys: { p256dh: string; auth: string } }) =>
    request<{ ok: boolean }>('/app-notifications/push/subscribe', { method: 'POST', body: JSON.stringify(sub) }),
  unsubscribe: (endpoint: string) =>
    request<{ ok: boolean }>('/app-notifications/push/unsubscribe', { method: 'POST', body: JSON.stringify({ endpoint }) }),
  testPush: () => request<{ ok: boolean }>('/app-notifications/push/test', { method: 'POST' }),
};

// ── Estensione del browser ─────────────────────────────────────────────────────

export const extensionApi = {
  status: () => request<ExtensionStatus>('/extension'),
  /** Token per collegare l'estensione: in chiaro solo in questa risposta. */
  createToken: () => request<{ id: string; token: string }>('/extension/tokens', { method: 'POST' }),
  revokeToken: (id: string) => request<void>(`/extension/tokens/${id}`, { method: 'DELETE' }),
};

// ── Aggiornamenti (monitoraggio fonti) ─────────────────────────────────────────

export const watchApi = {
  /** Analizza una pagina; con page (scaricata dall'estensione) il server non contatta il sito. */
  preview: (url: string, selector?: string, page?: FetchedPage) =>
    request<WatchPreview>('/watch/preview', {
      method: 'POST',
      body: JSON.stringify({ url, selector, page }),
    }),

  sources: () => request<WatchSource[]>('/watch/sources'),

  createSource: (dto: CreateWatchSourceDto) =>
    request<WatchSource>('/watch/sources', { method: 'POST', body: JSON.stringify(dto) }),

  updateSource: (id: string, dto: UpdateWatchSourceDto) =>
    request<WatchSource>(`/watch/sources/${id}`, { method: 'PATCH', body: JSON.stringify(dto) }),

  deleteSource: (id: string) => request<void>(`/watch/sources/${id}`, { method: 'DELETE' }),

  /** Salva l'ordine personalizzato delle fonti (tutti gli id, nell'ordine voluto). */
  reorderSources: (ids: string[]) =>
    request<WatchSource[]>('/watch/sources/order', { method: 'PUT', body: JSON.stringify({ ids }) }),

  /** Ordine delle categorie (nomi, dal primo): riordina le fonti, vale per Rivista, Panoramica e Lista. */
  reorderCategories: (names: string[]) =>
    request<{ categories: string[] }>('/watch/categories/order', { method: 'PUT', body: JSON.stringify({ names }) }),

  /** Rinomina una categoria su tutte le sue fonti; con to = null la toglie. */
  renameCategory: (from: string, to: string | null) =>
    request<{ updated: number }>('/watch/categories/rename', { method: 'POST', body: JSON.stringify({ from, to }) }),

  /** Elimina una categoria con tutte le sue fonti e aggiornamenti (irreversibile). */
  deleteCategory: (name: string) =>
    request<{ deletedSources: number }>('/watch/categories/delete', { method: 'POST', body: JSON.stringify({ name }) }),

  /** Quante schede mostra la categoria in «Tutti» (null = predefinito). */
  setCategoryAllLimit: (name: string, limit: number | null) =>
    request<{ name: string; allLimit: number | null }>('/watch/categories/all-limit', { method: 'PUT', body: JSON.stringify({ name, limit }) }),

  /** Esclude (o riammette) una categoria dalla vista "Tutti". */
  setCategoryHidden: (name: string, hidden: boolean) =>
    request<{ name: string; hiddenFromAll: boolean }>('/watch/categories/hidden', { method: 'PUT', body: JSON.stringify({ name, hidden }) }),

  // ── Sezioni nascoste (protette da PIN) ──
  hiddenStatus: () =>
    request<{ hasPin: boolean; hiddenCategories: string[] }>('/watch/hidden/status'),
  setHiddenPin: (pin: string, currentPin?: string) =>
    request<{ ok: boolean }>('/watch/hidden/pin', { method: 'POST', body: JSON.stringify({ pin, currentPin }) }),
  unlockHidden: (pin: string) =>
    request<{ token: string }>('/watch/hidden/unlock', { method: 'POST', body: JSON.stringify({ pin }) }),
  setCategoryHiddenSection: (name: string, hidden: boolean) =>
    request<{ name: string; hidden: boolean }>('/watch/categories/hidden-section', { method: 'PUT', body: JSON.stringify({ name, hidden }) }),

  /** Tipi di fonte spenti negli aggiornamenti: nascosti ma ancora controllati. */
  // "FORUM" spegne i forum ovunque, "FORUM|<categoria>" solo in quella categoria
  hiddenKinds: () => request<{ kinds: string[] }>('/watch/hidden-kinds'),
  setHiddenKinds: (kinds: string[]) =>
    request<{ kinds: string[] }>('/watch/hidden-kinds', { method: 'PUT', body: JSON.stringify({ kinds }) }),

  checkNow: (id: string) => request<WatchSource>(`/watch/sources/${id}/check`, { method: 'POST' }),

  /** Articoli della fonte usciti negli ultimi 7 giorni, letti compresi. */
  sourceWeek: (sourceId: string) => request<{ since: string; data: WatchItem[] }>(`/watch/sources/${sourceId}/week`),

  /** Controlla subito tutte le fonti attive. */
  syncAll: () => request<{ server: number; browser: number }>('/watch/sync', { method: 'POST' }),

  items: (filters: { page?: number; limit?: number; sourceId?: string; domain?: string; category?: string; unread?: boolean; q?: string; qAlt?: string; expand?: boolean; tagId?: string; mustRead?: boolean } = {}) => {
    const params = new URLSearchParams();
    Object.entries(filters).forEach(([k, v]) => {
      if (v !== undefined && v !== null) params.set(k, String(v));
    });
    const qs = params.toString();
    return request<WatchItemListResponse>(`/watch/items${qs ? `?${qs}` : ''}`);
  },

  /** Traduzioni italiane dei titoli, salvate per la ricerca. */
  saveTitleTranslations: (pairs: { title: string; it: string }[]) =>
    request<{ updated: number }>('/watch/items/title-translations', { method: 'PUT', body: JSON.stringify({ pairs }) }),

  updateItem: (id: string, dto: Partial<Pick<WatchItem, 'isRead' | 'isHidden'>>) =>
    request<WatchItem>(`/watch/items/${id}`, { method: 'PATCH', body: JSON.stringify(dto) }),

  readAll: (scope: { sourceId?: string; domain?: string; category?: string } = {}) =>
    request<{ updated: number }>('/watch/items/read-all', { method: 'POST', body: JSON.stringify(scope) }),

  /** Salva come segnalibro: nella cartella della categoria della fonte, figlio del segnalibro del sito. */
  saveItem: (id: string) => request<WatchItem & {
    savedFolder: { id: string; name: string } | null;
    savedParent: { id: string; title: string } | null;
  }>(`/watch/items/${id}/save`, { method: 'POST' }),

  /** Post o articolo da leggere nell'anteprima. */
  itemContent: (id: string) => request<WatchItemContent>(`/watch/items/${id}/content`),

  /** Stato dell'AI (DeepSeek): tipo, modello e credito residuo. */
  aiStatus: () => request<AiStatus>('/watch/ai-status'),

  /** "Cerca simili": gli altri aggiornamenti sullo stesso tema, ordinati per soggetti condivisi. */
  similar: (id: string, opts: { page?: number; limit?: number } = {}) => {
    const params = new URLSearchParams();
    if (opts.page) params.set('page', String(opts.page));
    if (opts.limit) params.set('limit', String(opts.limit));
    const qs = params.toString();
    return request<SimilarResponse>(`/watch/items/${id}/similar${qs ? `?${qs}` : ''}`);
  },

  /** Una pagina del PDF del paper, già resa come immagine. */
  itemPdfPage: async (id: string, page: number) => {
    const { blob, headers } = await requestBlob(`/watch/items/${id}/pdf?page=${page}`);
    const total = Number(headers.get('X-Pdf-Pages') ?? '0');
    return { blob, total: Number.isFinite(total) && total > 0 ? total : page };
  },

  /**
   * Scarica il PDF sul dispositivo. Chiede un permesso breve, poi lo apre in un iframe
   * nascosto: il browser salva il file (su Android il link diretto ad arXiv lo apre soltanto).
   * `onLateError` arriva se il file, dopo, non si riesce a prendere.
   */
  downloadItemPdf: async (id: string, onLateError?: (message: string) => void) => {
    const { url } = await request<{ url: string }>(`/watch/items/${id}/pdf/link`);
    if (!url.startsWith('/api/v1/watch/items/') || url.includes('://')) {
      throw new Error('Collegamento di scarico non valido');
    }
    document.getElementById('pdf-download-frame')?.remove();
    const frame = document.createElement('iframe');
    frame.id = 'pdf-download-frame';
    frame.hidden = true;
    frame.title = 'Scarico PDF';
    frame.setAttribute('aria-hidden', 'true');
    frame.style.display = 'none';
    frame.onload = () => {
      if (!frame.src.includes('/pdf/file')) return;
      let text = '';
      try { text = frame.contentDocument?.body?.innerText?.trim() ?? ''; } catch { return; }
      if (!text.startsWith('{')) return;
      try {
        const body = JSON.parse(text) as { error?: string };
        if (body.error) onLateError?.(body.error);
      } catch { /* non è un errore del server */ }
    };
    document.body.appendChild(frame);
    const sep = url.includes('?') ? '&' : '?';
    frame.src = `${url}${sep}r=${Date.now()}`;
  },

  papers: (days: number, category?: string, source?: string, q?: string, qAlt?: string) => {
    const params = new URLSearchParams({ days: String(days) });
    if (category) params.set('category', category);
    if (source) params.set('source', source);
    if (q) params.set('q', q);
    if (qAlt) params.set('qAlt', qAlt);
    return request<{
      days: number;
      capped: boolean;
      taste: { authors: number; topics: number };
      categories: { category: string | null; count: number }[];
      sources: { id: string; name: string; category: string | null; count: number }[];
      data: {
        id: string; url: string; title: string; titleIt: string | null; listedAt: string;
        isRead: boolean; savedBookmarkId: string | null;
        source: { id: string; name: string };
        category: string | null;
        paper: { source: string; id?: string; authors: string[]; categories: string[]; abstract: string; pdfUrl?: string };
        boost: 'both' | 'author' | 'topic' | null;
      }[];
      /** Fonti "da non perdere" (stella). */
      mustReadSources?: string[];
    }>(`/watch/papers?${params}`);
  },

  /** Paper per categoria, come la Rivista: non letti, uno per id arXiv, prima quelli "Per te". */
  paperSections: (days: number, category?: string) => {
    const params = new URLSearchParams({ days: String(days) });
    if (category) params.set('category', category);
    return request<{
      days: number;
      profile: number;
      topics: { category: string | null; total: number; hiddenFromAll: boolean; allLimit: number | null }[];
      sources: { id: string; name: string; category: string | null; count: number }[];
      sections: {
        category: string | null;
        total: number;
        picks: number;
        items: {
          id: string;
          url: string;
          title: string;
          titleIt: string | null;
          listedAt: string;
          isRead: boolean;
          savedBookmarkId: string | null;
          source: { id: string; name: string };
          category: string | null;
          paper: { source: string; id?: string; authors: string[]; categories: string[]; abstract: string; pdfUrl?: string };
          score: number;
          terms: string[];
          refs: { source: string; url: string }[];
          lists: string[];
          memberIds: string[];
        }[];
      }[];
      /** Fonti "da non perdere" (stella). */
      mustReadSources?: string[];
    }>(`/watch/papers/sections?${params}`);
  },

  /** Paper "Per te": i più vicini ai tuoi interessi o segnalati da altre fonti. */
  paperPicks: (days: number) =>
    request<{
      profile: number;
      data: {
        id: string;
        url: string;
        title: string;
        titleIt: string | null;
        listedAt: string;
        isRead: boolean;
        savedBookmarkId: string | null;
        source: { id: string; name: string };
        paper: { source: string; id?: string; authors: string[]; categories: string[]; abstract: string; pdfUrl?: string };
        boost: 'both' | 'author' | 'topic' | null;
        score: number;
        terms: string[];
        refs: { source: string; url: string }[];
      }[];
    }>(`/watch/papers/picks?days=${days}`),

  /** Un aggiornamento per id (anteprima aperta dall'indirizzo o da un'altra testata). */
  getItem: (id: string) => request<WatchItem>(`/watch/items/${id}`),
  /** Cerca simili sul web: siti da seguire suggeriti da DeepSeek. */
  webSites: (id: string) =>
    request<{ category: string | null; data: { name: string; url: string; why: string; site: string; known: 'source' | 'bookmark' | null }[] }>(`/watch/items/${id}/web-sites`),
  /** Cerca simili sul web: articoli recenti (SearXNG). */
  webArticles: (id: string) =>
    request<{ query: string; judged: boolean; data: { url: string; title: string; titleIt: string | null; snippet: string; site: string; publishedAt: string | null; relation: 'fatto' | 'tema' | null; known: 'source' | 'bookmark' | null }[] }>(`/watch/items/${id}/web-articles`),
  /** Il sito risponde? Ha un feed? */
  webCheck: (url: string) =>
    request<{ ok: boolean; feedUrl: string | null; finalUrl: string | null; latest: { title: string; titleIt: string | null; url: string; publishedAt: string | null }[] }>(`/watch/web/check?url=${encodeURIComponent(url)}`),
  /** Cerca: ricerca unificata web (SearXNG) + archivio personale, con risposta sintetica (DeepSeek). */
  search: (q: string) => request<SearchResponse>(`/watch/search?q=${encodeURIComponent(q)}`),
  /** Cerca → Analisi completa: report strutturato con citazioni, testo delle pagine e immagini. */
  analyze: (q: string) => request<AnalysisResponse>(`/watch/search/analyze?q=${encodeURIComponent(q)}`),
  /** Cerca → solo immagini (categoria images di SearXNG). */
  searchImagesOnly: (q: string) => request<ImagesResponse>(`/watch/search/images?q=${encodeURIComponent(q)}`),
  /** Cerca → solo video. */
  searchVideos: (q: string) => request<VideosResponse>(`/watch/search/videos?q=${encodeURIComponent(q)}`),
  /** Cerca → solo post e discussioni dai social. */
  searchSocial: (q: string) => request<SocialResponse>(`/watch/search/social?q=${encodeURIComponent(q)}`),
  /** Cerca → servizi .onion (dark web), interrogati dal server attraverso Tor. */
  searchOnion: (q: string) => request<OnionResponse>(`/watch/search/onion?q=${encodeURIComponent(q)}`),
  /** Cerca → solo documenti PDF. */
  searchPdf: (q: string) => request<PdfResponse>(`/watch/search/pdf?q=${encodeURIComponent(q)}`),
  /** Cronologia della Cerca (più recenti prima). */
  searchHistory: () => request<SearchHistoryEntry[]>('/watch/search/history'),
  /** Cancella tutta la cronologia della Cerca. */
  clearSearchHistory: () => request<{ deleted: number }>('/watch/search/history', { method: 'DELETE' }),
  /** Cancella una singola voce della cronologia. */
  deleteSearchHistoryItem: (id: string) => request<{ deleted: number }>(`/watch/search/history/${id}`, { method: 'DELETE' }),
  /** Salva un'analisi approfondita sull'account per recuperarla in seguito. */
  saveAnalysis: (body: { query: string; report: AnalysisReport; sources: SearchResult[]; images: WebImage[]; explanation?: SimpleExplanation | null; followups?: AnalysisFollowup[] }) =>
    request<SavedAnalysisEntry>('/watch/search/analysis', { method: 'POST', body: JSON.stringify(body) }),
  /** Elenco delle analisi salvate (più recenti prima). */
  savedAnalyses: () => request<SavedAnalysisEntry[]>('/watch/search/analysis'),
  /** Un'analisi salvata completa. */
  getSavedAnalysis: (id: string) => request<AnalysisResponse>(`/watch/search/analysis/${id}`),
  /** Cancella un'analisi salvata. */
  deleteSavedAnalysis: (id: string) => request<{ deleted: number }>(`/watch/search/analysis/${id}`, { method: 'DELETE' }),
  /** «Spiega in parole semplici» un'analisi: riassunto chiaro, senza gergo. */
  explainAnalysis: (report: AnalysisReport) => request<{ explanation: SimpleExplanation | null }>('/watch/search/explain', { method: 'POST', body: JSON.stringify({ report }) }),
  /** Salva/aggiorna la spiegazione su un'analisi già salvata. */
  updateSavedExplanation: (id: string, explanation: SimpleExplanation) =>
    request<{ updated: number }>(`/watch/search/analysis/${id}/explanation`, { method: 'PUT', body: JSON.stringify({ explanation }) }),
  /** Raffina un'analisi: una domanda di approfondimento → risposta con fonti citate. */
  generateFollowup: (body: { question: string; query: string; reportTitle?: string; reportAbstract?: string }) =>
    request<FollowupResponse>('/watch/search/followup', { method: 'POST', body: JSON.stringify(body) }),
  /** Salva/sostituisce il thread di approfondimenti di un'analisi già salvata. */
  updateSavedFollowups: (id: string, followups: AnalysisFollowup[]) =>
    request<{ updated: number }>(`/watch/search/analysis/${id}/followups`, { method: 'PUT', body: JSON.stringify({ followups }) }),
  /** Segui un sito trovato: preferiti (cartella della categoria) + fonte degli aggiornamenti. itemId assente = dalla Cerca. */
  webFollow: (body: { itemId?: string; url: string; name?: string; pageTitle?: string; feedUrl?: string }) =>
    request<{ source: { id: string; name: string }; created: boolean; bookmarkId: string; folder: string | null }>('/watch/web/follow', { method: 'POST', body: JSON.stringify(body) }),

  /** Segna letti (o non letti) più elementi insieme. */
  readMany: (ids: string[], isRead = true) =>
    request<{ updated: number }>('/watch/items/read-many', { method: 'POST', body: JSON.stringify({ ids, isRead }) }),

  magazine: (opts: { days?: number; limit?: number; perSource?: number; category?: string; order?: 'rare' | 'busy' | 'recent' | 'stories'; q?: string; qAlt?: string; tagId?: string; mustRead?: boolean } = {}) => {
    const params = new URLSearchParams();
    Object.entries(opts).forEach(([k, v]) => { if (v !== undefined) params.set(k, String(v)); });
    const qs = params.toString();
    return request<MagazineResponse>(`/watch/magazine${qs ? `?${qs}` : ''}`);
  },

  /** Tag da una parola selezionata: va sull'articolo e diventa chip di ricerca. */
  addItemTag: (id: string, word: string) =>
    request<ItemTag>(`/watch/items/${id}/tags`, { method: 'POST', body: JSON.stringify({ word }) }),
  removeItemTag: (id: string, tagId: string) =>
    request<void>(`/watch/items/${id}/tags/${tagId}`, { method: 'DELETE' }),
  searchChips: () => request<SearchChip[]>('/watch/search-chips'),
  removeSearchChip: (tagId: string) => request<void>(`/watch/search-chips/${tagId}`, { method: 'DELETE' }),

  itemImage: (id: string) => request<{ image: string | null }>(`/watch/items/${id}/image`),

  /** Riassunto a punti (DeepSeek), salvato dopo la prima volta. */
  itemSummary: (id: string, html?: string, force = false) =>
    request<{ bullets: string[]; conclusion: string; cached: boolean }>(`/watch/items/${id}/summary`, { method: 'POST', body: JSON.stringify({ html, force }) }),

  /** Pro e contro dell'articolo (DeepSeek, poi in memoria). */
  itemProCon: (id: string, html?: string, force = false) =>
    request<ProCon>(`/watch/items/${id}/procon`, { method: 'POST', body: JSON.stringify({ html, force }) }),
  /** Articoli sul web con la posizione opposta (dopo itemProCon). */
  itemProConWeb: (id: string) =>
    request<{ query: string; judged: boolean; data: { url: string; title: string; titleIt: string | null; snippet: string; site: string; publishedAt: string | null; stance: 'contro' | 'critica' | null }[] }>(`/watch/items/${id}/procon/web`),

  itemBrief: (id: string, html?: string, force?: boolean) =>
    request<{ brief: string; cached: boolean }>(`/watch/items/${id}/brief`, { method: 'POST', body: JSON.stringify({ html, force }) }),

  // Accessi ai siti con login (cookie di sessione)
  credentials: () => request<SiteCredential[]>('/watch/credentials'),
  /** Siti che sembrano aver cambiato dominio (proposte in attesa). */
  domainMoves: () => request<DomainMove[]>('/watch/domain-moves'),
  /** Cambio di dominio indicato dall'utente: vecchio e nuovo indirizzo (o dominio). */
  createDomainMove: (from: string, to: string) =>
    request<DomainMove>('/watch/domain-moves', { method: 'POST', body: JSON.stringify({ from, to }) }),
  applyDomainMove: (id: string) => request<DomainMoveResult>(`/watch/domain-moves/${id}/apply`, { method: 'POST' }),
  dismissDomainMove: (id: string) => request<void>(`/watch/domain-moves/${id}/dismiss`, { method: 'POST' }),
  saveCredential: (dto: SaveCredentialDto) =>
    request<{ credential: SiteCredential; verification: CredentialVerification }>('/watch/credentials', {
      method: 'PUT',
      body: JSON.stringify(dto),
    }),
  verifyCredential: (id: string, testUrl?: string) =>
    request<CredentialVerification>(`/watch/credentials/${id}/verify`, {
      method: 'POST',
      body: JSON.stringify({ testUrl }),
    }),
  deleteCredential: (id: string) => request<void>(`/watch/credentials/${id}`, { method: 'DELETE' }),
};
