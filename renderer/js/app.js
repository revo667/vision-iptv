/* Uygulama: giriş, yönlendirme, üst menü, klavye */

const App = {
  api: null,
  route: null,
  prevRoute: null,

  history: [],

  async init() {
    await Store.hydrate();
    Player.init();
    NativePlayer.init();
    Presence.init();
    Updates.init();
    window.__vzBack = () => this.back();
    if (window.native?.version) $('#app-version').textContent = ` · v${window.native.version}`;
    this.bindLogin();
    VisionUI.bind();
    this.bindSync();
    Cast.init();
    this.bindNav();
    this.bindKeys();

    document.addEventListener('player-closed', (e) => {
      Live.onPlayerClosed(e.detail);
      if (this.route?.name === 'home') Views.refreshLibraryRows?.();
    });
    document.addEventListener('library-change', debounce(() => {
      if (this.route?.name === 'home' && !Player.isOpen) Views.refreshLibraryRows?.();
      if (this.route?.name === 'live' && Live.catId === 'recent') Live.selectCategory('recent', true);
    }, 400));
    $('#modal').addEventListener('click', (e) => {
      if (e.target.closest('[data-act="close-modal"]')) Detail.close();
    });

    await Sync.start().catch((e) => console.error('sync', e));
    const saved = await AccountStore.load();
    if (saved) {
      this.fillLogin(saved);
      this.showLogin(true);
      await this.login(saved, { silent: true });
    } else if (Vision.available && !Sync.session) {
      VisionUI.show(VisionUI.first);
    } else {
      this.showLogin();
    }
  },

  /* ---------- Giriş ---------- */
  showLogin(busy = false) {
    $('#shell').hidden = true;
    $('#login').hidden = false;
    $('#login-form').hidden = false;
    $('#vision-form').hidden = true;
    $('#login-links').innerHTML = this.changing ? '<button type="button" class="login-link" data-act="cancel-iptv">Vazgeç</button>'
      : Sync.session ? '<button type="button" class="login-link" data-act="logout">Vision hesabından çık</button>'
        : Vision.available ? '<button type="button" class="login-link" data-act="vision-login">Vision hesabıyla gir</button>' : '';
    $('#login-submit').classList.toggle('loading', busy);
    Spatial.autoFocus($('#login'));
    Updates.render();
  },

  fillLogin(acc) {
    const f = $('#login-form');
    if ('profile' in acc) f.profile.value = acc.profile || '';
    f.server.value = acc.server || '';
    f.username.value = acc.username || '';
    f.password.value = acc.password || '';
  },

  bindLogin() {
    const f = $('#login-form');
    const userEye = $('[data-act="toggle-user"]', f);
    userEye.innerHTML = icon('eye');
    userEye.onclick = () => {
      const show = f.username.classList.toggle('masked') === false;
      userEye.innerHTML = icon(show ? 'eyeOff' : 'eye');
    };
    const eye = $('[data-act="toggle-pass"]', f);
    eye.innerHTML = icon('eye');
    eye.onclick = () => {
      const show = f.password.type === 'password';
      f.password.type = show ? 'text' : 'password';
      eye.innerHTML = icon(show ? 'eyeOff' : 'eye');
    };
    f.server.addEventListener('input', () => {
      const parsed = parseM3uLink(f.server.value);
      if (parsed) {
        this.fillLogin(parsed);
        toast('M3U bağlantısından bilgiler dolduruldu');
      }
    });
    f.addEventListener('submit', (e) => {
      e.preventDefault();
      // (TV'de kutular salt okunur olduğu için tarayıcı "zorunlu alan" denetimi çalışmaz)
      const missing = !f.server.value.trim() ? 'Sunucu adresini gir.' : !f.username.value.trim() ? 'Kullanıcı adını gir.' : !f.password.value.trim() ? 'Şifreni gir.' : '';
      if (missing) {
        const err = $('#login-error');
        err.textContent = missing;
        err.hidden = false;
        return;
      }
      this.login({ profile: f.profile.value.trim(), server: normalizeServer(f.server.value), username: f.username.value.trim(), password: f.password.value.trim() });
    });
  },

  async login(acc, { silent = false } = {}) {
    const attempt = this.loginAttempt = {};
    const btn = $('#login-submit');
    const err = $('#login-error');
    err.hidden = true;
    btn.classList.add('loading');
    const api = new Xtream(acc);
    try {
      const info = await api.authenticate();
      if (attempt !== this.loginAttempt) return;
      const profile = (acc.profile || '').trim() || 'Profilim';
      await AccountStore.save({ profile, server: api.server, username: api.username, password: api.password });
      this.profile = profile;
      this.fillLogin({ ...acc, profile });
      this.changing = false;
      clearTimeout(Library.recentTimer);
      Items.clear();
      this.history = [];
      this.prevRoute = null;
      this.api = api;
      Library.setScope(api.id);
      Catalog.reset();
      this.enterApp(info);
    } catch (e) {
      if (attempt !== this.loginAttempt) return;
      err.textContent = e.message || 'Giriş yapılamadı.';
      err.hidden = false;
      if (!this.api) {
        const { others = [] } = await AccountStore.raw();
        $$('.saved-login').forEach((el) => el.remove());
        for (const other of others) {
          const button = h(`<button type="button" class="login-link saved-login">${esc(other.profile || other.username)} ile giriş yap</button>`);
          button.onclick = () => { this.fillLogin(other); this.login(other); };
          $('#login-links').appendChild(button);
        }
      }
      if (!silent) $('#login-form')?.animate?.([{ transform: 'translateX(0)' }, { transform: 'translateX(-8px)' }, { transform: 'translateX(8px)' }, { transform: 'translateX(0)' }], 300);
    } finally {
      if (attempt === this.loginAttempt) btn.classList.remove('loading');
    }
  },

  enterApp(info) {
    $('#login').hidden = true;
    $('#shell').hidden = false;
    Cast.updateAvail();
    Updates.render();
    const u = info.user_info || {};
    this.updateAvatar();
    this.renderAccountMenu();
    const exp = +u.exp_date;
    if (exp) {
      const days = Math.ceil((exp * 1000 - Date.now()) / 86400000);
      if (days <= 7 && days >= 0) setTimeout(() => toast(`Aboneliğin ${days} gün içinde sona eriyor`, 5000), 1500);
    }
    if (Library.lastChannel() && (!NativePlayer.available || window.native.isTv)) {
      this.go('live', { resume: true });
    } else {
      this.go('home');
    }
  },

  // Açık sayfayı bırakıp giriş ekranına geç
  leaveApp() {
    setTimeout(() => Cast.updateAvail());
    Player.close();
    Presence.clear();
    if (this.route?.name === 'live') Live.leave();
    this.route = null;
    $('#view').innerHTML = '';
    $('#account-menu').hidden = true;
    $('#account-menu').replaceChildren();
    $('.profile-chip').classList.remove('open');
  },

  /* ---------- Vision hesabı ve eşitleme ---------- */
  bindSync() {
    document.addEventListener('sync-status', () => {
      const el = $('#sync-state');
      if (el) el.textContent = VisionUI.statusText();
    });
    document.addEventListener('vision-expired', () => {
      toast('Vision oturumun kapandı. Eşitleme için tekrar giriş yap.', 6000);
      if (this.api) this.renderAccountMenu();
    });
    document.addEventListener('vision-removed', () => {
      this.leaveApp();
      this.api = null;
      this.fillLogin({ profile: '' });
      VisionUI.show(VisionUI.first, { cancel: null });
      toast('Bu cihaz Vision hesabından çıkarıldı', 6000);
    });
    // Abonelik başka cihazda değişti
    document.addEventListener('vision-account', (e) => {
      const a = e.detail;
      if (!this.api) return;
      if (a.server !== this.api.server || a.username !== this.api.username || a.password !== this.api.password) {
        this.leaveApp();
        this.fillLogin(a);
        this.showLogin(true);
        this.login(a, { silent: true });
      } else if ((a.profile || '') !== this.profile) {
        this.profile = a.profile || 'Profilim';
        this.updateAvatar();
      }
    });
    document.addEventListener('sync-applied', (e) => {
      if (!this.api) return;
      document.dispatchEvent(new CustomEvent('library-change'));
      const name = this.route?.name;
      const has = (n) => e.detail.some((k) => k.endsWith(n));
      if (Player.isOpen || NativePlayer.session) return;
      if (name === 'live' && has(':chLists')) Live.refreshFavs();
      if (name === 'mylist' && (has(':favs') || has(':chLists'))) this.go('mylist', {}, { replace: true });
      if ((has('hideAdult') || has(':catKinds')) && ['home', 'movies', 'series'].includes(name) && $('#modal').hidden && !Dialog.isOpen) this.go(name, this.route.params, { replace: true });
    });
    // Duraklatma, kapanış ve arka plana geçişte ilerleme hemen gitsin
    $('#player-video').addEventListener('pause', () => { if (Player.isOpen) { Player.saveProgress(false); Sync.flush(); } });
    document.addEventListener('player-closed', () => Sync.flush());
    document.addEventListener('visibilitychange', () => (document.hidden ? Sync.flush() : Sync.wake()));
    window.addEventListener('online', () => Sync.wake());
  },

  async visionLogout() {
    await Sync.flush();
    if (Sync.pending) await new Promise((r) => setTimeout(r, 1500));
    const text = Sync.pending
      ? 'Çıkarsan bu cihazdaki tüm IPTV girişleri ve sunucuya gönderilemeyen değişiklikler silinir.'
      : 'Tüm kayıtlı IPTV girişleri bu cihazdan silinir. Etkin abonelik ve listelerin Vision hesabında kalır.';
    if (!(await Dialog.confirm({ title: 'Vision hesabından çıkılsın mı?', text, ok: 'Çıkış yap', danger: true }))) return;
    this.leaveApp();
    await Sync.signOut();
    this.api = null;
    this.changing = false;
    this.fillLogin({ profile: '' });
    VisionUI.show(VisionUI.first, { cancel: null });
  },

  async logout() {
    if (Sync.session) return this.visionLogout();
    if ((await AccountStore.raw()).others?.length && !await Dialog.confirm({
      title: 'Çıkış yapılsın mı?', text: 'Bu cihazdaki tüm kayıtlı IPTV girişleri kaldırılır.', ok: 'Çıkış yap', danger: true,
    })) return;
    this.leaveApp();
    await AccountStore.save(null);
    this.api = null;
    this.fillLogin({ profile: '' });
    this.showLogin();
  },

  /* ---------- Profil ---------- */
  profileInitial() {
    return (this.profile || 'P').trim().slice(0, 1).toLocaleUpperCase('tr');
  },
  updateAvatar() {
    const a = $('#avatar');
    a.textContent = this.profileInitial();
    $('#profile-name').textContent = this.profile || '';
    $('#profile-chev').innerHTML = icon('chevDown');
  },
  async saveProfileName(name) {
    const n = String(name || '').trim().slice(0, 24);
    this.renaming = false;
    if (n && n !== this.profile) {
      this.profile = n;
      const acc = await AccountStore.load();
      if (acc) await AccountStore.save({ ...acc, profile: n });
      toast('Profil adı güncellendi');
    }
    this.updateAvatar();
    this.renderAccountMenu();
  },

  /* ---------- Hesap menüsü ---------- */
  renderAccountMenu() {
    const info = this.api?.info || {};
    const u = info.user_info || {};
    const s = info.server_info || {};
    const active = String(u.status || '').toLowerCase() === 'active';
    $('#account-menu').innerHTML = `
      <div class="acc-head">
        <div class="acc-user">
          <div class="avatar big">${esc(this.profileInitial())}</div>
          <div class="acc-id">
            ${this.renaming
              ? `<input class="acc-rename" id="acc-rename" maxlength="24" value="${esc(this.profile)}" spellcheck="false">`
              : `<div class="acc-name">${esc(this.profile)}<button class="acc-edit" data-act="rename-profile" title="Profil adını değiştir">${icon('pencil')}</button></div>`}
          <div class="acc-status ${active ? '' : 'bad'}">${active ? 'Aktif abonelik' : esc(u.status || 'Bilinmiyor')}</div></div>
        </div>
        <div class="acc-rows">
          <div>Bitiş tarihi <b>${fmtDate(+u.exp_date)}</b></div>
          <div>Bağlantı <b>${esc(u.active_cons ?? 0)} / ${esc(u.max_connections ?? '?')}</b></div>
          <div>Sunucu <b>${esc(this.api?.server.replace(/^https?:\/\//, '') || '')}</b></div>
          ${s.timezone ? `<div>Saat dilimi <b>${esc(s.timezone)}</b></div>` : ''}
        </div>
      </div>
      <div id="saved-users"></div>
      <button class="menu-item" data-act="add-user">${icon('plus')}Kullanıcı ekle</button>
      ${VisionUI.menuHtml()}
      <button class="menu-item" data-act="toggle-adult">${icon('shield')}Yetişkin içerikleri gizle<span class="switch ${Settings.hideAdult ? 'on' : ''}"></span></button>
      ${window.native?.isElectron ? `<button class="menu-item" data-act="toggle-discord">${icon('discord')}Discord'da ne izlediğimi göster<span class="switch ${Settings.discord ? 'on' : ''}"></span></button>` : ''}
      ${Catalog.hasOverrides() ? `<button class="menu-item" data-act="reset-cats">${icon('restart')}Gizlenen / taşınan kategorileri sıfırla</button>` : ''}
      <button class="menu-item" data-act="refresh">${icon('refresh')}Kataloğu yenile</button>
      ${Updates.supported ? `<button class="menu-item" data-act="check-update">${icon('external')}Güncellemeleri denetle<small class="menu-meta">v${esc(Updates.version)}</small></button>` : ''}
      <button class="menu-item" data-act="logout">${icon('logout')}Çıkış yap</button>`;
    this.renderUsers($('#saved-users'));
  },

  async renderUsers(box) {
    const { others = [] } = await AccountStore.raw();
    if (!box.isConnected) return;
    if (Sync.session) box.innerHTML = '<div class="user-note">Etkin IPTV kullanıcısı Vision cihazlarında da değişir.</div>';
    for (const account of others) {
      const name = account.profile || 'Profilim';
      const row = h(`<div class="saved-user">
        <button class="menu-item user-switch"><span>${esc(name)}<small>${esc(account.username)} · ${esc(account.server.replace(/^https?:\/\//, ''))}</small></span></button>
        <button class="user-delete" aria-label="${esc(name)} kullanıcısını sil">Sil</button>
      </div>`);
      $('.user-switch', row).onclick = () => this.changeUser(account);
      $('.user-delete', row).onclick = async () => {
        if (!await Dialog.confirm({ title: `“${name}” silinsin mi?`, text: 'Bu cihazdaki kayıtlı giriş bilgileri kaldırılır. İzleme geçmişi korunur.', ok: 'Sil', danger: true })) return;
        try {
          await AccountStore.forget(account);
          this.renderAccountMenu();
        } catch (e) { toast(e.message); }
      };
      box.appendChild(row);
    }
  },

  changeUser(account) {
    this.leaveApp();
    this.changing = true;
    this.fillLogin(account || { profile: '' });
    $('#login-error').hidden = true;
    $('#login-form').password.type = 'password';
    $('#login-form').username.classList.add('masked');
    $('[data-act="toggle-user"]').innerHTML = icon('eye');
    $('[data-act="toggle-pass"]').innerHTML = icon('eye');
    this.showLogin(!!account);
    if (account) this.login(account, { silent: true });
  },

  cancelChange() {
    this.loginAttempt = null;
    this.changing = false;
    this.fillLogin({ profile: this.profile, server: this.api.server, username: this.api.username, password: this.api.password });
    this.enterApp(this.api.info);
  },

  /* ---------- Gezinme ---------- */
  bindNav() {
    $('[data-act="open-search"]').innerHTML = icon('search');
    $('[data-act="clear-search"]').innerHTML = icon('close');

    document.addEventListener('click', (e) => {
      const r = e.target.closest('[data-route]');
      if (r) { e.preventDefault(); this.go(r.dataset.route); }

      const act = e.target.closest('[data-act]')?.dataset.act;
      const menu = $('#account-menu');
      if (act === 'toggle-account') {
        this.renderAccountMenu();
        menu.hidden = !menu.hidden;
        $('.profile-chip').classList.toggle('open', !menu.hidden);
        return;
      }
      if (!e.target.closest('#account')) { menu.hidden = true; $('.profile-chip')?.classList.remove('open'); }
      if (act === 'logout') this.logout();
      const back = () => { VisionUI.cancel = null; this.enterApp(this.api.info); };
      if (act === 'vision-login') {
        const inApp = !!this.api;
        if (inApp) this.leaveApp();
        VisionUI.show(VisionUI.first, { cancel: inApp ? back : null });
      }
      if (act === 'vision-pair') { menu.hidden = true; VisionUI.pairDevice(); }
      if (act === 'vision-devices') { menu.hidden = true; VisionUI.devices(); }
      if (act === 'vision-password') { this.leaveApp(); VisionUI.show('change', { cancel: back }); }
      if (act === 'change-iptv') {
        this.fillLogin({ profile: this.profile, server: this.api.server, username: this.api.username, password: this.api.password });
        this.leaveApp();
        this.changing = true;
        this.showLogin();
      }
      if (act === 'add-user') this.changeUser();
      if (act === 'cancel-iptv') this.cancelChange();
      if (act === 'check-update') { menu.hidden = true; Updates.check(); }
      if (act === 'refresh') {
        this.api?.clearCache();
        Catalog.reset();
        Items.clear();
        menu.hidden = true;
        toast('Katalog yenilendi');
        this.go(this.route?.name || 'home', this.route?.params);
      }
      if (act === 'toggle-adult') {
        Settings.hideAdult = !Settings.hideAdult;
        this.renderAccountMenu();
        this.go(this.route?.name || 'home', this.route?.params);
      }
      if (act === 'rename-profile') {
        this.renaming = true;
        this.renderAccountMenu();
        const inp = $('#acc-rename');
        inp.focus();
        inp.select();
        inp.addEventListener('keydown', (ev) => {
          if (ev.key === 'Enter') this.saveProfileName(inp.value);
          if (ev.key === 'Escape') { ev.stopPropagation(); this.renaming = false; this.renderAccountMenu(); }
        });
        inp.addEventListener('blur', () => this.renaming && this.saveProfileName(inp.value));
        return;
      }
      if (act === 'reset-cats') {
        Catalog.resetOverrides();
        menu.hidden = true;
        toast('Kategori ayarları sıfırlandı');
        this.go(this.route?.name || 'home', this.route?.params);
        return;
      }
      if (act === 'toggle-discord') {
        Presence.setEnabled(!Settings.discord);
        this.renderAccountMenu();
        toast(Settings.discord ? 'Discord durumu açıldı — yalnızca izlediğin içerik görünür' : 'Discord durumu kapatıldı');
      }
      if (act === 'open-search') this.openSearch();
      if (act === 'clear-search') {
        $('#search-input').value = '';
        $('#search').classList.remove('has-text');
        this.leaveSearch();
      }
    });

    const input = $('#search-input');
    const run = debounce(() => {
      const q = input.value.trim();
      $('#search').classList.toggle('has-text', !!q);
      if (q.length >= 2) {
        if (this.route?.name === 'search') {
          this.route.params.q = q;
          this.go('search', { q }, { replace: true });
        } else this.go('search', { q });
      } else if (!q) this.leaveSearch();
    }, 450);
    input.addEventListener('input', run);
    input.addEventListener('blur', () => {
      if (!input.value) $('#search').classList.remove('open');
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        input.value = '';
        input.blur();
        $('#search').classList.remove('open', 'has-text');
        this.leaveSearch();
      }
    });
  },

  openSearch() {
    $('#search').classList.add('open');
    if (window.native?.editText) window.native.editText($('#search-input'));
    else $('#search-input').focus();
  },

  leaveSearch() {
    if (this.route?.name === 'search') {
      const p = this.prevRoute && this.prevRoute.name !== 'search' ? this.prevRoute : { name: 'home', params: {} };
      this.go(p.name, p.params);
    }
  },

  // Geri tuşu (Android): açık pencereleri kapat, sonra önceki sayfaya dön. false → uygulamadan çık
  back() {
    if (Dialog.isOpen) { Dialog.close(); return true; }
    if (Cast.sheetOpen) { Cast.closeSheet(); return true; }
    const menu = $('#account-menu');
    if (!menu.hidden) {
      menu.hidden = true;
      $('.profile-chip')?.classList.remove('open');
      $('.profile-chip')?.focus();
      return true;
    }
    if ($$('.row-menu-list').some((l) => !l.hidden)) { closeRowMenus(); return true; }
    if (!$('#modal').hidden) { Detail.close(); return true; }
    if (Player.isOpen) { Player.close(); return true; }
    if (!$('#login').hidden && this.changing) { this.cancelChange(); return true; }
    if (!$('#login').hidden) return false;
    const input = $('#search-input');
    if (this.route?.name === 'search' || $('#search').classList.contains('open')) {
      input.value = '';
      input.blur();
      $('#search').classList.remove('open', 'has-text');
      this.leaveSearch();
      return true;
    }
    if (this.route && this.route.name !== 'home') {
      const prev = this.history.pop();
      this.go(prev ? prev.name : 'home', prev ? prev.params : {}, { back: true });
      return true;
    }
    return false;
  },

  go(name, params = {}, { replace = false, back = false } = {}) {
    if (!this.api) return;
    if (this.route?.name === 'live') Live.leave();
    Detail.close();
    if (!replace && !back && this.route && this.route.name !== 'search' && this.route.name !== name) {
      this.history.push(this.route);
      if (this.history.length > 30) this.history.shift();
    }
    if (name === 'home') this.history = [];
    if (!replace && this.route && this.route.name !== 'search') this.prevRoute = this.route;
    this.route = { name, params };

    if (name !== 'search') {
      const input = $('#search-input');
      input.value = '';
      $('#search').classList.remove('open', 'has-text');
    }
    $$('.nav-links a').forEach((a) => a.classList.toggle('active', a.dataset.route === name || (name === 'category' && a.dataset.route === ((params.from || params.type) === 'movie' ? 'movies' : (params.from || params.type) === 'series' ? 'series' : 'live'))));

    // Görünümü yenile (eski asenkron işler kopuk düğüme yazsın)
    const old = $('#view');
    const view = old.cloneNode(false);
    view.className = 'view';
    old.replaceWith(view);
    const nav = $('#nav');
    nav.classList.toggle('solid', name === 'live');
    view.addEventListener('scroll', () => {
      if (name !== 'live') nav.classList.toggle('solid', view.scrollTop > 40);
    }, { passive: true });

    const render = {
      home: () => Views.home(view),
      movies: () => Views.movies(view),
      series: () => Views.series(view),
      category: () => Views.category(view, params),
      mylist: () => Views.mylist(view),
      search: () => Views.search(view, params),
      live: () => Live.render(view, params),
    }[name];
    Spatial.autoFocus(view);
    Promise.resolve(render?.()).catch((e) => {
      if (!view.isConnected) return;
      view.innerHTML = `<div class="page-top">${emptyHtml('alert', 'Bir sorun oluştu', e.message || 'İçerik yüklenemedi.')}</div>`;
    });
  },

  /* ---------- Klavye ---------- */
  bindKeys() {
    document.addEventListener('keydown', (e) => {
      if (Dialog.isOpen) {
        if (e.key === 'Escape') { e.preventDefault(); Dialog.close(); }
        return;
      }
      if (Player.onKey(e)) { e.preventDefault(); return; }
      if (Player.isOpen) return;
      if (!$('#modal').hidden) {
        if (e.key === 'Escape') Detail.close();
        return;
      }
      if ((e.metaKey && e.key === 'f') || (e.key === '/' && !e.target.matches('input'))) {
        if (!$('#shell').hidden) { e.preventDefault(); this.openSearch(); }
        return;
      }
      if (this.route?.name === 'live' && Live.onKey(e)) e.preventDefault();
    });
  },
};

window.addEventListener('DOMContentLoaded', () => App.init());
