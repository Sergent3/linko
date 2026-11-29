import { describe, expect, it } from 'vitest';
import { AppError } from '../../middleware/error.middleware';
import { assertPublicHttps, isPrivateIp, renderPdfBuffer } from './paper-pdf';
import { paperAsHtml, readPaper } from './paper';

/** PDF di una pagina con un font standard, senza librerie esterne. */
function onePagePdf(): Uint8Array {
  const stream = 'BT /F1 24 Tf 40 100 Td (Linko) Tj ET\n';
  const objects = [
    '1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n',
    '2 0 obj<</Type/Pages/Count 1/Kids[3 0 R]>>endobj\n',
    '3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj\n',
    `4 0 obj<</Length ${Buffer.byteLength(stream)}>>stream\n${stream}endstream\nendobj\n`,
    '5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\n',
  ];
  let body = '%PDF-1.4\n';
  const offsets = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(body));
    body += obj;
  }
  const xrefAt = Buffer.byteLength(body);
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) xref += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  const trailer = `trailer<</Size ${objects.length + 1}/Root 1 0 R>>\nstartxref\n${xrefAt}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(body + xref + trailer));
}

describe('isPrivateIp', () => {
  it('riconosce loopback, reti private e link-local', () => {
    for (const ip of ['127.0.0.1', '10.0.0.8', '192.168.1.2', '172.16.0.1', '172.31.255.1', '169.254.1.1', '100.64.0.1', '::1', 'fe80::1']) {
      expect(isPrivateIp(ip)).toBe(true);
    }
    expect(isPrivateIp('8.8.8.8')).toBe(false);
    expect(isPrivateIp('1.1.1.1')).toBe(false);
  });
});

describe('assertPublicHttps', () => {
  it('rifiuta ciò che non è un https pubblico', async () => {
    const blocked = [
      'http://arxiv.org/pdf/1.pdf',
      'https://127.0.0.1/a.pdf',
      'https://10.1.1.1/a.pdf',
      'https://localhost/a.pdf',
      'https://printer.local/a.pdf',
      'https://metadata.google.internal/a.pdf',
      'https://user:secret@arxiv.org/pdf/1.pdf',
      'not a url',
    ];
    for (const raw of blocked) {
      await expect(assertPublicHttps(raw)).rejects.toBeInstanceOf(AppError);
    }
  });

  it('accetta un indirizzo IP pubblico, senza collegarsi', async () => {
    const url = await assertPublicHttps('https://1.1.1.1/paper.pdf');
    expect(url.hostname).toBe('1.1.1.1');
  });
});

describe('readPaper', () => {
  it('tiene abstract, autori e PDF https', () => {
    const paper = readPaper({
      source: 'arxiv',
      id: '2611.34942v1',
      authors: ['Ada Lovelace'],
      categories: ['cs.AI'],
      abstract: 'x'.repeat(80),
      pdfUrl: 'https://arxiv.org/pdf/2611.34942v1',
    });
    expect(paper?.pdfUrl).toBe('https://arxiv.org/pdf/2611.34942v1');
    expect(paper?.authors).toEqual(['Ada Lovelace']);
  });

  it('scarta abstract corti e PDF non https', () => {
    expect(readPaper({ abstract: 'corto', pdfUrl: 'https://arxiv.org/pdf/1' })).toBeNull();
    const paper = readPaper({ abstract: 'y'.repeat(90), pdfUrl: 'http://arxiv.org/pdf/1' });
    expect(paper?.pdfUrl).toBeUndefined();
  });

  it('mette l’abstract in HTML senza interpretare i tag', () => {
    expect(paperAsHtml('a <b> & c')).toBe('<p>a &lt;b&gt; &amp; c</p>');
  });
});

describe('renderPdfBuffer', () => {
  it('rende la prima pagina come PNG e rifiuta la seconda', async () => {
    const page = await renderPdfBuffer(onePagePdf(), 1);
    expect(page.pages).toBe(1);
    expect(page.png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    await expect(renderPdfBuffer(onePagePdf(), 2)).rejects.toMatchObject({ statusCode: 404 });
  }, 20_000);
});
