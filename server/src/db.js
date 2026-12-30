/* Kalıcı veri: hesaplar, oturumlar, şifreli kayıtlar (tek SQLite dosyası). */
const { DatabaseSync } = require('node:sqlite');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const DAY = 86400000;
const LIMITS = { devices: 20, records: 20000, value: 22000 /* 16 KB'nin base64 hali */, keepDeleted: 90 * DAY };
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const same = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
const CODE = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const randomCode = (n) => Array.from({ length: n }, () => CODE[crypto.randomInt(CODE.length)]).join('');

function openDb(file, now = Date.now) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const sql = new DatabaseSync(file);
  sql.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS invites (code TEXT PRIMARY KEY, created INTEGER NOT NULL, used_by TEXT);
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, salt TEXT NOT NULL, iter INTEGER NOT NULL,
      auth TEXT NOT NULL, wrap_pw TEXT NOT NULL, rec_auth TEXT NOT NULL, wrap_rec TEXT NOT NULL,
      seq INTEGER NOT NULL DEFAULT 0, purged INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS devices (
      id TEXT PRIMARY KEY, uid INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token TEXT NOT NULL UNIQUE, name TEXT NOT NULL, kind TEXT NOT NULL, seen INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS records (
      uid INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      k TEXT NOT NULL, v TEXT, m INTEGER NOT NULL, d INTEGER NOT NULL, seq INTEGER NOT NULL, at INTEGER NOT NULL,
      PRIMARY KEY (uid, k)) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS removed (token TEXT PRIMARY KEY, at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS records_seq ON records (uid, seq);
  `);
  const cache = new Map();
  const q = (s) => cache.get(s) || (cache.set(s, sql.prepare(s)), cache.get(s));
  const tx = (fn) => {
    sql.exec('BEGIN IMMEDIATE');
    try { const r = fn(); sql.exec('COMMIT'); return r; } catch (e) { sql.exec('ROLLBACK'); throw e; }
  };
  const meta = (k, make) => {
    const row = q('SELECT v FROM meta WHERE k = ?').get(k);
    if (row) return row.v;
    const v = make();
    q('INSERT INTO meta VALUES (?, ?)').run(k, v);
    return v;
  };
  const epoch = meta('epoch', () => crypto.randomUUID());
  const pepper = meta('pepper', () => crypto.randomBytes(32).toString('hex'));

  const userByName = (name) => q('SELECT * FROM users WHERE name = ?').get(name);
  const addDevice = (uid, device) => {
    const token = crypto.randomBytes(32).toString('base64url');
    const id = crypto.randomUUID();
    q('INSERT INTO devices VALUES (?, ?, ?, ?, ?, ?)').run(id, uid, sha(token), device.name, device.kind, now());
    // Sınır aşılırsa en uzun süredir görünmeyen cihaz düşer
    q(`DELETE FROM devices WHERE uid = ? AND id <> ? AND id NOT IN
       (SELECT id FROM devices WHERE uid = ? AND id <> ? ORDER BY seen DESC LIMIT ?)`).run(uid, id, uid, id, LIMITS.devices - 1);
    return { token, deviceId: id };
  };

  return {
    sql, epoch, LIMITS,
    createInvite() {
      const code = `${randomCode(4)}-${randomCode(4)}`;
      q('INSERT INTO invites (code, created) VALUES (?, ?)').run(code, now());
      return code;
    },
    // Var olmayan kullanıcı için de tutarlı bir yanıt: adın kayıtlı olup olmadığı anlaşılmasın
    salt(name, defaultIter) {
      const u = userByName(name);
      if (u) return { salt: u.salt, iter: u.iter };
      return { salt: crypto.createHmac('sha256', pepper).update(name).digest().subarray(0, 16).toString('base64url'), iter: defaultIter };
    },
    register(b, device) {
      return tx(() => {
        const inv = q('SELECT * FROM invites WHERE code = ?').get(b.invite);
        if (!inv || inv.used_by) return { error: 'invite' };
        if (userByName(b.username)) return { error: 'taken' };
        const r = q(`INSERT INTO users (name, salt, iter, auth, wrap_pw, rec_auth, wrap_rec, created)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(b.username, b.salt, b.iter, sha(b.authKey), b.wrapPw, sha(b.recAuth), b.wrapRec, now());
        q('UPDATE invites SET used_by = ? WHERE code = ?').run(b.username, b.invite);
        return addDevice(Number(r.lastInsertRowid), device);
      });
    },
    login(name, authKey, device) {
      const u = userByName(name);
      if (!u || !same(u.auth, sha(authKey))) return { error: 'credentials' };
      return tx(() => ({ ...addDevice(u.id, device), wrapPw: u.wrap_pw }));
    },
    recover(name, recAuth) {
      const u = userByName(name);
      if (!u || !same(u.rec_auth, sha(recAuth))) return { error: 'credentials' };
      return { wrapRec: u.wrap_rec };
    },
    recoverFinish(name, recAuth, b, device) {
      const u = userByName(name);
      if (!u || !same(u.rec_auth, sha(recAuth))) return { error: 'credentials' };
      return tx(() => {
        q('UPDATE users SET salt = ?, iter = ?, auth = ?, wrap_pw = ? WHERE id = ?').run(b.salt, b.iter, sha(b.authKey), b.wrapPw, u.id);
        q('DELETE FROM devices WHERE uid = ?').run(u.id);
        return { uid: u.id, ...addDevice(u.id, device) };
      });
    },
    setPassword(uid, b) {
      q('UPDATE users SET salt = ?, iter = ?, auth = ?, wrap_pw = ? WHERE id = ?').run(b.salt, b.iter, sha(b.authKey), b.wrapPw, uid);
    },
    session(token) {
      const d = q('SELECT d.id, d.uid, d.name, d.kind, u.name AS username FROM devices d JOIN users u ON u.id = d.uid WHERE d.token = ?').get(sha(token));
      if (d) q('UPDATE devices SET seen = ? WHERE id = ?').run(now(), d.id);
      return d || null;
    },
    addDevice: (uid, device) => tx(() => addDevice(uid, device)),
    devices(uid) { return q('SELECT id, name, kind, seen FROM devices WHERE uid = ? ORDER BY seen DESC').all(uid); },
    renameDevice(uid, id, name) { return q('UPDATE devices SET name = ? WHERE id = ? AND uid = ?').run(name, id, uid).changes > 0; },
    // Çıkarılan cihaz bir dahaki bağlanışında verisini silsin diye oturumu hatırlanır
    removeDevice(uid, id) {
      return tx(() => {
        const d = q('SELECT token FROM devices WHERE id = ? AND uid = ?').get(id, uid);
        if (!d) return false;
        q('INSERT OR REPLACE INTO removed VALUES (?, ?)').run(d.token, now());
        q('DELETE FROM devices WHERE id = ?').run(id);
        return true;
      });
    },
    wasRemoved(token) { return !!q('SELECT 1 FROM removed WHERE token = ?').get(sha(token)); },
    logout(id) { q('DELETE FROM devices WHERE id = ?').run(id); },
    userState(uid) { return q('SELECT seq, purged FROM users WHERE id = ?').get(uid); },
    changes(uid, after, limit = 500) {
      return q('SELECT k, v, m, d, seq FROM records WHERE uid = ? AND seq > ? ORDER BY seq LIMIT ?').all(uid, after, limit);
    },
    // Son değişiklik kazanır. Reddedilen kayıtta sunucudaki güncel hali döner.
    push(uid, items) {
      return tx(() => {
        const t = now();
        let { seq } = this.userState(uid);
        let count = q('SELECT COUNT(*) AS n FROM records WHERE uid = ?').get(uid).n;
        const ack = [];
        const accepted = [];
        for (const it of items) {
          const d = it.d ? 1 : 0;
          const v = d ? null : it.v;
          if (!d && v.length > LIMITS.value) { ack.push({ k: it.k, reject: 'size' }); continue; }
          const m = Math.min(it.m, t); // saati ileri olan cihaz geleceğe yazamasın
          const cur = q('SELECT k, v, m, d, seq FROM records WHERE uid = ? AND k = ?').get(uid, it.k);
          if (cur && (cur.m > m || (cur.m === m && (cur.v ?? '') >= (v ?? '')))) {
            ack.push(cur.m === m && cur.v === v ? { k: it.k, seq: cur.seq } : { k: it.k, reject: 'old', cur });
            continue;
          }
          if (!cur && count >= LIMITS.records) { ack.push({ k: it.k, reject: 'full' }); continue; }
          if (!cur) count++;
          seq++;
          q(`INSERT INTO records VALUES (?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT (uid, k) DO UPDATE SET v = excluded.v, m = excluded.m, d = excluded.d, seq = excluded.seq, at = excluded.at`)
            .run(uid, it.k, v, m, d, seq, t);
          ack.push({ k: it.k, seq });
          accepted.push({ k: it.k, v, m, d, seq });
        }
        q('UPDATE users SET seq = ? WHERE id = ?').run(seq, uid);
        return { ack, accepted, seq };
      });
    },
    purge() {
      const before = now() - LIMITS.keepDeleted;
      tx(() => {
        for (const r of q('SELECT uid, MAX(seq) AS s FROM records WHERE d = 1 AND at < ? GROUP BY uid').all(before)) {
          q('UPDATE users SET purged = MAX(purged, ?) WHERE id = ?').run(r.s, r.uid);
        }
        q('DELETE FROM records WHERE d = 1 AND at < ?').run(before);
      });
    },
    backup(dir, keep = 7) {
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `vision-${new Date(now()).toISOString().slice(0, 10)}.db`);
      fs.rmSync(file, { force: true });
      sql.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
      const old = fs.readdirSync(dir).filter((f) => /^vision-\d{4}-\d\d-\d\d\.db$/.test(f)).sort().slice(0, -keep);
      for (const f of old) fs.rmSync(path.join(dir, f));
      return file;
    },
    close() { sql.close(); },
  };
}

module.exports = { openDb };
