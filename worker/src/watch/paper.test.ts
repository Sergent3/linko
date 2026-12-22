import { describe, expect, it } from 'vitest';
import { paperOf } from './paper';

const ABSTRACT = 'End-to-end physical-layer learning replaces separate modulation, coding, and detection operations with an autoencoder trained jointly at the transmitter and the receiver. The study measures how the model degrades when the test channel differs from training.';

describe('paperOf', () => {
  it('ricava id, autori, categorie e PDF da una voce Atom di arXiv', () => {
    const paper = paperOf({
      url: 'https://arxiv.org/abs/2611.34942v1',
      tags: ['cs.NI', 'cs.AI'],
      authors: ['Yalin E. Sagduyu', 'Tugba Erpek'],
      description: ABSTRACT,
      pdfUrls: ['https://arxiv.org/pdf/2611.34942v1'],
    });
    expect(paper).toMatchObject({
      source: 'arxiv',
      id: '2611.34942v1',
      authors: ['Yalin E. Sagduyu', 'Tugba Erpek'],
      categories: ['cs.NI', 'cs.AI'],
      pdfUrl: 'https://arxiv.org/pdf/2611.34942v1',
    });
    expect(paper?.abstract.startsWith('End-to-end')).toBe(true);
  });

  it('legge autori e abstract dall\'HTML della description RSS e costruisce il PDF', () => {
    const paper = paperOf({
      url: 'https://arxiv.org/abs/2611.34942v1',
      tags: ['cs.AI'],
      description: `Authors: Ada Lovelace, Alan Turing Abstract: ${ABSTRACT}`,
    });
    expect(paper?.authors).toEqual(['Ada Lovelace', 'Alan Turing']);
    expect(paper?.pdfUrl).toBe('https://arxiv.org/pdf/2611.34942v1');
  });

  it('costruisce il PDF di HAL dall\'indirizzo della scheda', () => {
    const paper = paperOf({
      url: 'https://hal.science/hal-05880623v3',
      authors: ['Benjamin Icard'],
      description: ABSTRACT,
    });
    expect(paper).toMatchObject({
      source: 'hal',
      id: 'hal-05880623v3',
      pdfUrl: 'https://hal.science/hal-05880623v3/document',
    });
  });

  it('costruisce il PDF di una tesi HAL', () => {
    const paper = paperOf({
      url: 'https://hal.science/tel-05532625v2',
      description: ABSTRACT,
    });
    expect(paper).toMatchObject({
      source: 'hal',
      id: 'tel-05532625v2',
      pdfUrl: 'https://hal.science/tel-05532625v2/document',
    });
  });

  it('costruisce il PDF di bioRxiv dall\'indirizzo dell\'abstract', () => {
    const paper = paperOf({
      url: 'https://www.biorxiv.org/content/10.1101/2024.01.01.123456v1',
      authors: ['Ada Lovelace'],
      description: ABSTRACT,
    });
    expect(paper).toMatchObject({
      source: 'biorxiv',
      id: '10.1101/2024.01.01.123456v1',
      pdfUrl: 'https://www.biorxiv.org/content/10.1101/2024.01.01.123456v1.full.pdf',
    });
  });

  it('ignora una notizia senza PDF e senza essere una fonte nota', () => {
    expect(paperOf({
      url: 'https://blog.example/primo',
      description: ABSTRACT,
    })).toBeNull();
  });

  it('accetta un PDF allegato al feed se l\'abstract è lungo abbastanza', () => {
    const paper = paperOf({
      url: 'https://lab.example/notes/12',
      description: ABSTRACT,
      pdfUrls: ['https://lab.example/notes/12.pdf'],
    });
    expect(paper).toMatchObject({ source: 'feed', pdfUrl: 'https://lab.example/notes/12.pdf' });
  });

  it('rifiuta un abstract troppo corto', () => {
    expect(paperOf({
      url: 'https://arxiv.org/abs/2611.34942v1',
      description: 'Abstract: troppo corto',
    })).toBeNull();
  });
});
