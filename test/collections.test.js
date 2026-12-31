const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { device } = require('./helpers');

function catalog(d, series = []) {
  const src = ['util', 'views'].map((f) => fs.readFileSync(path.join(__dirname, '../renderer/js', f + '.js'), 'utf8')).join('\n');
  const Catalog = {
    categories: async () => [{ id: '9', adult: true }],
    kindOf: (type, id) => id === 8 ? 'series' : type,
    pageCategories: async () => [{ type: 'series', id: '2', name: 'TR • ÇARŞAMBA' }],
    all: async () => series,
  };
  return new Function('document', 'Library', 'Settings', 'Store', 'Catalog', 'App', 'getItem', 'reg', src + '\nreturn Views;')(
    d.document, d.Library, d.Settings, d.Store, Catalog, {}, () => null, (x) => x);
}

test('kayıtlı kullanıcılar yeniden açılır, yalnızca etkin giriş eşitlenir', async () => {
  const d = device();
  const a = { profile: 'A', server: 'https://test.invalid', username: 'a', password: 'a' };
  const b = { ...a, profile: 'B', username: 'b' };
  await d.AccountStore.save(a);
  await d.AccountStore.saveVision({ token: 'test' });
  await d.AccountStore.save(b);
  const { AccountStore } = device({ disk: d.disk });
  assert.deepEqual(await AccountStore.load(), b);
  assert.deepEqual((await AccountStore.raw()).others, [a]);
  await AccountStore.save({ ...a, password: 'new' });
  assert.deepEqual((await AccountStore.raw()).others, [b]);
  await AccountStore.forget(b);
  assert.deepEqual((await AccountStore.raw()).others, []);
  assert.equal((await AccountStore.load()).password, 'new');
  assert.equal((await AccountStore.vision()).token, 'test');
});

test('canlıda 15, film ve dizide 10, ana sayfada tüm kayıtlar, tekrarlar ve gizli içerikler hariç', async () => {
  const d = device();
  const views = catalog(d);
  for (const type of ['series', 'movie', 'live']) {
    for (let id = 1; id <= 40; id++) {
      d.box.skew += 1000;
      d.Library.addRecent({ type, id, name: type, cat: id === 40 ? 9 : 1 });
    }
  }
  d.box.skew += 1000;
  d.Library.addRecent({ type: 'movie', id: 33, name: 'film' });
  const home = await views.recents();
  assert.equal(home.length, 87);
  assert.equal(home[0].id, 33);
  for (const type of ['series', 'movie', 'live']) {
    const list = await views.recents(type);
    assert.equal(new Set(list.map((x) => x.id)).size, type === 'live' ? 15 : 10);
    assert.equal(list[0].id, type === 'movie' ? 33 : 39);
    assert.ok(list.every((x) => x.type === type && x.id !== 40));
  }
});

test('son 50 ve yayın günleri, elle seçilen gün öncelikli', async () => {
  const d = device();
  const list = Array.from({ length: 60 }, (_, id) => ({ type: 'series', id, added: id, name: 'Dizi', cat: 1 }));
  list[0].name = 'Uzak Şehir';
  list[1].airDay = 'Sunday';
  list[2].cat = 2;
  const views = catalog(d, list);
  const latest = await views.collection('series', 'latest');
  assert.equal(latest.length, 50);
  assert.equal(latest[0].id, 59);
  assert.equal((await views.collection('series', '0'))[0].id, 0);
  assert.equal((await views.collection('series', '6'))[0].id, 1);
  assert.equal((await views.collection('series', '2'))[0].id, 2);
  d.Store.set(d.Library.k('airDays'), { 'series:0': 4 });
  assert.equal((await views.collection('series', '0')).length, 0);
  assert.equal((await views.collection('series', '4'))[0].id, 0);
});

test('son kanal hemen kaydedilir ve tekrar açıldığında tek kez en üstte yer alır', async () => {
  const d = device();
  const views = catalog(d);
  for (const id of [1, 2, 1]) {
    d.box.skew += 1000;
    d.Library.setLastChannel({ id, name: 'Kanal ' + id, cat: '1' });
  }
  assert.deepEqual((await views.recents('live')).map((x) => x.id), [1, 2]);
  assert.equal((await views.recents())[0].id, 1);
  d.Store.set(d.Library.k('lastChannel'), { id: 2, name: 'Kanal 2', cat: 'all' });
  assert.deepEqual((await views.recents('live')).map((x) => x.id), [2, 1]);
});

test('günün önerisi güncel, görselli ve izlenmemiş içerikleri önceliklendirir', () => {
  const d = device();
  const views = catalog(d);
  const today = new Date(2026, 11, 31);
  const film = { type: 'movie', id: 1, name: 'Film', year: 2026, rating: 8, icon: 'a' };
  const series = { ...film, type: 'series', year: 2015, rating: 9 };
  const items = [film, series, { ...film, icon: '', rating: 10 }, { ...film, asSeries: true, rating: 10 }];
  assert.equal(views.dailyPick(items, today), film);
  d.Library.addRecent(film);
  assert.equal(views.dailyPick(items, today), series);
  assert.equal(views.dailyPick([], today), null);
});
