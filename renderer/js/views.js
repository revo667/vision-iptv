/* Sayfalar: Ana sayfa, Filmler, Diziler, Kategori, Listem, Arama */

const TYPE_LABEL = { movie: 'Film', series: 'Dizi', live: 'Canlı' };

const AIR_DAYS = ['Pazartesi', 'Salı', 'Çarşamba', 'Perşembe', 'Cuma', 'Cumartesi', 'Pazar'];
const DAY_NAMES = AIR_DAYS.map(normText).concat(['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']);

function airDay(item, category) {
  for (const source of [item.airDay, category]) {
    const words = normText(source).split(/[^a-z]+/);
    const index = DAY_NAMES.findIndex((day) => words.includes(day));
    if (index >= 0) return index % 7;
  }
  const name = normText(item.name).replace(/[^a-z0-9]+/g, ' ');
  return /\b(evlilik guzeldir|alti ustu istanbul|uzak sehir)\b/.test(name) ? 0 : -1;
}

const Views = {
  dailyPick(items, today = new Date()) {
    const watched = new Set(Library.recentList().map((x) => Library.favKey(x)));
    const candidates = items.filter((x) => (x.icon || x.backdrop) && !x.asSeries);
    const fresh = candidates.filter((x) => !watched.has(Library.favKey(x)));
    const pool = fresh.length ? fresh : candidates;
    if (!pool.length) return null;
    const year = today.getFullYear();
    const score = (x) => (+x.rating || 0) - 0.6 * Math.max(0, year - (+x.year || year - 5));
    pool.sort((a, b) => score(b) - score(a) || b.added - a.added);
    const day = Date.UTC(year, today.getMonth(), today.getDate()) / 86400000;
    const shortlist = pool.filter((x) => score(x) >= score(pool[0]) - 1).slice(0, 5);
    return shortlist[day % shortlist.length];
  },

  async home(view) {
    view.innerHTML = `
      <section class="hero skeleton" id="hero" aria-label="Günün önerisi"><div class="hero-media"></div></section>
      <div class="rows" id="rows"><div id="home-recent"></div></div>`;
    const rows = $('#rows', view);

    const libRows = () => [
      { title: 'İzlemeye Devam Et', kind: 'continue', load: async () => Library.continueList() },
      { title: 'Listem', load: async () => Library.favList().filter((x) => x.type !== 'live').map(reg), more: () => App.go('mylist') },
    ];
    const libAnchor = h('<div class="lib-rows"></div>');
    rows.appendChild(libAnchor);
    Views.refreshLibraryRows = () => {
      const top = $('#home-recent', view);
      if (!top) return;
      top.innerHTML = '';
      if (Library.recentList().length) createRow(top, { title: 'Son İzlenenler', kind: 'recent', limit: Infinity, load: () => Views.recents() });
      if (!libAnchor.isConnected) return;
      libAnchor.innerHTML = '';
      libRows().forEach((o) => createRow(libAnchor, o));
    };

    Views.refreshLibraryRows();
    const [vc, sc, lc] = await Promise.all([
      Catalog.visibleCategories('movie'),
      Catalog.visibleCategories('series'),
      Catalog.visibleCategories('live'),
    ]);
    if (!view.isConnected) return;

    const movies = Views.collection('movie', 'latest').catch(() => []);
    const series = Views.collection('series', 'latest').catch(() => []);
    Views.collectionRow(rows, 'movie', 'latest', 'Yeni Filmler', () => movies);
    Views.collectionRow(rows, 'series', 'latest', 'Yeni Diziler', () => series);
    Promise.all([movies, series]).then((lists) => {
      if (!view.isConnected) return;
      const pick = Views.dailyPick(lists.flat());
      return renderHero($('#hero', view), pick ? [pick] : [], 'Günün önerisi · ');
    }).catch(() => $('#hero', view)?.remove());
    const max = Math.max(vc.length, sc.length, lc.length);
    for (let i = 0; i < max; i++) {
      if (vc[i]) createRow(rows, rowForCategory('movie', vc[i]));
      if (sc[i]) createRow(rows, rowForCategory('series', sc[i]));
      if (lc[i]) createRow(rows, rowForCategory('live', lc[i]));
    }
    if (!max) rows.insertAdjacentHTML('beforeend', emptyHtml('film', 'İçerik bulunamadı', 'Hesabında görüntülenecek film veya dizi yok.'));
  },

  // Yetişkin içerikler gizliyse son izlenenlerde de görünmesin
  async recents(page) {
    const api = App.api;
    const list = Library.recentList().filter((x) => !page || (page === 'live') === (x.type === 'live'));
    const last = page === 'live' && Library.lastChannel();
    if (last) {
      const index = list.findIndex((x) => String(x.id) === String(last.id));
      const saved = index >= 0 ? list.splice(index, 1)[0] : null;
      list.unshift({ ...last, ...saved, type: 'live' });
    }
    const blocked = new Set();
    await Promise.all([...new Set(list.map((x) => x.type))].map(async (type) => {
      for (const c of await Catalog.categories(type)) {
        if (Settings.hideAdult && c.adult) blocked.add(`${type}:${c.id}`);
      }
    }));
    if (App.api !== api) return [];
    return list.filter((x) => {
      if (Settings.hideAdult && (blocked.has(`${x.type}:${x.cat}`) || ADULT_RE.test(x.name))) return false;
      const kind = Catalog.kindOf(x.type, x.cat);
      return kind !== 'hidden' && (!page || kind === page);
    }).slice(0, page === 'live' ? 15 : page ? 10 : Infinity).map((x) => reg({ ...x, ...getItem(x.type, x.id) }));
  },

  async collection(type, key) {
    if (key === 'recent') return Views.recents(type);
    return (await Views.groupCatalog(type))[key];
  },

  async groupCatalog(type) {
    const cats = await Catalog.pageCategories(type);
    const names = new Map(cats.map((c) => [`${c.type}:${c.id}`, c.name]));
    const sources = type === 'movie' ? ['movie'] : ['series', ...(cats.some((c) => c.type === 'movie') ? ['movie'] : [])];
    const lists = await Promise.all(sources.map((source) => Catalog.all(source)));
    const days = Store.get(Library.k('airDays'), {});
    const seen = new Set();
    const items = lists.flat().filter((x) => {
      const id = `${x.type}:${x.id}`;
      if (seen.has(id) || (x.asSeries ? 'series' : x.type) !== type || (Settings.hideAdult && ADULT_RE.test(x.name))) return false;
      seen.add(id);
      return true;
    });
    items.sort((a, b) => b.added - a.added || b.id - a.id);
    const groups = { latest: items.slice(0, 50) };
    if (type === 'series') {
      AIR_DAYS.forEach((_, i) => { groups[i] = []; });
      for (const x of items) {
        const day = days[Library.favKey(x)] ?? airDay(x, names.get(`${x.type}:${x.cat}`));
        groups[day]?.push(x);
      }
    }
    return groups;
  },

  collectionRow(rows, type, key, title, load = () => Views.collection(type, key)) {
    return createRow(rows, {
      title, load, limit: 50,
      more: () => App.go('category', { type, name: title, collection: key }),
    });
  },

  async catalogPage(view, type) {
    const title = type === 'movie' ? 'Filmler' : 'Diziler';
    view.innerHTML = `
      <section class="hero skeleton" id="hero"><div class="hero-media"></div></section>
      <div class="rows" id="rows">
        <div class="page-head floating">
          <h1 class="page-title">${title}</h1>
          <label class="select">${icon('chevDown')}<select id="cat-select"><option value="">Tüm kategoriler</option></select></label>
        </div>
      </div>`;
    view.classList.add('catalog-view');
    const cats = await Catalog.pageCategories(type);
    if (!view.isConnected) return;
    const sel = $('#cat-select', view);
    sel.insertAdjacentHTML('beforeend', cats.map((c) => `<option value="${esc(c.type)}:${esc(c.id)}">${esc(c.name)}</option>`).join(''));
    sel.onchange = () => {
      const c = cats.find((x) => `${x.type}:${x.id}` === sel.value);
      if (c) App.go('category', { type: c.type, id: c.id, name: c.name, from: type });
    };
    const rows = $('#rows', view);
    if (!cats.length) {
      rows.insertAdjacentHTML('beforeend', emptyHtml('film', 'Kategori bulunamadı', 'Bu bölümde içerik yok.'));
      $('#hero', view).remove();
      return;
    }
    Catalog.items(cats[0].type, cats[0].id).then((items) => {
      const hero = $('#hero', view);
      if (hero) renderHero(hero, type === 'series' ? [...items.filter((x) => x.backdrop), ...items] : items);
    }).catch(() => $('#hero', view)?.remove());
    const recent = h('<div></div>');
    rows.appendChild(recent);
    Views.refreshLibraryRows = () => {
      if (!recent.isConnected) return;
      recent.replaceChildren();
      Views.collectionRow(recent, type, 'recent', 'Son İzlenenler');
    };
    Views.refreshLibraryRows();
    // Yedi gün ve yeni eklenenler aynı katalog isteğini ve sıralamayı paylaşır.
    let groups;
    const addRow = (key, title) => Views.collectionRow(rows, type, key, title,
      async () => (await (groups ??= Views.groupCatalog(type)))[key]);
    addRow('latest', 'Son Eklenenler');
    if (type === 'series') AIR_DAYS.forEach((day, i) => addRow(String(i), day));
    for (const c of cats) createRow(rows, rowForCategory(c.type, c, { tag: false, page: type }));
  },

  movies(view) { return Views.catalogPage(view, 'movie'); },
  series(view) { return Views.catalogPage(view, 'series'); },

  async category(view, { type, id, name, from, collection }) {
    const back = from || type;
    view.innerHTML = `
      <div class="page-top">
        <div class="page-head">
          <a class="back-link" id="back">${icon('chevLeft')}${back === 'movie' ? 'Filmler' : back === 'series' ? 'Diziler' : 'Canlı TV'}</a>
        </div>
        <div class="page-head">
          <h1 class="page-title">${esc(name)}</h1>
          <span class="page-sub" id="count"></span>
          <div class="spacer"></div>
          <input class="filter-input" id="filter" placeholder="Bu kategoride ara" spellcheck="false">
          <label class="select">${icon('chevDown')}<select id="sort">
            <option value="default">Varsayılan sıra</option>
            <option value="new">En yeni eklenen</option>
            <option value="az">A → Z</option>
            <option value="rating">En yüksek puan</option>
          </select></label>
        </div>
        <div id="grid-wrap"><div class="center-load"><div class="spinner"></div></div></div>
      </div>`;
    if (back !== 'live') view.classList.add('catalog-view');
    if (collection === 'recent') $('#sort', view).closest('label').hidden = true;
    $('#back', view).onclick = () => App.go(back === 'movie' ? 'movies' : back === 'series' ? 'series' : 'live');
    let items;
    try {
      items = collection ? await Views.collection(type, collection) : await Catalog.items(type, id);
    } catch (e) {
      $('#grid-wrap', view).innerHTML = emptyHtml('alert', 'Yüklenemedi', e.message);
      return;
    }
    if (!view.isConnected) return;
    const render = () => {
      const q = normText($('#filter', view).value);
      let list = q ? items.filter((x) => normText(x.name).includes(q)) : items.slice();
      const s = $('#sort', view).value;
      if (s === 'new') list.sort((a, b) => b.added - a.added);
      if (s === 'az') list.sort((a, b) => a.name.localeCompare(b.name, 'tr'));
      if (s === 'rating') list.sort((a, b) => (b.rating || 0) - (a.rating || 0));
      $('#count', view).textContent = `${list.length} içerik`;
      if (collection && !items.length) {
        const hint = collection === 'recent' ? 'İzlediğin son 10 içerik burada görünür.' : collection === 'latest' ? 'Katalogda içerik bulunamadı.' : 'Bu gün için yayın bilgisi bulunan dizi yok.';
        $('#grid-wrap', view).innerHTML = emptyHtml('tv', name, hint);
        return;
      }
      renderGrid($('#grid-wrap', view), list, type === 'live' ? 'channel' : 'poster');
    };
    $('#filter', view).addEventListener('input', debounce(render, 200));
    $('#sort', view).onchange = render;
    render();
  },

  mylist(view) {
    const movies = Library.favList('movie').map(reg);
    const series = Library.favList('series').map(reg);
    const lists = Library.chLists().filter((l) => l.items.length);
    view.innerHTML = `<div class="page-top"><div class="page-head"><h1 class="page-title">Listem</h1></div><div id="ml"></div></div>`;
    const ml = $('#ml', view);
    if (!movies.length && !series.length && !lists.length) {
      ml.innerHTML = emptyHtml('heart', 'Listen henüz boş', 'Beğendiğin film ve dizilerde + simgesine, kanallarda ★ simgesine tıklayarak listene ekleyebilirsin.');
      return;
    }
    const section = (title, list, kind) => {
      if (!list.length) return;
      ml.insertAdjacentHTML('beforeend', `<h2 class="section-title">${title} <small>${list.length}</small></h2>`);
      const w = document.createElement('div');
      ml.appendChild(w);
      renderGrid(w, list, kind);
    };
    section('Filmler', movies, 'poster');
    section('Diziler', series, 'poster');
    for (const l of lists) section(`★ ${esc(l.name)}`, l.items.map(reg), 'channel');
  },

  async search(view, { q }) {
    view.innerHTML = `<div class="page-top"><div class="page-head"><h1 class="page-title">“${esc(q)}” için sonuçlar</h1></div><div id="sr"><div class="center-load"><div class="spinner"></div><div>Katalog taranıyor… İlk aramada biraz sürebilir.</div></div></div></div>`;
    const nq = normText(q);
    const [movies, series, live] = await Promise.all([
      Catalog.all('movie').catch(() => []),
      Catalog.all('series').catch(() => []),
      Catalog.all('live').catch(() => []),
    ]);
    if (!view.isConnected || App.route?.params?.q !== q) return;
    const match = (list) => {
      const starts = [], contains = [];
      for (const x of list) {
        const n = normText(x.name);
        if (n.startsWith(nq)) starts.push(x);
        else if (n.includes(nq)) contains.push(x);
      }
      return [...starts, ...contains].slice(0, 120);
    };
    const r = { movie: match(movies.filter((x) => !x.asSeries)), series: match([...series, ...movies.filter((x) => x.asSeries)]), live: match(live) };
    const sr = $('#sr', view);
    sr.innerHTML = '';
    if (!r.movie.length && !r.series.length && !r.live.length) {
      sr.innerHTML = emptyHtml('search', 'Sonuç bulunamadı', `“${q}” ile eşleşen film, dizi veya kanal yok. Farklı bir yazım dene.`);
      return;
    }
    const section = (title, list, kind) => {
      if (!list.length) return;
      sr.insertAdjacentHTML('beforeend', `<h2 class="section-title">${title} <small>${list.length}</small></h2>`);
      const w = document.createElement('div');
      sr.appendChild(w);
      renderGrid(w, list, kind);
    };
    section('Kanallar', r.live, 'channel');
    section('Filmler', r.movie, 'poster');
    section('Diziler', r.series, 'poster');
  },
};

