export type EnrichStatus = 'PENDING' | 'PROCESSING' | 'DONE' | 'FAILED';
export type TagSource = 'REGEX' | 'AI' | 'MANUAL';

export interface User {
  id: string;
  email: string;
  createdAt: string;
}

export interface AuthResponse {
  accessToken: string;
  refreshToken: string;
  user: User;
}

export interface Tag {
  id: string;
  name: string;
  source: TagSource;
  _count?: { bookmarks: number };
}

export interface Folder {
  id: string;
  name: string;
  parentId: string | null;
  children?: Folder[];
  _count?: { bookmarks: number };
}

export interface Bookmark {
  id: string;
  url: string;
  title: string;
  description: string | null;
  favicon: string | null;
  imageUrl: string | null;
  httpStatus: number | null;
  enrichStatus: EnrichStatus;
  folderId: string | null;
  folder?: Folder | null;
  /** Segnalibro da cui è stato salvato (dagli aggiornamenti di una sua fonte) */
  parentId?: string | null;
  deletedAt: string | null;
  createdAt: string;
  isRead: boolean;
  contentMarkdown?: string | null;
  tags: Array<{ tag: Tag; source: TagSource }>;
}

export interface BookmarkListResponse {
  data: Bookmark[];
  meta: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
    /** Paginazione a cursore: id da ripassare come ?cursor=… (null = fine) */
    nextCursor?: string | null;
  };
}

export interface BookmarkFilters {
  page?: number;
  limit?: number;
  cursor?: string;
  folderId?: string;
  tagId?: string;
  search?: string;
  enrichStatus?: EnrichStatus;
}

/** Sessione attiva (refresh token valido) dell'account */
export interface SessionInfo {
  id: string;
  userAgent: string | null;
  createdAt: string;
  lastUsedAt: string | null;
  /** È la sessione di questo browser */
  current: boolean;
}

export interface CreateBookmarkDto {
  url: string;
  title: string;
  description?: string;
  folderId?: string;
  tags?: string[];
}

export interface UpdateBookmarkDto {
  title?: string;
  description?: string | null;
  folderId?: string | null;
  tags?: string[];
  isRead?: boolean;
}

export interface ImportResult {
  imported: number;
  duplicates: number;
  errors: number;
  stats: {
    totalBookmarks: number;
    totalFolders: number;
    duplicatesSkipped: number;
    malformedSkipped: number;
  };
}

export interface ApiError {
  message: string;
  status: number;
}

// ── Aggiornamenti (monitoraggio fonti) ─────────────────────────────────────────

export type WatchStatus = 'PENDING' | 'OK' | 'ERROR';

/** Come arrivano le novità: solo in Linko, anche subito su Telegram, o in un riepilogo al giorno. */
export type WatchDelivery = 'NORMAL' | 'INSTANT' | 'DIGEST';

export interface NotificationSettings {
  telegram: { configured: boolean; bot: string | null; linked: boolean };
  keywords: string;
  digestHour: number;
  nextDigestAt: string | null;
  lastDigestAt: string | null;
  instantSources: number;
  digestSources: number;
  chatName?: string;
}

export type WatchFetcher = 'SERVER' | 'EXTENSION';

/** Pagina scaricata dall'estensione del browser e inviata a Linko. */
export interface FetchedPage {
  url: string;
  status: number;
  html: string;
}

export interface ExtensionStatus {
  tokens: { id: string; browser: string | null; version: string | null; createdAt: string; lastSeenAt: string | null }[];
  sources: Pick<WatchSource, 'id' | 'name' | 'url' | 'isActive' | 'status' | 'lastError' | 'lastCheckedAt'>[];
  pollSeconds: number;
}

export type SourceType = 'SITE' | 'FORUM' | 'YOUTUBE';

export interface WatchSource {
  id: string;
  name: string;
  url: string;
  kind: 'SITE' | 'FORUM';
  mode: 'AREA' | 'FEED' | 'THREAD';
  selector: string | null;
  feedUrl: string | null;
  filter: string;
  category: string | null;
  position: number;
  delivery: WatchDelivery;
  /** Da non perdere: i non letti in cima alla Rivista. */
  mustRead?: boolean;
  /** Chi scarica la pagina: il server, o l'estensione nel browser per i siti con verifica anti-bot */
  fetcher: WatchFetcher;
  intervalMinutes: number;
  currentIntervalMinutes: number;
  isActive: boolean;
  status: WatchStatus;
  lastError: string | null;
  failCount: number;
  lastCheckedAt: string | null;
  nextCheckAt: string;
  bookmarkId: string | null;
  createdAt: string;
  unreadCount: number;
  /** La categoria della fonte è esclusa dalla vista "Tutti" (solo nell'elenco delle fonti) */
  hiddenFromAll?: boolean;
  // Tipo per gli interruttori degli aggiornamenti; typeOff = tipo spento dall'utente
  sourceType?: SourceType;
  typeOff?: boolean;
}

