import { describe, expect, it, vi } from 'vitest';

vi.mock('../../config', () => ({ config: {} }));
import { clampText, dropCutTail, dropFragment, finishSentence, formatBrief, looksItalian, packSummary, parseBullets, parseSummary, plainText, unpackSummary } from './summary';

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

describe('finishSentence', () => {
  const frase = (n: number) => `Questa è la frase numero ${n} del riassunto, con abbastanza parole per fare lunghezza.`;

  it('lascia intatto il testo entro il limite', () => {
    expect(finishSentence('Una frase breve.')).toBe('Una frase breve.');
  });

  it('se il limite cade dentro una frase, la lascia finire', () => {
    const text = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map(frase).join(' ');
    const out = finishSentence(text, 700);
    expect(out.length).toBeGreaterThan(700);
    expect(out.endsWith('.')).toBe(true);
    // e non è più lungo del necessario: finisce alla prima frase conclusa dopo il limite
    expect(text.slice(out.length).trim().startsWith('Questa')).toBe(true);
  });

  it('non scambia il punto di un numero decimale per la fine della frase', () => {
    const lungo = `${'Parola '.repeat(95)}ha raggiunto il valore di 3.5 milioni di euro nel periodo. Poi si è fermata.`;
    const out = finishSentence(lungo, 700);
    expect(out).toContain('3.5 milioni di euro nel periodo.');
    expect(out.endsWith('periodo.')).toBe(true);
  });

  it('se la frase non finisce entro il massimo, torna all\'ultima frase completa prima del limite', () => {
    const text = `${frase(1)} ${frase(2)} ${frase(3)} ${frase(4)} ${frase(5)} ${frase(6)} ${frase(7)} ${frase(8)} ${'senza fine '.repeat(300)}`;
    const out = finishSentence(text, 700, 900);
    expect(out.endsWith('.')).toBe(true);
    expect(out.length).toBeLessThan(700);
  });

  it('senza punteggiatura taglia a fine parola con i puntini', () => {
    const out = finishSentence('parola '.repeat(300), 700, 900);
    expect(out.endsWith('…')).toBe(true);
    expect(out.length).toBeLessThanOrEqual(701);
    expect(out).not.toMatch(/paro…$/);
  });

  it('accetta le virgolette dopo il punto come parte della chiusura', () => {
    const text = `${'Parola '.repeat(110)}ha detto: «Basta così.» Poi è uscito di scena.`;
    expect(finishSentence(text, 700).endsWith('«Basta così.»')).toBe(true);
  });
});

describe('dropFragment', () => {
  it('lascia il testo che finisce bene', () => {
    expect(dropFragment('Prima frase completa e abbastanza lunga da essere una frase vera e propria. Seconda frase finita.')).toMatch(/Seconda frase finita\.$/);
  });
  it('toglie la frase rimasta a metà', () => {
    const out = dropFragment('Prima frase completa e abbastanza lunga da essere una frase vera e propria. Seconda che si interrompe a met');
    expect(out.endsWith('vera e propria.')).toBe(true);
  });
});

describe('dropCutTail', () => {
  it('senza conclusione scarta l\'ultimo punto rimasto a metà', () => {
    const s = dropCutTail({ bullets: ['Primo punto completo.', 'Secondo punto completo.', 'Terzo che si interrompe a met'], conclusion: '' });
    expect(s.bullets).toEqual(['Primo punto completo.', 'Secondo punto completo.']);
  });
  it('scarta la conclusione se è incompleta, e l\'ultimo punto se anch\'esso a metà', () => {
    const s = dropCutTail({ bullets: ['Punto uno.', 'Punto due che si ferma a me'], conclusion: 'Il senso complessivo è che' });
    expect(s.conclusion).toBe('');
    expect(s.bullets).toEqual(['Punto uno.']);
  });
  it('lascia stare un riassunto già completo', () => {
    const s = dropCutTail({ bullets: ['Punto uno.', 'Punto due.'], conclusion: 'Tutto chiaro.' });
    expect(s).toEqual({ bullets: ['Punto uno.', 'Punto due.'], conclusion: 'Tutto chiaro.' });
  });
});

describe('formatBrief', () => {
  it('tiene il paragrafo su una riga e i punti uno per riga', () => {
    const out = formatBrief('La Cina compra 20 aerei\nrussi Il-78.\n\n- Prime consegne nel **2027**.\n* È il primo acquisto da dieci anni.\n1. Mosca riduce il deficit commerciale.');
    expect(out.split('\n')).toEqual([
      'La Cina compra 20 aerei russi Il-78.',
      '- Prime consegne nel 2027.',
      '- È il primo acquisto da dieci anni.',
      '- Mosca riduce il deficit commerciale.',
    ]);
  });
  it('senza punti resta il solo paragrafo', () => {
    expect(formatBrief('Una frase. Un\'altra frase.')).toBe('Una frase. Un\'altra frase.');
  });
  it('al più sette punti', () => {
    const out = formatBrief(`Concetto.\n${[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `- Punto ${n}.`).join('\n')}`);
    expect(out.split('\n')).toHaveLength(8);
  });
  it('risposta fermata dal limite: via il punto rimasto a metà', () => {
    const out = formatBrief('Concetto.\n- Primo punto.\n- Secondo punto rimasto a', true);
    expect(out).toBe('Concetto.\n- Primo punto.');
  });
  it('risposta di soli punti: il primo fa da paragrafo', () => {
    expect(formatBrief('- Primo.\n- Secondo.')).toBe('Primo.\n- Secondo.');
  });
});
