import { rateLimit } from 'express-rate-limit';
import type { Request, Response } from 'express';

/** Stessa forma degli altri errori delle API: { error: "…" } */
function limited(_req: Request, res: Response): void {
  res.status(429).json({ error: 'Troppi tentativi. Riprova tra qualche minuto.' });
}

/**
 * Login, registrazione e cambio password: freno al brute-force.
 * 20 tentativi ogni 15 minuti per IP: un utente vero non li raggiunge,
 * un attacco automatizzato sì.
 */
export const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: true, // Retry-After e RateLimit-*
  legacyHeaders: false,
  handler: limited,
});

/**
 * Refresh token: ogni scheda aperta rinnova l'access token ogni ~15 minuti,
 * quindi il limite è più largo ma sempre presente.
 */
export const refreshLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 300,
  standardHeaders: true,
  legacyHeaders: false,
  handler: limited,
});