function rowForCategory(type, cat, { tag = true, page } = {}) {
  const kind = Catalog.kindOf(type, cat.id);
  return {
    title: cat.name,
    tag: tag ? TYPE_LABEL[kind === 'series' ? 'series' : type] : '',
    kind: type === 'live' ? 'channel' : 'poster',
    load: async () => {
      const items = await Catalog.items(type, cat.id);
      // İçerik incelenince kategori başka bölüme ait çıktıysa bu sayfada gösterme
      if (page && Catalog.kindOf(type, cat.id) !== page) return [];
      return items;
    },
    more: type === 'live'
      ? () => App.go('live', { cat: cat.id })
      : () => App.go('category', { type, id: cat.id, name: cat.name, from: Catalog.kindOf(type, cat.id) === 'series' ? 'series' : type }),
    actions: categoryActions(type, cat),
  };
}

// Satırdaki ⋯ menüsü: kategoriyi Filmler/Diziler arasında taşı veya gizle
function categoryActions(type, cat) {
  const acts = [];
  const moveTo = (row, kind) => {
    Catalog.setOverride('movie', cat.id, kind);
    Items.forEach((it) => { if (it.type === 'movie' && String(it.cat) === cat.id) it.asSeries = kind === 'series'; });
    toast(`“${cat.name}” ${kind === 'series' ? 'Diziler' : 'Filmler'} bölümüne taşındı`);
    const r = App.route?.name;
    if (r === 'movies' || r === 'series') {
      row.style.display = 'none';
      return;
    }
    // Ana sayfada etiketi ve menüyü güncelle
    const tagEl = $('.row-tag', row);
    if (tagEl) tagEl.textContent = TYPE_LABEL[kind];
    const fresh = categoryActions(type, cat);
    const holder = h(rowMenuHtml(fresh));
    $('.row-menu', row).replaceWith(holder);
    bindRowMenu(row, fresh);
  };
  if (type === 'movie') {
    if (Catalog.kindOf('movie', cat.id) === 'series') acts.push({ icon: 'film', label: 'Filmler bölümüne taşı', run: (row) => moveTo(row, 'movie') });
    else acts.push({ icon: 'tv', label: 'Diziler bölümüne taşı', run: (row) => moveTo(row, 'series') });
  }
  acts.push({
    icon: 'eyeOff',
    label: 'Bu kategoriyi gizle',
    run: (row) => {
      Catalog.setOverride(type, cat.id, 'hidden');
      row.style.display = 'none';
      toast(`“${cat.name}” gizlendi — profil menüsünden geri getirebilirsin`);
    },
  });
  return acts;
}

// Büyük listeleri parça parça çiz
function renderGrid(container, items, kind) {
  container.innerHTML = '';
  if (!items.length) {
    container.innerHTML = emptyHtml('search', 'Sonuç yok', 'Filtreyi değiştirmeyi dene.');
    return;
  }
  const grid = h(`<div class="grid ${kind === 'channel' ? 'channels' : ''}"></div>`);
  const sentinel = h('<div class="grid-sentinel"></div>');
  container.append(grid, sentinel);
  let i = 0;
  const CHUNK = 90;
  const more = () => {
    const slice = items.slice(i, i + CHUNK);
    i += slice.length;
    grid.insertAdjacentHTML('beforeend', slice.map((x) => (kind === 'channel' ? Card.channel(x) : Card.poster(x))).join(''));
    if (i >= items.length) io.disconnect();
  };
  const io = new IntersectionObserver((en) => { if (en[0].isIntersecting) more(); }, { rootMargin: '800px 0px' });
  more();
  io.observe(sentinel);
}

function emptyHtml(ic, title, text) {
  return `<div class="empty">${icon(ic)}<h3>${esc(title)}</h3><p>${esc(text || '')}</p></div>`;
}
