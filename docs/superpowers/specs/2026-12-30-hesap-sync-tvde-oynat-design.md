# Vision hesabı, senkron ve "TV'de oynat"

Durum: onay bekliyor · 2026-12-30

## Amaç

Tek Vision hesabıyla her cihazda aynı kütüphane; telefonda izlenen dizi, YouTube'daki gibi TV'ye gönderilebilsin.

Kullanıcının anlattığı an: "Telefondan Vision'da bir dizi izliyorum, o sırada televizyon açık ve Vision yüklü; diziyi paylaşabileyim. Yöntem YouTube ve diğer platformların yaptığı gibi."

### Hedefler
- Son izlenenler, izlemeye devam et, Listem ve kanal listeleri tüm cihazlarda aynı.
- Telefonda **TV'de oynat** → TV aynı bölümü aynı saniyeden açar, telefon kumanda olur.
- Yeni cihazda IPTV bilgileri tekrar girilmez.
- Tek bağlantılı IPTV aboneliğinde de çalışır.

### Kapsam dışı
- Telefon ekranının görüntü olarak aktarılması; Chromecast, AirPlay.
- Kapalı TV'yi uyandırma: Vision TV'de açık olmalı.
- Birlikte izleme (iki cihazda eşzamanlı oynatma): iki bağlantı gerektirir.
- Bir hesapta birden çok profil veya birden çok IPTV aboneliği.
- Masaüstündeki önizleme → tam ekran yeniden yüklemesi (ayrı iş).

### Olmaması gerekenler
- Sunucu çöktüğünde veya internet kesildiğinde uygulamanın açılmaması ya da oynatmaması.
- Eski kaydın yeniyi ezmesi, silinen kaydın geri gelmesi.
- IPTV şifresinin sunucuda okunabilir olması.
- Hesap açmak istemeyen mevcut kullanıcının dışarıda kalması: hesapsız kullanım bugünkü gibi sürer.

## Yaklaşımlar

| Yol | Değerlendirme |
|---|---|
| **1. Kendi Ubuntu makinemizde küçük sunucu (seçildi)** | Veri bizde, kota yok. Sync ve kumanda tek canlı bağlantıdan. Makine kapalıyken sync ve TV'de oynat durur; yedek ve bakım bizde. |
| 2. Cloudflare Worker + Durable Object | Bakımsız ve hep açık; günlük ücretsiz kota, veri Cloudflare'de. |
| 3. Supabase / Firebase | Giriş ve veritabanı hazır; dış servise bağımlılık, kumandayı yine biz yazarız. |
| 4. Yalnızca ev ağı, sunucusuz | Sync için iki cihaz aynı anda açık olmalı, hesap olmaz. |

Kullanıcı önce 2'yi seçti, sonra verinin kendi makinesinde durmasını istedi.

## Kullanıcının göreceği

**Giriş ekranı** (telefon, bilgisayar): *Vision hesabıyla gir* · *Hesap oluştur* · *Hesapsız devam et* (bugünkü IPTV formu).

**TV'de giriş**:

```
  Vision hesabına bağlan
  Telefonunda: Profil menüsü → Cihaz bağla
        K7M4-P2QX
  Kod 10 dakika geçerli        [Hesapsız devam et]
```

**TV'de oynat**: aynı hesapta açık bir hedef varken oynatıcıda ve içerik sayfasında düğme görünür. Hedef TV'ler ve bilgisayarlardır; telefon yalnızca kumandadır.

```
  ┌──────────────────────────────┐
  │ Salon TV'de oynuyor           │
  │ Dizi adı · 2. Sezon 4. Bölüm │
  │ ━━━━━━━━●────────  18:42/45:10│
  │   ⏮   -10   ❚❚   +10   ⏭     │
  │ [Bu cihazda devam et] [Durdur]│
  └──────────────────────────────┘
```

Kumandadan çıkılınca altta küçük bir "Salon TV'de oynuyor" çubuğu kalır.

