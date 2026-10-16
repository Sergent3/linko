/**
 * Health Check Processor
 *
 * Controlla se un URL è ancora raggiungibile e registra lo status HTTP.
 * Usa HEAD (senza scaricare il body) per minimizzare il traffico.
 * Fallback a GET se il server non supporta HEAD (405 Method Not Allowed).
 *
 * httpStatus nel DB:
 *   200-399 → OK / redirect
 *   400-499 → Client error (404 = broken link)
 *   500-599 → Server error
 *   0       → Irraggiungibile (timeout, DNS fail, ecc.)
 */

import { Job } from 'bullmq';
import axios from 'axios';
import { isBlockedStatus, proxyAgent, proxyAvailable } from '../watch/proxy';
import { prisma } from '../lib/prisma';
import { config } from '../config';

export interface HealthCheckJobData {
  bookmarkId: string;
  url: string;
}

const TIMEOUT = config.HTTP_CHECK_TIMEOUT_MS;

/** Stato HTTP dell'URL (0 se irraggiungibile): HEAD, oppure GET se HEAD non è supportato. */
async function check(url: string, viaProxy: boolean): Promise<number> {
  const opts = {
    timeout: TIMEOUT,
    maxRedirects: 5,
    validateStatus: () => true,
    ...(viaProxy && { httpAgent: proxyAgent(), httpsAgent: proxyAgent(), proxy: false as const }),
  };
  try {
    let response = await axios.head(url, opts);
    // Alcuni server non supportano HEAD → fallback a GET con responseType stream
    if (response.status === 405) {
      response = await axios.get(url, { ...opts, responseType: 'stream' });
      response.data.destroy(); // Chiudi subito lo stream senza scaricare il body
    }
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
    if (viaProxy !== 0 && !isBlockedStatus(viaProxy)) httpStatus = viaProxy;
  }

  await prisma.bookmark.update({
    where: { id: bookmarkId },
    data: { httpStatus },
  });
}
