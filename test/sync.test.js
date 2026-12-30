const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, until, settled } = require('./helpers');

const PW = 'cok-gizli-sifre';
const movie = (id) => ({ type: 'movie', id, name: `Film ${id}`, icon: '' });
const chan = (id) => ({ type: 'live', id, name: `Kanal ${id}` });
const IPTV = { profile: 'Salon', server: 'http://tv.example:8080', username: 'kisi', password: 'iptv-sifresi' };
const start = async (s, d, name = 'ali') => d.Vision.register({ username: name, password: PW, invite: s.app.db.createInvite() });
const join = (d, name = 'ali') => d.Vision.login({ username: name, password: PW });

test('ilk giriş birleştirir, IPTV bilgisi taşınır, sunucuda düz metin yoktur', async (t) => {
  const s = await boot(t);
  const A = s.dev(), B = s.dev();
  await A.AccountStore.save(IPTV);
  A.Library.toggleFav(movie(1)); A.Library.saveProgress('movie:1', { ...movie(1), pos: 100, dur: 1000 });
  const la = A.Library.createChList('Spor'); A.Library.toggleInChList(la.id, chan(5));
  A.Settings.hideAdult = false;
  B.Library.toggleFav(movie(2)); B.Library.createChList('Haber');
  await start(s, A); await settled(A);
  let got; B.document.addEventListener('vision-account', (e) => { got = e.detail; });
  await join(B); await settled(A, B);
  for (const d of [A, B]) {
    assert.deepEqual(d.Library.favList().map((x) => x.id).sort(), [1, 2]);
    assert.deepEqual(d.Library.chLists().map((l) => l.name).sort(), ['Haber', 'Spor']);
    assert.equal(d.Library.chList(la.id).items[0].name, 'Kanal 5');
    assert.equal(d.Library.getProgress('movie:1').pos, 100);
    assert.equal(d.Settings.hideAdult, false);
  }
  assert.deepEqual(got, IPTV); assert.deepEqual(await B.AccountStore.load(), IPTV);
  const dump = JSON.stringify(['users', 'devices', 'records'].map((x) => s.app.db.sql.prepare(`SELECT * FROM ${x}`).all()));
  for (const x of ['kisi', 'iptv-sifresi', 'Film', 'Kanal', 'tv.example', PW, A.Sync.session.key, A.Sync.session.token]) assert.ok(!dump.includes(x), x);
});

test('canlı eşitleme: ekleme, silme, liste işlemleri', async (t) => {
  const s = await boot(t);
  const A = s.dev(), B = s.dev();
  await start(s, A); await join(B); await settled(A, B);
  A.Library.toggleFav(movie(1));
  await until(() => B.Library.isFav(movie(1)), 'favori');
  B.Library.toggleFav(movie(1));
  await until(() => !A.Library.isFav(movie(1)), 'silme');
  const x = A.Library.createChList('X'), y = A.Library.createChList('Y'); A.Library.toggleInChList(x.id, chan(1));
  await until(() => B.Library.isChFav(chan(1)) && B.Library.chLists().length === 2, 'liste');
  B.Library.moveChList(y.id, -1); B.Library.renameChList(x.id, 'Z');
  await until(() => A.Library.chLists().map((l) => l.name).join() === 'Y,Z', 'sıra');
  B.Library.deleteChList(x.id);
  await until(() => A.Library.chLists().length === 1 && !A.Library.isChFav(chan(1)), 'liste silme');
});

test('çevrimdışı değişiklikler ezilmeden birleşir ve yeniden açılışta kaybolmaz', async (t) => {
  const s = await boot(t);
  const A = s.dev(), B = s.dev();
  await start(s, A); await join(B); await settled(A, B);
  const l = A.Library.createChList('Ortak');
  await until(() => B.Library.chList(l.id), 'liste');
  A.offline(); B.offline();
  await until(() => A.Sync.status === 'offline' && B.Sync.status === 'offline', 'kopma');
  A.Library.toggleInChList(l.id, chan(1)); B.Library.toggleInChList(l.id, chan(2));
  A.Library.saveProgress('movie:7', { ...movie(7), pos: 50, dur: 100 });
  await new Promise((r) => setTimeout(r, 5));
  B.Library.saveProgress('movie:7', { ...movie(7), pos: 80, dur: 100 });
  A.Sync.stop(); // uygulama kapandı, aynı diskle yeniden açıldı
  const A2 = s.dev({ disk: A.disk });
  B.back(); await A2.Sync.start(); await settled(A2, B);
  await until(() => A2.Library.chFavIds().size === 2 && B.Library.chFavIds().size === 2, 'iki kanal');
  assert.equal(A2.Library.getProgress('movie:7').pos, 80); assert.equal(B.Library.getProgress('movie:7').pos, 80);
});