**Ana sayfa**: yeni **Son izlenenler** satırı. Bitmiş olanlar dahil son açılan film, dizi ve kanallar (en çok 30). *İzlemeye devam et* yalnızca yarım kalanları gösterir. "Yetişkin içerikleri gizle" açıkken bu içerikler satırda görünmez.

**Profil menüsü**: bağlı cihazlar (yeniden adlandır / çıkar), cihaz bağla, şifre değiştir, eşitleme durumu.

## Hesap ve gizlilik

- Kullanıcı adı + şifre (en az 8 karakter). **E-posta istenmez.**
- Hesap açılırken bir kez **kurtarma kodu** gösterilir. Şifre unutulursa kurtarma koduyla veya girişli başka bir cihazdan yenilenir. İkisi de yoksa hesap verisi geri getirilemez; bu, kayıt sırasında açıkça söylenir.
- Uçtan uca şifreleme: cihazda rastgele bir hesap anahtarı üretilir. Kayıt içerikleri, IPTV bilgileri ve kumanda mesajları bununla şifrelenir (AES-GCM). Kayıt adları HMAC'lenir, çünkü bugünkü anahtarlar IPTV kullanıcı adını içeriyor.
- Şifreden cihazda PBKDF2 ile iki değer türetilir: biri sunucuya giriş kanıtı, diğeri hesap anahtarını saran anahtar. Sunucu şifreyi görmez; ağır hesap da cihazda kalır. Kurtarma kodu aynı anahtarı ikinci kez sarar.
- Sunucunun görebildikleri: kullanıcı adı, cihaz adları, bağlantı zamanları, kayıt sayısı ve boyutu.
- TV eşleştirme: TV geçici bir ECDH anahtar çifti ve kod üretir. Telefon kodu onaylayınca hesap anahtarını TV'nin açık anahtarına şifreleyip gönderir. Kod tek kullanımlık, 10 dakika geçerli.
- Oturum anahtarı ve hesap anahtarı, mevcut şifreli hesap kaydında saklanır (Keychain / DPAPI / Android Keystore). Sunucuda oturum anahtarının yalnızca özeti durur.
- Başarısız girişler hesap başına, kayıtlar IP başına sınırlanır.

## Senkron

Bugün her liste tek parça JSON yazılıyor; iki cihaz birbirini ezer. Eşitleme birimi tek kayıttır:

| Kayıt | İçerik |
|---|---|
| ilerleme | film, dizi ve bölüm başına bir kayıt |
| son izlenen | içerik başına bir kayıt |
| Listem | içerik başına bir kayıt |
| kanal listesi | liste başına ad ve sıra; listedeki her kanal ayrı kayıt |
| ayar | yetişkin filtresi, ses/altyazı dili, kategori düzenlemeleri, son kanal |
| abonelik | IPTV sunucusu, kullanıcı adı, şifre, profil adı |

Ses düzeyi, sessiz ve Discord tercihi cihazda kalır.

- Çakışmada **kaydın son değişikliği kazanır**. Zaman, sunucu saatine göre düzeltilir (TV saatleri yanlış olabilir). Silme de bir kayıttır; 90 gün saklanır.
- Sunucu her değişikliğe artan sıra numarası verir; cihaz "şu numaradan sonrası" diye ister. 90 günden uzun kopuk kalan cihaz tüm listeyi yeniden alır.
- Arayüz her zaman yerel kayıttan okur. Gönderilmemiş değişiklikler diskte kuyrukta bekler.
- İlerleme oynatırken en sık 15 saniyede bir, duraklatma ve kapanışta hemen gönderilir.
- İlk girişte cihazdaki kayıtlar hesapla birleştirilir, hiçbir şey silinmez.
- Çıkışta cihazdaki hesap verisi ve IPTV bilgileri silinir; gönderilmemiş değişiklik varsa önce uyarılır.
- Mevcut `Library` arayüzü korunur; ekran kodu değişmeden altındaki depolama kayıt temelli olur.

## TV'de oynat

