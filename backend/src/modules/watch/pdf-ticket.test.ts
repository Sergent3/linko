import { describe, expect, it } from 'vitest';
import { readPdfFileTicket, signPdfFileTicket } from './pdf-ticket';

const secret = 'test-secret';
const now = 1_700_000_000_000;

describe('pdf file ticket', () => {
  it('accetta un token appena firmato per lo stesso elemento', () => {
    const token = signPdfFileTicket(secret, { userId: 'user-1', itemId: 'item-1', exp: now + 60_000 });
    expect(readPdfFileTicket(secret, token, 'item-1', now)).toEqual({
      userId: 'user-1',
      itemId: 'item-1',
      exp: now + 60_000,
    });
  });

  it('rifiuta un altro elemento, un segreto diverso, un token scaduto o manomesso', () => {
    const token = signPdfFileTicket(secret, { userId: 'user-1', itemId: 'item-1', exp: now + 60_000 });
    expect(readPdfFileTicket(secret, token, 'item-2', now)).toBeNull();
    expect(readPdfFileTicket('altro', token, 'item-1', now)).toBeNull();
    expect(readPdfFileTicket(secret, token, 'item-1', now + 120_000)).toBeNull();
    expect(readPdfFileTicket(secret, `${token}x`, 'item-1', now)).toBeNull();
    expect(readPdfFileTicket(secret, token.slice(0, -2), 'item-1', now)).toBeNull();
    const tooLong = signPdfFileTicket(secret, { userId: 'user-1', itemId: 'item-1', exp: now + 60 * 60 * 1000 });
    expect(readPdfFileTicket(secret, tooLong, 'item-1', now)).toBeNull();
  });
});
