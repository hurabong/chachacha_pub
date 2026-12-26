// 공개 저장소에 놓이는 겉 페이지. 암호화된 게임을 받아 풀고, 이 기기에 남겨 인터넷 없이도 연다.
(() => {
  const $ = (id) => document.getElementById(id);
  const CACHE = 'chachacha-game'; // sw.js도 같은 이름을 남겨 둔다.
  const META = 'game-meta.json';
  const CHECK_MS = 2500; // 새 버전이 있는지 묻는 시간
  const STALL_MS = 6000; // 받는 중에 이만큼 끊기면 가지고 있던 게임을 연다.
  const REST_MS = 30 * 60e3; // 이만큼 쉬었다 돌아오면 새 버전을 다시 살핀다.
  const bytes = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

  // ---- 열쇠: 비밀번호는 남기지 않고, 꺼내 볼 수 없는 열쇠만 기기에 둔다 ----

  function locker(mode, act) {
    return new Promise((done, fail) => {
      const open = indexedDB.open('chachacha-lock', 1);
      open.onupgradeneeded = () => open.result.createObjectStore('keys');
      open.onerror = () => fail(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const t = db.transaction('keys', mode);
        const r = act(t.objectStore('keys'));
        t.oncomplete = () => { db.close(); done(r.result); };
        t.onabort = t.onerror = () => { db.close(); fail(t.error); };
      };
    });
  }
  const storedKey = () => locker('readonly', (s) => s.get('key')).catch(() => null);
  const keepKey = (salt, key) => locker('readwrite', (s) => s.put({ salt, key }, 'key')).catch(() => {});

  // 아이패드 자판이 바꿔 넣는 것들은 같은 비밀번호로 친다. scripts/pack.mjs와 똑같아야 한다.
  const plainPassword = (s) => s.normalize('NFKC').replace(/[‘’‚′]/g, "'").replace(/[“”„″]/g, '"').replace(/[‐-―−]/g, '-').replace(/\s+/g, '').toLowerCase();
  async function deriveKey(password, meta) {
    const raw = await crypto.subtle.importKey('raw', new TextEncoder().encode(plainPassword(password)), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt: bytes(meta.salt), iterations: meta.iterations }, raw, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
  }
  // 앞 12바이트가 iv, 나머지가 내용이다. 비밀번호가 다르면 null
  const decrypt = (key, data) => crypto.subtle.decrypt({ name: 'AES-GCM', iv: data.subarray(0, 12) }, key, data.subarray(12)).catch(() => null);
  const fits = async (key, meta) => !!(await decrypt(key, bytes(meta.check)));

  // ---- 받기와 보관 ----

  async function latest() {
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), CHECK_MS * (navigator.onLine ? 1 : 0.4));
    try {
      const r = await fetch('version.json', { cache: 'no-store', signal: stop.signal });
      const meta = r.ok ? await r.json() : null;
      return meta?.format === 1 ? meta : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  async function kept() {
    try {
      const cache = await caches.open(CACHE);
      const meta = await (await cache.match(META))?.json();
      const game = meta && await cache.match(meta.file);
      return game ? { meta, data: new Uint8Array(await game.arrayBuffer()) } : null;
    } catch {
      return null;
    }
  }

  async function keep({ meta, data }) {
    try {
      const cache = await caches.open(CACHE);
      await cache.put(meta.file, new Response(data));
      await cache.put(META, new Response(JSON.stringify(meta)));
      for (const r of await cache.keys()) if (!r.url.endsWith(META) && !r.url.endsWith(meta.file)) await cache.delete(r);
    } catch { /* 저장 공간이 없으면 이번에만 연다 */ }
  }

  async function download(meta) {
    const stop = new AbortController();
    let timer = setTimeout(() => stop.abort(), STALL_MS);
    try {
      const r = await fetch(meta.file, { signal: stop.signal });
      if (!r.ok) return null;
      const data = new Uint8Array(meta.size);
      let n = 0;
      const reader = r.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        clearTimeout(timer);
        timer = setTimeout(() => stop.abort(), STALL_MS);
        if (n + value.length > meta.size) return null;
        data.set(value, n);
        n += value.length;
        $('bar').value = n / meta.size;
      }
      return n === meta.size ? { meta, data } : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  // ---- 화면 ----

  function show(text, { form = false, retry = false, bar = false } = {}) {
    $('text').textContent = text;
    $('form').hidden = !form;
    $('retry').hidden = !retry;
    $('bar').hidden = !bar;
    const apple = /iPad|iPhone/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
    $('home').hidden = !(form && apple && !navigator.standalone);
  }

  function askPassword(meta, first) {
    show(first ? '비밀번호를 한 번만 넣어 주세요' : '비밀번호가 바뀌었어요. 새 비밀번호를 넣어 주세요', { form: true });
    $('peek').onclick = () => {
      const hide = $('password').type === 'text';
      $('password').type = hide ? 'password' : 'text';
      $('peek').textContent = hide ? '보기' : '가리기';
    };
    return new Promise((done) => {
      $('form').onsubmit = async (e) => {
        e.preventDefault();
        $('open').disabled = true;
        $('text').textContent = '확인하고 있어요';
        const typed = $('password').value;
        const again = (text) => { $('open').disabled = false; show(text, { form: true }); $('password').focus(); };
        if (/[ㄱ-ㆎ가-힣]/.test(typed)) { again('한글이 들어 있어요. 영어 자판으로 바꿔서 넣어 주세요'); return; }
        // 화면을 열어 둔 사이 비밀번호를 바꿔 다시 올렸을 수 있다.
        const now = await latest();
        if (now && now.salt !== meta.salt) { location.reload(); return; }
        let key = null;
        try { key = await deriveKey(typed, meta); } catch { again('이 기기에서 확인하지 못했어요. 다시 눌러 주세요'); return; }
        if (!await fits(key, meta)) { again(`비밀번호가 달라요. 지금 넣은 것은 ${typed.trim().length}글자예요. 글자를 보면서 다시 넣어 주세요`); return; }
        $('open').disabled = false;
        $('password').value = '';
        await keepKey(meta.salt, key);
        done(key);
      };
    });
  }

  function start(html, version) {
    // 주소가 그대로라서 만든 차가 든 저장소도 그대로 쓴다.
    document.open();
    document.write(html);
    document.close();
    // 홈 화면 앱은 며칠씩 켜져 있기도 하다. 오래 쉬었다 돌아왔을 때만 새 버전으로 바꾼다.
    let left = 0;
    document.addEventListener('visibilitychange', async () => {
      if (document.hidden) { left = Date.now(); return; }
      if (!left || Date.now() - left < REST_MS) return;
      const now = await latest();
      if (now && now.version !== version) location.reload();
    });
  }

  async function run() {
    show('차차차를 준비하고 있어요');
    if (!globalThis.crypto?.subtle) { show('이 주소에서는 열 수 없어요. https로 시작하는 주소로 열어 주세요'); return; }
    const [fresh, old, saved] = await Promise.all([latest(), kept(), storedKey()]);
    const tryOpen = async (key, pack) => {
      const plain = key && pack && await decrypt(key, pack.data);
      return plain ? new TextDecoder().decode(plain) : null;
    };
    // 비밀번호가 같으면 salt도 같다. salt가 다르면 비밀번호가 바뀐 것이다.
    let key = saved?.key;
    const want = fresh ?? old?.meta;
    if (!want) { show('인터넷에 연결한 뒤 다시 열어 주세요', { retry: true }); return; }
    if (!key || saved.salt !== want.salt) key = await askPassword(want, !key);

    let pack = old;
    if (fresh && fresh.version !== old?.meta.version) {
      show(old ? '새 버전을 받고 있어요' : '차차차를 받고 있어요', { bar: true });
      pack = await download(fresh) ?? old;
    }
    let html = await tryOpen(key, pack);
    if (html && pack !== old) await keep(pack);
    if (!html && pack !== old) { pack = old; html = await tryOpen(key, old); }
    if (!html && fresh && pack) {
      // 보관한 파일이 망가졌으면 한 번 새로 받는다.
      pack = await download(fresh);
      html = await tryOpen(key, pack);
      if (html) await keep(pack);
    }
    if (!html) { show('게임을 다 받지 못했어요. 인터넷을 확인해 주세요', { retry: true }); return; }
    start(html, pack.meta.version);
  }

  $('retry').onclick = () => location.reload();
  navigator.serviceWorker?.register('sw.js').catch(() => {});
  run().catch(() => show('게임을 열지 못했어요', { retry: true }));
})();
