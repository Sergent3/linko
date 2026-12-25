import { z } from 'zod';
import { fetchedPageSchema } from '../extension/extension.schema';

// Frequenze proposte nel wizard: 15 e 30 minuti (forum veloci), 1 ora, 6 ore, 24 ore
export const INTERVALS = [15, 30, 60, 360, 1440] as const;

const interval = z.coerce
  .number()
  .int()
  .refine((n) => (INTERVALS as readonly number[]).includes(n), 'Frequenza non valida');

const selector = z.string().trim().min(1).max(500);
const filter = z.string().max(500);
// Come arrivano le novità della fonte (vedi worker/src/watch/notify.ts)
const delivery = z.enum(['NORMAL', 'INSTANT', 'DIGEST']);
// Chi scarica la pagina: il server o l'estensione del browser (siti con verifica anti-bot)
const fetcher = z.enum(['SERVER', 'EXTENSION']);

// Categoria della fonte: stringa vuota o null la tolgono
const category = z
  .string()
  .trim()
  .max(40, 'Nome della categoria troppo lungo (max 40 caratteri)')
  .nullable()
  .transform((v) => (v ? v : null));
// Filtro per categoria negli elenchi: "-" indica le fonti senza categoria
const categoryFilter = z.string().trim().min(1).max(40);

export const previewSchema = z.object({
  url: z.string().url('URL non valido'),
  selector: selector.optional(),
  // Pagina già scaricata dall'estensione del browser: il server non contatta il sito
  page: fetchedPageSchema.optional(),
});

// Una fonte segue un'area della pagina (selector), un feed (feedUrl) o le risposte di una discussione (thread)
export const createSourceSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    url: z.string().url('URL non valido'),
    selector: selector.optional(),
    feedUrl: z.string().url('URL del feed non valido').optional(),
    thread: z.boolean().optional(),
    kind: z.enum(['SITE', 'FORUM']).default('SITE'),
    filter: filter.default(''),
    intervalMinutes: interval.default(60),
    category: category.optional(),
    delivery: delivery.default('NORMAL'),
    fetcher: fetcher.default('SERVER'),
    bookmarkId: z.string().cuid().optional(),
  })
  .refine((d) => [!!d.selector, !!d.feedUrl, !!d.thread].filter(Boolean).length === 1, {
    message: 'Indica un\'area (selector), un feed (feedUrl) oppure una discussione (thread), uno solo',
    path: ['selector'],
  });

// Cosa monitorare si cambia indicando al massimo uno tra selector, feedUrl e thread
export const updateSourceSchema = z
  .object({
    name: z.string().trim().min(1).max(200).optional(),
    url: z.string().url('URL non valido').optional(),
    selector: selector.optional(),
    feedUrl: z.string().url('URL del feed non valido').optional(),
    thread: z.boolean().optional(),
    kind: z.enum(['SITE', 'FORUM']).optional(),
    filter: filter.optional(),
    intervalMinutes: interval.optional(),
    category: category.optional(),
    delivery: delivery.optional(),
    fetcher: fetcher.optional(),
    isActive: z.boolean().optional(),
    // Da non perdere: i non letti in cima alla Rivista
    mustRead: z.boolean().optional(),
  })
  .refine((d) => [!!d.selector, !!d.feedUrl, !!d.thread].filter(Boolean).length <= 1, {
    message: 'Indica un\'area (selector), un feed (feedUrl) oppure una discussione (thread), uno solo',
    path: ['selector'],
  });

export const listItemsSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  sourceId: z.string().cuid().optional(),
  // Tutte le fonti dello stesso sito (host senza www)
  domain: z.string().trim().min(3).max(253).regex(/^[a-z0-9.-]+$/i, 'Dominio non valido').optional(),
  category: categoryFilter.optional(),
  unread: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  // Ricerca in tutti gli aggiornamenti (titolo o indirizzo): ignora fonte, sito e categoria
  q: z.string().trim().max(200).optional().transform((v) => v || undefined),
  // La stessa frase tradotta in inglese dal browser (i titoli sono quasi tutti in inglese)
  qAlt: z.string().trim().max(300).optional().transform((v) => v || undefined),
  // false = senza sinonimi del modello (ricerca rapida mentre si scrive, es. Ctrl+K): risponde subito
  expand: z.enum(['true', 'false']).transform((v) => v === 'true').optional(),
  // Chip di ricerca: la parola del tag (come q) più gli articoli a cui il tag è stato messo a mano
  tagId: z.string().cuid().optional(),
  // Solo le fonti "da non perdere" (stella)
  mustRead: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
});

// "Cerca simili": gli altri aggiornamenti sullo stesso tema, ordinati per soggetti condivisi
export const similarSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

