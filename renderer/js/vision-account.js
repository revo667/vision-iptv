/* Vision hesabı ekranları: giriş, hesap oluşturma, kurtarma, şifre değiştirme */

const VisionUI = {
  // TV'de şifre yazmak yerine kodla bağlanılır
  get first() { return window.native?.isTv ? 'pair' : 'login'; },

  show(mode = 'login', { cancel } = {}) {
    this.mode = mode;
    if (cancel !== undefined) this.cancel = cancel;
    $('#shell').hidden = true;
    $('#login').hidden = false;
    $('#login-form').hidden = true;
    const f = $('#vision-form');
    f.hidden = false;
    const user = f.elements.username?.value || '';
    const field = (name, label, { type = 'text', max = 64, ac = 'off' } = {}) => `
      <label class="field"><input name="${name}" type="${type}" placeholder=" " maxlength="${max}" spellcheck="false" autocapitalize="none" autocorrect="off" autocomplete="${ac}"><span>${label}</span></label>`;
    const link = (to, text) => `<button type="button" class="login-link" data-vz="${to}">${text}</button>`;
    const pw2 = field('password2', 'Şifre (tekrar)', { type: 'password' });
    const out = this.cancel ? link('cancel', 'Vazgeç') : link('guest', 'Hesapsız devam et');
    if (mode === 'pair') {
      f.innerHTML = `
        <h1>Vision hesabına bağlan</h1>
        <p class="muted">Telefonunda ya da bilgisayarında Vision’ı aç: profil menüsü → <b>Cihaz bağla</b>. Sonra bu kodu gir.</p>
        <div class="recovery-code pair-code" id="pair-code">····-····</div>
        <div class="login-error" id="vision-error" hidden></div>
        <div class="login-links">${link('login', 'Kullanıcı adıyla gir')}${out}</div>`;
      this.pair();
      Spatial.autoFocus($('#login'));
      return;
    }
    const V = {
      login: {
        title: 'Vision hesabı', sub: 'Listelerin ve kaldığın yerler tüm cihazlarında aynı olsun.', ok: 'Giriş yap',
        body: field('username', 'Kullanıcı adı', { max: 24, ac: 'username' }) + field('password', 'Şifre', { type: 'password', ac: 'current-password' }),
        links: link('register', 'Hesap oluştur') + link('recover', 'Şifremi unuttum') + (window.native?.isTv ? link('pair', 'Kodla bağlan') : '') + out,
      },
      register: {
        title: 'Hesap oluştur', sub: 'Kayıt için bir davet kodu gerekiyor.', ok: 'Hesabı oluştur',
        body: field('invite', 'Davet kodu', { max: 12 }) + field('username', 'Kullanıcı adı (a-z, 0-9)', { max: 24 }) + field('password', 'Şifre (en az 8 karakter)', { type: 'password' }) + pw2,
        links: link('login', 'Zaten hesabım var'),
      },
      recover: {
        title: 'Şifreni yenile', sub: 'Hesap açarken verilen kurtarma kodunu gir. Diğer cihazlarda yeniden giriş yapman gerekecek.', ok: 'Şifreyi yenile',
        body: field('username', 'Kullanıcı adı', { max: 24 }) + field('code', 'Kurtarma kodu', { max: 40 }) + field('password', 'Yeni şifre (en az 8 karakter)', { type: 'password' }) + pw2,
        links: link('login', 'Girişe dön'),
      },
      change: {
        title: 'Şifre değiştir', sub: 'Girişli cihazların açık kalır, kurtarma kodun değişmez.', ok: 'Kaydet',
        body: field('password', 'Yeni şifre (en az 8 karakter)', { type: 'password' }) + pw2,
        links: link('cancel', 'Vazgeç'),
      },
    }[mode];
    f.innerHTML = `
      <h1>${V.title}</h1><p class="muted">${V.sub}</p>${V.body}
      <div class="login-error" id="vision-error" hidden></div>
      <button class="btn btn-primary btn-block" type="submit"><span class="btn-label">${V.ok}</span><span class="spinner sm"></span></button>
      <div class="login-links">${V.links}</div>`;
    if (f.elements.username) f.elements.username.value = user;
    Spatial.autoFocus($('#login'));
  },

  bind() {
    const f = $('#vision-form');
    f.addEventListener('click', (e) => {
      const to = e.target.closest('[data-vz]')?.dataset.vz;
      if (!to) return;
      if (to === 'guest') App.showLogin();
      else if (to === 'cancel') this.cancel?.();
      else this.show(to);
    });
    f.addEventListener('submit', (e) => { e.preventDefault(); this.submit(f); });
  },

  async pair() {
    const run = (this.pairRun = {});
    const stopped = () => this.pairRun !== run || this.mode !== 'pair' || $('#vision-form').hidden || $('#login').hidden;
    while (!stopped()) {
      try {
        const ok = await Vision.pairWait((code) => { $('#pair-code').textContent = code; $('#vision-error').hidden = true; }, stopped);
        if (ok) { toast('Hesaba bağlandı'); await this.enter(); }
        return;
      } catch (e) {
        if (stopped()) return;
        const err = $('#vision-error');
        err.textContent = e instanceof VisionError ? e.message : 'Bir sorun oluştu, yeniden deneniyor.';
        err.hidden = false;
        await new Promise((r) => setTimeout(r, 5000));
      }
    }
  },

  // Telefon / bilgisayar: ekrandaki kodu gir, cihazı onayla
  async pairDevice() {
    const code = await Dialog.prompt({ title: 'TV’de görünen kodu gir', placeholder: 'ör. K7M4-P2QX', ok: 'Devam' });
    if (!code) return;
    try {
      const { pub, device } = await Vision.pairLook(code);
      if (!(await Dialog.confirm({ title: `“${device.name}” bağlansın mı?`, text: 'Bu cihaz hesabındaki listelere ve IPTV aboneliğine erişecek. Yalnızca kodu kendi ekranında görüyorsan onayla.', ok: 'Bağla' }))) return;
      await Vision.pairApprove(code, pub);
      toast(`“${device.name}” bağlandı`);
    } catch (e) { toast(e instanceof VisionError ? e.message : 'Cihaz bağlanamadı', 5000); }
  },

  devices() {
    const me = Sync.session.deviceId;
    const ago = (t) => { const d = Math.floor((Sync.now() - t) / 86400000); return d < 1 ? 'bugün' : `${d} gün önce`; };
    const html = () => `
      <h3>Bağlı cihazlar</h3>
      <div class="fp-lists">${Sync.devices.map((d) => `
        <div class="dev-row">${icon(d.kind === 'tv' ? 'tv' : d.kind === 'phone' ? 'phone' : 'laptop')}
          <span class="fp-name">${esc(d.name)}<small>${d.id === me ? 'Bu cihaz' : d.online ? 'Çevrimiçi' : `Son görülme: ${ago(d.seen)}`}</small></span>
          <button class="icon-btn" data-dlg="rename" data-id="${esc(d.id)}" title="Yeniden adlandır">${icon('pencil')}</button>
          ${d.id === me ? '' : `<button class="icon-btn danger" data-dlg="remove" data-id="${esc(d.id)}" title="Hesaptan çıkar">${icon('close')}</button>`}
        </div>`).join('') || '<div class="fp-empty">Sunucuya bağlı değilsin. Bağlanınca cihazların burada görünür.</div>'}</div>
      <div class="dialog-acts"><button class="btn btn-primary btn-sm" data-dlg="close">Tamam</button></div>`;
    const box = Dialog.open(html(), { cls: 'fav-picker' });
    const again = () => setTimeout(() => this.devices(), 350); // sunucudan yeni liste gelsin
    box.onclick = async (e) => {
      const b = e.target.closest('[data-dlg]');
      if (!b) return;
      if (b.dataset.dlg === 'close') return Dialog.close();
      const d = Sync.devices.find((x) => x.id === b.dataset.id);
      if (!d) return;
      try {
        if (b.dataset.dlg === 'rename') {
          const name = await Dialog.prompt({ title: 'Cihaz adı', value: d.name });
          if (name) await Vision.renameDevice(d.id, name);
        } else if (await Dialog.confirm({ title: `“${d.name}” çıkarılsın mı?`, text: 'Listeler ve abonelik bilgileri o cihazdan silinir.', ok: 'Çıkar', danger: true })) await Vision.removeDevice(d.id);
      } catch (err) { toast(err instanceof VisionError ? err.message : 'İşlem yapılamadı'); }
      again();
    };
  },

  problem(v) {
    if ('username' in v && !/^[a-z0-9_.-]{3,24}$/.test(Vision.name(v.username))) return 'Kullanıcı adı 3-24 karakter olmalı; harf (a-z), rakam, nokta, tire ve alt çizgi kullanılabilir.';
    if ('invite' in v && !v.invite.trim()) return 'Davet kodunu gir.';
    if ('code' in v && !v.code.trim()) return 'Kurtarma kodunu gir.';
    if (!v.password) return 'Şifreni gir.';
    if ('password2' in v && v.password.length < 8) return 'Şifre en az 8 karakter olmalı.';
    if ('password2' in v && v.password !== v.password2) return 'Şifreler aynı değil.';
    return '';
  },

  async submit(f) {
    const btn = $('[type=submit]', f);
    if (btn.classList.contains('loading')) return;
    const v = Object.fromEntries(new FormData(f));
    const err = $('#vision-error');
    const fail = (msg) => { err.textContent = msg; err.hidden = false; };
    err.hidden = true;
    const p = this.problem(v);
    if (p) return fail(p);
    btn.classList.add('loading');
    try {
      if (this.mode === 'change') {
        await Vision.changePassword(v.password);
        toast('Şifren değiştirildi');
        return this.cancel?.();
      }
      if (this.mode === 'register') {
        const code = await Vision.register(v);
        await this.showCode(code);
      } else if (this.mode === 'recover') await Vision.recover(v);
      else await Vision.login(v);
      await this.enter();
    } catch (e) {
      if (!(e instanceof VisionError)) console.error(e);
      fail(e.code === 'credentials' ? (this.mode === 'recover' ? 'Kullanıcı adı veya kurtarma kodu hatalı.' : 'Kullanıcı adı veya şifre hatalı.') : e instanceof VisionError ? e.message : 'Bir sorun oluştu. Tekrar dene.');
    } finally {
      btn.classList.remove('loading');
    }
  },

  // Kurtarma kodu yalnızca burada görünür: "Kaydettim" denmeden kapanmaz
  showCode(code) {
    return new Promise((resolve) => {
      const f = $('#vision-form');
      f.innerHTML = `
        <h1>Kurtarma kodun</h1>
        <p class="muted">Bu kodu bir yere kaydet, bir daha gösterilmeyecek. Şifreni unutursan hesabına yalnızca bu kodla veya giriş yaptığın başka bir cihazdan dönebilirsin. İkisi de yoksa verilerin geri getirilemez.</p>
        <div class="recovery-code">${esc(code)}</div>
        <button type="button" class="btn btn-glass btn-block" id="code-copy">${icon('copy')}<span class="btn-label">Kopyala</span></button>
        <button type="button" class="btn btn-primary btn-block" id="code-ok"><span class="btn-label">Kaydettim, devam et</span></button>`;
      $('#code-copy').onclick = async () => {
        await (window.native?.copy ? window.native.copy(code) : navigator.clipboard.writeText(code));
        toast('Kurtarma kodu kopyalandı');
      };
      $('#code-ok').onclick = () => resolve();
      Spatial.autoFocus($('#login'));
    });
  },

  // Giriş tamam: hesaptaki IPTV aboneliği gelsin, varsa doğrudan içeri gir
  async enter() {
    const end = Date.now() + 10000;
    while (Sync.status !== 'online' && Sync.session && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
    const acc = await AccountStore.load();
    this.cancel = null;
    if (acc) {
      App.fillLogin(acc);
      App.showLogin(true);
      await App.login(acc, { silent: true });
    } else {
      App.showLogin();
    }
  },

  statusText() {
    if (Sync.problem === 'full') return 'Hesap dolu, yeni kayıtlar eşitlenmiyor';
    if (Sync.status === 'online') return Sync.pending ? 'Eşitleniyor…' : 'Eşitlendi';
    return Sync.status === 'connecting' ? 'Bağlanıyor…' : 'Çevrimdışı, değişiklikler bekliyor';
  },
  menuHtml() {
    if (!Vision.available) return '';
    if (!Sync.session) return `<button class="menu-item" data-act="vision-login">${icon('refresh')}Vision hesabına gir<small class="menu-meta">Cihazları eşitle</small></button>`;
    return `
      <div class="menu-item menu-info">${icon('refresh')}${esc(Sync.session.username)}<small class="menu-meta" id="sync-state">${this.statusText()}</small></div>
      <button class="menu-item" data-act="vision-pair">${icon('plus')}Cihaz bağla</button>
      <button class="menu-item" data-act="vision-devices">${icon('tv')}Bağlı cihazlar</button>
      <button class="menu-item" data-act="vision-password">${icon('pencil')}Vision şifresini değiştir</button>
      <button class="menu-item" data-act="change-iptv">${icon('tv')}IPTV aboneliğini değiştir</button>`;
  },
};
