/* Tarayıcı dosyalarını Node'da çalıştırır: her çağrı ayrı bir "cihaz". */
const fs = require('node:fs');
const path = require('node:path');
const { WebSocket } = require('../server/node_modules/ws');
const { createApp } = require('../server/src/app');

const src = ['config', 'vault', 'records', 'sync', 'library'].map((f) => fs.readFileSync(path.join(__dirname, '../renderer/js', `${f}.js`), 'utf8')).join('\n');
const make = new Function('window', 'document', 'localStorage', 'WebSocket', 'Date', 'CustomEvent', 'console',
  `${src}\nVault.ITER = 10000;\nreturn { Vault, Records, Sync, Vision, Store, AccountStore, Library, Settings };`);

function device({ server = '', skew = 0, disk = new Map() } = {}) {
  const box = { skew, online: true, sockets: [] };
  const localStorage = {
    get length() { return disk.size; }, key: (i) => [...disk.keys()][i] ?? null,
    getItem: (k) => disk.get(k) ?? null, setItem: (k, v) => disk.set(k, String(v)), removeItem: (k) => disk.delete(k),
  };
  const document = new EventTarget();
  class FakeDate extends Date { static now() { return Date.now() + box.skew; } }
  class Sock extends WebSocket {
    constructor(u) { if (!box.online) throw new Error('offline'); super(u); this.on('error', () => {}); box.sockets.push(this); }
  }
  const d = make({}, document, localStorage, Sock, FakeDate, CustomEvent, console);
  if (server) disk.set('vz:visionServer', JSON.stringify(server));
  d.Library.setScope('kisi@tv.example:8080');
  return Object.assign(d, {
    disk, document, box,
    offline() { box.online = false; for (const s of box.sockets) s.terminate(); },
    back() { box.online = true; d.Sync.wake(); },
  });
}

async function until(fn, what = 'koşul', ms = 4000) {
  const end = Date.now() + ms;
  for (;;) {
    if (await fn()) return;
    if (Date.now() > end) throw new Error(`Zaman aşımı: ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

async function boot(t) {
  const app = createApp({ dbPath: ':memory:' });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${app.server.address().port}`;
  const all = [];
  t.after(async () => { for (const d of all) d.Sync.stop(); await app.close(); });
  return { app, url, dev: (o) => { const d = device({ server: url, ...o }); all.push(d); return d; } };
}
const settled = (...ds) => until(() => ds.every((d) => d.Sync.status === 'online' && !d.Sync.pending && !d.Sync.inflight), 'eşitlenme');

module.exports = { device, boot, until, settled };
