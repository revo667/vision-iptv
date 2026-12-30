const test = require('node:test');
const assert = require('node:assert/strict');
const { device } = require('./helpers');
const { Records, Vault } = device();

const replay = (key, from, changes) => {
  let blob = from;
  for (const c of changes) blob = Records.apply(key, blob, c.sub, c.value).blob;
  return blob;
};
const strip = (lists) => lists.map(({ pos, ...l }) => l);
const ch = (id, t) => ({ type: 'live', id, name: `K${id}`, t });

test('eşlenen anahtarlar: port içeren adres, yerel kalan ayarlar', () => {
  assert.equal(Records.kind('a@b.c:8080:favs'), 'map');
  assert.equal(Records.kind('a@b.c:8080:chLists'), 'lists');
  assert.equal(Records.kind('a@b.c:lastChannel'), 'scalar');
  for (const k of ['volume', 'muted', 'discord', 'a@b:catAuto', 'sync:meta', 'account']) assert.equal(Records.kind(k), null);
});

test('map ve scalar: fark uygulanınca aynı sonuç', () => {
  const a = { x: { t: 1 }, y: { t: 2 } }, b = { y: { t: 3 }, z: { t: 4 } };
  const d = Records.diff('s:favs', a, b);
  assert.equal(d.length, 3);
  assert.deepEqual(replay('s:favs', a, d), b);
  assert.deepEqual(Records.diff('s:favs', b, { ...b }), []);
  assert.equal(replay('hideAdult', true, Records.diff('hideAdult', true, false)), false);
});

test('kanal listeleri: ekle, çıkar, adlandır, sırala, sil', () => {
  const a = [{ id: 'l1', name: 'Spor', t: 1, items: [ch(1, 1), ch(2, 2)] }, { id: 'l2', name: 'Haber', t: 2, items: [ch(3, 3)] }, { id: 'l3', name: 'Çocuk', t: 3, items: [] }];
  const cases = [
    [{ ...a[0], name: 'Maç', items: [ch(2, 2), ch(9, 9)] }, a[1], a[2]],
    [a[1], a[0], a[2]],
    [a[2], a[0]],
    [...a, { id: 'l4', name: 'Yeni', t: 5, items: [ch(1, 6)] }],
    [],
  ];
  for (const b of cases) assert.deepEqual(strip(replay('s:chLists', a, Records.diff('s:chLists', a, b))), b);
  assert.deepEqual(Records.diff('s:chLists', a, [{ ...a[0], items: [...a[0].items, ch(7, 7)] }, a[1], a[2]]).map((x) => x.sub), ['I:l1:7']);
});

test('listesi gelmemiş kanal bekletilir', () => {
  assert.equal(Records.apply('s:chLists', [], 'I:l1:5', ch(5, 1)).orphan, true);
  assert.equal(Records.apply('s:chLists', [], 'I:l1:5', undefined).orphan, false);
});

test('şifreleme: yanlış şifre açmaz, kimlik sabit, kurtarma kodu yazıma toleranslı', async () => {
  const key = Vault.newKey(), salt = Vault.newSalt();
  const p = await Vault.derive('doğru şifre', salt, 10000);
  const w = await Vault.wrap(p.wrapKey, key);
  assert.equal(await Vault.unwrap((await Vault.derive('doğru şifre', salt, 10000)).wrapKey, w), key);
  await assert.rejects(Vault.unwrap((await Vault.derive('yanlış', salt, 10000)).wrapKey, w));
  const a = await Vault.open(key), b = await Vault.open(key), c = await Vault.open(Vault.newKey());
  assert.equal(await a.id('x'), await b.id('x'));
  assert.notEqual(await a.id('x'), await c.id('x'));
  assert.deepEqual(await b.unseal(await a.seal({ v: 'çğış' })), { v: 'çğış' });
  await assert.rejects(c.unseal(await a.seal(1)));
  const code = Vault.newRecovery();
  assert.match(code, /^([A-Z2-9]{5}-){4}[A-Z2-9]{5}$/);
  assert.equal((await Vault.fromRecovery(code)).authKey, (await Vault.fromRecovery(` ${code.toLowerCase().replace(/-/g, ' ')} `)).authKey);
});
