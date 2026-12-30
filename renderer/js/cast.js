/* "TV'de oynat": telefon/bilgisayar kumanda olur, yayını TV (ya da başka bir bilgisayar) kendisi açar.
   Yayın adresi gönderilmez; alıcı kendi aboneliğinden üretir. Aynı anda tek cihaz yayın çeker. */

const Cast = {
  /* ---------- Kumanda tarafı ---------- */
  target: null, // { id, name }
  remote: null, // alıcının son durumu
  remoteAt: 0,
  pending: null, // { id, media, timer }
  direct: false, // true iken oynatma bu cihazda açılır

  init() {
    document.addEventListener('vision-message', (e) => this.onMessage(e.detail));
    document.addEventListener('vision-gone', (e) => { if (this.pending && e.detail === this.target?.id) this.failed(`${this.target.name} şu an bağlı değil.`); });
    document.addEventListener('vision-devices', () => this.onDevices());
    document.addEventListener('visibilitychange', () => this.updateAvail());
    document.addEventListener('player-closed', () => { this.updateAvail(); this.report(); });
    const v = $('#player-video');
    for (const ev of ['play', 'pause', 'seeked', 'playing', 'waiting', 'durationchange']) v.addEventListener(ev, () => this.report());
    v.addEventListener('timeupdate', () => { if (Date.now() - this.lastReport > 5000) this.report(); });
    this.bindUi();
    if (!window.native?.isTv) this.target = Store.get('cast:target', null);
  },

  get controls() { return !!Sync.session && !window.native?.isTv; },
  targets() {
    return this.controls ? Sync.devices.filter((d) => d.id !== Sync.session.deviceId && d.online && d.avail && d.kind !== 'phone') : [];
  },
  label(d) { return d.kind === 'tv' ? 'tv' : 'laptop'; },

  // Hedef seç → true. Tek hedef varsa sormaz.
  async pick() {
    const list = this.targets();
    if (!list.length) { toast('Vision açık olan bir TV ya da bilgisayar bulunamadı'); return false; }
    let d = list[0];
    if (list.length > 1) {
      d = await new Promise((resolve) => {
        const box = Dialog.open(`<h3>Nerede oynatılsın?</h3><div class="fp-lists">${list.map((x) => `
          <button class="fp-item" data-dlg="pick" data-id="${esc(x.id)}">${icon(this.label(x))}<span class="fp-name">${esc(x.name)}</span></button>`).join('')}</div>
          <div class="dialog-acts"><button class="btn btn-ghost btn-sm" data-dlg="cancel">Vazgeç</button></div>`, { onClose: () => resolve(null) });
        box.onclick = (e) => {
          const b = e.target.closest('[data-dlg]');
          if (!b) return;
          if (b.dataset.dlg === 'pick') { resolve(list.find((x) => x.id === b.dataset.id)); Dialog.close(true); } else Dialog.close();
        };
      });
    }
    if (!d) return false;
    this.setTarget({ id: d.id, name: d.name });
    return true;
  },
  setTarget(t) {
    this.target = t;
    if (t) Store.set('cast:target', t); else { Store.remove('cast:target'); this.remote = null; clearTimeout(this.lostTimer); }
    this.render();
  },

  snap(i) { return { type: i.type, id: i.id, name: i.name, icon: i.icon || '', ext: i.ext, year: i.year, rating: i.rating, num: i.num, cat: i.cat }; },
  mediaOf(s, pos) {
    const ep = s.kind === 'episode' ? s.episodes[s.index] || s.ep : null;
    return { kind: s.kind, item: this.snap(s.item), epId: ep?.id, sub: ep ? NativePlayer.epLabel(ep) : s.kind === 'movie' ? String(s.item.year || '') : 'Canlı TV', pos: pos || 0 };
  },
  mediaKey: (m) => `${m.kind}:${m.item.id}:${m.epId || ''}`,
  // Player.open buradan geçer: hedefe bağlıyken yeni içerik orada açılır
  intercept(session) {
    if (!this.target || this.direct) return false;
    this.start(this.mediaOf(session, session.engineOpts?.startAt));
    return true;
  },
  // Bu cihazda çalan içeriği hedefe aktar (oynatıcı kapanmış olmalı)
  async transfer(session, pos) {
    const media = this.mediaOf(session, pos);
    await new Promise((r) => setTimeout(r, 400)); // bu cihazın yayın bağlantısı kapansın
    if (this.target || (await this.pick())) this.start(media);
    else this.playHere(media);
  },

  start(media) {
    clearTimeout(this.pending?.timer);
    const id = `${Date.now()}-${Math.random()}`;
    this.pending = { id, media, timer: setTimeout(() => this.failed(`${this.target?.name || 'Cihaz'} yanıt vermedi.`), 10000) };
    this.remote = { media, title: media.item.name, sub: media.sub, live: media.kind === 'live', pos: media.pos, dur: 0, loading: true };
    this.remoteAt = Date.now();
    this.openSheet();
    Sync.send({ c: 'load', id, media, scope: Library.scope }, this.target.id).then((ok) => {
      if (!ok && this.pending?.id === id) this.failed('Vision sunucusuna bağlı değilsin.');
    });
  },
  async failed(why) {
    const p = this.pending;
    clearTimeout(p?.timer);
    this.pending = null;
    this.setTarget(null);
    this.closeSheet();
    if (p && await Dialog.confirm({ title: 'Diğer cihazda oynatılamadı', text: why, ok: 'Burada devam et' })) this.playHere(p.media);
  },
  playHere(media) { return this.openMedia(media).catch((e) => toast(e.message || 'Oynatılamadı')); },

  command(cmd, extra = {}) {
    if (this.target) Sync.send({ c: 'cmd', cmd, ...extra }, this.target.id);
  },
  pos() {
    const r = this.remote;
    if (!r) return 0;
    const p = r.paused || r.loading || r.error ? r.pos : r.pos + (Date.now() - this.remoteAt) / 1000;
    return r.dur ? Math.min(p, r.dur) : p;
  },
  // Önce alıcı yayını kapatır, sonra burada açılır (tek bağlantı sınırı)
  async takeHere() {
    const media = this.remote && { ...this.remote.media, pos: this.pos() };
    if (!media) return;
    this.taking = true;
    this.command('stop');
    const end = Date.now() + 5000;
    while (this.remote && this.target && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
    this.taking = false;
    this.setTarget(null);
    this.closeSheet();
    await this.playHere(media);
  },
  stop() {
    this.command('stop');
    clearTimeout(this.pending?.timer);
    this.pending = null;
    this.setTarget(null);
    this.closeSheet();
  },

  onDevices() {
    window.native?.updatePlayer && !window.native.isTv && NativePlayer.session && window.native.updatePlayer({ cast: this.targets().length > 0 });
    document.documentElement.classList.toggle('can-cast', this.targets().length > 0);
    if (!this.target) return;
    const d = Sync.devices.find((x) => x.id === this.target.id);
    const online = !!d?.online;
    if (online && d.name !== this.target.name) this.target.name = d.name;
    if (online && (!this.remote || this.lost)) Sync.send({ c: 'hello' }, this.target.id);
    this.lost = !online;
    clearTimeout(this.lostTimer);
    if (!online) this.lostTimer = setTimeout(() => { this.setTarget(null); this.closeSheet(); }, 120000);
    this.render();
  },

  /* ---------- Alıcı taraf ---------- */
  listeners: new Set(),
  lastReport: 0,

  get available() {
    if (!App.api || !$('#login').hidden) return false;
    const n = window.native;
    if (n?.platform === 'android' && !n.isTv) return false;
    return !n?.isTv || !document.hidden || (!!NativePlayer.session && !NativePlayer.background);
  },
  updateAvail() {
    clearTimeout(this.availTimer);
    if (this.available) Sync.setAvail(true);
    else this.availTimer = setTimeout(() => Sync.setAvail(this.available), 1500); // ekranlar arası geçiş anı
  },
  async until(fn, ms) {
    const end = Date.now() + ms;
    while (!fn() && Date.now() < end) await new Promise((r) => setTimeout(r, 40));
    return fn();
  },
  async closeCurrent() {
    if (NativePlayer.session) {
      window.native.playerCommand({ cmd: 'close' });
      await this.until(() => !NativePlayer.session && !document.hidden, 3000);
      await new Promise((r) => setTimeout(r, 400)); // yayın bağlantısı arka planda kapanıyor
    } else if (Player.isOpen) Player.close();
  },

  async openMedia(m) {
    const item = getItem(m.item.type, m.item.id) || reg(m.item);
    let run;
    if (m.kind === 'movie') run = () => Player.playMovie(item, { startAt: m.pos });
    else if (m.kind === 'episode') {
      const eps = buildEpisodes(await App.api.seriesInfo(item.id));
      const i = eps.findIndex((e) => String(e.id) === String(m.epId));
      if (i < 0) throw new Error('Bu bölüm abonelikte bulunamadı.');
      run = () => Player.playEpisode(item, eps, i, { startAt: m.pos });
    } else {
      const list = item.cat ? await Catalog.items('live', item.cat).catch(() => []) : [];
      const ch = list.find((c) => String(c.id) === String(item.id));
      run = () => Player.playLive(ch || item, ch ? list : [item]);
    }
    this.direct = true;
    try { run(); } finally { this.direct = false; }
  },

  async load({ from, id, media, scope }) {
    const fail = (why) => Sync.send({ c: 'fail', id, why }, from);
    if (!this.available) return fail('Vision o cihazda açık değil.');
    if (scope !== Library.scope) return fail('O cihazda farklı bir IPTV aboneliği açık.');
    this.listeners.add(from);
    Sync.send({ c: 'ack', id }, from);
    const mine = (this.loading = id);
    this.target = null; // kumandaysa artık alıcı
    this.closeSheet();
    this.render();
    try {
      if (Dialog.isOpen) Dialog.close();
      Detail.close();
      await this.closeCurrent();
      if (App.route?.name === 'live') App.go('home'); // önizleme ikinci bağlantı açmasın
      if (this.loading !== mine) return;
      await this.openMedia(media);
    } catch (e) {
      if (this.loading === mine) fail(e.message || 'İçerik açılamadı.');
    } finally {
      if (this.loading === mine) this.loading = null;
    }
    this.updateAvail();
    this.report();
  },

  state() {
    const n = NativePlayer.session;
    const s = n || (Player.isOpen ? Player.session : null);
    if (!s) return null;
    const st = n ? NativePlayer.state || { loading: true } : {
      pos: Player.video.currentTime || 0, dur: isFinite(Player.video.duration) ? Player.video.duration : 0,
      paused: Player.video.paused, loading: Player.el.classList.contains('loading'), error: Player.error || '',
    };
    const media = this.mediaOf(s, st.pos);
    const list = s.kind === 'episode' ? s.episodes : [];
    return {
      media, title: s.item.name, sub: media.sub, live: s.kind === 'live', pos: st.pos || 0, dur: s.kind === 'live' ? 0 : st.dur || 0,
      paused: !!st.paused, loading: !!st.loading, error: st.error || '',
      prev: s.kind === 'live' ? s.list.length > 1 : s.index > 0, next: s.kind === 'live' ? s.list.length > 1 : s.index < list.length - 1,
    };
  },
  report() {
    if (this.loading || !this.listeners.size) return;
    this.lastReport = Date.now();
    const s = this.state();
    for (const id of this.listeners) Sync.send({ c: 'state', s }, id);
  },

  async execute({ cmd, pos }) {
    if (cmd === 'stop') { await this.closeCurrent(); this.report(); return; }
    if (NativePlayer.session) { window.native.playerCommand({ cmd, pos }); return; }
    const s = Player.session;
    if (!s) return this.report();
    const v = Player.video;
    if (cmd === 'pause') v.pause();
    else if (cmd === 'play') { if (v.paused) Player.togglePlay(); }
    else if (cmd === 'seek') { if (isFinite(v.duration)) v.currentTime = Math.max(0, Math.min(v.duration - 1, +pos || 0)); }
    else if (cmd === 'next' || cmd === 'prev') {
      const d = cmd === 'next' ? 1 : -1;
      if (s.kind === 'live') Player.switchChannel(d);
      else if (s.kind === 'episode' && s.episodes[s.index + d]) { Player.saveProgress(true); Player.playEpisode(s.item, s.episodes, s.index + d, { startAt: 0 }); }
    }
    this.report();
  },

  onMessage(m) {
    if (m.c === 'load') return this.load(m);
    if (m.c === 'cmd') { this.listeners.add(m.from); return this.execute(m); }
    if (m.c === 'hello') {
      this.listeners.add(m.from);
      if (!this.loading) Sync.send({ c: 'state', s: this.state() }, m.from);
      return;
    }
    if (m.from !== this.target?.id) return;
    if (m.c === 'ack' && m.id === this.pending?.id) { clearTimeout(this.pending.timer); this.pending.acked = true; }
    if (m.c === 'fail' && m.id === this.pending?.id) this.failed(m.why);
    if (m.c === 'state') {
      if (this.pending && (!m.s || this.mediaKey(m.s.media) !== this.mediaKey(this.pending.media))) return; // önceki içeriğin durumu
      this.pending = null;
      this.remote = m.s;
      this.remoteAt = Date.now();
      if (!m.s && !this.taking) { this.setTarget(null); this.closeSheet(); }
      this.render();
    }
  },

  /* ---------- Kumanda ekranı ---------- */
  get sheetOpen() { return !$('#cast-sheet').hidden; },
  openSheet() { $('#cast-sheet').hidden = false; this.render(); Spatial.autoFocus($('#cast-sheet')); },
  closeSheet() { $('#cast-sheet').hidden = true; this.render(); },

  bindUi() {
    const act = (e) => {
      const a = e.target.closest('[data-cast]')?.dataset.cast;
      if (!a) return;
      const r = this.remote;
      if (a === 'open') this.openSheet();
      else if (a === 'hide') this.closeSheet();
      else if (a === 'stop') this.stop();
      else if (a === 'here') this.takeHere();
      else if (r && a === 'toggle') { r.pos = this.pos(); this.remoteAt = Date.now(); r.paused = !r.paused; this.command(r.paused ? 'pause' : 'play'); }
      else if (r && (a === 'back' || a === 'fwd')) this.seek(this.pos() + (a === 'back' ? -10 : 10));
      else if (a === 'prev' || a === 'next') this.command(a);
      this.render();
    };
    $('#cast-sheet').addEventListener('click', act);
    $('#cast-bar').addEventListener('click', act);
    $('#cast-sheet').addEventListener('input', (e) => { if (e.target.id === 'cast-range') { this.dragging = true; $('#cast-pos').textContent = fmtTime(+e.target.value); } });
    $('#cast-sheet').addEventListener('change', (e) => { if (e.target.id === 'cast-range') { this.dragging = false; this.seek(+e.target.value); } });
    setInterval(() => this.tick(), 500);
  },
  seek(pos) {
    const r = this.remote;
    if (!r?.dur) return;
    r.pos = Math.max(0, Math.min(r.dur - 1, pos));
    this.remoteAt = Date.now();
    this.command('seek', { pos: r.pos });
    this.tick();
  },
  tick() {
    if (!this.target || !this.remote) return;
    const p = this.pos(), d = this.remote.dur;
    const range = $('#cast-range');
    if (range && !this.dragging) { range.value = p; range.style.setProperty('--v', `${d ? (p / d) * 100 : 0}%`); $('#cast-pos').textContent = fmtTime(p); }
    const i = $('#cast-bar i');
    if (i) i.style.width = `${d ? (p / d) * 100 : 0}%`;
  },
  render() {
    const r = this.remote, t = this.target;
    const bar = $('#cast-bar'), sheet = $('#cast-sheet');
    bar.hidden = !r || !t || this.sheetOpen;
    if (!r || !t) { sheet.hidden = true; return; }
    const status = this.lost ? `${t.name} ile bağlantı bekleniyor…` : r.error ? `${t.name}: açılamadı` : r.loading ? `${t.name} açılıyor…` : `${t.name} cihazında ${r.paused ? 'duraklatıldı' : 'oynuyor'}`;
    const key = JSON.stringify([status, r.title, r.sub, r.paused, r.dur, r.prev, r.next, r.error, this.sheetOpen]);
    if (key === this.drawn) return this.tick();
    this.drawn = key;
    const focus = document.activeElement?.dataset?.cast;
    const b = (a, ic, title, on = true, cls = 'round-btn') => `<button class="${cls}" data-cast="${a}" title="${title}" ${on ? '' : 'disabled'}>${icon(ic)}</button>`;
    bar.innerHTML = `
      <button class="cast-open" data-cast="open">${imgTag(r.media.item.icon, '', 'data-hide-broken')}<span><b>${esc(r.title)}</b><small>${esc(status)}</small></span></button>
      ${r.live ? '' : b('toggle', r.paused ? 'play' : 'pause', r.paused ? 'Oynat' : 'Duraklat')}${b('stop', 'close', 'Durdur')}<i></i>`;
    sheet.innerHTML = `
      <div class="cast-box">
        <button class="md-close" data-cast="hide" title="Küçült">${icon('chevDown')}</button>
        <div class="cast-art${r.live ? ' live' : ''}">${imgTag(r.media.item.icon, '', 'data-hide-broken')}<b>${esc(initials(r.title))}</b></div>
        <div class="cast-status">${icon('cast')}${esc(status)}</div>
        <h2>${esc(r.title)}</h2><p class="muted">${esc(r.sub || '')}</p>
        ${r.error ? `<div class="login-error">${esc(r.error)}</div>` : ''}
        ${r.live ? '' : `<input type="range" id="cast-range" min="0" max="${r.dur || 1}" step="1" ${r.dur ? '' : 'disabled'}>
        <div class="cast-time"><span id="cast-pos"></span><span>${r.dur ? fmtTime(r.dur) : ''}</span></div>`}
        <div class="cast-controls">
          ${r.media.kind === 'movie' ? '' : b('prev', r.live ? 'chevUp' : 'prev', r.live ? 'Önceki kanal' : 'Önceki bölüm', r.prev)}
          ${r.live ? '' : b('back', 'back10', '10 sn geri', !!r.dur) + b('toggle', r.paused ? 'play' : 'pause', r.paused ? 'Oynat' : 'Duraklat', true, 'round-btn on big') + b('fwd', 'fwd10', '10 sn ileri', !!r.dur)}
          ${r.media.kind === 'movie' ? '' : b('next', r.live ? 'chevDown' : 'next', r.live ? 'Sonraki kanal' : 'Sonraki bölüm', r.next)}
        </div>
        <div class="cast-acts">
          <button class="btn btn-glass" data-cast="here"><span class="btn-label">Bu cihazda devam et</span></button>
          <button class="btn btn-ghost" data-cast="stop"><span class="btn-label">Durdur</span></button>
        </div>
      </div>`;
    if (focus && this.sheetOpen) $(`[data-cast="${focus}"]`, sheet)?.focus({ preventScroll: true });
    this.tick();
  },
};
