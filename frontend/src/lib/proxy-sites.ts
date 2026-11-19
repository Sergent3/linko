/**
 * Siti web proxy per aprire una pagina passando da un servizio esterno (rete che blocca
 * il sito, IP diverso da quello del dispositivo). La pagina si apre in una nuova scheda
 * del browser: Linko non vede né inoltra il traffico.
 *
 * Verificati il 28/10/2026 con un Chromium vero (modulo inviato da un'altra pagina).
 * Esclusi: CroxyProxy e cloni (vogliono un token CSRF della loro pagina), ProxySite
 * (rimanda sempre alla sua home).
 */
export interface ProxySite {
  id: string;
  name: string;
  /** Nota mostrata nel menu */
  hint: string;
  /** Indirizzo con l'URL nella query (GET) */
  get?: (url: string) => string;
  /** Modulo POST: indirizzo, campo dell'URL e altri campi fissi */
  post?: { action: string; field: string; extra?: Record<string, string> };
}

export const PROXY_SITES: ProxySite[] = [
  {
    id: 'proxyium',
    name: 'Proxyium',
    hint: 'Paesi Bassi · pagine complete',
    post: { action: 'https://cdn.proxyium.com/proxyrequest.php', field: 'url', extra: { type: '', proxy_country: 'nl' } },
  },
  {
    id: 'hideme',
    name: 'hide.me',
    hint: 'Paesi Bassi',
    post: {
      action: 'https://nl.hideproxy.me/includes/process.php?action=update',
      field: 'u',
      extra: { proxy_formdata_server: 'nl', allowCookies: '1' },
    },
  },
  {
    id: 'gtranslate',
    name: 'Google Traduttore',
    hint: 'pagina tradotta in italiano',
    get: (url) => `https://translate.google.com/translate?sl=auto&tl=it&u=${encodeURIComponent(url)}`,
  },
];

/** Apre l'URL tramite il sito proxy in una nuova scheda. Va chiamata dentro un clic (popup consentito). */
export function openViaProxy(url: string, site: ProxySite) {
  if (site.get) {
    window.open(site.get(url), '_blank', 'noopener,noreferrer');
    return;
  }
  if (!site.post) return;
  const form = document.createElement('form');
  form.method = 'POST';
  form.action = site.post.action;
  form.target = '_blank';
  form.rel = 'noopener noreferrer';
  form.style.display = 'none';
  for (const [name, value] of Object.entries({ ...site.post.extra, [site.post.field]: url })) {
    const input = document.createElement('input');
    input.type = 'hidden';
    input.name = name;
    input.value = value;
    form.appendChild(input);
  }
  document.body.appendChild(form);
  form.submit();
  form.remove();
}
