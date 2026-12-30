/* Kayıt eşlemesi: uygulama listeleri tek parça JSON olarak tutar, eşitleme ise tek tek kayıtlarla yapılır.
   Kayıt adı = depo anahtarı + "\n" + alt ad. */
const Records = (() => {
  const MAPS = new Set(['favs', 'progress', 'recents', 'catKinds']);
  const GLOBAL = new Set(['hideAdult', 'audioLang', 'subLang']);
  const same = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b);

  function kind(storeKey) {
    if (GLOBAL.has(storeKey)) return 'scalar';
    const i = storeKey.lastIndexOf(':');
    if (i < 0) return null;
    const name = storeKey.slice(i + 1);
    return MAPS.has(name) ? 'map' : name === 'chLists' ? 'lists' : name === 'lastChannel' ? 'scalar' : null;
  }

  // Liste sırası: var olan sıra numarası artıyorsa korunur, bozulduysa yeniden verilir
  function positions(lists) {
    let last = -1;
    return lists.map((l) => (last = Number.isInteger(l.pos) && l.pos > last ? l.pos : last + 1));
  }

  function flatten(k, blob) {
    if (k === 'scalar') return blob == null ? {} : { '': blob };
    if (k === 'map') return blob || {};
    const out = {};
    const lists = Array.isArray(blob) ? blob : [];
    const pos = positions(lists);
    lists.forEach((l, i) => {
      out[`L:${l.id}`] = { name: l.name, t: l.t, pos: pos[i] };
      for (const x of l.items) out[`I:${l.id}:${x.id}`] = x;
    });
    return out;
  }

  return {
    kind,
    join: (storeKey, sub) => `${storeKey}\n${sub}`,
    split(name) { const i = name.indexOf('\n'); return [name.slice(0, i), name.slice(i + 1)]; },
    flatten: (storeKey, blob) => flatten(kind(storeKey), blob),
    diff(storeKey, prev, next) {
      const a = this.flatten(storeKey, prev);
      const b = this.flatten(storeKey, next);
      const out = [];
      for (const s of Object.keys(b)) if (!(s in a) || !same(a[s], b[s])) out.push({ sub: s, value: b[s] });
      for (const s of Object.keys(a)) if (!(s in b)) out.push({ sub: s, value: undefined });
      return out;
    },
    /* Gelen kaydı işler → { blob, orphan }. value undefined = silinmiş.
       orphan: kanalın listesi henüz gelmedi, kayıt bekletilmeli. */
    apply(storeKey, blob, sub, value) {
      const k = kind(storeKey);
      if (k === 'scalar') return { blob: value === undefined ? null : value };
      if (k === 'map') {
        const o = { ...(blob || {}) };
        if (value === undefined) delete o[sub]; else o[sub] = value;
        return { blob: o };
      }
      let lists = Array.isArray(blob) ? blob : [];
      // Var olan numaralara dokunma: aynı gruptaki diğer kayıtlar henüz işlenmemiş olabilir
      lists = lists.map((l, i) => ({ ...l, pos: Number.isInteger(l.pos) ? l.pos : i }));
      if (sub.startsWith('L:')) {
        const id = sub.slice(2);
        const old = lists.find((l) => l.id === id);
        lists = lists.filter((l) => l.id !== id);
        if (value !== undefined) lists.push({ id, items: old ? old.items : [], ...value });
        lists.sort((x, y) => x.pos - y.pos || (x.t || 0) - (y.t || 0) || (x.id < y.id ? -1 : 1));
        return { blob: lists };
      }
      const [, listId, chId] = /^I:([^:]*):(.*)$/.exec(sub) || [];
      const l = lists.find((x) => x.id === listId);
      if (!l) return { blob: lists, orphan: value !== undefined };
      const items = l.items.slice();
      const at = items.findIndex((x) => String(x.id) === chId);
      if (value === undefined) { if (at >= 0) items.splice(at, 1); }
      else if (at >= 0) items[at] = value;
      else {
        const before = items.findIndex((x) => (x.t || 0) > (value.t || 0));
        items.splice(before < 0 ? items.length : before, 0, value);
      }
      l.items = items;
      return { blob: lists };
    },
  };
})();