export interface WatchItem {
  id: string;
  sourceId: string;
  url: string;
  title: string;
  /** Traduzione italiana del titolo, se già fatta. */
  titleIt: string | null;
  publishedAt: string | null;
  kind: 'NEW' | 'UPDATED';
  matchedTerms: string[];
  isRead: boolean;
  isHidden: boolean;
  savedBookmarkId: string | null;
  firstSeenAt: string;
  /** Pubblicazione, se nota e non nel futuro, altrimenti scoperta: dà giorno e ordine nella lista. */
  listedAt: string;
  source: { id: string; name: string; kind: 'SITE' | 'FORUM'; mode: 'AREA' | 'FEED' | 'THREAD'; delivery: WatchDelivery };
  /** Copertina (og:image), cercata solo per gli elementi mostrati nella rivista. */
  image?: string | null;
  /** Quando è stata cercata la copertina, anche senza trovarla; null = mai. */
  imageCheckedAt?: string | null;
  /** Tag messi a mano selezionando una parola. */
  tags?: ItemTag[];
  /** Scheda di un paper (autori, abstract, categorie, pdfUrl), se il feed la portava. */
  paper?: unknown;
}

export interface ItemTag { id: string; name: string }

/** Stato dell'AI usata da Linko (DeepSeek): tipo, modello e credito residuo. */
export interface AiStatus {
  provider: string;
  model: string;
  configured: boolean;
  balance: { currency: string; total: number } | null;
  available: boolean | null;
  error?: string;
  checkedAt: string;
}

/** "Cerca simili": un aggiornamento sullo stesso tema, con quanti soggetti dell'articolo condivide. */
export interface SimilarItem extends WatchItem { shared: number }
export interface SimilarResponse {
  data: SimilarItem[];
  meta: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
    /** L'articolo di partenza e i suoi soggetti (prima forma di ogni concetto). */
    similar: { title: string; subjects: string[] };
  };
}

/** Chip di ricerca: un tag che cerca la sua parola in tutti gli aggiornamenti; tagged = articoli taggati a mano. */
export interface SearchChip extends ItemTag { tagged: number }

/** Scheda della rivista: l'elemento, quanti ne ha dati la sua fonte in 7 giorni e quanti suoi non letti ha il periodo. */
export interface MagazineItem extends WatchItem { weekVolume: number; sourceFresh: number }

export interface MagazineSection {
  category: string | null;
  /** Non letti del periodo nella categoria, e da quante fonti. */
  total: number;
  sources: number;
  items: MagazineItem[];
  /** Solo "In evidenza": dettagli della storia di ogni scheda (leadId = id della scheda). */
  stories?: MagazineStory[];
  /** Solo "In evidenza": quante storie ci sono nella sezione, in tutto. */
  storyCount?: number;
}

export type StoryReason = { kind: 'coverage'; outlets: number } | { kind: 'affinity' } | { kind: 'rare' } | { kind: 'new' };

/** Lo stesso fatto ripreso da più fonti: la scheda è il primo articolo arrivato. */
export interface MagazineStory {
  leadId: string;
  score: number;
  /** Testate diverse che la riprendono. */
  outlets: number;
  /** Articoli in tutto (anche ripetuti dalla stessa testata). */
  size: number;
  reasons: StoryReason[];
  newest: string;
  /** Le altre testate, una voce ciascuna. */
  members: { id: string; title: string; titleIt: string | null; url: string; outlet: string; source: string; listedAt: string }[];
  /** Tutti gli articoli della storia, per segnarli letti insieme. */
  memberIds: string[];
}

/** Argomento (categoria) della rivista, con i non letti del periodo; hiddenFromAll = non compare nella rivista intera. */
export interface MagazineTopic { category: string | null; total: number; hiddenFromAll: boolean; /** Schede in «Tutti» scelte dall'utente (null = predefinito). */ allLimit?: number | null }

