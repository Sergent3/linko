import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { config } from './config';
import { errorMiddleware } from './middleware/error.middleware';
import { requireAuth } from './middleware/auth.middleware';
import { authRouter } from './modules/auth/auth.router';
import { bookmarksRouter } from './modules/bookmarks/bookmarks.router';
import { foldersRouter } from './modules/folders/folders.router';
import { tagsRouter } from './modules/tags/tags.router';
import { importRouter } from './modules/import/import.router';
import { watchRouter } from './modules/watch/watch.router';
import { notificationsRouter } from './modules/notifications/notifications.router';
import { agentRouter, extensionRouter } from './modules/extension/extension.router';
import { appNotificationsRouter, internalRouter } from './modules/app-notifications/app-notifications.router';
import { ONION_IMAGE_PATH, OnionImageError, fetchOnionImage, validSignature } from './lib/onion-image';

const app = express();

// Il backend è raggiunto tramite il proxy di Next (/api → :3001) e Caddy:
// il primo hop è fidato, così req.ip è l'IP vero del client (rate limiting).
// L'estensione del browser chiama invece :3001 direttamente, senza X-Forwarded-For.
app.set('trust proxy', 1);

// ── Security ──────────────────────────────────────────────────────────────────
app.use(helmet());
app.use(cors({ origin: config.CORS_ORIGIN, credentials: true }));
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));

// ── Request Logger ────────────────────────────────────────────────────────────
app.use((req, _res, next) => {
  if (req.path !== '/health') {
    console.log(`[${new Date().toISOString()}] ${req.method} ${req.path}`);
  }
  next();
});

// ── Health Check ──────────────────────────────────────────────────────────────
app.get('/health', (_req, res) => {
  res.json({ status: 'ok', service: 'linko-backend', ts: new Date().toISOString() });
});

// ── Routes ────────────────────────────────────────────────────────────────────
app.use('/api/v1/auth', authRouter);
// L'estensione del browser si autentica col proprio token, non col JWT
app.use('/api/v1/extension/agent', agentRouter);
// Servizi interni (viewer remoto): segreto condiviso al posto del JWT
app.use('/api/v1/internal', internalRouter);

// Copertine dei siti .onion (via Tor): <img> non manda il JWT, vale la firma dell'indirizzo
app.get(ONION_IMAGE_PATH, async (req, res) => {
  const u = typeof req.query.u === 'string' ? req.query.u : '';
  const s = typeof req.query.s === 'string' ? req.query.s : '';
  if (!u || !validSignature(u, s)) return void res.status(403).end();
  try {
    const img = await fetchOnionImage(u);
    res.set({ 'Content-Type': img.type, 'Cache-Control': 'private, max-age=604800', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'" });
    res.end(img.body);
  } catch (err) {
    res.set('Cache-Control', 'private, max-age=600');
    res.status(err instanceof OnionImageError ? 404 : 502).end();
  }
});

// Tutto ciò che segue richiede un JWT valido
app.use(requireAuth);
app.use('/api/v1/bookmarks', bookmarksRouter);
app.use('/api/v1/folders', foldersRouter);
app.use('/api/v1/tags', tagsRouter);
app.use('/api/v1/import', importRouter);
app.use('/api/v1/watch', watchRouter);
app.use('/api/v1/notifications', notificationsRouter);
app.use('/api/v1/extension', extensionRouter);
app.use('/api/v1/app-notifications', appNotificationsRouter);

// ── 404 ───────────────────────────────────────────────────────────────────────
app.use((_req, res) => {
  res.status(404).json({ error: 'Not found' });
});

// ── Error Handler ─────────────────────────────────────────────────────────────
app.use(errorMiddleware);

app.listen(config.PORT, () => {
  console.log(`[linko-backend] Listening on port ${config.PORT} (${config.NODE_ENV})`);
});

export default app;
