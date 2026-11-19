import { Router } from 'express';
import * as service from './auth.service';
import { registerSchema, loginSchema, refreshSchema, changePasswordSchema } from './auth.schema';
import { requireAuth } from '../../middleware/auth.middleware';
import { authLimiter, refreshLimiter } from '../../middleware/rate-limit.middleware';

export const authRouter = Router();

/** Il client ripassa il suo refresh token qui dentro per riconoscere la sessione corrente */
function sessionToken(req: { headers: Record<string, unknown> }): string | undefined {
  const h = req.headers['x-refresh-token'];
  return typeof h === 'string' && h.length > 0 ? h : undefined;
}

// POST /api/v1/auth/register
authRouter.post('/register', authLimiter, async (req, res, next) => {
  try {
    const dto = registerSchema.parse(req.body);
    const result = await service.register(dto, req.headers['user-agent']);
    res.status(201).json(result);
  } catch (err) {
    next(err);
  }
});

// POST /api/v1/auth/login
authRouter.post('/login', authLimiter, async (req, res, next) => {
  try {
    const dto = loginSchema.parse(req.body);
    const result = await service.login(dto, req.headers['user-agent']);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

// POST /api/v1/auth/refresh
authRouter.post('/refresh', refreshLimiter, async (req, res, next) => {
  try {
    const { refreshToken } = refreshSchema.parse(req.body);
    const result = await service.refresh(refreshToken);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

// POST /api/v1/auth/logout
authRouter.post('/logout', async (req, res, next) => {
  try {
    const { refreshToken } = refreshSchema.parse(req.body);
    await service.logout(refreshToken);
    res.status(204).send();
  } catch (err) {
    next(err);
  }
});

// POST /api/v1/auth/change-password — revoca anche tutte le altre sessioni
authRouter.post('/change-password', authLimiter, requireAuth, async (req, res, next) => {
  try {
    const dto = changePasswordSchema.parse(req.body);
    await service.changePassword(req.user.id, dto);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/auth/sessions — sessioni attive (refresh token validi) dell'utente
authRouter.get('/sessions', requireAuth, async (req, res, next) => {
  try {
    res.json(await service.listSessions(req.user.id, sessionToken(req)));
  } catch (err) {
    next(err);
  }
});

// DELETE /api/v1/auth/sessions/:id — revoca una sessione
authRouter.delete('/sessions/:id', requireAuth, async (req, res, next) => {
  try {
    await service.revokeSession(req.user.id, req.params.id);
    res.status(204).send();
  } catch (err) {
    next(err);
  }
});

// DELETE /api/v1/auth/sessions — revoca tutte le altre sessioni (non quella corrente)
authRouter.delete('/sessions', requireAuth, async (req, res, next) => {
  try {
    res.json(await service.revokeOtherSessions(req.user.id, sessionToken(req)));
  } catch (err) {
    next(err);
  }
});