/** search: solo con una ricerca (q); complete = i risultati contengono tutte le parole. */
export interface MagazineResponse {
  days: number;
  topics: MagazineTopic[];
  sections: MagazineSection[];
  search?: { complete: boolean; terms: string[][]; concepts: string[][] };
  /** Fonti "da non perdere" (id). */
  mustReadSources?: string[];
  /** Solo nella Rivista intera: i non letti delle fonti da non perdere (ultime due settimane). */
  mustRead?: { total: number; items: MagazineItem[] };
}

/** Cerca: un risultato unificato (web o archivio personale). ref = numero stabile per le citazioni [n]. */
export interface SearchResult {
  ref: number;
  kind: 'web' | 'bookmark' | 'item';
  url: string;
  title: string;
  titleIt: string | null;
  snippet: string;
  site: string;
  /** Immagine del risultato (SearXNG img_src, og:image o copertina), se disponibile. */
  image: string | null;
  /** Il dominio è già tra le fonti seguite o i segnalibri. */
  known: 'source' | 'bookmark' | null;
  /** Solo kind=bookmark. */
  bookmarkId?: string;
  folder?: string | null;
  /** Solo kind=item. */
  itemId?: string;
  sourceName?: string | null;
  listedAt?: string | null;
}

/** Immagine trovata sul tema (categoria images di SearXNG). */
export interface WebImage { src: string; title: string; url: string }

/** Cerca: risposta sintetica (DeepSeek) con citazioni [ref] + risultati ordinati per pertinenza. */
export interface SearchResponse {
  query: string;
  /** true se DeepSeek ha prodotto la risposta sintetica. */
  answered: boolean;
  answer: string | null;
  concepts: string[][];
  /** Quanti dei primi "results" sono stati giudicati pertinenti da DeepSeek. */
  kept: number;
  results: SearchResult[];
  images: WebImage[];
}

/** Analisi completa in stile rassegna scientifica, con citazioni [n] alle fonti. */
export interface AnalysisReport {
  title: string;
  abstract: string;
  keyFindings: string[];
  sections: { heading: string; body: string }[];
  examples: string[];
  /** Tabelle di confronto/dati (assenti nelle analisi salvate prima della loro introduzione). */
  tables?: { title: string; columns: string[]; rows: string[][] }[];
}

/** Una voce della cronologia della Cerca. */
export interface SearchHistoryEntry { id: string; query: string; updatedAt: string }

/** Cerca → solo immagini. */
export interface ImagesResponse { query: string; images: WebImage[] }

/** Cerca → solo documenti PDF. */
export interface PdfResponse { query: string; results: SearchResult[] }

/** Cerca → video. */
export interface WebVideo { url: string; title: string; snippet: string; site: string; thumbnail: string | null; duration: string | null; author: string | null; publishedAt: string | null }
export interface VideosResponse { query: string; videos: WebVideo[] }

/** Cerca → post e discussioni dai social. */
export interface SocialPost { url: string; title: string; snippet: string; site: string; network: string; publishedAt: string | null; image: string | null }
/** Stato dell'API di ricerca usata per i social: chiamate del mese, tetto e motivo dell'eventuale blocco. */
export interface SerpUsage { enabled: boolean; used: number; limit: number; blocked: 'quota' | 'key' | null }
export interface SocialResponse { query: string; posts: SocialPost[]; api?: SerpUsage }

/** Cerca → servizi .onion (dark web, via Tor). */
export interface OnionResult { url: string; title: string; snippet: string; site: string; lastSeen: string | null; engines: string[] }
export interface OnionResponse { query: string; results: OnionResult[] }

export interface AnalysisResponse {
  query: string;
  /** true se DeepSeek ha prodotto il report. */
  analyzed: boolean;
  report: AnalysisReport | null;
  concepts: string[][];
  sources: SearchResult[];
  images: WebImage[];
  /** Presenti solo quando l'analisi arriva da quelle salvate. */
  id?: string;
  savedAt?: string;
  /** Spiegazione «in parole semplici» salvata con l'analisi. */
  explanation?: SimpleExplanation | null;
  /** Thread di approfondimenti salvato con l'analisi. */
  followups?: AnalysisFollowup[];
}

/** Una voce dell'elenco delle analisi salvate. */
export interface SavedAnalysisEntry { id: string; query: string; title: string; createdAt: string }

/** Spiegazione «in parole semplici» di un'analisi. */
export interface SimpleExplanation { tldr: string; points: string[] }

