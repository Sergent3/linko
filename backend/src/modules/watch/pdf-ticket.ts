/**
 * Permesso breve per scaricare un PDF senza header Authorization.
 * Il telefono apre l'indirizzo in un iframe: il JWT non ci arriva, la firma sì.
 * Il token non è il JWT di sessione e vale solo per quell'elemento.
 */
import { createHmac, timingSafeEqual } from 'crypto';

const PREFIX = 'pdf-file:';
const MAX_TTL_MS = 10 * 60 * 1000;

export interface PdfFileTicket {
  userId: string;
  itemId: string;
  exp: number;
}

export function signPdfFileTicket(secret: string, ticket: PdfFileTicket): string {
  const body = Buffer.from(JSON.stringify({
    u: ticket.userId,
    i: ticket.itemId,
    e: ticket.exp,
  }), 'utf8').toString('base64url');
  const sig = createHmac('sha256', secret).update(`${PREFIX}${body}`).digest('base64url');
  return `${body}.${sig}`;
}

/** Null se la firma non torna, è scaduto, o l'elemento non è quello del percorso. */
export function readPdfFileTicket(secret: string, token: string, itemId: string, now = Date.now()): PdfFileTicket | null {
  const dot = token.indexOf('.');
  if (dot <= 0 || token.indexOf('.', dot + 1) !== -1) return null;
  const body = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expected = createHmac('sha256', secret).update(`${PREFIX}${body}`).digest('base64url');
  const got = Buffer.from(sig);
  const want = Buffer.from(expected);
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  let payload: { u?: unknown; i?: unknown; e?: unknown };
  try {
    payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as { u?: unknown; i?: unknown; e?: unknown };
  } catch {
    return null;
  }
  if (typeof payload.u !== 'string' || !payload.u) return null;
  if (payload.i !== itemId) return null;
  if (typeof payload.e !== 'number' || !Number.isFinite(payload.e)) return null;
  if (payload.e < now || payload.e > now + MAX_TTL_MS) return null;
  return { userId: payload.u, itemId, exp: payload.e };
}