// Rivista: pochi elementi per fonte, le fonti che pubblicano meno per prime
export const magazineSchema = z.object({
  days: z.coerce.number().int().min(1).max(7).default(1),
  // 1 nella rivista intera; di più aprendo un argomento, dove ogni fonte mostra i suoi
  perSource: z.coerce.number().int().min(1).max(12).default(1),
  // Schede per sezione
  limit: z.coerce.number().int().min(1).max(2000).default(9),
  // Fonti che pubblicano meno per prime (rare) o al contrario (busy)
  // recent: la rivista intera, dalle novità più recenti; rare/busy: fonti che pubblicano meno/più per prime
  // stories: "In evidenza", lo stesso fatto da più fonti raggruppato e ordinato per importanza
  order: z.enum(['rare', 'busy', 'recent', 'stories']).default('rare'),
  // Chip di ricerca, come nella lista
  tagId: z.string().cuid().optional(),
  // Filtro stella: solo le fonti "da non perdere"
  mustRead: z.enum(['true', 'false']).transform((v) => v === 'true').optional(),
  // Una sola sezione ("-" = senza categoria): con un limite alto, tutte le sue fonti
  category: categoryFilter.optional(),
  // Ricerca: al posto dei non letti, gli elementi trovati del periodo (anche già letti)
  q: z.string().trim().max(200).optional().transform((v) => v || undefined),
  qAlt: z.string().trim().max(300).optional().transform((v) => v || undefined),
});

export const papersSchema = z.object({
  days: z.coerce.number().int().min(1).max(7).default(1),
  // "-" è «senza categoria», come nella rivista
  category: z.string().trim().min(1).max(120).optional(),
  source: z.string().cuid().optional(),
  q: z.string().trim().max(200).optional().transform((v) => v || undefined),
  qAlt: z.string().trim().max(300).optional().transform((v) => v || undefined),
});

export const titleTranslationsSchema = z.object({
  pairs: z.array(z.object({ title: z.string().min(1).max(1000), it: z.string().trim().min(1).max(1000) })).max(200),
});

export const SOURCE_TYPES = ['SITE', 'FORUM', 'YOUTUBE'] as const;
// "FORUM" spegne i forum ovunque, "FORUM|<categoria>" solo in quella categoria
export const hiddenKindsSchema = z.object({
  kinds: z.array(z.string().regex(new RegExp(`^(${SOURCE_TYPES.join('|')})(\\|.{1,200})?$`, 'u'))).max(200),
});

export const summarySchema = z.object({
  // Testo dell'anteprima già scaricata; senza, il backend la riscarica
  html: z.string().max(2_000_000).optional(),
  force: z.boolean().default(false),
});

// Sezioni nascoste (PIN)
export const hiddenPinSchema = z.object({
  pin: z.string().min(4, 'Il PIN deve avere almeno 4 caratteri').max(64),
  currentPin: z.string().max(64).optional(),
});
export const hiddenUnlockSchema = z.object({ pin: z.string().min(1).max(64) });

// Riassunto di un testo già estratto (es. dalla pagina viva del viewer), senza un WatchItem
export const summarizeTextSchema = z.object({
  title: z.string().max(500).optional(),
  text: z.string().min(1).max(2_000_000),
});

// ── Accessi ai siti (cookie) ────────────────────────────────────────────────

export const saveCredentialSchema = z.object({
  // URL o dominio del sito: viene ridotto al dominio (senza www)
  site: z.string().trim().min(3).max(500),
  cookie: z.string().min(1, 'Incolla i cookie del sito').max(20_000),
  userAgent: z.string().max(512).optional(),
  // Pagina su cui provare subito il cookie (default: la home del dominio)
  testUrl: z.string().url().optional(),
});

export const verifyCredentialSchema = z.object({
  testUrl: z.string().url().optional(),
});

export const updateItemSchema = z.object({
  isRead: z.boolean().optional(),
  isHidden: z.boolean().optional(),
});

export const readAllSchema = z.object({
  sourceId: z.string().cuid().optional(),
  domain: z.string().trim().min(3).max(253).regex(/^[a-z0-9.-]+$/i, 'Dominio non valido').optional(),
  category: categoryFilter.optional(),
});

// Nuovo ordine personalizzato: tutti gli id delle fonti nell'ordine voluto
export const reorderSourcesSchema = z.object({
  ids: z.array(z.string().cuid()).min(1).max(1000),
});

// Rinomina (o elimina, con "to" vuoto) una categoria su tutte le sue fonti
export const renameCategorySchema = z.object({
  from: z.string().trim().min(1).max(40),
  to: category,
});

// Esclude (o riammette) una categoria dalla vista "Tutti"
// Ordine delle categorie (nomi, dal primo all'ultimo; "senza categoria" resta sempre in fondo)
export const reorderCategoriesSchema = z.object({
  names: z.array(z.string().trim().min(1).max(80)).max(500),
});

export const readManySchema = z.object({
  ids: z.array(z.string().cuid()).min(1).max(2000),
  isRead: z.boolean().default(true),
});

export const categoryAllLimitSchema = z.object({
  name: z.string().trim().min(1).max(80),
  limit: z.number().int().min(1).max(60).nullable(),
});

