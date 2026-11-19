import { describe, expect, it, vi } from 'vitest';

vi.mock('../../config', () => ({ config: {} }));
import { clampText, looksItalian, packSummary, parseBullets, parseSummary, plainText, unpackSummary } from './summary';

describe('parseBullets', () => {
  it('toglie i segni di elenco e il grassetto', () => {
    expect(parseBullets('- **Uno**: primo\n* due\n• tre\n1. quattro\n\n')).toEqual(['Uno: primo', 'due', 'tre', 'quattro']);
  });
});

describe('plainText', () => {
  it('toglie i tag e compatta gli spazi', () => {
    expect(plainText('<p>Ciao   <b>mondo</b></p>\n\n\n<p>due</p>')).toBe('Ciao mondo\ndue');
  });
});

describe('parseSummary', () => {
  it('separa i punti dalla conclusione', () => {
    const out = parseSummary('- Primo fatto\n- Secondo fatto\nConclusione: in sintesi conta questo.');
    expect(out.bullets).toEqual(['Primo fatto', 'Secondo fatto']);
    expect(out.conclusion).toBe('in sintesi conta questo.');
  });
  it('riconosce la conclusione anche con segno di elenco o in inglese', () => {
    expect(parseSummary('- a\n- **Conclusion:** the takeaway').conclusion).toBe('the takeaway');
  });
  it('senza riga di conclusione la lascia vuota', () => {
    const out = parseSummary('- a\n- b');
    expect(out.bullets).toEqual(['a', 'b']);
    expect(out.conclusion).toBe('');
  });
});

describe('pack/unpack Summary', () => {
  it('fa il round-trip con conclusione', () => {
    const s = { bullets: ['uno', 'due'], conclusion: 'esito' };
    expect(unpackSummary(packSummary(s))).toEqual(s);
  });
  it('fa il round-trip senza conclusione', () => {
    const s = { bullets: ['uno', 'due'], conclusion: '' };
    expect(packSummary(s)).toEqual(['uno', 'due']);
    expect(unpackSummary(['uno', 'due'])).toEqual(s);
  });
});

describe('clampText', () => {
  it('lascia intatto il testo entro il limite', () => {
    const t = 'a'.repeat(1000);
    expect(clampText(t)).toBe(t);
  });
  it('con testo lungo tiene inizio e fine', () => {
    const t = 'H'.repeat(60_000) + 'T'.repeat(5_000);
    const out = clampText(t);
    expect(out.length).toBeLessThan(t.length);
    expect(out.startsWith('H')).toBe(true);
    expect(out.endsWith('T')).toBe(true);
    expect(out).toContain('parte centrale omessa');
  });
});

describe('looksItalian', () => {
  it('riconosce l\'italiano', () => {
    expect(looksItalian('Il governo ha approvato la legge di bilancio. Le misure sono state criticate dalle opposizioni per i tagli alla sanità.')).toBe(true);
    expect(looksItalian('La DGA ha ricevuto il 2 novembre il primo Rafale B374, consegnato allo standard F4.1 e destinato ai test.')).toBe(true);
  });
  it('scarta francese, spagnolo, inglese e russo', () => {
    expect(looksItalian('La DGA Essais en vol a reçu le 2 novembre son premier Rafale ABE, le B374, livré au standard F4.1. Ce Rafale est le dernier appareil de la tranche.')).toBe(false);
    expect(looksItalian('Nayib Bukele, presidente de El Salvador, desplegó más de 2.000 militares y helicópteros en Haití para rescatar a cuatro técnicos.')).toBe(false);
    expect(looksItalian('The company announced a partnership with the government and is expected to deliver the first units next year.')).toBe(false);
    expect(looksItalian('Статья рассказывает, зачем шах Ирана покупал оружие и у СССР, и у США.')).toBe(false);
  });
});
