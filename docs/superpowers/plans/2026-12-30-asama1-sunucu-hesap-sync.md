# Aşama 1: Sunucu, hesap ve senkron — uygulama planı

**Goal:** Vision hesabıyla girilen cihazlarda kütüphane ve IPTV bilgisi aynı olsun; ana sayfaya "Son İzlenenler" gelsin.

**Architecture:** `server/` tek Node süreci (HTTP + WebSocket) ve tek SQLite dosyası. İstemcide `Library` ve bugünkü JSON anahtarları aynen kalır; `Store.set` her yazmada farkı kayıtlara çevirir, `Sync` şifreleyip gönderir. Gelen kayıt aynı JSON'a işlenir.

**Tech Stack:** Node 24, `node:sqlite`, `ws`; istemcide WebCrypto, düz `<script>` dosyaları; testler `node --test`.

**Spec:** `docs/superpowers/specs/2026-12-30-hesap-sync-tvde-oynat-design.md`

**Yürütme:** Bu oturumda sırayla. Kullanıcı istemeden commit atılmaz (`main` push'u sürüm yayınlar).

## Global Constraints
- Sunucu şifreyi, IPTV bilgisini ve kayıt içeriğini görmez.
- Hesap başına 20 cihaz, 20.000 kayıt, kayıt başına 16 KB; silinmiş kayıt 90 gün.
- Şifre en az 8 karakter; e-posta yok; kayıt davet koduyla.
- Sunucu yalnızca `127.0.0.1`'e açılır.
- Sunucu adresi (`VISION_SERVER`) boşsa hesap arayüzü hiç görünmez, uygulama bugünkü gibi çalışır.

## Review Focus
- Sunucu yedekten geri dönerse (sıra numarası geriler): cihazlar hiçbir şey silmez, eksikleri yeniden yükler.
- Oturum sunucuda geçersizse: yerel kayıtlar silinmez, yalnızca yeniden giriş istenir.
- Cihaz saati saatlerce yanlışsa: eski değişiklik yeniyi ezmez.
- Kanal, listesinden önce gelirse: kaybolmaz, liste gelince yerine girer.
- Eşitleme sırasında yerel değişiklik olursa: gönderilen eski sürümün onayı yeni değişikliği "gönderildi" saymaz.

## Görev 1: Sunucu
Dosyalar: `server/src/{db,app,index,cli}.js`, `server/test/server.test.js`, `server/{package.json,Dockerfile,compose.yaml,README.md}`

`createApp({ dbPath, now }) → { server, db, close }` · `db.createInvite() → code`

HTTP (POST, JSON gövde, özel başlık yok): `/v1/register`, `/v1/salt`, `/v1/login`, `/v1/recover`, `/v1/recover/finish`, `/v1/password`, `/v1/logout`; `GET /health`.
WS `/v1/ws`: `hello{token,cursor,epoch}` → `ready{now,seq,epoch,full,reset}` + `changes{items,cursor,more}`; `push{id,items:[{k,v,m,d}]}` → `ack{id,items:[{k,seq|reject}]}`; `ping` → `pong{now}`.

- [x] Testler: davetsiz/kullanılmış davetle kayıt reddi · yanlış şifre ve 10 denemeden sonra 429 · bilinmeyen kullanıcıya da salt döner · iki cihaz arasında canlı değişiklik · eski `m` reddedilir ve güncel hali döner · gelecekteki `m` sunucu saatine çekilir · silme yayılır · 90 gün temizliğinden sonra eski imleç `full` alır · imleç sunucudan ilerideyse `reset` · büyük kayıt ve 20.000 sınırı · kurtarma diğer oturumları kapatır · A kullanıcısı B'nin kaydını görmez
- [x] Uygula, testler geçsin; Docker imajı kurulup `/health` yanıt versin

## Görev 2: Şifreleme ve kayıt eşlemesi
Dosyalar: `renderer/js/{config,vault,records}.js`, `test/{vault,records}.test.js`

`Vault.derive(password, salt, iter) → { authKey, wrapKey }` · `Vault.newKey()` · `Vault.wrap/unwrap(wrapKey, key)` · `Vault.open(key) → { id(name), seal(obj), unseal(str) }` · `Vault.recovery() → code`, `Vault.fromRecovery(code) → { authKey, wrapKey }`
`Records.diff(storeKey, prev, next) → [{ name, value|undefined }]` · `Records.apply(storeKey, blob, sub, value) → blob` · `Records.kind(storeKey)`

- [x] Testler: yanlış anahtarla açılmaz · aynı ad her cihazda aynı kimliği verir · kurtarma kodu boşluk/küçük harf toleranslı · her tür için diff→apply eşitliği · liste silme, sıralama, yeniden adlandırma · listesiz kanal bekletilir
- [x] Uygula, testler geçsin

## Görev 3: Sync motoru
Dosyalar: `renderer/js/sync.js`, `renderer/js/library.js`, `test/sync.test.js` (gerçek sunucuya karşı iki sanal cihaz)

`Sync.start()`, `Sync.stop()`, `Sync.flush()`, `Sync.now()`, `Sync.changed(key, prev, next)`, `Sync.status`; olay: `sync-applied`.

- [x] Testler: iki cihaz birleşir, hiçbir şey kaybolmaz · çevrimdışı değişiklik sonra gider · ilk giriş birleştirmesi · Review Focus'taki beş durum · sunucuda düz metin yok
- [x] Uygula, testler geçsin

## Görev 4: Arayüz
Dosyalar: `renderer/index.html`, `renderer/js/{vision-account,app,views,player,live}.js`, `renderer/styles.css`, `PlayerActivity.java` (duraklatmayı bildir)

- [x] Giriş / hesap oluştur / kurtarma ekranları, hesapsız devam; profil menüsünde durum, şifre değiştir, çıkış; Son İzlenenler satırı (30 kayıt, yetişkin filtresine uyar)
- [x] Masaüstü ve TV emülatörü aynı hesapla: birinde izlenen diğerinde görünür

## Görev 5: Ubuntu'da çalıştır
- [x] `~/vision-server`, `127.0.0.1:8791`; yeniden başlatma ve gece yedeği doğrulanır
- [x] Tünel adresi kullanıcıdan gelince `VISION_SERVER` doldurulur, dışarıdan test edilir
