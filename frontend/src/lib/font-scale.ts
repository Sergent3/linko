// ─────────────────────────────────────────────────────────────────────────────
// Dimensione del testo dell'app. La scelta sta in localStorage ('linko_font_scale')
// ed è un moltiplicatore applicato come variabile CSS --fs su <html>:
//   - ogni font-size in px del CSS è calc(Npx * var(--fs, 1))
//   - la base rem (classi Tailwind) segue html { font-size: calc(100% * var(--fs, 1)) }
// Si parte da 100% del testo predefinito del browser, quindi la preferenza di
// accessibilità del dispositivo resta rispettata e si somma a questa.
// ─────────────────────────────────────────────────────────────────────────────

export const FONT_SCALES = [1, 1.15, 1.3, 1.5] as const;
export type FontScale = (typeof FONT_SCALES)[number];

const KEY = 'linko_font_scale';

/**
 * Script inline eseguito prima del primo paint (in <head>, vedi app/layout.tsx):
 * senza questo il testo apparirebbe piccolo per un istante e poi salterebbe.
 * Deve restare sincrono con getFontScale() qui sotto.
 */
export const FONT_INIT = `(function(){try{var v=parseFloat(localStorage.getItem('${KEY}'));if(v>=1&&v<=1.5){document.documentElement.style.setProperty('--fs',String(v));}}catch(e){}})()`;

export function getFontScale(): FontScale {
  try {
    const v = parseFloat(localStorage.getItem(KEY) ?? '');
    // Il valore salvato si riporta al gradino più vicino: niente scale fuori dall'elenco
    if (Number.isFinite(v)) {
      return FONT_SCALES.reduce((best, s) => (Math.abs(s - v) < Math.abs(best - v) ? s : best), FONT_SCALES[0]);
    }
  } catch { /* storage non disponibile */ }
  return 1;
}

export function applyFontScale(scale: FontScale): void {
  try { localStorage.setItem(KEY, String(scale)); } catch { /* storage non disponibile */ }
  document.documentElement.style.setProperty('--fs', String(scale));
}

export const fontScaleLabel = (s: FontScale): string => `${Math.round(s * 100)}%`;
