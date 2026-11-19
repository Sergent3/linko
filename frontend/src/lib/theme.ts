// ─────────────────────────────────────────────────────────────────────────────
// Tema chiaro/scuro. La scelta sta in localStorage ('linko_theme'):
//   'dark' | 'light' | 'system' (segue il dispositivo)
// Il tema effettivo è data-theme su <html>, letto dai token CSS in globals.css.
// ─────────────────────────────────────────────────────────────────────────────

export type ThemeChoice = 'dark' | 'light' | 'system';

const KEY = 'linko_theme';

/**
 * Script inline eseguito prima del primo paint (in <head>, vedi app/layout.tsx):
 * senza questo la pagina apparirebbe scura per un istante anche in tema chiaro.
 * Deve restare sincrono con resolvedTheme() qui sotto.
 */
export const THEME_INIT = `(function(){try{var c=localStorage.getItem('${KEY}')||'dark';var m=c==='system'?(window.matchMedia('(prefers-color-scheme: light)').matches?'light':'dark'):c;document.documentElement.dataset.theme=m==='light'?'light':'dark';}catch(e){document.documentElement.dataset.theme='dark';}})()`;

export function getThemeChoice(): ThemeChoice {
  try {
    const v = localStorage.getItem(KEY);
    if (v === 'light' || v === 'system') return v;
  } catch { /* storage non disponibile */ }
  return 'dark';
}

export function resolvedTheme(choice: ThemeChoice): 'dark' | 'light' {
  if (choice !== 'system') return choice;
  try {
    return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

export function applyTheme(choice: ThemeChoice): void {
  try { localStorage.setItem(KEY, choice); } catch { /* storage non disponibile */ }
  document.documentElement.dataset.theme = resolvedTheme(choice);
}

/** Con 'system' il tema segue il dispositivo anche mentre l'app è aperta. */
export function watchSystemTheme(onChange: () => void): () => void {
  try {
    const mq = window.matchMedia('(prefers-color-scheme: light)');
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  } catch {
    return () => {};
  }
}
