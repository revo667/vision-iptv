# Vision hesap sunucusu

Hesaplar, oturumlar ve uçtan uca şifreli kayıtlar. Tek Node süreci, tek SQLite dosyası.

```bash
docker compose up -d --build                          # kur / güncelle
docker compose exec server node src/cli.js invite     # davet kodu üret (tek kullanımlık)
docker compose exec server node src/cli.js backup     # elle yedek al
docker compose logs -f
npm test                                              # testler (geliştirme makinesinde)
```

- Yalnızca `127.0.0.1:8791` dinlenir. Dışarıya Cloudflare Tunnel ile açılır: Public Hostname → `http://localhost:8791`.
- Adres, uygulamada `renderer/js/config.js` içindeki `VISION_SERVER` değeridir.
- Her gece 04:00'te `/data/backups` altına yedek alınır, son 7 tanesi saklanır.

Yedekten dönme: `docker compose down`, birimdeki `vision.db*` dosyalarını yedekle değiştir, `docker compose up -d`.
Cihazlar bunu fark eder ve eksik kayıtları kendileri yeniden yükler.