1. Telefon içerik kimliğini ve saniyeyi hesap bağlantısından TV'ye yollar. **Yayın adresi gönderilmez**; TV adresi kendi aboneliğinden üretir.
2. Telefon önce kendi yayınını kapatır (tek bağlantı sınırı), sonra TV açar.
3. TV 10 saniyede yanıt vermezse veya açamazsa telefon nedenini gösterir ve "Burada devam et" sunar.
4. TV durumunu her değişiklikte ve 5 saniyede bir yollar; telefon arada süreyi kendisi ilerletir.
5. Komutlar: oynat, duraklat, sar, önceki/sonraki bölüm, kanal değiştir, durdur, bu cihaza al.
6. TV başka bir şey oynatıyorsa yenisi yerine geçer. TV kumandası çalışmaya devam eder. İlerlemeyi TV kaydeder.
7. Telefonun ekranı kapanırsa TV oynamayı sürdürür; telefon açılınca yeniden bağlanıp güncel durumu alır.

Android'de `PlayerActivity` dışarıdan komut alacak (`updatePlayer` genişletilir) ve duraklatma / sarma durumunu bildirecek. Tam ekran açıkken arkadaki WebView'in bağlantıyı koruduğu gerçek akışta test edilecek; korumuyorsa bağlantı yerel tarafa (OkHttp) taşınır.

## Sunucu

- Makine: evdeki Ubuntu 26.04 dizüstü (x86_64, 4 çekirdek, 61 GB boş). Uyku kapalı, incelendiğinde 26 gündür açıktı.
- Depoda `server/`: tek Node.js süreci (HTTP + WebSocket) ve tek SQLite dosyası. Docker Compose ile, makinedeki diğer projelerden ayrı bir klasörde; açılışta ve çökmede kendiliğinden başlar.
- Yalnızca `127.0.0.1`'i dinler. Dışarıya makinede zaten çalışan Cloudflare Tunnel üzerinden, ayrı bir alt alan adıyla açılır; modemde port açılmaz. Tünel panelden yönetildiği için bu adresi kullanıcı ekler.
- Tünelden yalnızca trafik geçer, veri makinede durur. İçerik cihazda şifrelendiğinden tünel de okuyamaz.
- Kayıt **davet koduyla**: adres herkese açık uygulamanın içinde olacağı için yabancılar hesap açamasın. Kod sunucuda tek komutla üretilir.
- Yedek: her gece SQLite kopyası, son 7 gün aynı makinede saklanır. Disk bozulmasına karşı korumaz; cihazlardaki yerel kopyalar kayıtları yeniden yükleyebilir.
- Canlı bağlantıda kimlik ilk mesajda gönderilir, adreste taşınmaz. Bağlantı düzenli yoklanır, koparsa artan aralıkla yeniden kurulur.
- Masaüstünde Electron'un yanıt başlığı ayarı `Authorization` başlıklı isteklere izin vermiyor; HTTP istekleri özel başlık kullanmaz.
- Sınırlar: hesap başına 20 cihaz, 20.000 kayıt, kayıt başına 16 KB.
- Makine kapalıysa uygulama yerel çalışmayı sürdürür, açılınca bekleyen değişiklikler gider.

## Aşamalar

1. **Sunucu, hesap, senkron**, Son izlenenler satırı.
2. **TV'yi kodla bağlama**, cihaz yönetimi.
3. **TV'de oynat** ve kumanda.

Her aşama tek başına kullanılabilir ve ayrı yayınlanabilir.

## Doğrulama

- Sunucu: giriş, birleştirme, silme, eski sıra numarası ve sınırlar için otomatik testler.
- İstemci: eşzamanlı düzenleme, çevrimdışı kuyruk ve yanlış cihaz saati için otomatik testler.
- Uçtan uca: telefon + TV emülatörü ve sahte IPTV sunucusu. TV'ye gönderirken aynı anda ikiden az yayın bağlantısı olduğu istek kaydından doğrulanır.

## Uygulayana bırakılanlar

Mesaj biçimleri, tablo şeması, PBKDF2 tur sayısı (zayıf TV'lerde ölçülerek), görsel ayrıntılar (mevcut mor cam teması), dosya bölümlemesi.

## Kullanıcıdan gerekenler

Yayın aşamasında Cloudflare panelinde tünele bir alt alan adı eklemek.
