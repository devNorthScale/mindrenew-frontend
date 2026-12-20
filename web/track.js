// Medição de uso do MindRenew. Roda só no próprio app (primeira parte), sem serviço de terceiros.
// Registra: tela aberta, toque (elemento, texto do botão e posição), tempo na tela e até onde a pessoa rolou.
// Nunca registra o que a pessoa digita: campos de texto, relato e e-mail ficam de fora. Respeita "não rastrear" do navegador.
(() => {
  // Em outro app: <script src=".../track.js" data-endpoint=".../api/t/ext" data-key="trk_..." data-auto="hash|path"></script>
  const tag = document.currentScript;
  const endpoint = (tag && tag.dataset.endpoint) || '/api/t';
  const key = tag && tag.dataset.key;
  if (navigator.doNotTrack === '1' || window.doNotTrack === '1') return;

  const rnd = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`);
  let visitor;
  try {
    visitor = localStorage.getItem('mr_v');
    if (!visitor) localStorage.setItem('mr_v', (visitor = rnd()));
  } catch {
    visitor = rnd();
  }
  const sid = rnd();
  const queue = [];
  let off = false;
  let cur = null;

  const docHeight = () => Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0);
  const depthNow = () => Math.min(100, Math.round(((window.scrollY + window.innerHeight) / Math.max(1, docHeight())) * 100));
  const push = (event) => {
    if (off) return;
    queue.push({ ...event, at: Date.now() });
    if (queue.length > 200) queue.shift();
  };

  function flush() {
    if (off || !queue.length) return;
    const now = Date.now();
    const batch = queue.splice(0, 40).map(({ at, ...e }) => ({ ...e, a: now - at }));
    try {
      fetch(endpoint, {
        method: 'POST',
        headers: key ? { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` } : { 'Content-Type': 'application/json', 'x-app': '1' },
        body: JSON.stringify({ v: visitor, s: sid, e: batch }),
        keepalive: true,
        credentials: key ? 'omit' : 'same-origin',
      }).catch(() => {});
    } catch {}
    if (queue.length) setTimeout(flush, 500);
  }

  function visibleTime() {
    if (!cur) return 0;
    return cur.visibleMs + (cur.shownAt ? Date.now() - cur.shownAt : 0);
  }

  function closeView() {
    if (!cur) return;
    push({ t: 'leave', r: cur.route, d: visibleTime(), sd: Math.max(cur.depth, depthNow()), vw: window.innerWidth, vh: window.innerHeight, dh: docHeight() });
    cur = null;
  }

  /** Chamada pela tela a cada troca de tela: "home", "recipe", "steps/2", "login"... */
  function view(route) {
    if (off) return;
    closeView();
    cur = { route, visibleMs: 0, shownAt: document.visibilityState === 'visible' ? Date.now() : 0, depth: 0 };
    // A altura da página só é conhecida depois que a tela termina de montar.
    requestAnimationFrame(() => push({ t: 'view', r: route, vw: window.innerWidth, vh: window.innerHeight, dh: docHeight() }));
  }

  const SELECTOR = 'button, a, [role=button], input, select, textarea, label, summary, [data-track], .nav-item';
  function describe(el) {
    const tag = el.tagName.toLowerCase();
    const href = tag === 'a' ? el.getAttribute('href') || '' : '';
    const id = el.id ? `#${el.id}` : '';
    const cls = !id && el.classList && el.classList.length ? `.${el.classList[0]}` : '';
    return `${tag}${id}${cls}${href.startsWith('#/') ? `[${href}]` : ''}`.slice(0, 60);
  }
  function labelOf(el) {
    // Campos digitáveis e tudo marcado como privado nunca têm o texto lido.
    if (/^(input|textarea|select)$/i.test(el.tagName) || el.closest('[data-private]')) return null;
    const text = el.getAttribute('data-track') || el.getAttribute('aria-label') || el.innerText || '';
    return text.replace(/\s+/g, ' ').trim().slice(0, 40) || null;
  }

  document.addEventListener(
    'click',
    (event) => {
      if (off || !cur || !(event.target instanceof Element)) return;
      const el = event.target.closest(SELECTOR) || event.target;
      const width = Math.max(1, document.documentElement.clientWidth);
      push({
        t: 'click', r: cur.route, el: describe(el), lb: labelOf(el),
        x: Math.min(1, Math.max(0, event.pageX / width)), y: Math.round(event.pageY),
        vw: window.innerWidth, vh: window.innerHeight, dh: docHeight(),
      });
    },
    true,
  );

  window.addEventListener(
    'scroll',
    () => {
      if (cur) cur.depth = Math.max(cur.depth, depthNow());
    },
    { passive: true },
  );

  document.addEventListener('visibilitychange', () => {
    if (cur) {
      if (document.visibilityState === 'hidden' && cur.shownAt) {
        cur.visibleMs += Date.now() - cur.shownAt;
        cur.shownAt = 0;
      } else if (document.visibilityState === 'visible' && !cur.shownAt) cur.shownAt = Date.now();
    }
    if (document.visibilityState === 'hidden') {
      // Fecha a tela atual e reabre quando a pessoa voltar, para o tempo não contar com o app em segundo plano.
      const route = cur && cur.route;
      closeView();
      flush();
      if (route) cur = { route, visibleMs: 0, shownAt: 0, depth: 0, resumed: true };
    } else if (cur && cur.resumed) {
      cur.shownAt = Date.now();
      cur.resumed = false;
    }
  });
  window.addEventListener('pagehide', () => {
    closeView();
    flush();
  });
  setInterval(flush, 5000);

  // Modo automático para apps de fora: cada troca de endereço (#hash ou caminho) vira uma visualização.
  if (tag && (tag.dataset.auto === 'hash' || tag.dataset.auto === 'path')) {
    const routeNow = () => {
      const raw = tag.dataset.auto === 'hash' ? location.hash.replace(/^#\/?/, '') : location.pathname.replace(/^\//, '');
      view((raw || 'home').toLowerCase().replace(/[^a-z0-9:/_-]/g, '-').slice(0, 40));
    };
    window.addEventListener(tag.dataset.auto === 'hash' ? 'hashchange' : 'popstate', routeNow);
    routeNow();
  }

  window.mrTrack = {
    view,
    /** A visualização do painel e quem desligou a medição não enviam nada. */
    off() {
      off = true;
      queue.length = 0;
    },
  };
})();
