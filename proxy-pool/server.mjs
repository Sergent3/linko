// Rotatore di proxy gratuiti (spys.one) dietro un unico indirizzo HTTP.
// Il file di pool (POOL_FILE, righe "ip:porta") viene rigenerato dallo script
// giornaliero di refresh: qui si legge a caldo, senza riavvii.
//
// Per ogni richiesta si prova un upstream a caso tra quelli sani; se rifiuta si
// passa al successivo (fino a PROXY_TRIES). Un upstream che fallisce viene
// messo da parte per FAIL_COOLDOWN_MS. Nessuna credenziale: la porta resta
// solo sulla rete interna di Linko (nessuna porta pubblicata).
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';

const PORT = Number(process.env.PORT || 8899);
const POOL_FILE = process.env.POOL_FILE || path.join(path.dirname(new URL(import.meta.url).pathname), 'pool.txt');
const PROXY_TRIES = Number(process.env.PROXY_TRIES || 3);
const CONNECT_TIMEOUT_MS = Number(process.env.CONNECT_TIMEOUT_MS || 15_000);
const FAIL_COOLDOWN_MS = Number(process.env.FAIL_COOLDOWN_MS || 10 * 60_000);
const IDLE_TIMEOUT_MS = 300_000;

// ip:porta -> { failUntil }
const cooldown = new Map();

function readPool() {
  try {
    const text = fs.readFileSync(POOL_FILE, 'utf8');
    const list = [];
    for (const line of text.split('\n')) {
      const entry = line.trim();
      if (!entry || entry.startsWith('#')) continue;
      const m = /^(\d{1,3}(?:\.\d{1,3}){3}):(\d{2,5})$/.exec(entry);
      if (m) list.push({ host: m[1], port: Number(m[2]) });
    }
    return list;
  } catch {
    return [];
  }
}

let pool = readPool();
// Il refresh sostituisce il file con una rename: watchFile vede il cambio di inode
fs.watchFile(POOL_FILE, { interval: 30_000 }, () => {
  const fresh = readPool();
  if (fresh.length) {
    pool = fresh;
    console.log(`[proxy-pool] pool ricaricato: ${pool.length} upstream`);
  } else {
    console.warn('[proxy-pool] pool vuoto o illeggibile: mantengo il precedente');
  }
});

function healthy() {
  const now = Date.now();
  const ok = pool.filter((u) => (cooldown.get(`${u.host}:${u.port}`) ?? 0) < now);
  // Se nessuno è sano meglio riprovarli tutti che rispondere subito 502
  return ok.length ? ok : pool;
}

function pick(exclude) {
  const candidates = healthy().filter((u) => !exclude.has(`${u.host}:${u.port}`));
  if (!candidates.length) return null;
  return candidates[Math.floor(Math.random() * candidates.length)];
}

function coolDown(u) {
  cooldown.set(`${u.host}:${u.port}`, Date.now() + FAIL_COOLDOWN_MS);
}

/** Tunnel CONNECT verso l'upstream scelto; risolve la promise con il socket aperto. */
function tunnelVia(upstream, target, log) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(upstream.port, upstream.host);
    const timer = setTimeout(() => { sock.destroy(); reject(new Error('timeout connect upstream')); }, CONNECT_TIMEOUT_MS);
    let buf = Buffer.alloc(0);
    const fail = (err) => { clearTimeout(timer); sock.destroy(); reject(err); };
    sock.on('error', fail);
    sock.on('connect', () => {
      sock.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`);
    });
    sock.on('data', function onData(chunk) {
      buf = Buffer.concat([buf, chunk]);
      const end = buf.indexOf('\r\n\r\n');
      if (end < 0) return;
      clearTimeout(timer);
      sock.off('data', onData);
      sock.off('error', fail);
      const status = buf.subarray(0, buf.indexOf('\r\n')).toString();
      if (!/^HTTP\/1\.[01] 200/.test(status)) {
        sock.destroy();
        return reject(new Error(`upstream ${status}`));
      }
      resolve({ sock, rest: buf.subarray(end + 4) });
    });
  });
}

const server = http.createServer((req, res) => {
  // Unico handler request: /health e / = stato del pool; il resto = proxy http in chiaro
  if (req.method === 'GET' && (req.url === '/health' || req.url === '/')) {
    const now = Date.now();
    const ok = pool.filter((u) => (cooldown.get(`${u.host}:${u.port}`) ?? 0) < now);
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ pool: pool.length, healthy: ok, file: POOL_FILE }));
  }
  // http:// in chiaro (forma assoluta): inoltro all'upstream senza riscrivere nulla
  if (!/^http:\/\//i.test(req.url || '')) { res.writeHead(403); return res.end(); }
  const tried = new Set();
  const headers = { ...req.headers };
  delete headers['proxy-connection'];
  let n = 0;
  const attempt = () => {
    const up = pick(tried);
    if (!up || n >= PROXY_TRIES) { res.writeHead(502); return res.end(); }
    n += 1;
    tried.add(`${up.host}:${up.port}`);
    const out = http.request({ host: up.host, port: up.port, method: req.method, path: req.url, headers }, (upRes) => {
      res.writeHead(upRes.statusCode ?? 502, upRes.headers);
      upRes.pipe(res);
    });
    out.setTimeout(CONNECT_TIMEOUT_MS, () => { out.destroy(); attempt(); });
    out.on('error', () => { coolDown(up); attempt(); });
    req.pipe(out);
  };
  attempt();
});

server.on('connect', (req, client, head) => {
  const target = req.url || '';
  const tried = new Set();
  let n = 0;
  const attempt = () => {
    if (n >= PROXY_TRIES || !pool.length) return client.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
    n += 1;
    const up = pick(tried);
    if (!up) return client.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
    tried.add(`${up.host}:${up.port}`);
    tunnelVia(up, target).then(({ sock, rest }) => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (rest.length) client.write(rest);
      if (head?.length) sock.write(head);
      sock.pipe(client);
      client.pipe(sock);
      const close = () => { sock.destroy(); client.destroy(); };
      sock.on('error', close);
      client.on('error', close);
      sock.setTimeout(IDLE_TIMEOUT_MS, close);
    }).catch((err) => {
      coolDown(up);
      console.warn(`[proxy-pool] ${up.host}:${up.port} fuori: ${err.message}`);
      attempt();
    });
  };
  attempt();
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`[proxy-pool] rotatore pronto su :${PORT} (${pool.length} upstream da ${POOL_FILE})`);
});