test('saati yanlış cihaz yeniyi ezmez', async (t) => {
  const s = await boot(t);
  const A = s.dev(), TV = s.dev({ skew: 5 * 3600000 });
  await start(s, A); await join(TV); await settled(A, TV);
  TV.Library.saveProgress('movie:1', { ...movie(1), pos: 10, dur: 100 }); TV.Sync.flush();
  await until(() => A.Library.getProgress('movie:1')?.pos === 10, 'tv kaydı');
  await new Promise((r) => setTimeout(r, 30));
  A.Library.saveProgress('movie:1', { ...movie(1), pos: 60, dur: 100 }); A.Sync.flush();
  await until(() => TV.Library.getProgress('movie:1').pos === 60, 'telefon kaydı');
  assert.ok(Math.abs(TV.Library.getProgress('movie:1').t - Date.now()) < 5000);
});

test('sunucu yedekten dönerse hiçbir şey silinmez, eksikler yeniden yüklenir', async (t) => {
  const s = await boot(t);
  const A = s.dev();
  await start(s, A); A.Library.toggleFav(movie(1)); A.Library.toggleFav(movie(2)); await settled(A);
  A.offline();
  s.app.db.sql.exec('DELETE FROM records; UPDATE users SET seq = 0');
  await until(() => A.Sync.status === 'offline'); A.back(); await settled(A);
  assert.equal(A.Library.favList().length, 2);
  const B = s.dev(); await join(B); await settled(B);
  assert.equal(B.Library.favList().length, 2);
});

test('90 günden uzun kopuk cihaz silinenleri geri getirmez', async (t) => {
  const s = await boot(t);
  const A = s.dev(), B = s.dev();
  await start(s, A); A.Library.toggleFav(movie(1)); A.Library.toggleFav(movie(2)); await join(B); await settled(A, B);
  B.offline(); await until(() => B.Sync.status === 'offline');
  B.Library.toggleFav(movie(3));
  A.Library.toggleFav(movie(1)); await settled(A);
  s.app.db.sql.exec('UPDATE records SET at = 0'); s.app.db.purge();
  B.back(); await settled(A, B);
  await until(() => A.Library.favList().length === 2, 'yeni kayıt');
  for (const d of [A, B]) assert.deepEqual(d.Library.favList().map((x) => x.id).sort(), [2, 3]);
});

test('geçersiz oturum yerel kaydı silmez; çıkış siler', async (t) => {
  const s = await boot(t);
  const A = s.dev(), B = s.dev();
  const code = await start(s, A); A.Library.toggleFav(movie(1)); A.Store.set('volume', 0.5); await join(B); await settled(A, B);
  let expired = false; A.document.addEventListener('vision-expired', () => { expired = true; });
  await B.Vision.recover({ username: 'ALI', code: code.toLowerCase(), password: 'yeni-sifre-1' });
  await until(() => expired, 'oturum kapanması');
  assert.equal(A.Library.favList().length, 1); assert.equal(await A.AccountStore.vision(), null);
  await assert.rejects(join(A), { code: 'credentials' });
  await A.Vision.login({ username: 'ali', password: 'yeni-sifre-1' }); await settled(A);
  await A.Vision.changePassword('ucuncu-sifre');
  await A.Sync.signOut();
  assert.equal(A.Library.favList().length, 0); assert.equal(A.Store.get('volume'), 0.5); assert.equal(await A.AccountStore.load(), null);
  assert.equal(B.Library.favList().length, 1);
  await A.Vision.login({ username: 'ali', password: 'ucuncu-sifre' }); await settled(A);
  assert.equal(A.Library.favList().length, 1);
});

test('gönderim sırasında değişen kayıt yeniden gönderilir', async (t) => {
  const s = await boot(t);
  const A = s.dev(), B = s.dev();
  await start(s, A); await join(B); await settled(A, B);
  for (let i = 1; i <= 30; i++) { A.Library.saveProgress('movie:1', { ...movie(1), pos: i, dur: 100 }); A.Sync.flush(); await new Promise((r) => setTimeout(r, 1)); }
  A.Sync.flush(); await until(() => { A.Sync.flush(); return B.Library.getProgress('movie:1')?.pos === 30; }, 'son değer');
});

