/* Uçtan uca şifreleme: kayıtlar cihazda hesap anahtarıyla şifrelenir, sunucu içeriği ve şifreyi görmez.
   Şifre → PBKDF2 → { authKey: sunucuya giriş kanıtı, wrapKey: hesap anahtarını saran anahtar } */
const Vault = (() => {
  const enc = new TextEncoder();
  const dec = new TextDecoder();
  const subtle = () => crypto.subtle;
  const ITER = 210000;
  const CODE = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

  const toB64 = (buf) => {
    const a = new Uint8Array(buf);
    let s = '';
    for (let i = 0; i < a.length; i += 8192) s += String.fromCharCode(...a.subarray(i, i + 8192));
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  };
  const fromB64 = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
  const random = (n) => crypto.getRandomValues(new Uint8Array(n));

  async function expand(secret, info) {
    const k = await subtle().importKey('raw', secret, 'HKDF', false, ['deriveBits']);
    return subtle().deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: enc.encode(info) }, k, 256);
  }
  const aes = (raw) => subtle().importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
  async function encrypt(key, bytes) {
    const iv = random(12);
    const ct = new Uint8Array(await subtle().encrypt({ name: 'AES-GCM', iv }, key, bytes));
    const out = new Uint8Array(12 + ct.length);
    out.set(iv);
    out.set(ct, 12);
    return toB64(out);
  }
  async function decrypt(key, text) {
    const a = fromB64(text);
    return subtle().decrypt({ name: 'AES-GCM', iv: a.subarray(0, 12) }, key, a.subarray(12));
  }
  async function pair(secret) {
    return { authKey: toB64(await expand(secret, 'vision-auth')), wrapKey: await aes(await expand(secret, 'vision-wrap')) };
  }

  return {
    ITER,
    newSalt: () => toB64(random(16)),
    newKey: () => toB64(random(32)),
    async derive(password, salt, iter) {
      const k = await subtle().importKey('raw', enc.encode(password.normalize('NFC')), 'PBKDF2', false, ['deriveBits']);
      return pair(await subtle().deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: fromB64(salt), iterations: iter }, k, 256));
    },
    // 25 karakter ≈ 123 bit: tahmin edilemez, yavaş türetme gerekmez
    newRecovery() {
      let s = '';
      while (s.length < 25) for (const b of random(32)) if (b < 248 && s.length < 25) s += CODE[b % 31];
      return s.match(/.{5}/g).join('-');
    },
    fromRecovery: (code) => pair(enc.encode(String(code).toUpperCase().replace(/[^A-Z0-9]/g, ''))),
    /* Cihaz eşleştirme: hesap anahtarı, yeni cihazın geçici açık anahtarına şifrelenir (ECDH) */
    async pairKeys() {
      const k = await subtle().generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
      return { pub: toB64(await subtle().exportKey('raw', k.publicKey)), priv: k.privateKey };
    },
    async pairKey(priv, pub) {
      const other = await subtle().importKey('raw', fromB64(pub), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
      return aes(await expand(await subtle().deriveBits({ name: 'ECDH', public: other }, priv, 256), 'vision-pair'));
    },
    wrap: (wrapKey, key) => encrypt(wrapKey, fromB64(key)),
    unwrap: async (wrapKey, text) => toB64(await decrypt(wrapKey, text)),
    async open(key) {
      const raw = fromB64(key);
      const mac = await subtle().importKey('raw', await expand(raw, 'vision-id'), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
      const box = await aes(await expand(raw, 'vision-data'));
      return {
        id: async (name) => toB64(await subtle().sign('HMAC', mac, enc.encode(name))),
        seal: (obj) => encrypt(box, enc.encode(JSON.stringify(obj))),
        unseal: async (text) => JSON.parse(dec.decode(await decrypt(box, text))),
      };
    },
  };
})();
