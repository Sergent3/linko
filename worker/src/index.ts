import { Queue, Worker } from 'bullmq';
import { redis } from './lib/redis';
import { prisma } from './lib/prisma';
import { config } from './config';
import { enrichProcessor } from './processors/enrich.processor';
import { healthCheckProcessor } from './processors/health-check.processor';
import { tagProcessor } from './processors/tag.processor';
import { createWatchProcessor, syncAdultNow, WATCH_ADULT_QUEUE, WATCH_QUEUE } from './processors/watch.processor';

const QUEUE_NAMES = {
  ENRICH: 'linko-enrich',
  HEALTH_CHECK: 'linko-health-check',
  TAG: 'linko-tag',
};

// Corsie di questo processo (vedi config.WATCH_ROLE):
//   main  → tutto tranne la sezione adulti
//   adult → solo la sezione adulti (SimpCity + categoria 🔞 Adulti), corsia dedicata
//   all   → entrambe (un solo container copre tutto)
const ROLE = config.WATCH_ROLE;
const runMain = ROLE === 'main' || ROLE === 'all';
const runAdult = ROLE === 'adult' || ROLE === 'all';

const workers: Worker[] = [];

// ── Corsia principale ──────────────────────────────────────────────────────────

const watchQueue = new Queue(WATCH_QUEUE, { connection: redis });

if (runMain) {
  // Rate limiter: max 1 richiesta per SCRAPING_DELAY_MS → evita ban naïf
  workers.push(new Worker(QUEUE_NAMES.ENRICH, enrichProcessor, {
    connection: redis,
    concurrency: config.WORKER_CONCURRENCY,
    limiter: { max: 1, duration: config.SCRAPING_DELAY_MS },
  }));

  // Health check: più leggero (solo HEAD), concorrenza più alta
  workers.push(new Worker(QUEUE_NAMES.HEALTH_CHECK, healthCheckProcessor, {
    connection: redis,
    concurrency: config.WORKER_CONCURRENCY * 2,
  }));

  // AI tagging: concorrenza 1 per controllare i costi API
  workers.push(new Worker(QUEUE_NAMES.TAG, tagProcessor, {
    connection: redis,
    concurrency: 1,
  }));

  // Monitoraggio fonti (tutto tranne gli adulti): stesso rate limit dello scraping,
  // i preview del wizard passano dalla stessa coda così ogni richiesta esterna è limitata
  workers.push(new Worker(WATCH_QUEUE, createWatchProcessor(watchQueue), {
    connection: redis,
    concurrency: config.WATCH_CONCURRENCY,
    limiter: { max: 1, duration: config.SCRAPING_DELAY_MS },
  }));

  // Richieste interattive dell'utente (anteprima, copertina, verifica): corsia separata
  // SENZA il limiter del crawling, così le copertine della rivista non arrivano una ogni
  // SCRAPING_DELAY_MS. Sono poche e verso domini diversi; la concorrenza fa da tetto.
  const WATCH_USER_QUEUE = 'linko-watch-user';
  workers.push(new Worker(WATCH_USER_QUEUE, createWatchProcessor(watchQueue), {
    connection: redis,
    concurrency: config.WATCH_USER_CONCURRENCY,
  }));

  // Job ricorrenti: BullMQ li de-duplica per jobId, sicuro anche con più repliche
  void watchQueue.add('tick', { type: 'tick', partition: 'main' }, { repeat: { every: 60_000 }, jobId: 'watch-tick', removeOnComplete: true, removeOnFail: 50 });
  void watchQueue.add('cleanup', { type: 'cleanup' }, { repeat: { pattern: '15 4 * * *' }, jobId: 'watch-cleanup', removeOnComplete: true, removeOnFail: 10 });
}

// ── Corsia dedicata: sezione adulti ──────────────────────────────────────────────

if (runAdult) {
  const adultQueue = new Queue(WATCH_ADULT_QUEUE, { connection: redis });
  workers.push(new Worker(WATCH_ADULT_QUEUE, createWatchProcessor(adultQueue), {
    connection: redis,
    concurrency: config.ADULT_WATCH_CONCURRENCY,
    limiter: { max: 1, duration: config.ADULT_SCRAPING_DELAY_MS },
  }));

  // Tick solo per la sezione adulti sulla sua coda
  void adultQueue.add('tick', { type: 'tick', partition: 'adult' }, { repeat: { every: 60_000 }, jobId: 'watch-adult-tick', removeOnComplete: true, removeOnFail: 50 });

  // Sincronizzazione immediata di tutta la sezione adulti all'avvio
  void syncAdultNow(adultQueue).catch((err) => console.error(`[watch:adult] sync iniziale fallito: ${(err as Error).message}`));
}

// ── Lifecycle & Logging ───────────────────────────────────────────────────────

workers.forEach((w) => {
  w.on('completed', (job) => {
    if (job.name !== 'tick') console.log(`[worker:${w.name}] Job ${job.id} completato`);
  });
  w.on('failed', (job, err) =>
    console.error(`[worker:${w.name}] Job ${job?.id} fallito: ${err.message}`),
  );
  w.on('error', (err) =>
    console.error(`[worker:${w.name}] Errore worker: ${err.message}`),
  );
});

// ── Graceful Shutdown ─────────────────────────────────────────────────────────

async function shutdown() {
  console.log('[worker] Graceful shutdown in corso...');
  await Promise.all(workers.map((w) => w.close()));
  await watchQueue.close();
  await prisma.$disconnect();
  process.exit(0);
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

console.log(
  `[linko-worker] Avviato | role=${ROLE} | concurrency=${config.WORKER_CONCURRENCY} | delay=${config.SCRAPING_DELAY_MS}ms`,
);