test('listesinden önce gelen kanal kaybolmaz', async (t) => {
  const s = await boot(t);
  const A = s.dev();
  await start(s, A); await settled(A);
  const l = A.Library.createChList('İlk'); A.Library.toggleInChList(l.id, chan(4)); await settled(A);
  A.Library.renameChList(l.id, 'Son'); await settled(A);
  const B = s.dev(); await join(B); await settled(B);
  assert.equal(B.Library.chLists()[0].name, 'Son'); assert.equal(B.Library.chLists()[0].items.length, 1);
  assert.deepEqual(B.Sync.orphans, {});
});

test('son izlenenler: 30 kayıt, yeniden açılan öne geçer', async (t) => {
  const s = await boot(t);
  const A = s.dev({ skew: 0 });
  for (let i = 0; i < 35; i++) { A.box.skew = i * 1000; A.Library.addRecent(movie(i)); }
  A.box.skew = 99000; A.Library.addRecent(movie(20));
  assert.equal(A.Library.recentList().length, 30); assert.equal(A.Library.recentList()[0].id, 20);
});

test('kodla bağlanan TV hesabı alır; çıkarılınca verisi silinir', async (t) => {
  const s = await boot(t);
  const A = s.dev(), TV = s.dev();
  await start(s, A); A.Library.toggleFav(movie(1)); await settled(A);
  TV.Vision.pollMs = 20;
  let code; const wait = TV.Vision.pairWait((c) => { code = c; }, () => false);
  await until(() => code, 'kod');
  const typed = code.toLowerCase().replace('-', ' ');
  await assert.rejects(A.Vision.pairLook('AAAA-AAAA'), { code: 'code' });
  await A.Vision.pairApprove(typed, (await A.Vision.pairLook(typed)).pub);
  assert.equal(await wait, true); await settled(TV);
  assert.equal(TV.Library.favList().length, 1); assert.equal(TV.Sync.session.key, A.Sync.session.key);
  await until(() => A.Sync.devices.length === 2, 'cihaz listesi');
  let gone = false; TV.document.addEventListener('vision-removed', () => { gone = true; });
  await A.Vision.removeDevice(TV.Sync.session.deviceId);
  await until(() => gone, 'çıkarma'); assert.equal(TV.Library.favList().length, 0); assert.equal(await TV.AccountStore.vision(), null);
});

test('kumanda iletileri sırayla ve şifreli gider, eskisi alınmaz', async (t) => {
  const s = await boot(t);
  const A = s.dev(), B = s.dev();
  await start(s, A); await join(B); await settled(A, B);
  const got = []; B.document.addEventListener('vision-message', (e) => got.push(e.detail));
  for (let i = 0; i < 20; i++) A.Sync.send({ c: 'cmd', i }, B.Sync.session.deviceId);
  await until(() => got.length === 20, 'iletiler'); assert.deepEqual(got.map((x) => x.i), [...Array(20).keys()]);
  A.box.skew = -60000; await A.Sync.send({ c: 'eski' }, B.Sync.session.deviceId); A.box.skew = 0; await A.Sync.send({ c: 'yeni' }, B.Sync.session.deviceId);
  await until(() => got.at(-1).c === 'yeni', 'yeni'); assert.ok(!got.some((x) => x.c === 'eski'));
});

test('bağlantı kurulurken değişen müsaitlik kaybolmaz', async (t) => {
  const s = await boot(t);
  const A = s.dev(), B = s.dev();
  await start(s, A); await join(B); await settled(A, B);
  B.Sync.ws.close();
  await until(() => B.Sync.status !== 'online', 'koptu');
  B.Sync.connect();
  const ws = B.Sync.ws, send = ws.send.bind(ws);
  let during;
  ws.send = (m) => { send(m); if (m.includes('"hello"')) { during = B.Sync.status; B.Sync.setAvail(true); } }; // selam gitti, onay gelmedi
  await until(() => A.Sync.devices.find((d) => d.id === B.Sync.session.deviceId)?.avail, 'müsait göründü');
  assert.notEqual(during, 'online');
});
