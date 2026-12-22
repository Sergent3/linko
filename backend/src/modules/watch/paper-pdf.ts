/**
 * Anteprima di un PDF già noto (l'indirizzo sta sulla scheda, non arriva dal browser).
 * Si scarica solo quando l'utente chiede una pagina, si tiene in cache e si rende
 * quella pagina come immagine. La successiva è un'altra richiesta.
 */

import { createHash } from 'crypto';
import { lookup } from 'dns/promises';
import { createRequire } from 'module';
import { isIP } from 'net';
import os from 'os';
import path from 'path';
import { pathToFileURL } from 'url';
import { mkdir, readFile, stat, writeFile } from 'fs/promises';
import { createCanvas, DOMMatrix, Path2D, type Canvas } from '@napi-rs/canvas';
import { AppError } from '../../middleware/error.middleware';

// Non chiamarla "require": in un modulo CommonJS il nome è riservato e TS dà errore
const requireFrom = createRequire(__filename);

const MAX_BYTES = 20 * 1024 * 1024;
const MAX_PAGE = 40;
const TTL_MS = 7 * 24 * 60 * 60 * 1000;
const FETCH_MS = 20_000;

const dir = path.join(os.tmpdir(), 'linko-pdf');
const inflight = new Map<string, Promise<Buffer>>();

export function isPrivateIp(ip: string): boolean {
  const normalized = ip.toLowerCase().replace(/^\[|\]$/g, '');
  if (normalized === '::1' || normalized === '::' || normalized.startsWith('fe80:') || normalized.startsWith('fc') || normalized.startsWith('fd')) return true;
  const mapped = normalized.startsWith('::ffff:') ? normalized.slice(7) : normalized;
  if (isIP(mapped) !== 4) return false;
  const [a, b] = mapped.split('.').map((n) => Number(n));
  if (a === 10 || a === 127 || a === 0) return true;
  if (a === 169 && b === 254) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

/** https pubblico. Rifiuta localhost, reti private e nomi interni. */
export async function assertPublicHttps(raw: string): Promise<URL> {
  let url: URL;
  try { url = new URL(raw); } catch { throw new AppError(422, 'Indirizzo del PDF non consentito'); }
  if (url.protocol !== 'https:' || url.username || url.password) throw new AppError(422, 'Indirizzo del PDF non consentito');
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new AppError(422, 'Indirizzo del PDF non consentito');
  }
  if (isIP(host)) {
    if (isPrivateIp(host)) throw new AppError(422, 'Indirizzo del PDF non consentito');
    return url;
  }
  let records: { address: string }[];
  try { records = await lookup(host, { all: true }); } catch { throw new AppError(422, 'Indirizzo del PDF non consentito'); }
  if (records.length === 0 || records.some((r) => isPrivateIp(r.address))) throw new AppError(422, 'Indirizzo del PDF non consentito');
  return url;
}

async function fresh(file: string): Promise<boolean> {
  try {
    const info = await stat(file);
    return info.size > 0 && Date.now() - info.mtimeMs < TTL_MS;
  } catch { return false; }
}

async function fetchPdf(start: string): Promise<Buffer> {
  let current = start;
  for (let hop = 0; hop < 5; hop++) {
    await assertPublicHttps(current);
    const res = await fetch(current, {
      redirect: 'manual',
      signal: AbortSignal.timeout(FETCH_MS),
      headers: { 'User-Agent': 'Linko/1.0', Accept: 'application/pdf,*/*' },
    });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      if (!loc) throw new AppError(502, 'Il PDF non è raggiungibile');
      current = new URL(loc, current).href;
      continue;
    }
    if (!res.ok) throw new AppError(502, 'Il PDF non è raggiungibile');
    const declared = Number(res.headers.get('content-length') ?? 0);
    if (declared > MAX_BYTES) throw new AppError(413, 'Il PDF è troppo grande per l’anteprima');
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > MAX_BYTES) throw new AppError(413, 'Il PDF è troppo grande per l’anteprima');
    if (!buf.subarray(0, 5).toString('latin1').startsWith('%PDF-')) throw new AppError(502, 'Il file non è un PDF');
    return buf;
  }
  throw new AppError(502, 'Il PDF non è raggiungibile');
}

async function loadPdf(pdfUrl: string, pdfPath: string): Promise<Buffer> {
  if (await fresh(pdfPath)) return readFile(pdfPath);
  const pending = inflight.get(pdfUrl);
  if (pending) return pending;
  const job = fetchPdf(pdfUrl).then(async (buf) => {
    await mkdir(dir, { recursive: true });
    await writeFile(pdfPath, buf);
    return buf;
  }).finally(() => { inflight.delete(pdfUrl); });
  inflight.set(pdfUrl, job);
  return job;
}

/** Il PDF in cache (la stessa dell'anteprima a pagine). Lo scarica solo se manca o è vecchio. */
export async function cachedPdf(pdfUrl: string): Promise<Buffer> {
  await assertPublicHttps(pdfUrl);
  const hash = createHash('sha256').update(pdfUrl).digest('hex');
  await mkdir(dir, { recursive: true });
  return loadPdf(pdfUrl, path.join(dir, `${hash}.pdf`));
}

