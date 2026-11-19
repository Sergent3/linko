import { Queue, QueueEvents } from 'bullmq';
import { redis } from './redis';

export const QUEUE_NAMES = {
  ENRICH: 'linko-enrich',
  HEALTH_CHECK: 'linko-health-check',
  TAG: 'linko-tag',
  WATCH: 'linko-watch',
  // Corsia per le richieste interattive dell'utente (anteprima, copertina, verifica):
  // separata dal crawling così non resta dietro al suo rate limit globale.
  WATCH_USER: 'linko-watch-user',
  // Corsia dedicata alla sezione adulti (SimpCity + categoria 🔞 Adulti): worker a parte
  // con limiter proprio, così quei controlli non restano in fila dietro tutte le altre fonti.
  WATCH_ADULT: 'linko-watch-adult',
} as const;

// Categoria della sezione adulti: deve combaciare con ADULT_CATEGORY del worker.
export const ADULT_CATEGORY = process.env.ADULT_CATEGORY ?? '🔞 Adulti';

const defaultOpts = {
  attempts: 3,
  backoff: { type: 'exponential' as const, delay: 5_000 },
  removeOnComplete: { count: 200 },
  removeOnFail: { count: 100 },
};

export const enrichQueue = new Queue(QUEUE_NAMES.ENRICH, {
  connection: redis,
  defaultJobOptions: defaultOpts,
});

export const healthCheckQueue = new Queue(QUEUE_NAMES.HEALTH_CHECK, {
  connection: redis,
  defaultJobOptions: { ...defaultOpts, attempts: 2 },
});

export const tagQueue = new Queue(QUEUE_NAMES.TAG, {
  connection: redis,
  defaultJobOptions: { ...defaultOpts, attempts: 2 },
});

// Monitoraggio fonti: il backend non scarica pagine esterne, delega al worker
// (che applica protezione SSRF e rate limit) e ne attende il risultato.
export const watchQueue = new Queue(QUEUE_NAMES.WATCH, { connection: redis });
export const watchQueueEvents = new QueueEvents(QUEUE_NAMES.WATCH, { connection: redis.duplicate() });

// Richieste interattive (anteprima/copertina/verifica): il worker le serve senza il
// limiter del crawling, così le copertine della rivista non arrivano una ogni ~1,2 s.
export const watchUserQueue = new Queue(QUEUE_NAMES.WATCH_USER, { connection: redis });
export const watchUserQueueEvents = new QueueEvents(QUEUE_NAMES.WATCH_USER, { connection: redis.duplicate() });

// Sezione adulti: i controlli (pagine di SimpCity rimandate dall'estensione e fonti SERVER
// adulte) vanno qui, serviti dal worker dedicato con il suo rate limit.
export const watchAdultQueue = new Queue(QUEUE_NAMES.WATCH_ADULT, { connection: redis });
