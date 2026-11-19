/**
 * Health Check Processor
 *
 * Controlla se un URL è ancora raggiungibile e registra lo status HTTP.
 * Usa una GET con Range: bytes=0-0 (scarica un solo byte) e gli header realistici
 * dello scraping: un HEAD anonimo con User-Agent "axios/x" fa scattare quasi ogni
 * anti-bot (403) anche su siti vivissimi (medium, udemy, thehackernews…).
 *
 * httpStatus nel DB:
 *   200-399 → OK / redirect
 *   400-499 → Client error (404 = broken link)
 *   500-599 → Server error
 *   0       → Irraggiungibile (timeout, DNS fail, ecc.)
 */

import { Job } from 'bullmq';
import axios from 'axios';
import { isBlockedStatus, isProxyFailure, markProxyDown, proxyAgent, proxyAvailable } from '../watch/proxy';
import { SCRAPING_HEADERS } from '../watch/http';
import { prisma } from '../lib/prisma';
import { config } from '../config';

export interface HealthCheckJobData {
  bookmarkId: string;
  url: string;
}

const TIMEOUT = config.HTTP_CHECK_TIMEOUT_MS;

/** Stato HTTP dell'URL (0 se irraggiungibile): GET di un solo byte con header da browser. */
async function check(url: string, viaProxy: boolean): Promise<number> {
  try {
    const response = await axios.get(url, {
      timeout: TIMEOUT,
      maxRedirects: 5,
      validateStatus: () => true,
      responseType: 'stream',
      // Range: un solo byte → i server conformi rispondono 206 senza inviare il body
      headers: { ...SCRAPING_HEADERS, Range: 'bytes=0-0' },
      ...(viaProxy && { httpAgent: proxyAgent(), httpsAgent: proxyAgent(), proxy: false as const }),
    });
    response.data.destroy(); // Chiudi subito lo stream senza scaricare l'eventuale body
    return response.status;
  } catch {
    return 0; // Timeout / DNS fail / connection refused
  }
}

export async function healthCheckProcessor(job: Job<HealthCheckJobData>): Promise<void> {
  const { bookmarkId, url } = job.data;

  let httpStatus = await check(url, false); // 0 = irraggiungibile
  // Sito che blocca l'IP del VPS: un tentativo dal proxy residenziale, se configurato
  if ((httpStatus === 0 || isBlockedStatus(httpStatus)) && proxyAvailable() && !/\.onion(:\d+)?(\/|$)/i.test(url.replace(/^https?:\/\//, ''))) {
    const viaProxy = await check(url, true);
    // 407: il proxy rifiuta le credenziali, non è lo stato del sito
    if (isProxyFailure(viaProxy)) markProxyDown(`HTTP ${viaProxy}`);
    // Mi fido del proxy solo se dà una risposta vera del sito (2xx/3xx o 4xx non
    // di blocco): i proxy gratuiti falliscono spesso con 502/504/444, che NON sono
    // lo stato del sito e sovrascriverebbero quello buono con un falso errore.
    else if (viaProxy >= 200 && viaProxy < 500 && viaProxy !== 444 && !isBlockedStatus(viaProxy)) {
      httpStatus = viaProxy;
    }
  }

  await prisma.bookmark.update({
    where: { id: bookmarkId },
    data: { httpStatus },
  });
}
