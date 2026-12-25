import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().default(3001),
  DATABASE_URL: z.string().url(),
  REDIS_URL: z.string().url(),
  CORS_ORIGIN: z.string().default('http://localhost:3000'),
  JWT_SECRET: z.string().min(32),
  JWT_REFRESH_SECRET: z.string().min(32),
  JWT_EXPIRY: z.string().default('15m'),
  JWT_REFRESH_EXPIRY_DAYS: z.coerce.number().default(365),
  // Chiave AES-256 in base64 per i cookie dei siti (SiteCredential)
  WATCH_SECRET_KEY: z.string().min(40),
  // Tor (servizio "tor" di docker-compose): copertine dei siti .onion
  TOR_SOCKS_HOST: z.string().default('tor'),
  TOR_SOCKS_PORT: z.coerce.number().int().default(9050),
  // Riassunti degli aggiornamenti (facoltativo: senza chiave il pulsante dà errore)
  DEEPSEEK_API_KEY: z.string().optional(),
  DEEPSEEK_BASE_URL: z.string().url().default('https://api.deepseek.com'),
  DEEPSEEK_MODEL: z.string().default('deepseek-chat'),
  // Motore di ricerca per "Cerca simili sul web" (SearXNG, rete docker searxng_searxng)
  SEARXNG_URL: z.string().url().default('http://searxng:8080'),
  // Ricerca sui social tramite QuanticData SERP API (facoltativa: senza chiave si usa solo SearXNG).
  // Il tetto mensile di chiamate tiene la spesa dentro la quota gratuita dell'account (2 $ = 1000 chiamate).
  QUANTICDATA_API_KEY: z.string().optional(),
  QUANTICDATA_MONTHLY_CALLS: z.coerce.number().int().min(0).default(900),
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  console.error('[config] Variabili d\'ambiente non valide:');
  console.error(parsed.error.flatten().fieldErrors);
  process.exit(1);
}

export const config = parsed.data;