function ensureCanvas() {
  const g = globalThis as { DOMMatrix?: unknown; Path2D?: unknown };
  if (!g.DOMMatrix) g.DOMMatrix = DOMMatrix;
  if (!g.Path2D) g.Path2D = Path2D;
}

/** pdf.js chiede una classe, non un'istanza. Il canvas è quello di @napi-rs, senza cairo. */
class NapiCanvasFactory {
  create(width: number, height: number) {
    const canvas = createCanvas(Math.ceil(width), Math.ceil(height));
    return { canvas, context: canvas.getContext('2d') };
  }
  reset(pair: { canvas: Canvas | null }, width: number, height: number) {
    if (!pair.canvas) throw new Error('Canvas is not specified');
    pair.canvas.width = width;
    pair.canvas.height = height;
  }
  destroy(pair: { canvas: Canvas | null; context: unknown }) {
    if (pair.canvas) {
      pair.canvas.width = 0;
      pair.canvas.height = 0;
    }
    pair.canvas = null;
    pair.context = null;
  }
}

interface PdfjsPage {
  getViewport: (opts: { scale: number }) => { width: number; height: number };
  render: (opts: { canvasContext: unknown; viewport: unknown }) => { promise: Promise<void> };
  cleanup: () => void;
}
interface PdfjsDoc {
  numPages: number;
  getPage: (n: number) => Promise<PdfjsPage>;
  destroy: () => Promise<void> | void;
}
interface PdfjsModule {
  getDocument: (src: unknown) => { promise: Promise<PdfjsDoc> };
  GlobalWorkerOptions: { workerSrc: string };
}

let pdfjsModule: Promise<PdfjsModule> | null = null;

function loadPdfjs(): Promise<PdfjsModule> {
  if (!pdfjsModule) {
    pdfjsModule = import('pdfjs-dist/legacy/build/pdf.mjs').then((mod) => {
      const pdfjs = mod as unknown as PdfjsModule;
      const worker = requireFrom.resolve('pdfjs-dist/legacy/build/pdf.worker.mjs');
      pdfjs.GlobalWorkerOptions.workerSrc = pathToFileURL(worker).href;
      return pdfjs;
    });
  }
  return pdfjsModule;
}

/** Rende una pagina di un PDF già in memoria. `pages` è il numero di pagine del file. */
export async function renderPdfBuffer(data: Uint8Array, page: number): Promise<{ png: Buffer; pages: number }> {
  if (!Number.isInteger(page) || page < 1 || page > MAX_PAGE) throw new AppError(422, 'Pagina non valida');
  ensureCanvas();
  const pdfjs = await loadPdfjs();
  const root = path.dirname(requireFrom.resolve('pdfjs-dist/package.json'));
  let doc: PdfjsDoc | null = null;
  try {
    doc = await pdfjs.getDocument({
      data,
      CanvasFactory: NapiCanvasFactory,
      isEvalSupported: false,
      disableFontFace: true,
      useSystemFonts: false,
      cMapPacked: true,
      cMapUrl: path.join(root, 'cmaps') + path.sep,
      standardFontDataUrl: path.join(root, 'standard_fonts') + path.sep,
    }).promise;
    const pages = doc.numPages;
    if (page > pages) throw new AppError(404, 'Questa pagina non c’è nel PDF');
    const pdfPage = await doc.getPage(page);
    const base = pdfPage.getViewport({ scale: 1 });
    const scale = Math.min(1.5, 1100 / base.width);
    const viewport = pdfPage.getViewport({ scale });
    const factory = new NapiCanvasFactory();
    const pair = factory.create(viewport.width, viewport.height);
    await pdfPage.render({ canvasContext: pair.context, viewport }).promise;
    const png = pair.canvas.toBuffer('image/png');
    pdfPage.cleanup();
    factory.destroy(pair);
    return { png, pages };
  } catch (err) {
    if (err instanceof AppError) throw err;
    console.error('[pdf]', (err as Error).message);
    throw new AppError(502, 'Non riesco a leggere questa pagina del PDF');
  } finally {
    await doc?.destroy();
  }
}

/** Una pagina del PDF, come PNG. Il file resta in cache per una settimana. */
export async function renderPdfPage(pdfUrl: string, page: number): Promise<{ png: Buffer; pages: number }> {
  if (!Number.isInteger(page) || page < 1 || page > MAX_PAGE) throw new AppError(422, 'Pagina non valida');
  await assertPublicHttps(pdfUrl);
  const hash = createHash('sha256').update(pdfUrl).digest('hex');
  await mkdir(dir, { recursive: true });
  const pdfPath = path.join(dir, `${hash}.pdf`);
  const pngPath = path.join(dir, `${hash}.p${page}.png`);
  const pagesPath = path.join(dir, `${hash}.pages`);

  const cachedPages = await fresh(pagesPath) ? Number(await readFile(pagesPath, 'utf8')) : 0;
  if (cachedPages && page > cachedPages) throw new AppError(404, 'Questa pagina non c’è nel PDF');
  if (cachedPages && await fresh(pngPath)) return { png: await readFile(pngPath), pages: cachedPages };

  const rendered = await renderPdfBuffer(new Uint8Array(await loadPdf(pdfUrl, pdfPath)), page);
  await writeFile(pngPath, rendered.png);
  await writeFile(pagesPath, String(rendered.pages));
  return rendered;
}
