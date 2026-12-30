const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { WebSocket } = require('ws');
const { createApp } = require('../src/app');

const K = (c) => c.repeat(43);
async function boot(t) {
  const clock = { t: 1_800_000_000_000 };
  const app = createApp({ dbPath: ':memory:', now: () => clock.t });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const port = app.server.address().port;
  t.after(() => app.close());
  const post = async (url, body, ip = '1.1.1.1') => {
    const r = await fetch(`http://127.0.0.1:${port}${url}`, { method: 'POST', body: JSON.stringify(body), headers: { 'cf-connecting-ip': ip } });
    return { status: r.status, ...(await r.json()) };
  };
  const register = (username, invite = app.db.createInvite()) => post('/v1/register', {
    username, invite, salt: 's'.repeat(22), iter: 210000, authKey: K('a'), wrapPw: K('w'), recAuth: K('r'), wrapRec: K('x'), device: { name: 'Test', kind: 'phone' } });
  const connect = async (token, cursor = 0, epoch = app.db.epoch) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/v1/ws`);
    const queue = [], waiters = [];
    const devs = [];
    ws.on('message', (m) => { const v = JSON.parse(m); if (v.t === 'devices') { devs.push(v.items); return; } waiters.length ? waiters.shift()(v) : queue.push(v); });
    const closed = new Promise((r) => ws.on('close', (code) => r(code)));
    await new Promise((r) => ws.on('open', r));
    ws.send(JSON.stringify({ t: 'hello', token, cursor, epoch }));
    const next = () => (queue.length ? Promise.resolve(queue.shift()) : new Promise((r) => waiters.push(r)));
    let id = 0;
    return { ws, next, closed, devs, push: async (...items) => { ws.send(JSON.stringify({ t: 'push', id: ++id, items })); return next(); } };
  };
  const ready = async (...a) => { const c = await connect(...a); return { c, ready: await c.next(), first: await c.next() }; };
  return { app, clock, post, register, connect, ready };
}

test('kayıt yalnızca kullanılmamış davetle', async (t) => {
  const s = await boot(t);
  assert.equal((await s.register('ali', 'YOK')).error, 'invite');
  const code = s.app.db.createInvite();
  assert.equal((await s.register('ali', code)).status, 200);
  assert.equal((await s.register('veli', code)).error, 'invite');
  assert.equal((await s.register('ali')).error, 'taken');
});

test('giriş, salt ve deneme sınırı', async (t) => {
  const s = await boot(t);
  await s.register('ali');
  assert.equal((await s.post('/v1/salt', { username: 'ali' })).salt, 's'.repeat(22));
  const a = await s.post('/v1/salt', { username: 'yokki' }), b = await s.post('/v1/salt', { username: 'yokki' });
  assert.equal(a.salt.length, 22); assert.equal(a.salt, b.salt); assert.equal(a.iter, 210000);
  const ok = await s.post('/v1/login', { username: 'ali', authKey: K('a') });
  assert.equal(ok.wrapPw, K('w')); assert.ok(ok.token);
  for (let i = 0; i < 10; i++) assert.equal((await s.post('/v1/login', { username: 'ali', authKey: K('b') })).status, 401);
  assert.equal((await s.post('/v1/login', { username: 'ali', authKey: K('a') })).status, 429);
  assert.equal((await s.post('/v1/login', { username: 'ali', authKey: K('a') }, '2.2.2.2')).status, 200);
  s.clock.t += 16 * 60000;
  assert.equal((await s.post('/v1/login', { username: 'ali', authKey: K('a') })).status, 200);
});

test('değişiklik diğer cihaza canlı gider, kullanıcılar ayrıdır', async (t) => {
  const s = await boot(t);
  const { token } = await s.register('ali');
  const other = await s.register('veli');
  const A = await s.ready(token), B = await s.ready(token), C = await s.ready(other.token);
  const ack = await A.c.push({ k: 'k1', v: 'deger', m: 100 });
  assert.deepEqual(ack.items, [{ k: 'k1', seq: 1 }]);
  const got = await B.c.next();
  assert.deepEqual(got.items, [{ k: 'k1', v: 'deger', m: 100, d: 0, seq: 1 }]);
  C.c.ws.send(JSON.stringify({ t: 'ping' }));
  assert.equal((await C.c.next()).t, 'pong');
  assert.deepEqual((await s.ready(other.token)).first.items, []);
});

test('son değişiklik kazanır, gelecek zaman kırpılır, silme yayılır', async (t) => {
  const s = await boot(t);
  const { token } = await s.register('ali');
  const { c } = await s.ready(token);
  await c.push({ k: 'k', v: 'yeni', m: 200 });
  const old = await c.push({ k: 'k', v: 'eski', m: 150 });
  assert.equal(old.items[0].reject, 'old'); assert.equal(old.items[0].cur.v, 'yeni');
  assert.equal((await c.push({ k: 'k', v: 'yeni', m: 200 })).items[0].seq, 1);
  await c.push({ k: 'f', v: 'x', m: s.clock.t + 9e9 });
  await c.push({ k: 'k', d: 1, m: 300 });
  const items = (await s.ready(token)).first.items;
  assert.equal(items.find((i) => i.k === 'f').m, s.clock.t);
  assert.deepEqual(items.find((i) => i.k === 'k'), { k: 'k', v: null, m: 300, d: 1, seq: 3 });
});

test('temizlik sonrası eski imleç full, geri dönmüş sunucu reset alır', async (t) => {
  const s = await boot(t);
  const { token } = await s.register('ali');
  const { c } = await s.ready(token);
  await c.push({ k: 'a', v: '1', m: 1 }); await c.push({ k: 'b', v: '1', m: 1 }); await c.push({ k: 'b', d: 1, m: 2 }); await c.push({ k: 'c', v: '1', m: 1 });
  s.clock.t += 91 * 86400000;
  s.app.db.purge();
  const eski = await s.ready(token, 2);
  assert.equal(eski.ready.full, true); assert.deepEqual(eski.first.items.map((i) => i.k), ['a', 'c']);
  assert.equal((await s.ready(token, 3)).ready.full, false);
  const ileri = await s.ready(token, 99);
  assert.equal(ileri.ready.reset, true); assert.equal(ileri.first.items.length, 2);
  assert.equal((await s.ready(token, 2, 'baska')).ready.reset, true);
});

test('sınırlar: kayıt boyutu, kayıt sayısı, cihaz sayısı, büyük sayfa', async (t) => {
  const s = await boot(t);
  const { token } = await s.register('ali');
  const { c } = await s.ready(token);
  assert.equal((await c.push({ k: 'k', v: 'x'.repeat(22001), m: 1 })).items[0].reject, 'size');
  const uid = s.app.db.session(token).uid;
  const many = Array.from({ length: 20000 }, (_, i) => ({ k: `n${i}`, v: 'x', m: 1 }));
  s.app.db.push(uid, many);
  assert.equal((await c.push({ k: 'yeni', v: 'x', m: 1 })).items[0].reject, 'full');
  assert.ok((await c.push({ k: 'n5', v: 'y', m: 2 })).items[0].seq);
  const r = await s.connect(token); await r.next();
  let n = 0, m; do { m = await r.next(); n += m.items.length; } while (m.more);
  assert.equal(n, 20000);
  for (let i = 0; i < 25; i++) { s.clock.t += 1000; s.app.db.login('ali', K('a'), { name: 'd', kind: 'tv' }); }
  assert.equal(s.app.db.sql.prepare('SELECT COUNT(*) n FROM devices').get().n, 20);
});

test('kurtarma şifreyi değiştirir ve diğer oturumları kapatır', async (t) => {
  const s = await boot(t);
  const { token } = await s.register('ali');
  const { c } = await s.ready(token);
  assert.equal((await s.post('/v1/recover', { username: 'ali', recAuth: K('z') })).status, 401);
  assert.equal((await s.post('/v1/recover', { username: 'ali', recAuth: K('r') })).wrapRec, K('x'));
  const fin = await s.post('/v1/recover/finish', { username: 'ali', recAuth: K('r'), salt: 'n'.repeat(22), iter: 210000, authKey: K('n'), wrapPw: K('p') });
  assert.ok(fin.token); assert.equal(await c.closed, 4001);
  assert.equal((await s.post('/v1/login', { username: 'ali', authKey: K('a') })).status, 401);
  assert.equal((await s.post('/v1/login', { username: 'ali', authKey: K('n') })).status, 200);
});

test('çıkış oturumu öldürür; geçersiz istekler reddedilir', async (t) => {
  const s = await boot(t);
  const { token } = await s.register('ali');
  await s.post('/v1/logout', { token });
  assert.equal(await (await s.connect(token)).closed, 4001);
  assert.equal((await s.post('/v1/register', { username: 'A B' })).status, 400);
  assert.equal((await s.post('/v1/password', { token: 'x' })).status, 401);
  assert.equal((await s.post('/toString', {})).status, 404);
});

test('yedek alınır ve son 7 tanesi kalır', async (t) => {
  const s = await boot(t);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vz-'));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  for (let i = 0; i < 9; i++) { s.app.db.backup(dir); s.clock.t += 86400000; }
  assert.equal(fs.readdirSync(dir).length, 7);
});

const PUB = 'P'.repeat(87);
const tick = () => new Promise((r) => setTimeout(r, 30));

test('eşleştirme: kod tek kullanımlık, 10 dakika geçerli, gizli anahtar ister', async (t) => {
  const s = await boot(t);
  const { token } = await s.register('ali');
  const p = await s.post('/v1/pair/start', { pub: PUB, device: { name: 'Salon TV', kind: 'tv' } });
  assert.match(p.code, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  assert.equal((await s.post('/v1/pair/poll', { code: p.code, secret: p.secret })).wait, true);
  assert.equal((await s.post('/v1/pair/poll', { code: p.code, secret: 'x' })).status, 404);
  assert.equal((await s.post('/v1/pair/look', { token: 'yok', code: p.code })).status, 401);
  assert.deepEqual((await s.post('/v1/pair/look', { token, code: p.code })).device, { name: 'Salon TV', kind: 'tv' });
  const ok = { token, code: p.code, pub: PUB, epk: PUB, box: K('b') };
  assert.equal((await s.post('/v1/pair/approve', { ...ok, pub: 'Q'.repeat(87) })).status, 404);
  assert.equal((await s.post('/v1/pair/approve', ok)).status, 200);
  assert.equal((await s.post('/v1/pair/approve', ok)).status, 404);
  const r = await s.post('/v1/pair/poll', { code: p.code, secret: p.secret });
  assert.equal(r.username, 'ali'); assert.equal(r.box, K('b')); assert.ok((await s.ready(r.token)).ready);
  assert.equal((await s.post('/v1/pair/poll', { code: p.code, secret: p.secret })).status, 404);
  const old = await s.post('/v1/pair/start', { pub: PUB });
  s.clock.t += 11 * 60000;
  assert.equal((await s.post('/v1/pair/look', { token, code: old.code })).status, 404);
  for (let i = 0; i < 9; i++) await s.post('/v1/pair/look', { token, code: 'AAAA-AAAA' });
  assert.equal((await s.post('/v1/pair/look', { token, code: 'AAAA-AAAA' })).status, 429);
});

test('cihazlar: liste, uygunluk, ad değiştirme, çıkarma', async (t) => {
  const s = await boot(t);
  const { token, deviceId } = await s.register('ali');
  const b = await s.post('/v1/login', { username: 'ali', authKey: K('a'), device: { name: 'TV', kind: 'tv' } });
  const veli = await s.register('veli');
  const A = await s.ready(token), B = await s.ready(b.token);
  B.c.ws.send(JSON.stringify({ t: 'avail', on: true })); await tick();
  const tv = A.c.devs.at(-1).find((d) => d.id === b.deviceId);
  assert.equal(tv.online, true); assert.equal(tv.avail, true); assert.equal(tv.kind, 'tv');
  assert.equal((await s.post('/v1/device/rename', { token: veli.token, id: b.deviceId, name: 'X' })).status, 400);
  assert.equal((await s.post('/v1/device/remove', { token: veli.token, id: b.deviceId })).status, 400);
  await s.post('/v1/device/rename', { token, id: b.deviceId, name: ' Salon ' }); await tick();
  assert.equal(A.c.devs.at(-1).find((d) => d.id === b.deviceId).name, 'Salon');
  assert.equal((await s.post('/v1/device/remove', { token, id: deviceId })).status, 400);
  await s.post('/v1/device/remove', { token, id: b.deviceId });
  assert.equal(await B.c.closed, 4003); await tick();
  assert.equal(A.c.devs.at(-1).length, 1);
  assert.equal(await (await s.connect(b.token)).closed, 4003);
});

test('kumanda iletisi yalnızca aynı hesaba gider', async (t) => {
  const s = await boot(t);
  const { token, deviceId } = await s.register('ali');
  const b = await s.post('/v1/login', { username: 'ali', authKey: K('a') });
  const veli = await s.register('veli');
  const A = await s.ready(token), B = await s.ready(b.token), C = await s.ready(veli.token);
  A.c.ws.send(JSON.stringify({ t: 'msg', to: b.deviceId, v: 'gizli' }));
  assert.deepEqual(await B.c.next(), { t: 'msg', from: deviceId, v: 'gizli' });
  B.c.ws.send(JSON.stringify({ t: 'msg', v: 'herkese' }));
  assert.equal((await A.c.next()).v, 'herkese');
  C.c.ws.send(JSON.stringify({ t: 'msg', to: b.deviceId, v: 'x' }));
  assert.deepEqual(await C.c.next(), { t: 'gone', to: b.deviceId });
});
