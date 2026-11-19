import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  DATABASE_URL: z.string().url(),
  REDIS_URL: z.string().url(),
  DEEPSEEK_API_KEY: z.string().optional(),
  DEEPSEEK_BASE_URL: z.string().url().default('https://api.deepseek.com'),
  DEEPSEEK_MODEL: z.string().default('deepseek-chat'),
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).default(5),
  // Controlli delle fonti in parallelo: quelli lenti (verifica anti-bot, Tor) non devono fermare gli altri
  WATCH_CONCURRENCY: z.coerce.number().int().min(1).default(10),
  // Controlli in parallelo sullo stesso dominio (watch/domain-limit)
  WATCH_DOMAIN_CONCURRENCY: z.coerce.number().int().min(1).default(2),
  // Sezione adulti (SimpCity + categoria 🔞 Adulti): corsia dedicata, così i suoi
  // controlli non restano in fila dietro le centinaia di altre fonti sul worker principale.
  ADULT_CATEGORY: z.string().default('🔞 Adulti'),
  // Quali corsie gira questo processo: 'main' tutto tranne gli adulti, 'adult' solo
  // la sezione adulti, 'all' entrambe (default: un solo container copre tutto).
  WATCH_ROLE: z.enum(['main', 'adult', 'all']).default('all'),
  ADULT_WATCH_CONCURRENCY: z.coerce.number().int().min(1).default(4),
  ADULT_SCRAPING_DELAY_MS: z.coerce.number().int().min(0).default(2_000),
  // Richieste interattive dell'utente (anteprima/copertina/verifica) in parallelo: corsia
  // separata dal crawling, senza il rate limit globale (copertine della rivista veloci)
  WATCH_USER_CONCURRENCY: z.coerce.number().int().min(1).default(6),
  SCRAPING_DELAY_MS: z.coerce.number().int().min(0).default(1_200),
  SCRAPING_TIMEOUT_MS: z.coerce.number().int().min(1_000).default(10_000),
  HTTP_CHECK_TIMEOUT_MS: z.coerce.number().int().min(1_000).default(8_000),
  // IP pubblici da trattare come interni (es. l'IP del VPS stesso), separati da virgola
  // Browser di riserva per i siti con verifica anti-bot (servizio "browser" di docker-compose)
  BROWSER_WS_URL: z.string().url().optional(),
  // Proxy residenziale di riserva per i siti che bloccano l'IP del VPS (http://user:pass@host:porta)
  RESIDENTIAL_PROXY_URL: z.string().url().optional().or(z.literal('').transform(() => undefined)),
  // Proxy SOCKS5 di Tor per i segnalibri .onion
  TOR_SOCKS_HOST: z.string().default('127.0.0.1'),
  TOR_SOCKS_PORT: z.coerce.number().int().default(9050),
  // Chiave AES-256 in base64 per i cookie dei siti (SiteCredential)
  WATCH_SECRET_KEY: z.string().min(40),
  // Indirizzo pubblico di Linko, per i link nelle notifiche Telegram
  LINKO_PUBLIC_URL: z.string().url().optional(),
  WATCH_BLOCKED_IPS: z.string().default('').transform((s) => s.split(',').map((x) => x.trim()).filter(Boolean)),
});

const parsed = envSchema.safeParse(process.env);
if (!parsed.success) {
  console.error('[config] Variabili d\'ambiente non valide:', parsed.error.flatten().fieldErrors);
  process.exit(1);
}

export const config = parsed.data;
