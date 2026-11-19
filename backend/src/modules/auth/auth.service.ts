import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { prisma } from '../../lib/prisma';
import { AppError } from '../../middleware/error.middleware';
import { config } from '../../config';
import type { RegisterDto, LoginDto, ChangePasswordDto } from './auth.schema';

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Finestra in cui un refresh token appena ruotato è ancora accettato: copre due
 * schede che rinnovano insieme o una risposta persa per strada, che altrimenti
 * farebbero uscire l'utente.
 */
const ROTATION_GRACE_MS = 60_000;

function hashToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

function generateAccessToken(userId: string): string {
  return jwt.sign({ sub: userId }, config.JWT_SECRET, {
    expiresIn: config.JWT_EXPIRY as jwt.SignOptions['expiresIn'],
  });
}

async function generateRefreshToken(userId: string, userAgent?: string): Promise<string> {
  const raw = crypto.randomBytes(64).toString('hex');
  const tokenHash = hashToken(raw);
  const expiresAt = new Date();
  expiresAt.setDate(expiresAt.getDate() + config.JWT_REFRESH_EXPIRY_DAYS);

  await prisma.refreshToken.create({
    data: { tokenHash, userId, expiresAt, userAgent: userAgent?.slice(0, 300) || null, lastUsedAt: new Date() },
  });

  return raw;
}

/** Revoca immediata: fuori dalla finestra di tolleranza della rotazione (60 s). */
function revokeNow() {
  const now = new Date();
  return { revokedAt: now, expiresAt: now };
}

// ─────────────────────────────────────────────────────────────────────────────
// Auth operations
// ─────────────────────────────────────────────────────────────────────────────

export async function register(dto: RegisterDto, userAgent?: string) {
  const existing = await prisma.user.findUnique({ where: { email: dto.email } });
  if (existing) throw new AppError(409, 'Email già registrata');

  const passwordHash = await bcrypt.hash(dto.password, 12);
  const user = await prisma.user.create({
    data: { email: dto.email, passwordHash },
    select: { id: true, email: true, createdAt: true },
  });

  const accessToken = generateAccessToken(user.id);
  const refreshToken = await generateRefreshToken(user.id, userAgent);

  return { accessToken, refreshToken, user };
}

export async function login(dto: LoginDto, userAgent?: string) {
  const user = await prisma.user.findUnique({ where: { email: dto.email } });
  if (!user) throw new AppError(401, 'Credenziali non valide');

  const valid = await bcrypt.compare(dto.password, user.passwordHash);
  if (!valid) throw new AppError(401, 'Credenziali non valide');

  if (!user.isActive) throw new AppError(403, 'Account disattivato');

  const accessToken = generateAccessToken(user.id);
  const refreshToken = await generateRefreshToken(user.id, userAgent);

  return {
    accessToken,
    refreshToken,
    user: { id: user.id, email: user.email, createdAt: user.createdAt },
  };
}

export async function refresh(rawToken: string) {
  const tokenHash = hashToken(rawToken);

  const stored = await prisma.refreshToken.findUnique({ where: { tokenHash } });
  if (!stored) throw new AppError(401, 'Refresh token non valido');
  if (stored.expiresAt < new Date()) throw new AppError(401, 'Refresh token scaduto');
  if (stored.revokedAt && Date.now() - stored.revokedAt.getTime() > ROTATION_GRACE_MS) {
    throw new AppError(401, 'Refresh token non valido');
  }

  // Token rotation: revoca il vecchio, genera un nuovo (scadenza che scorre a ogni uso)
  if (!stored.revokedAt) {
    await prisma.refreshToken.update({
      where: { id: stored.id },
      data: { revokedAt: new Date() },
    });
  }

  const accessToken = generateAccessToken(stored.userId);
  // Il dispositivo passa di token in token: la nuova sessione eredita lo user agent
  const newRefreshToken = await generateRefreshToken(stored.userId, stored.userAgent ?? undefined);

  return { accessToken, refreshToken: newRefreshToken };
}

export async function logout(rawToken: string) {
  const tokenHash = hashToken(rawToken);

  const stored = await prisma.refreshToken.findUnique({ where: { tokenHash } });
  if (!stored) return; // idempotente

  // Scadenza immediata: il token di un logout non rientra nella finestra di rotazione
  await prisma.refreshToken.update({ where: { id: stored.id }, data: revokeNow() });
}

// ─────────────────────────────────────────────────────────────────────────────
// Account: cambio password e gestione delle sessioni (refresh token attivi)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Cambia la password. Tutte le sessioni vengono revocate, tranne quella indicata
 * da keepSessionToken (il refresh token che il client sta usando ora).
 */
export async function changePassword(userId: string, dto: ChangePasswordDto) {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) throw new AppError(404, 'Utente non trovato');

  const valid = await bcrypt.compare(dto.currentPassword, user.passwordHash);
  if (!valid) throw new AppError(401, 'Password attuale non corretta');

  const passwordHash = await bcrypt.hash(dto.newPassword, 12);
  await prisma.$transaction([
    prisma.user.update({ where: { id: userId }, data: { passwordHash } }),
    prisma.refreshToken.updateMany({
      where: {
        userId,
        revokedAt: null,
        ...(dto.keepSessionToken && { tokenHash: { not: hashToken(dto.keepSessionToken) } }),
      },
      data: revokeNow(),
    }),
  ]);
}

export async function listSessions(userId: string, currentRawToken?: string) {
  const tokens = await prisma.refreshToken.findMany({
    where: { userId, revokedAt: null, expiresAt: { gt: new Date() } },
    orderBy: { createdAt: 'desc' },
    select: { id: true, userAgent: true, createdAt: true, lastUsedAt: true, tokenHash: true },
  });
  const currentHash = currentRawToken ? hashToken(currentRawToken) : null;
  return tokens.map(({ tokenHash, ...t }) => ({
    ...t,
    current: currentHash !== null && tokenHash === currentHash,
  }));
}

/** Revoca una sessione; idempotente e limitata ai token dell'utente. */
export async function revokeSession(userId: string, sessionId: string) {
  await prisma.refreshToken.updateMany({
    where: { id: sessionId, userId, revokedAt: null },
    data: revokeNow(),
  });
}

/** Revoca tutte le sessioni tranne quella indicata dal refresh token corrente. */
export async function revokeOtherSessions(userId: string, keepRawToken?: string) {
  const result = await prisma.refreshToken.updateMany({
    where: {
      userId,
      revokedAt: null,
      ...(keepRawToken && { tokenHash: { not: hashToken(keepRawToken) } }),
    },
    data: revokeNow(),
  });
  return { revoked: result.count };
}
