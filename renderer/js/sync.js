/* Vision hesabı ve senkron.
   Arayüz hep yerel kayıttan okur; değişen kayıtlar "gönderilecek" diye işaretlenir ve bağlantı olunca gider.
   Çakışmada son değişiklik kazanır (zaman sunucu saatine göre). */

const ACCOUNT = '@account'; // IPTV aboneliği (şifreli hesap deposunda durur)

class VisionError extends Error {
  constructor(code) {
    super({
      net: 'Vision sunucusuna ulaşılamıyor. İnternet bağlantını kontrol et ya da biraz sonra dene.',
      credentials: 'Bilgiler hatalı.',
      slow: 'Çok fazla deneme yapıldı. 15 dakika sonra tekrar dene.',
      invite: 'Davet kodu geçersiz ya da daha önce kullanılmış.',
      taken: 'Bu kullanıcı adı alınmış.',
      auth: 'Oturumun kapanmış. Tekrar giriş yap.',
      code: 'Kod bulunamadı ya da süresi doldu. TV’deki koda tekrar bak.',
    }[code] || 'Bir sorun oluştu. Tekrar dene.');
    this.code = code;
  }
}

const Vision = {
  get server() { return String(Store.get('visionServer', '') || VISION_SERVER).replace(/\/+$/, ''); },
  get available() { return !!this.server; },

  async post(path, body) {
    let r, data;
    try {
      // Özel başlık yok: masaüstünde CORS ayarı ek başlıklara izin vermiyor
      r = await fetch(this.server + path, { method: 'POST', body: JSON.stringify(body) });
      data = await r.json();
    } catch { throw new VisionError('net'); }
    if (!r.ok) throw new VisionError(data.error);
    return data;
  },
  name: (v) => String(v || '').trim().toLowerCase(),
  device() {
    const n = window.native;
    const kind = n?.isTv ? 'tv' : n?.platform === 'android' ? 'phone' : 'desktop';
    const os = { darwin: 'Mac', win32: 'Windows bilgisayar' }[n?.os];
    return { kind, name: kind === 'tv' ? 'TV' : kind === 'phone' ? 'Telefon' : os || 'Bilgisayar' };
  },
  async newPassword(password, key) {
    const salt = Vault.newSalt();
    const p = await Vault.derive(password, salt, Vault.ITER);
    return { salt, iter: Vault.ITER, authKey: p.authKey, wrapPw: await Vault.wrap(p.wrapKey, key) };
  },

  // → kurtarma kodu (yalnızca bir kez gösterilir)
  async register({ username, password, invite }) {
    const key = Vault.newKey();
    const code = Vault.newRecovery();
    const rec = await Vault.fromRecovery(code);
    username = this.name(username);
    const r = await this.post('/v1/register', {
      username, invite: String(invite).trim().toUpperCase(), ...(await this.newPassword(password, key)),
      recAuth: rec.authKey, wrapRec: await Vault.wrap(rec.wrapKey, key), device: this.device(),
    });
    await Sync.signIn({ token: r.token, deviceId: r.deviceId, username, key });
    return code;
  },
  async login({ username, password }) {
    username = this.name(username);
    const { salt, iter } = await this.post('/v1/salt', { username });
    const p = await Vault.derive(password, salt, iter);
    const r = await this.post('/v1/login', { username, authKey: p.authKey, device: this.device() });
    await Sync.signIn({ token: r.token, deviceId: r.deviceId, username, key: await Vault.unwrap(p.wrapKey, r.wrapPw) });
  },
  async recover({ username, code, password }) {
    username = this.name(username);
    const rec = await Vault.fromRecovery(code);
    const { wrapRec } = await this.post('/v1/recover', { username, recAuth: rec.authKey });
    const key = await Vault.unwrap(rec.wrapKey, wrapRec);
    const r = await this.post('/v1/recover/finish', { username, recAuth: rec.authKey, ...(await this.newPassword(password, key)), device: this.device() });
    await Sync.signIn({ token: r.token, deviceId: r.deviceId, username, key });
  },
  /* ---------- Cihaz bağlama ---------- */
  // Yeni cihaz (TV): kod al, onaylanınca oturum aç. stop() true dönerse vazgeçilir.
  async pairWait(onCode, stopped) {
    while (!stopped()) {
      const keys = await Vault.pairKeys();
      const p = await this.post('/v1/pair/start', { pub: keys.pub, device: this.device() });
      if (stopped()) return false;
      onCode(p.code);
      const end = Date.now() + (p.ttl - 15) * 1000;
      while (!stopped() && Date.now() < end) {
        await new Promise((r) => setTimeout(r, this.pollMs || 2500));
        let r;
        try { r = await this.post('/v1/pair/poll', { code: p.code, secret: p.secret }); } catch (e) {
          if (e.code === 'net') continue;
          break; // kod düştü: yenisini al
        }
        if (r.wait) continue;
        const key = await Vault.unwrap(await Vault.pairKey(keys.priv, r.epk), r.box);
        await Sync.signIn({ token: r.token, deviceId: r.deviceId, username: r.username, key });
        return true;
      }
    }
    return false;
  },
  normCode: (v) => String(v).toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^(.{4})(.+)$/, '$1-$2'),
  pairLook(code) { return this.post('/v1/pair/look', { token: Sync.session.token, code: this.normCode(code) }); },
  async pairApprove(code, pub) {
    const keys = await Vault.pairKeys();
    const box = await Vault.wrap(await Vault.pairKey(keys.priv, pub), Sync.session.key);
    await this.post('/v1/pair/approve', { token: Sync.session.token, code: this.normCode(code), pub, epk: keys.pub, box });
  },
  renameDevice(id, name) { return this.post('/v1/device/rename', { token: Sync.session.token, id, name }); },
  removeDevice(id) { return this.post('/v1/device/remove', { token: Sync.session.token, id }); },

  async changePassword(password) {
    await this.post('/v1/password', { token: Sync.session.token, ...(await this.newPassword(password, Sync.session.key)) });
  },
};