/** Un approfondimento = una nuova analisi completa generata da una domanda, tenuta accanto alla precedente. */
export interface AnalysisFollowup {
  question: string;
  report: AnalysisReport | null;
  sources: SearchResult[];
  images: WebImage[];
  createdAt: string;
}

/** Risposta della generazione di un approfondimento (una nuova analisi). */
export interface FollowupResponse {
  question: string;
  report: AnalysisReport | null;
  sources: SearchResult[];
  images: WebImage[];
}

/** Pro e contro di un articolo (DeepSeek). */
export interface ProCon { thesis: string; pro: string[]; contro: string[]; verify: string[]; counterQuery: string; cached: boolean }

/** Contenuto di un elemento per l'anteprima (HTML già ripulito dal backend). */
export interface WatchItemContent {
  url: string;
  title: string;
  author?: string;
  publishedAt?: string;
  image?: string;
  html: string;
}

export interface WatchItemListResponse {
  data: WatchItem[];
  meta: {
    page: number; limit: number; total: number; totalPages: number;
    /** Solo con la ricerca: complete = i risultati contengono tutte le parole; terms = radici cercate. */
    search?: { complete: boolean; terms: string[][]; concepts: string[][] };
  };
}

export interface ExtractedItem {
  title: string;
  url: string;
  publishedAt?: string;
}

export interface SuggestedArea {
  selector: string;
  label: string;
  itemCount: number;
  sample: ExtractedItem[];
  isNavigation: boolean;
}

export interface FoundFeed {
  url: string;
  title: string;
  itemCount: number;
  sample: ExtractedItem[];
}

export interface WatchPreview {
  finalUrl: string;
  status: number;
  isFeed: boolean;
  feeds: FoundFeed[];
  areas: SuggestedArea[];
  items: ExtractedItem[];
  /** Presente se per il dominio c'è un accesso salvato */
  auth?: { domain: string; state: 'in' | 'out' | 'unknown'; status: number };
  /** Software del forum riconosciuto (XenForo, phpBB…) */
  forum?: string | null;
  /** L'indirizzo è una discussione: se ne seguono le nuove risposte */
  thread?: { url: string; title: string; postCount: number; sample: ExtractedItem[] };
}

export type CredentialStatus = 'UNVERIFIED' | 'OK' | 'EXPIRED';

/** Sito che sembra aver cambiato dominio: proposta da applicare o ignorare. */
export interface DomainMove {
  id: string;
  oldHost: string;
  newHost: string;
  reason: 'REDIRECT' | 'DNS' | 'MANUAL';
  status: 'PENDING' | 'APPLIED' | 'DISMISSED';
  evidence: string | null;
  createdAt: string;
  sources: Array<{ id: string; name: string }>;
  bookmarkCount: number;
}

export interface DomainMoveResult {
  oldHost: string;
  newHost: string;
  sources: number;
  items: number;
  realigned: number;
  bookmarks: number;
}

export interface SiteCredential {
  id: string;
  domain: string;
  cookieNames: string[];
  hasUserAgent: boolean;
  status: CredentialStatus;
  lastError: string | null;
  lastUsedAt: string | null;
  lastStatus: number | null;
  expiredAt: string | null;
  createdAt: string;
  updatedAt: string;
  sourceCount: number;
}

export interface CredentialVerification {
  ok: boolean;
  state?: 'in' | 'out' | 'unknown';
  status?: number;
  finalUrl?: string;
  message?: string;
}

export interface SaveCredentialDto {
  site: string;
  cookie: string;
  userAgent?: string;
  testUrl?: string;
}

export interface UpdateWatchSourceDto {
  name?: string;
  url?: string;
  selector?: string;
  feedUrl?: string;
  /** Passa a seguire le nuove risposte della discussione indicata in url */
  thread?: boolean;
  kind?: 'SITE' | 'FORUM';
  filter?: string;
  intervalMinutes?: number;
  category?: string | null;
  delivery?: WatchDelivery;
  fetcher?: WatchFetcher;
  isActive?: boolean;
  /** Da non perdere: i non letti in cima alla Rivista. */
  mustRead?: boolean;
}

export interface CreateWatchSourceDto {
  name: string;
  url: string;
  selector?: string;
  feedUrl?: string;
  /** Segue le nuove risposte della discussione indicata in url */
  thread?: boolean;
  kind?: 'SITE' | 'FORUM';
  filter?: string;
  intervalMinutes: number;
  category?: string | null;
  delivery?: WatchDelivery;
  fetcher?: WatchFetcher;
  bookmarkId?: string;
}