export const searchSchema = z.object({ q: z.string().trim().min(1).max(200) });

// «Spiega in parole semplici»: riassunto chiaro + punti
export const simpleExplanationSchema = z.object({
  tldr: z.string().max(1500).default(''),
  points: z.array(z.string().max(500)).max(10).default([]),
});

// Il report strutturato di un'analisi (riusato da save, explain e approfondimenti)
export const reportSchema = z.object({
  title: z.string().max(300).default(''),
  abstract: z.string().max(4000).default(''),
  keyFindings: z.array(z.string().max(600)).max(16).default([]),
  sections: z.array(z.object({ heading: z.string().max(200), body: z.string().max(8000) })).max(14).default([]),
  examples: z.array(z.string().max(800)).max(16).default([]),
  tables: z.array(z.object({
    title: z.string().max(300).default(''),
    columns: z.array(z.string().max(300)).min(1).max(8),
    rows: z.array(z.array(z.string().max(600)).max(8)).max(20),
  })).max(6).default([]),
});

// Un approfondimento = una NUOVA analisi completa generata da una domanda, tenuta accanto alla precedente
export const analysisFollowupSchema = z.object({
  question: z.string().max(500).default(''),
  report: reportSchema.nullable().default(null),
  sources: z.array(z.record(z.unknown())).max(60).default([]),
  images: z.array(z.record(z.unknown())).max(60).default([]),
  createdAt: z.string().max(40).default(''),
});

// Salvataggio di un'analisi approfondita (il client rimanda ciò che vede)
export const saveAnalysisSchema = z.object({
  query: z.string().trim().min(1).max(200),
  report: reportSchema,
  sources: z.array(z.record(z.unknown())).max(60).default([]),
  images: z.array(z.record(z.unknown())).max(60).default([]),
  explanation: simpleExplanationSchema.nullish(),
  followups: z.array(analysisFollowupSchema).max(50).nullish(),
});

// «Spiega in parole semplici»: riceve lo stesso report dell'analisi
export const explainSchema = z.object({ report: reportSchema });

// Aggiorna la spiegazione di un'analisi già salvata
export const updateExplanationSchema = z.object({ explanation: simpleExplanationSchema });

// Genera una risposta di approfondimento (raffinamento) per un'analisi
export const followupQuerySchema = z.object({
  question: z.string().trim().min(1).max(300),
  query: z.string().trim().min(1).max(200),
  reportTitle: z.string().max(300).optional(),
  reportAbstract: z.string().max(4000).optional(),
});

// Salva/sostituisce il thread di approfondimenti di un'analisi salvata
export const updateFollowupsSchema = z.object({ followups: z.array(analysisFollowupSchema).max(50) });

export const webCheckSchema = z.object({ url: z.string().url().max(2000) });
export const webFollowSchema = z.object({
  // Assente quando si segue un risultato della Cerca (non nasce da un aggiornamento)
  itemId: z.string().cuid().optional(),
  url: z.string().url().max(2000),
  name: z.string().trim().max(200).optional(),
  // Presente se si segue il sito di un articolo trovato: l'articolo va nei preferiti, sotto il sito
  pageTitle: z.string().trim().max(500).optional(),
  feedUrl: z.string().url().max(2000).optional(),
});

export const categoryHiddenSchema = z.object({
  name: z.string().trim().min(1).max(40),
  hidden: z.boolean(),
});

// Elimina del tutto una categoria: le sue fonti e, a cascata, i loro aggiornamenti
export const deleteCategorySchema = z.object({
  name: z.string().trim().min(1).max(40),
});

// Cambio di dominio indicato dall'utente: vecchio e nuovo indirizzo (o solo il dominio)
export const createDomainMoveSchema = z.object({
  from: z.string().trim().min(3).max(500),
  to: z.string().trim().min(3).max(500),
});

export type PreviewDto = z.infer<typeof previewSchema>;
export type CreateSourceDto = z.infer<typeof createSourceSchema>;
export type UpdateSourceDto = z.infer<typeof updateSourceSchema>;
export type MagazineDto = z.infer<typeof magazineSchema>;
export const addItemTagSchema = z.object({ word: z.string().trim().min(1).max(120) });
export type AddItemTagDto = z.infer<typeof addItemTagSchema>;
export type ListItemsDto = z.infer<typeof listItemsSchema>;
export type SummaryDto = z.infer<typeof summarySchema>;
export type SummarizeTextDto = z.infer<typeof summarizeTextSchema>;
export type TitleTranslationsDto = z.infer<typeof titleTranslationsSchema>;
export type ReadAllDto = z.infer<typeof readAllSchema>;
export type UpdateItemDto = z.infer<typeof updateItemSchema>;
export type SaveCredentialDto = z.infer<typeof saveCredentialSchema>;
export type CreateDomainMoveDto = z.infer<typeof createDomainMoveSchema>;