const Sync = {
  session: null, // { token, deviceId, username, key }
  box: null,
  ws: null,
  status: 'off', // off | connecting | online | offline
  problem: '', // 'full': kayıt sınırı doldu
  meta: {}, // kayıt adı → { m: değişiklik zamanı, s: 1 gönderildi, d: 1 silindi }
  state: {}, // { cursor, epoch, offset }
  orphans: {},
  devices: [], // hesabın cihazları: { id, name, kind, online, avail }
  avail: false, // bu cihaz şu an oynatma kabul ediyor mu
  ids: new Map(), // sunucudaki kimlik → kayıt adı
  inflight: null,
  retry: 0,
  timers: {},

  now() { return Date.now() + (this.state.offset || 0); },

  /* ---------- Oturum ---------- */
  // Uygulama açılışında
  async start() {
    this.state = Store.get('sync:state', {});
    const s = await AccountStore.vision();
    if (!s || !Vision.available) return;
    this.meta = Store.get('sync:meta', {});
    this.orphans = Store.get('sync:orphans', {});
    this.session = s;
    this.box = await Vault.open(s.key);
    for (const n of Object.keys(this.meta)) this.ids.set(await this.box.id(n), n);
    this.connect();
  },

  async signIn(session) {
    this.stop();
    this.box = await Vault.open(session.key);
    this.session = session;
    this.meta = {};
    this.orphans = {};
    this.ids = new Map();
    this.state = { offset: this.state.offset || 0 };
    await AccountStore.saveVision(session);
    // Cihazdaki kayıtlar hesapla birleşir. Zamanı bilinmeyenler (ayarlar) m=0: hesapta varsa hesaptaki geçerli.
    for (const key of Store.keys()) {
      if (!Records.kind(key)) continue;
      const flat = Records.flatten(key, Store.get(key, null));
      for (const [sub, v] of Object.entries(flat)) this.meta[Records.join(key, sub)] = { m: Math.min(+v?.t || 0, Date.now()) };
    }
    if (await AccountStore.load()) this.meta[ACCOUNT] = { m: 0 };
    for (const n of Object.keys(this.meta)) this.ids.set(await this.box.id(n), n);
    this.save();
    await this.connect();
  },

  stop() {
    for (const t of Object.values(this.timers)) clearTimeout(t);
    this.timers = {};
    const ws = this.ws;
    this.ws = null;
    ws?.close();
    this.inflight = null;
    this.devices = [];
    this.setStatus('off');
  },

  // Sunucu oturumu tanımıyor: yerel kayıtlara dokunma, yalnızca yeniden giriş iste
  async expire() {
    this.stop();
    this.session = null;
    await AccountStore.saveVision(null);
    document.dispatchEvent(new CustomEvent('vision-expired'));
  },

  get pending() { return this.session ? Object.values(this.meta).filter((x) => !x.s).length : 0; },

  // Çıkış: hesap verisi bu cihazdan silinir
  async signOut({ removed = false } = {}) {
    const token = !removed && this.session?.token;
    this.stop();
    this.session = null;
    this.box = null;
    this.meta = {};
    this.orphans = {};
    this.state = { offset: this.state.offset || 0 };
    for (const k of Store.keys()) if (Records.kind(k) || k.startsWith('sync:') || k.endsWith(':catAuto') || k.endsWith(':airDays')) Store.remove(k);
    await AccountStore.saveVision(null);
    await AccountStore.save(null);
    if (token) await Vision.post('/v1/logout', { token }).catch(() => {});
  },

  /* ---------- Cihazlar arası ileti (kumanda) ---------- */
  setAvail(on) {
    this.avail = on;
    // Bağlanma sürerken değişirse 'online' olunca gönderilir
    if (this.status !== 'online' || this.sentAvail === on) return;
    this.sentAvail = on;
    this.ws.send(JSON.stringify({ t: 'avail', on }));
  },
  // İletiler şifrelenirken sıraları bozulmasın
  send(payload, to) {
    this.outgoing = (this.outgoing || Promise.resolve()).then(async () => {
      if (this.status !== 'online') return false;
      const ws = this.ws;
      const v = await this.box.seal({ ...payload, at: this.now() });
      if (this.ws !== ws || ws.readyState !== 1) return false;
      ws.send(JSON.stringify({ t: 'msg', to, v }));
      return true;
    }).catch(() => false);
    return this.outgoing;
  },

  save() {
    Store.set('sync:meta', this.meta);
    Store.set('sync:state', this.state);
  },
  setStatus(s) {
    if (this.status === s) return;
    this.status = s;
    document.dispatchEvent(new CustomEvent('sync-status'));
  },

  /* ---------- Yerel değişiklikler ---------- */
  tracks(key) { return !!this.session && !!Records.kind(key); },
  changed(key, prev, next) {
    const list = Records.diff(key, prev, next);
    if (!list.length) return;
    for (const { sub, value } of list) this.mark(Records.join(key, sub), value === undefined);
    Store.set('sync:meta', this.meta);
    this.schedule(key.endsWith(':progress') || key.endsWith(':recents') ? 15000 : 300);
  },
  touchAccount() {
    if (!this.session) return;
    this.mark(ACCOUNT, false);
    Store.set('sync:meta', this.meta);
    this.schedule(300);
  },
  mark(name, deleted) {
    const m = Math.max(this.now(), (this.meta[name]?.m || 0) + 1);
    this.meta[name] = deleted ? { m, d: 1 } : { m };
    if (deleted) delete this.orphans[name];
  },
  schedule(ms) {
    if (!this.session) return;
    const due = Date.now() + ms;
    if (this.timers.push && this.due <= due) return;
    clearTimeout(this.timers.push);
    this.due = due;
    this.timers.push = setTimeout(() => this.flush(), ms);
  },
  async value(name) {
    if (name === ACCOUNT) return (await AccountStore.load()) || undefined;
    if (name in this.orphans) return this.orphans[name];
    const [key, sub] = Records.split(name);
    return Records.flatten(key, Store.get(key, null))[sub];
  },

  // Bekleyen değişiklikleri hemen gönder
  async flush() {
    clearTimeout(this.timers.push);
    this.timers.push = null;
    if (this.status !== 'online' || this.inflight || !this.ws) return;
    const names = Object.keys(this.meta).filter((n) => !this.meta[n].s).slice(0, 200);
    if (!names.length) return;
    const ws = this.ws;
    const flight = { id: `${Date.now()}-${Math.random()}`, sent: new Map() };
    this.inflight = flight;
    const items = [];
    const blobs = new Map();
    for (const name of names) {
      const { m, d } = this.meta[name];
      let v;
      if (!d) {
        const [key, sub] = Records.split(name);
        if (name === ACCOUNT || name in this.orphans) v = await this.value(name);
        else {
          if (!blobs.has(key)) blobs.set(key, Records.flatten(key, Store.get(key, null)));
          v = blobs.get(key)[sub];
        }
      }
      const k = await this.box.id(name);
      this.ids.set(k, name);
      flight.sent.set(k, m);
      items.push(v === undefined ? { k, d: 1, m } : { k, m, v: await this.box.seal({ n: name, v }) });
    }
    if (this.ws !== ws || this.inflight !== flight) return;
    ws.send(JSON.stringify({ t: 'push', id: flight.id, items }));
  },

  /* ---------- Bağlantı ---------- */
  async connect() {
    clearTimeout(this.timers.retry);
    if (!this.session || this.ws) return;
    this.setStatus(this.retry ? 'offline' : 'connecting');
    let ws;
    try { ws = new WebSocket(this.server()); } catch { return this.reconnect(); }
    this.ws = ws;
    let chain = Promise.resolve();
    const beat = () => {
      clearTimeout(this.timers.dead);
      this.timers.dead = setTimeout(() => ws.close(), 75000); // sunucu 30 saniyede bir ses verir
    };
    const own = (fn) => (e) => { if (this.ws === ws) fn(e); };
    ws.onopen = own(() => {
      beat();
      this.sentAvail = this.avail;
      ws.send(JSON.stringify({ t: 'hello', token: this.session.token, cursor: this.state.cursor || 0, epoch: this.state.epoch, avail: this.avail }));
    });
    ws.onmessage = own((e) => {
      beat();
      const msg = JSON.parse(e.data);
      // İletiler sırayla işlensin (şifre çözme eşzamansız)
      chain = chain.then(() => (this.ws === ws ? this.receive(msg) : null)).catch((err) => { console.error('sync', err); ws.close(); });
    });
    ws.onclose = own((e) => {
      this.ws = null;
      this.inflight = null;
      clearTimeout(this.timers.dead);
      clearTimeout(this.timers.ping);
      this.devices = this.devices.map((d) => ({ ...d, online: false, avail: false }));
      if (e.code === 4003) this.removed();
      else if (e.code === 4001) this.expire();
      else this.reconnect();
    });
  },
  server() { return `${Vision.server.replace(/^http/, 'ws')}/v1/ws`; },
  reconnect() {
    this.setStatus('offline');
    const wait = Math.min(60000, 1000 * 2 ** this.retry++) * (0.75 + Math.random() / 2);
    clearTimeout(this.timers.retry);
    this.timers.retry = setTimeout(() => this.connect(), wait);
  },
  // Başka bir cihazdan çıkarıldı: hesap verisi silinir
  async removed() {
    await this.signOut({ removed: true });
    document.dispatchEvent(new CustomEvent('vision-removed'));
  },
  // Ağ geri geldi / uygulama öne geldi
  wake() {
    if (!this.session) return;
    if (!this.ws) { this.retry = 0; this.connect(); } else if (this.status === 'online') this.ping();
  },
  ping() {
    clearTimeout(this.timers.ping);
    const ws = this.ws;
    try { ws?.send('{"t":"ping"}'); } catch {}
    this.timers.ping = setTimeout(() => ws?.close(), 8000); // yanıt gelmezse bağlantı ölü
  },

  async receive(msg) {
    clearTimeout(this.timers.ping);
    if (msg.t === 'ready') {
      this.state.offset = msg.now - Date.now();
      this.state.epoch = msg.epoch;
      if (msg.full || msg.reset) this.state.cursor = 0;
      // Sunucu yedekten dönmüş: hiçbir şey silme, elindekini yeniden yükle
      if (msg.reset) for (const x of Object.values(this.meta)) delete x.s;
      this.fullSeen = msg.full ? new Set() : null;
      this.catching = true;
    } else if (msg.t === 'changes') {
      await this.incoming(msg.items);
      if (!msg.more && this.fullSeen) this.dropMissing();
      this.state.cursor = Math.max(this.state.cursor || 0, msg.cursor);
      this.save();
      if (this.catching && !msg.more) {
        this.catching = false;
        this.retry = 0;
        this.setStatus('online');
        this.setAvail(this.avail);
        this.schedule(0);
      }
    } else if (msg.t === 'devices') {
      this.devices = msg.items;
      document.dispatchEvent(new CustomEvent('vision-devices'));
    } else if (msg.t === 'msg') {
      const p = await this.box.unseal(msg.v).catch(() => null);
      // Bekletilip sonradan yinelenen komutları alma
      if (p && Math.abs(this.now() - p.at) < 30000) document.dispatchEvent(new CustomEvent('vision-message', { detail: { from: msg.from, ...p } }));
    } else if (msg.t === 'gone') {
      document.dispatchEvent(new CustomEvent('vision-gone', { detail: msg.to }));
    } else if (msg.t === 'ack' && this.inflight?.id === msg.id) {
      const { sent } = this.inflight;
      const newer = [];
      for (const a of msg.items) {
        const x = this.meta[this.ids.get(a.k)];
        if (a.reject === 'old') { newer.push(a.cur); continue; }
        if (a.reject === 'full') this.problem = 'full';
        // Gönderirken kayıt yeniden değiştiyse bu onay eski sürümündür
        if (x && x.m === sent.get(a.k)) x.s = 1;
      }
      for (const c of newer) {
        const x = this.meta[this.ids.get(c.k)];
        if (x && x.m === sent.get(c.k)) x.s = 1;
      }
      // Onaya kadarki tüm değişiklikler aynı bağlantıdan sırayla geldi; imleç güvenle ilerler
      for (const a of msg.items) if (a.seq) this.state.cursor = Math.max(this.state.cursor || 0, a.seq);
      this.inflight = null;
      await this.incoming(newer);
      this.save();
      if (this.pending) this.schedule(0);
      document.dispatchEvent(new CustomEvent('sync-status'));
    }
  },

  async incoming(items) {
    const ready = [];
    for (const it of items) {
      this.fullSeen?.add(it.k);
      if (it.d) {
        const name = this.ids.get(it.k);
        if (name) ready.push({ name, m: it.m, value: undefined });
        continue;
      }
      let o;
      try { o = await this.box.unseal(it.v); } catch { continue; }
      this.ids.set(it.k, o.n);
      ready.push({ name: o.n, m: it.m, value: o.v });
    }
    let account;
    // Buradan sonrası eşzamanlı: araya yerel değişiklik giremez
    this.merge(ready.filter((r) => {
      const cur = this.meta[r.name];
      if (cur && !cur.s && (cur.m > r.m || (cur.m === r.m && r.m > 0))) return false; // bizimki daha yeni, birazdan gidecek
      this.meta[r.name] = r.value === undefined ? { m: r.m, s: 1, d: 1 } : { m: r.m, s: 1 };
      if (r.name === ACCOUNT) { account = r.value; return false; }
      return true;
    }));
    if (account) {
      await AccountStore.save(account, { remote: true });
      document.dispatchEvent(new CustomEvent('vision-account', { detail: account }));
    }
  },

  merge(list) {
    if (!list.length) return;
    const blobs = new Map();
    const put = ({ name, value }) => {
      const [key, sub] = Records.split(name);
      if (!Records.kind(key)) return true; // daha yeni sürümün kayıt türü
      if (!blobs.has(key)) blobs.set(key, Store.get(key, null));
      const r = Records.apply(key, blobs.get(key), sub, value);
      blobs.set(key, r.blob);
      return !r.orphan;
    };
    const before = JSON.stringify(this.orphans);
    for (const r of list) if (put(r)) delete this.orphans[r.name]; else this.orphans[r.name] = r.value;
    for (const [name, value] of Object.entries(this.orphans)) if (put({ name, value })) delete this.orphans[name];
    for (const [key, blob] of blobs) Store.write(key, blob);
    if (before !== JSON.stringify(this.orphans)) Store.set('sync:orphans', this.orphans);
    document.dispatchEvent(new CustomEvent('sync-applied', { detail: [...blobs.keys()] }));
  },

  // Uzun süre kopuk kalındı: sunucuda artık olmayan kayıtlar silinmiş demektir
  dropMissing() {
    const seen = this.fullSeen;
    this.fullSeen = null;
    const gone = [];
    for (const [k, name] of this.ids) {
      if (seen.has(k) || !this.meta[name]?.s) continue;
      if (!this.meta[name].d && name !== ACCOUNT) gone.push({ name, value: undefined });
      delete this.meta[name];
      this.ids.delete(k);
    }
    this.merge(gone);
  },
};
