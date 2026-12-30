/* HTTP (hesap) + WebSocket (senkron). İçerik istemcide şifrelenir; sunucu yalnızca saklar ve dağıtır. */
const crypto = require('node:crypto');
const http = require('node:http');
const { WebSocketServer } = require('ws');
const { openDb } = require('./db');

const MAX_BODY = 16 * 1024;
const DEFAULT_ITER = 210000;
const str = (v, max, min = 1) => typeof v === 'string' && v.length >= min && v.length <= max;
const B64 = /^[A-Za-z0-9_-]+$/;
const b64 = (v, max, min) => str(v, max, min) && B64.test(v);
const CODE = /^[A-Z2-9]{4}-[A-Z2-9]{4}$/;
const NAME = /^[a-z0-9_.-]{3,24}$/;

function createApp({ dbPath, now = Date.now } = {}) {
  const db = openDb(dbPath, now);
  const live = new Map(); // uid → Set<ws>

  /* ---------- Deneme sınırları (bellekte) ---------- */
  const hits = new Map();
  const over = (key, max, ms) => {
    const list = (hits.get(key) || []).filter((t) => t > now() - ms);
    hits.set(key, list);
    return list.length >= max;
  };
  const hit = (key) => { const l = hits.get(key) || []; l.push(now()); hits.set(key, l); };
  const MIN15 = 15 * 60000;

  /* ---------- Cihaz eşleştirme (kodlar bellekte, 10 dakika geçerli, tek kullanımlık) ---------- */
  const pairs = new Map(); // kod → { secret, pub, device, until, result }
  const pairOf = (code) => {
    const p = CODE.test(code) && pairs.get(code);
    if (p && p.until > now()) return p;
    pairs.delete(code);
    return null;
  };
  const pairCode = () => {
    const A = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
    const s = Array.from({ length: 8 }, () => A[crypto.randomInt(A.length)]).join('');
    return `${s.slice(0, 4)}-${s.slice(4)}`;
  };

  const device = (d) => ({ name: str(d?.name, 40) ? d.name : 'Cihaz', kind: ['tv', 'phone', 'desktop'].includes(d?.kind) ? d.kind : 'phone' });
  const newPassword = (b) => b64(b.salt, 64, 16) && Number.isInteger(b.iter) && b.iter >= 10000 && b.iter <= 5000000 && b64(b.authKey, 64, 40) && b64(b.wrapPw, 200, 40);
  const guarded = (key, ip, fn) => {
    if (over(`f:${key}:${ip}`, 10, MIN15) || over(`f:${key}`, 50, MIN15)) return [429, { error: 'slow' }];
    const r = fn();
    if (r.error) { hit(`f:${key}:${ip}`); hit(`f:${key}`); return [401, r]; }
    return [200, r];
  };

  const routes = {
    '/v1/register'(b, ip) {
      if (over(`r:${ip}`, 10, 3600000)) return [429, { error: 'slow' }];
      if (!NAME.test(b.username) || !str(b.invite, 20) || !newPassword(b) || !b64(b.recAuth, 64, 40) || !b64(b.wrapRec, 200, 40)) return [400, { error: 'bad' }];
      hit(`r:${ip}`);
      const r = db.register(b, device(b.device));
      return [r.error ? 409 : 200, r];
    },
    '/v1/salt': (b) => (NAME.test(b.username) ? [200, db.salt(b.username, DEFAULT_ITER)] : [400, { error: 'bad' }]),
    '/v1/login'(b, ip) {
      if (!NAME.test(b.username) || !b64(b.authKey, 64, 40)) return [400, { error: 'bad' }];
      return guarded(b.username, ip, () => db.login(b.username, b.authKey, device(b.device)));
    },
    '/v1/recover'(b, ip) {
      if (!NAME.test(b.username) || !b64(b.recAuth, 64, 40)) return [400, { error: 'bad' }];
      return guarded(b.username, ip, () => db.recover(b.username, b.recAuth));
    },
    '/v1/recover/finish'(b, ip) {
      if (!NAME.test(b.username) || !b64(b.recAuth, 64, 40) || !newPassword(b)) return [400, { error: 'bad' }];
      return guarded(b.username, ip, () => {
        const { uid, ...r } = db.recoverFinish(b.username, b.recAuth, b, device(b.device));
        for (const ws of live.get(uid) || []) ws.close(4001, 'auth');
        return r;
      });
    },
    '/v1/password'(b) {
      const s = str(b.token, 64) && db.session(b.token);
      if (!s) return [401, { error: 'auth' }];
      if (!newPassword(b)) return [400, { error: 'bad' }];
      db.setPassword(s.uid, b);
      return [200, {}];
    },
    '/v1/pair/start'(b, ip) {
      if (!b64(b.pub, 100, 80)) return [400, { error: 'bad' }];
      if (over(`p:${ip}`, 60, 3600000) || pairs.size > 1000) return [429, { error: 'slow' }];
      hit(`p:${ip}`);
      let code; do code = pairCode(); while (pairs.has(code));
      const secret = crypto.randomBytes(24).toString('base64url');
      pairs.set(code, { secret, pub: b.pub, device: device(b.device), until: now() + 10 * 60000 });
      return [200, { code, secret, ttl: 600 }];
    },
    '/v1/pair/poll'(b) {
      const p = pairOf(b.code);
      if (!p || p.secret !== b.secret) return [404, { error: 'code' }];
      if (!p.result) return [200, { wait: true }];
      pairs.delete(b.code);
      return [200, p.result];
    },
    '/v1/pair/look'(b) {
      const s = str(b.token, 64) && db.session(b.token);
      if (!s) return [401, { error: 'auth' }];
      if (over(`c:${s.uid}`, 10, MIN15)) return [429, { error: 'slow' }];
      const p = pairOf(b.code);
      if (!p || p.result) { hit(`c:${s.uid}`); return [404, { error: 'code' }]; }
      return [200, { pub: p.pub, device: p.device }];
    },
    '/v1/pair/approve'(b) {
      const s = str(b.token, 64) && db.session(b.token);
      if (!s) return [401, { error: 'auth' }];
      const p = pairOf(b.code);
      if (!p || p.result || p.pub !== b.pub) return [404, { error: 'code' }];
      if (!b64(b.epk, 100, 80) || !b64(b.box, 200, 40)) return [400, { error: 'bad' }];
      p.result = { ...db.addDevice(s.uid, p.device), username: s.username, epk: b.epk, box: b.box };
      tellDevices(s.uid);
      return [200, {}];
    },
    '/v1/device/rename'(b) {
      const s = str(b.token, 64) && db.session(b.token);
      if (!s) return [401, { error: 'auth' }];
      const name = typeof b.name === 'string' ? b.name.trim().slice(0, 40) : '';
      if (!name || !str(b.id, 40) || !db.renameDevice(s.uid, b.id, name)) return [400, { error: 'bad' }];
      tellDevices(s.uid);
      return [200, {}];
    },
    '/v1/device/remove'(b) {
      const s = str(b.token, 64) && db.session(b.token);
      if (!s) return [401, { error: 'auth' }];
      if (!str(b.id, 40) || b.id === s.id || !db.removeDevice(s.uid, b.id)) return [400, { error: 'bad' }];
      for (const ws of live.get(s.uid) || []) if (ws.session.id === b.id) ws.close(4003, 'removed');
      tellDevices(s.uid);
      return [200, {}];
    },
    '/v1/logout'(b) {
      const s = str(b.token, 64) && db.session(b.token);
      if (s) {
        db.logout(s.id);
        for (const ws of live.get(s.uid) || []) if (ws.session.id === s.id) ws.close(4001, 'auth');
        tellDevices(s.uid);
      }
      return [200, {}];
    },
  };

  const server = http.createServer((req, res) => {
    const send = (code, body) => {
      res.writeHead(code, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(body));
    };
    if (req.method === 'GET' && req.url === '/health') return send(200, { ok: true });
    const route = Object.hasOwn(routes, req.url) && routes[req.url];
    if (req.method !== 'POST' || !route) return send(404, { error: 'notfound' });
    // Sunucu yalnızca 127.0.0.1'i dinler; bu başlığı tünel yazar
    const ip = req.headers['cf-connecting-ip'] || req.socket.remoteAddress;
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (c) => {
      body += c;
      if (body.length > MAX_BODY) { send(413, { error: 'big' }); req.destroy(); }
    });
    req.on('end', () => {
      if (res.writableEnded) return;
      let b;
      try { b = JSON.parse(body); } catch { return send(400, { error: 'bad' }); }
      if (!b || typeof b !== 'object') return send(400, { error: 'bad' });
      try { send(...route(b, ip)); } catch (e) { console.error(req.url, e); send(500, { error: 'server' }); }
    });
  });

  /* ---------- Canlı bağlantı ---------- */
  const wss = new WebSocketServer({ server, path: '/v1/ws', maxPayload: 4 * 1024 * 1024 });
  const tell = (ws, msg) => { if (ws.readyState === 1) ws.send(JSON.stringify(msg)); };
  // Hesabın cihazları: çevrimiçi mi, şu an oynatma kabul ediyor mu
  const tellDevices = (uid) => {
    const set = live.get(uid);
    if (!set) return;
    const open = new Map();
    for (const ws of set) if (ws.readyState === 1) open.set(ws.session.id, ws.avail || open.get(ws.session.id) || false);
    const items = db.devices(uid).map((d) => ({ ...d, online: open.has(d.id), avail: !!open.get(d.id) }));
    for (const ws of set) tell(ws, { t: 'devices', items });
  };
  const sendChanges = (ws, cursor) => {
    for (;;) {
      const items = db.changes(ws.session.uid, cursor);
      const more = items.length === 500;
      cursor = items.length ? items.at(-1).seq : cursor;
      tell(ws, { t: 'changes', items, cursor, more });
      if (!more) return;
    }
  };
  const valid = (it) => it && b64(it.k, 64) && Number.isSafeInteger(it.m) && it.m >= 0 && (it.d || typeof it.v === 'string');

  wss.on('connection', (ws) => {
    ws.alive = true;
    const deadline = setTimeout(() => { if (!ws.session) ws.close(4001, 'auth'); }, 10000);
    ws.on('pong', () => { ws.alive = true; });
    ws.on('error', () => {});
    ws.on('close', () => {
      clearTimeout(deadline);
      const set = ws.session && live.get(ws.session.uid);
      if (set) { set.delete(ws); if (!set.size) live.delete(ws.session.uid); else tellDevices(ws.session.uid); }
    });
    ws.on('message', (raw) => {
      let msg;
      try { msg = JSON.parse(raw); } catch { return ws.close(4000, 'bad'); }
      try {
        if (!ws.session) {
          const s = msg?.t === 'hello' && str(msg.token, 64) && db.session(msg.token);
          if (!s) return str(msg?.token, 64) && db.wasRemoved(msg.token) ? ws.close(4003, 'removed') : ws.close(4001, 'auth');
          ws.avail = !!msg.avail;
          ws.session = s;
          if (!live.has(s.uid)) live.set(s.uid, new Set());
          live.get(s.uid).add(ws);
          const { seq, purged } = db.userState(s.uid);
          const cursor = Number.isSafeInteger(msg.cursor) && msg.cursor > 0 ? msg.cursor : 0;
          // reset: sunucu yedekten dönmüş ya da değişmiş; istemci hiçbir şey silmeden yeniden yükler
          const reset = cursor > 0 && (msg.epoch !== db.epoch || cursor > seq);
          const full = !reset && cursor > 0 && cursor < purged;
          tell(ws, { t: 'ready', now: now(), seq, epoch: db.epoch, full, reset });
          sendChanges(ws, reset || full ? 0 : cursor);
          tellDevices(s.uid);
        } else if (msg.t === 'push' && Array.isArray(msg.items) && msg.items.length <= 500 && msg.items.every(valid)) {
          const r = db.push(ws.session.uid, msg.items);
          tell(ws, { t: 'ack', id: msg.id, items: r.ack });
          if (r.accepted.length) {
            for (const o of live.get(ws.session.uid)) if (o !== ws) tell(o, { t: 'changes', items: r.accepted, cursor: r.seq, more: false });
          }
        } else if (msg.t === 'avail') {
          ws.avail = !!msg.on;
          tellDevices(ws.session.uid);
        } else if (msg.t === 'msg' && str(msg.v, 24000)) {
          // Kumanda iletisi: içerik şifreli, saklanmaz. to yoksa hesabın diğer tüm cihazlarına
          let n = 0;
          for (const o of live.get(ws.session.uid)) {
            if (o !== ws && (!msg.to || o.session.id === msg.to)) { tell(o, { t: 'msg', from: ws.session.id, v: msg.v }); n++; }
          }
          if (msg.to && !n) tell(ws, { t: 'gone', to: msg.to });
        } else if (msg.t === 'ping') {
          tell(ws, { t: 'pong', now: now() });
        } else ws.close(4000, 'bad');
      } catch (e) {
        console.error('ws', e);
        ws.close(1011, 'server');
      }
    });
  });
  const beat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.alive) { ws.terminate(); continue; }
      ws.alive = false;
      ws.ping();
      if (ws.session) tell(ws, { t: 'hb' }); // istemci kopan bağlantıyı bununla anlar (arka planda zamanlayıcıları yavaşlar)
    }
    for (const [c, p] of pairs) if (p.until < now()) pairs.delete(c);
    for (const [k, l] of hits) if (!l.length || l.at(-1) < now() - 3600000) hits.delete(k);
  }, 30000);

  return {
    server, db,
    close() {
      clearInterval(beat);
      live.clear(); // kopan bağlantılar kapanmış veritabanından cihaz listesi istemesin
      for (const ws of wss.clients) ws.terminate();
      return new Promise((r) => server.close(() => { db.close(); r(); }));
    },
  };
}

module.exports = { createApp };
