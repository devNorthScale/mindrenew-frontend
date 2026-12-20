// Painel de info produtos (leitura). A política de segurança do app não aceita estilo inline: larguras e tamanhos dinâmicos
// entram por data-w / data-h e são aplicados depois da renderização.

const root = document.querySelector('#root');
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const num = (n) => (n == null ? '—' : Number(n).toLocaleString('pt-BR'));
const pct = (n) => (n == null ? '—' : `${Math.round(n * 100)}%`);
const dtf = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
const dt = (iso) => (iso ? dtf.format(new Date(iso)) : '—');
const dayOf = (iso) => (iso ? new Date(iso).toLocaleDateString('pt-BR') : '—');
const ago = (iso) => {
  if (!iso) return 'nunca';
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 90) return 'agora há pouco';
  if (s < 3600) return `há ${Math.round(s / 60)} min`;
  if (s < 172800) return `há ${Math.round(s / 3600)} h`;
  return `há ${Math.round(s / 86400)} dias`;
};
const hours = (h) => (h == null ? '—' : h < 1 ? `${Math.round(h * 60)} min` : h < 48 ? `${Math.round(h)} h` : `${Math.round(h / 24)} dias`);
const secs = (s) => (s == null ? '—' : s < 60 ? `${s}s` : `${Math.floor(s / 60)}min ${s % 60}s`);

const STATUS = {
  nunca_entrou: 'Comprou e nunca entrou', sem_registro: 'Entrou, sem registro', ativo: 'Ativo (7 dias)', parado: 'Parado', sem_acesso: 'Sem acesso',
};
const ROTAS = {
  login: 'Tela de acesso', 'no-access': 'Sem assinatura ativa', onboarding: 'Questionário', home: 'Home', recipe: 'Receita', prep: 'Preparo (início)',
  'steps/1': 'Preparo · etapa 1', 'steps/2': 'Preparo · etapa 2', 'steps/3': 'Preparo · etapa 3', 'steps/4': 'Preparo · etapa 4', 'prep-done': 'Preparo concluído',
  checkin: 'Registro do dia', done: 'Registro feito', progress: 'Progresso', services: 'Serviços', profile: 'Perfil', 'profile/edit': 'Editar perfil',
  'profile/accessibility': 'Acessibilidade', 'profile/privacy': 'Privacidade e dados', 'day/:date': 'Dia anterior',
};
const rota = (r) => ROTAS[r] || r;

class ApiError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}
async function api(path, { method = 'GET', body } = {}) {
  const write = method !== 'GET';
  const res = await fetch(`/admin/api${path}`, {
    method, credentials: 'same-origin', cache: 'no-store',
    headers: write ? { 'content-type': 'application/json', 'x-app': '1' } : {},
    body: write ? JSON.stringify(body ?? {}) : undefined,
  });
  let data = null;
  try { data = await res.json(); } catch {}
  if (!res.ok) throw new ApiError(data?.error || 'Falha na requisição.', res.status);
  return data;
}

const S = { me: null, app: 'mindrenew', dias: 30, teste: false, apps: null };
const qs = (o) => new URLSearchParams(Object.entries(o).filter(([, v]) => v !== '' && v != null && v !== false)).toString();
const common = () => qs({ app: S.app, dias: S.dias, teste: S.teste ? '1' : '' });

// ---------- Utilidades de tela ----------

function applySizes(scope = root) {
  scope.querySelectorAll('[data-w]').forEach((el) => { el.style.width = `${el.dataset.w}%`; });
}
function bars(rows, { warn = false } = {}) {
  const max = Math.max(1, ...rows.map((r) => r.v));
  return `<div class="bars">${rows.map((r) => `<div class="brow"><span>${esc(r.l)}</span><div class="track"><div class="fill${warn ? ' warn' : ''}" data-w="${Math.round((r.v / max) * 100)}"></div></div><span class="v">${esc(r.t ?? num(r.v))}</span></div>`).join('')}</div>`;
}
function chart(title, dias, values, color = '#1673e6') {
  const W = 360, H = 110, pad = 6, max = Math.max(1, ...values), bw = (W - pad * 2) / values.length;
  const total = values.reduce((a, b) => a + b, 0);
  const rects = values.map((v, i) => {
    const h = (v / max) * (H - 24);
    return `<rect x="${(pad + i * bw + 1).toFixed(1)}" y="${(H - 16 - h).toFixed(1)}" width="${Math.max(1, bw - 2).toFixed(1)}" height="${h.toFixed(1)}" rx="1.5" fill="${color}"><title>${esc(dayOf(dias[i]))}: ${v}</title></rect>`;
  }).join('');
  return `<div class="card chart"><h3>${esc(title)}</h3><div class="total">${num(total)}</div>
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(title)}">${rects}
      <text class="ax" x="${pad}" y="${H - 3}">${esc(dayOf(dias[0]))}</text><text class="ax" x="${W - pad}" y="${H - 3}" text-anchor="end">${esc(dayOf(dias[dias.length - 1]))}</text>
      <text class="ax" x="${W - pad}" y="9" text-anchor="end">máx. ${max}</text></svg></div>`;
}
const pill = (status) => `<span class="pill ${esc(status)}">${esc(STATUS[status] || status)}</span>`;
const table = (head, body, { empty = 'Nada por aqui ainda.' } = {}) =>
  body.length ? `<div class="table-wrap"><table><thead><tr>${head}</tr></thead><tbody>${body.join('')}</tbody></table></div>` : `<div class="card empty">${esc(empty)}</div>`;

function modal(html, onReady) {
  const bg = document.createElement('div');
  bg.className = 'modal-bg';
  bg.innerHTML = `<div class="modal" role="dialog" aria-modal="true">${html}</div>`;
  document.body.append(bg);
  const close = () => bg.remove();
  bg.addEventListener('click', (e) => { if (e.target === bg) close(); });
  bg.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', close));
  onReady?.(bg, close);
  return close;
}

// ---------- Moldura ----------

const NAV = [['catalogo', 'Catálogo'], ['visao', 'Visão geral'], ['leads', 'Leads'], ['paginas', 'Páginas'], ['mapa', 'Mapa de calor'], ['config', 'Configurações']];

function frame(active, content) {
  const apps = S.apps || [{ slug: 'mindrenew', name: 'MindRenew' }];
  root.innerHTML = `
    <header class="top"><div class="top-in">
      <div class="logo">Info <span>Produtos</span></div>
      <nav class="nav">${NAV.map(([k, l]) => `<a href="#/${k}" class="${k === active || (k === 'leads' && active === 'lead') ? 'on' : ''}">${l}</a>`).join('')}</nav>
      <div class="ctrl">
        <select id="f-app" aria-label="App">${apps.map((a) => `<option value="${esc(a.slug)}"${a.slug === S.app ? ' selected' : ''}>${esc(a.name)}</option>`).join('')}</select>
        <select id="f-dias" aria-label="Período">${[7, 14, 30, 90, 365].map((d) => `<option value="${d}"${d === S.dias ? ' selected' : ''}>${d === 365 ? '1 ano' : `${d} dias`}</option>`).join('')}</select>
        <label class="small"><input type="checkbox" id="f-teste"${S.teste ? ' checked' : ''}> contas de teste</label>
        <span class="muted small">${esc(S.me?.email || '')}</span>
        <button class="btn ghost small" id="sair">Sair</button>
      </div>
    </div></header>
    <main class="wrap">${content}</main>`;
  root.querySelector('#f-app').addEventListener('change', (e) => { S.app = e.target.value; render(); });
  root.querySelector('#f-dias').addEventListener('change', (e) => { S.dias = Number(e.target.value); render(); });
  root.querySelector('#f-teste').addEventListener('change', (e) => { S.teste = e.target.checked; render(); });
  root.querySelector('#sair').addEventListener('click', async () => { await api('/logout', { method: 'POST' }).catch(() => {}); S.me = null; loginScreen(); });
  applySizes();
}

// ---------- Login ----------

function loginScreen(message = '') {
  root.innerHTML = `<div class="login card"><h1>Info Produtos</h1><p class="muted">Painel interno da The NorthScale.</p>
    <form id="lf"><input type="email" id="le" placeholder="E-mail" autocomplete="username" required><input type="password" id="lp" placeholder="Senha" autocomplete="current-password" required>
    <p class="err" id="lerr">${esc(message)}</p><button class="btn" type="submit">Entrar</button></form></div>`;
  root.querySelector('#lf').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/login', { method: 'POST', body: { email: root.querySelector('#le').value, password: root.querySelector('#lp').value } });
      await start();
    } catch (err) { root.querySelector('#lerr').textContent = err.message; }
  });
}

// ---------- Catálogo ----------

async function viewCatalog() {
  const { apps } = await api(`/apps?${qs({ teste: S.teste ? '1' : '' })}`);
  S.apps = apps;
  const card = (a) => {
    const k = a.kpis;
    return `<div class="card">
      <div class="head"><div class="grow"><h2>${esc(a.name)} ${a.self ? '<span class="pill teste">este app</span>' : ''}</h2>
        <div class="muted small">${a.url ? `<a href="${esc(a.url)}" target="_blank" rel="noopener">${esc(a.url)}</a>` : 'sem endereço'}</div></div>
        <span class="pill ${a.status === 'active' ? 'ativo' : ''}">${esc({ active: 'No ar', paused: 'Pausado', retired: 'Aposentado' }[a.status] || a.status)}</span></div>
      <p class="small"><span class="dot ${a.saude ? (a.saude.ok ? 'ok' : 'bad') : ''}"></span>${a.saude ? (a.saude.ok ? `Respondendo (${a.saude.ms} ms)` : 'Sem resposta agora') : 'Sem endereço para checar'}</p>
      ${k ? `<div class="mini">
          <div><b>${num(k.base_ativa)}</b><div class="muted small">com acesso</div></div>
          <div><b>${pct(k.taxa_entrada)}</b><div class="muted small">já entraram</div></div>
          <div><b>${num(k.ativos_7d)}</b><div class="muted small">ativos (7 dias)</div></div>
          <div><b>${num(k.nunca_entraram)}</b><div class="muted small">nunca entraram</div></div></div>`
        : `<p class="small">${a.medindo ? `Medindo uso: ${num(a.uso_30d?.eventos)} eventos e ${num(a.uso_30d?.visitantes)} visitantes em 30 dias.` : '<b>Medição de uso não conectada.</b> Gere uma chave e coloque o medidor no app.'}</p>`}
      <dl class="kv small">
        <dt>Código</dt><dd>${a.repo ? `<a href="${esc(a.repo)}" target="_blank" rel="noopener">repositório</a>` : '—'}</dd>
        <dt>Contêiner</dt><dd>${esc(a.container || '—')}${a.port ? ` · porta ${a.port}` : ''}</dd>
        <dt>Servidor</dt><dd>${esc(a.vps || '—')}</dd>
        <dt>Stripe (palavra-chave)</dt><dd>${esc(a.stripe_keyword || '—')}</dd>
      </dl>
      ${a.notes ? `<p class="muted small">${esc(a.notes)}</p>` : ''}
      <div class="bar-tools">
        <button class="btn small" data-act="ver" data-slug="${esc(a.slug)}">Abrir leitura</button>
        <button class="btn ghost small" data-act="edit" data-slug="${esc(a.slug)}">Editar</button>
        ${a.self ? '' : `<button class="btn ghost small" data-act="key" data-slug="${esc(a.slug)}">${a.chave_de_medicao ? 'Trocar chave de medição' : 'Gerar chave de medição'}</button>`}
      </div></div>`;
  };
  frame('catalogo', `<div class="head"><div class="grow"><h1>Catálogo de aplicativos</h1><p class="muted">Todos os apps de info produto, onde rodam e se estão sendo medidos.</p></div>
      <button class="btn" id="novo">Novo app</button></div>
    <div class="grid g2">${apps.map(card).join('')}</div>`);
  root.querySelector('#novo').addEventListener('click', () => editApp());
  root.querySelectorAll('[data-act]').forEach((b) => b.addEventListener('click', async () => {
    const a = apps.find((x) => x.slug === b.dataset.slug);
    if (b.dataset.act === 'ver') { S.app = a.slug; location.hash = '#/visao'; }
    if (b.dataset.act === 'edit') editApp(a);
    if (b.dataset.act === 'key') showKey(a);
  }));
}

function editApp(a) {
  const f = (name, label, type = 'text') => `<label>${label}</label><input type="${type}" name="${name}" value="${esc(a?.[name] ?? '')}">`;
  modal(`<h2>${a ? `Editar ${esc(a.name)}` : 'Novo app'}</h2><form id="af">
    ${a ? '' : f('slug', 'Identificador (letras minúsculas, números e hífen)')}
    ${f('name', 'Nome')}${f('url', 'Endereço (https://…)', 'url')}${f('repo', 'Repositório', 'url')}${f('container', 'Contêiner')}${f('port', 'Porta', 'number')}${f('vps', 'Servidor')}${f('stripe_keyword', 'Palavra-chave do Stripe')}
    <label>Situação</label><select name="status">${['active', 'paused', 'retired'].map((s) => `<option value="${s}"${(a?.status || 'active') === s ? ' selected' : ''}>${{ active: 'No ar', paused: 'Pausado', retired: 'Aposentado' }[s]}</option>`).join('')}</select>
    <label>Observações</label><textarea name="notes">${esc(a?.notes ?? '')}</textarea>
    <p class="err" id="aerr"></p><div class="row"><button type="button" class="btn ghost" data-close>Cancelar</button><button class="btn" type="submit">Salvar</button></div></form>`,
  (bg, close) => bg.querySelector('#af').addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(e.target).entries());
    try {
      if (a) await api(`/apps/${encodeURIComponent(a.slug)}`, { method: 'PUT', body });
      else await api('/apps', { method: 'POST', body: { slug: body.slug, name: body.name, url: body.url } });
      close(); viewCatalog();
    } catch (err) { bg.querySelector('#aerr').textContent = err.message; }
  }));
}

function showKey(a) {
  modal(`<h2>Chave de medição de ${esc(a.name)}</h2>
    <p>${a.chave_de_medicao ? 'Já existe uma chave. Gerar outra <b>invalida a atual</b>.' : 'Ainda não existe chave.'} A chave só envia eventos de uso e aparece uma vez.</p>
    <div class="row"><button class="btn ghost" data-close>Fechar</button><button class="btn" id="gerar">Gerar chave</button></div><div id="out"></div>`,
  (bg) => bg.querySelector('#gerar').addEventListener('click', async () => {
    const { key } = await api(`/apps/${encodeURIComponent(a.slug)}/key`, { method: 'POST' });
    const snippet = `<script src="${location.origin}/track.js" data-endpoint="${location.origin}/api/t/ext" data-key="${key}" data-auto="hash"></script>`;
    bg.querySelector('#out').innerHTML = `<p class="note">Copie agora: esta chave não aparece de novo.</p><p class="small">Coloque no HTML do app (antes do fim do body). No modo <code>hash</code> cada troca de tela do app vira uma visualização.</p><pre class="code">${esc(snippet)}</pre>`;
    bg.querySelector('#gerar').remove();
  }));
}

// ---------- Visão geral ----------

async function viewOverview() {
  const d = await api(`/overview?${common()}`);
  if (!d.kpis) {
    frame('visao', `<div class="head"><div class="grow"><h1>Visão geral</h1></div></div><div class="card empty">Este app ainda não manda dados de compradores. Veja a aba Páginas para o uso medido, quando houver.</div>`);
    return;
  }
  const k = d.kpis, c = d.contagem || {};
  const kpi = (n, l, cls = '', href = '') => `<${href ? `a href="${href}"` : 'div'} class="kpi ${cls}"><div class="n">${n}</div><div class="l">${l}</div></${href ? 'a' : 'div'}>`;
  const flow = [
    { l: 'Com acesso hoje', v: k.base_ativa },
    { l: 'Já entraram no app', v: k.entraram },
    { l: 'Registraram ao menos 1 dia', v: k.ativos_7d + k.parados },
    { l: 'Ativos nos últimos 7 dias', v: k.ativos_7d },
  ];
  frame('visao', `
    <div class="head"><div class="grow"><h1>Visão geral · ${esc((S.apps?.find((a) => a.slug === S.app) || {}).name || 'MindRenew')}</h1>
      <p class="muted">Quem tem acesso (compradores pelo Stripe via SendTrace) e o que fazem no app. Horários no seu fuso; datas dos gráficos em UTC.</p></div></div>
    <div class="kpis">
      ${kpi(num(k.base_ativa), 'com acesso hoje')}
      ${kpi(`${num(k.entraram)} <span class="small muted">(${pct(k.taxa_entrada)})</span>`, 'já entraram no app', 'good')}
      ${kpi(num(k.nunca_entraram), 'compraram e nunca entraram', k.nunca_entraram ? 'alert' : '', '#/leads?status=nunca_entrou')}
      ${kpi(num(k.sem_registro), 'entraram e não registraram dia', '', '#/leads?status=sem_registro')}
      ${kpi(num(k.ativos_7d), 'ativos nos últimos 7 dias', 'good', '#/leads?status=ativo')}
      ${kpi(num(k.parados), 'parados (7+ dias sem usar)', '', '#/leads?status=parado')}
      ${kpi(hours(k.mediana_horas_ate_entrar), 'mediana até o 1º acesso')}
      ${kpi(num(k.registros), `dias registrados · ${num(k.pontos)} pts`)}
      ${kpi(num(k.preparos_concluidos), 'preparos concluídos')}
    </div>
    <div class="grid g2">
      <div class="card"><h2>Do acesso ao uso</h2>${bars(flow.map((x) => ({ l: x.l, v: x.v, t: `${num(x.v)}${k.base_ativa ? ` · ${pct(x.v / k.base_ativa)}` : ''}` })))}</div>
      <div class="card"><h2>Situação da base</h2>${bars(['nunca_entrou', 'sem_registro', 'ativo', 'parado'].map((s) => ({ l: STATUS[s], v: c[s] || 0 })), { warn: false })}
        <p class="small muted">Fora da conta: ${num(k.sem_acesso)} sem acesso (reembolso, disputa ou vencido)${k.legado_fora ? `, ${num(k.legado_fora)} contas de outro produto` : ''}${k.testes_fora ? `, ${num(k.testes_fora)} de teste` : ''}.</p></div>
    </div>
    <div class="section grid g3">
      ${chart('Entraram na base', d.series.dias, d.series.novos_na_base)}
      ${chart('Primeiros acessos', d.series.dias, d.series.primeiros_acessos, '#25a872')}
      ${chart('Pessoas ativas por dia', d.series.dias, d.series.ativos, '#7a4de8')}
      ${chart('Dias registrados', d.series.dias, d.series.registros, '#e0a43a')}
      ${chart('Visitas à tela de acesso', d.series.dias, d.series.visitas_login, '#8a96ad')}
    </div>
    <p class="small muted">“Entrou na base” é quando o app viu a compra pela primeira vez (lista do SendTrace); a data e o valor da cobrança no Stripe entram numa próxima etapa.</p>`);
}

// ---------- Leads ----------

const lp = { status: '', origem: '', q: '', sort: 'entrada', dir: 'desc', pagina: 1 };

async function viewLeads(params) {
  for (const k of ['status', 'origem', 'q']) if (params.has(k)) lp[k] = params.get(k);
  if (params.has('status') || params.has('origem')) lp.pagina = 1;
  const query = qs({ app: S.app, teste: S.teste ? '1' : '', status: lp.status, origem: lp.origem, q: lp.q, sort: lp.sort, dir: lp.dir, pagina: lp.pagina });
  const [d, ov] = await Promise.all([api(`/leads?${query}`), api(`/overview?${common()}`)]);
  const c = ov.contagem || {};
  const total = Object.values(c).reduce((a, b) => a + b, 0);
  const th = (key, label, cls = '') => `<th class="sort ${cls}" data-sort="${key}">${label}${lp.sort === key ? (lp.dir === 'asc' ? ' ▲' : ' ▼') : ''}</th>`;
  const rows = d.items.map((r) => `<tr class="click" data-id="${r.id}">
      <td>${esc(r.email)} ${r.is_test ? '<span class="pill teste">teste</span>' : ''}<div class="muted small">${esc({ comprador: 'Stripe via SendTrace', manual: 'Manual', legado: 'Outro produto' }[r.origem] || r.origem)}</div></td>
      <td>${pill(r.status)}</td><td>${dt(r.created_at)}</td><td>${dt(r.first_access_at)}</td><td>${r.last_seen_at ? `${ago(r.last_seen_at)}` : '—'}</td>
      <td class="num">${num(r.checkins)}</td><td class="num">${num(r.points)}</td><td class="num">${num(r.logins)}</td><td>${esc(r.aparelho || '—')}</td></tr>`);
  const pages = Math.max(1, Math.ceil(d.total / d.per_page));
  frame('leads', `
    <div class="head"><div class="grow"><h1>Leads</h1><p class="muted">Quem comprou, se entrou e como usa. Clique numa linha para ver o perfil de uso.</p></div>
      <a class="btn ghost" href="/admin/api/leads.csv?${qs({ teste: S.teste ? '1' : '' })}">Exportar CSV</a></div>
    <div class="chips">
      <button class="chip${lp.status ? '' : ' on'}" data-status="">Todos<b>${num(total)}</b></button>
      ${Object.keys(STATUS).filter((s) => s !== 'sem_acesso').map((s) => `<button class="chip${lp.status === s ? ' on' : ''}" data-status="${s}">${STATUS[s]}<b>${num(c[s] || 0)}</b></button>`).join('')}
      <button class="chip${lp.status === 'sem_acesso' ? ' on' : ''}" data-status="sem_acesso">Sem acesso<b>${num(c.sem_acesso || 0)}</b></button>
    </div>
    <div class="bar-tools"><input type="search" id="q" placeholder="Buscar e-mail" value="${esc(lp.q)}">
      <select id="origem"><option value="">Todas as origens</option><option value="comprador"${lp.origem === 'comprador' ? ' selected' : ''}>Stripe via SendTrace</option><option value="manual"${lp.origem === 'manual' ? ' selected' : ''}>Manual</option><option value="legado"${lp.origem === 'legado' ? ' selected' : ''}>Outro produto (legado)</option></select>
      <span class="muted small">${num(d.total)} resultado${d.total === 1 ? '' : 's'}</span></div>
    ${table(`<th class="sort" data-sort="email">E-mail${lp.sort === 'email' ? (lp.dir === 'asc' ? ' ▲' : ' ▼') : ''}</th><th>Situação</th>${th('entrada', 'Entrou na base')}${th('primeiro_acesso', '1º acesso')}${th('ultimo_uso', 'Último uso')}${th('registros', 'Dias', 'num')}${th('pontos', 'Pontos', 'num')}<th class="num">Logins</th><th>Aparelho</th>`, rows, { empty: 'Nenhum lead com esse filtro.' })}
    <div class="pager"><button class="btn ghost small" id="prev"${lp.pagina <= 1 ? ' disabled' : ''}>Anterior</button><span class="small">Página ${d.page} de ${pages}</span><button class="btn ghost small" id="next"${lp.pagina >= pages ? ' disabled' : ''}>Próxima</button></div>`);
  root.querySelectorAll('[data-status]').forEach((b) => b.addEventListener('click', () => { lp.status = b.dataset.status; lp.pagina = 1; viewLeads(new URLSearchParams()); }));
  root.querySelector('#origem').addEventListener('change', (e) => { lp.origem = e.target.value; lp.pagina = 1; viewLeads(new URLSearchParams()); });
  let timer;
  root.querySelector('#q').addEventListener('input', (e) => { clearTimeout(timer); timer = setTimeout(() => { lp.q = e.target.value.trim(); lp.pagina = 1; viewLeads(new URLSearchParams()); }, 350); });
  root.querySelectorAll('th[data-sort]').forEach((h) => h.addEventListener('click', () => { lp.dir = lp.sort === h.dataset.sort && lp.dir === 'desc' ? 'asc' : 'desc'; lp.sort = h.dataset.sort; viewLeads(new URLSearchParams()); }));
  root.querySelectorAll('tr.click').forEach((r) => r.addEventListener('click', () => { location.hash = `#/lead/${r.dataset.id}`; }));
  root.querySelector('#prev').addEventListener('click', () => { lp.pagina--; viewLeads(new URLSearchParams()); });
  root.querySelector('#next').addEventListener('click', () => { lp.pagina++; viewLeads(new URLSearchParams()); });
}

async function viewLead(id) {
  const d = await api(`/leads/${id}?${qs({ teste: '1' })}`);
  const c = d.conta;
  const dias = new Set(d.registros.map((r) => r.local_date));
  const cal = [];
  for (let i = 89; i >= 0; i--) { const day = new Date(Date.now() - i * 86400000).toISOString().slice(0, 10); cal.push(`<i class="${dias.has(day) ? 'on' : ''}" title="${esc(day)}"></i>`); }
  const maxHour = Math.max(1, ...d.horarios);
  frame('lead', `
    <p><a href="#/leads">← Leads</a></p>
    <div class="head"><div class="grow"><h1>${esc(c.email)} ${c.teste ? '<span class="pill teste">teste</span>' : ''}</h1>
      <p>${pill(c.status)} <b>${esc(d.perfil)}</b></p></div></div>
    <div class="grid g2">
      <div class="card"><h3>Conta</h3><dl class="kv">
        <dt>Origem</dt><dd>${esc({ comprador: 'Comprador (Stripe via SendTrace)', manual: 'Acesso manual', legado: 'Outro produto' }[c.origem] || c.origem)}</dd>
        <dt>Assinatura</dt><dd>${esc({ active: 'Ativa', canceled: 'Cancelada', suspended: 'Suspensa' }[c.assinatura] || '—')}${c.fim_do_periodo ? ` até ${dayOf(c.fim_do_periodo)}` : ''}</dd>
        <dt>Entrou na base</dt><dd>${dt(c.entrou_na_base)}</dd>
        <dt>Primeiro acesso</dt><dd>${dt(c.primeiro_acesso)}</dd>
        <dt>Último uso</dt><dd>${dt(c.ultimo_uso)} <span class="muted">(${ago(c.ultimo_uso)})</span></dd>
        <dt>Fuso da conta</dt><dd>${esc(c.fuso || '—')}</dd>
        <dt>Questionário</dt><dd>${c.respondeu_questionario ? 'respondido ou pulado' : 'ainda não'}</dd>
        <dt>Registros / pontos</dt><dd>${num(d.resumo.registros)} dias · ${num(d.resumo.pontos)} pts</dd>
        <dt>Eventos medidos</dt><dd>${num(d.resumo.eventos)}</dd></dl>
        <p class="small muted">Por privacidade o painel não mostra relato, fotos, peso nem condições de saúde.</p></div>
      <div class="card"><h3>Sinais de uso</h3>${d.sinais.length ? `<ul class="plain">${d.sinais.map((s) => `<li>${esc(s)}</li>`).join('')}</ul>` : '<p class="muted">Ainda sem sinais suficientes.</p>'}
        <h3 class="section">Dias registrados (90 dias)</h3><div class="cal">${cal.join('')}</div>
        <h3 class="section">Horário de uso (horário da conta)</h3><div class="hours">${d.horarios.map((h, i) => `<i data-h="${Math.round((h / maxHour) * 100)}" title="${i}h: ${h}"></i>`).join('')}</div>
        <div class="hours-l">${d.horarios.map((_, i) => `<span>${i % 3 === 0 ? i : ''}</span>`).join('')}</div></div>
    </div>
    <div class="section grid g2">
      <div><h2>Telas que usa</h2>${table('<th>Tela</th><th class="num">Vezes</th><th class="num">Tempo</th><th class="num">Rolagem</th>',
        d.telas.map((t) => { const x = d.tempo.find((y) => y.route === t.route); return `<tr><td>${esc(rota(t.route))}</td><td class="num">${t.views}</td><td class="num">${secs(x ? Math.round(x.ms / 1000) : null)}</td><td class="num">${x ? `${x.depth}%` : '—'}</td></tr>`; }), { empty: 'Sem telas medidas ainda (a medição começou com esta versão).' })}</div>
      <div><h2>Onde mais clica</h2>${table('<th>Tela</th><th>Elemento</th><th class="num">Toques</th>',
        d.cliques.map((x) => `<tr><td>${esc(rota(x.route))}</td><td>${esc(x.label || x.el || '—')}</td><td class="num">${x.n}</td></tr>`), { empty: 'Sem toques medidos ainda.' })}</div>
    </div>
    <div class="section grid g2">
      <div><h2>Logins e preparos</h2>${table('<th>Quando</th><th>O que</th>', [
        ...d.logins.slice(0, 8).map((l) => `<tr><td>${dt(l.created_at)}</td><td>Sessão aberta</td></tr>`),
        ...d.preparos.map((p) => `<tr><td>${dt(p.started_at)}</td><td>Preparo ${p.completed_at ? `concluído em ${dt(p.completed_at)}` : `em andamento (etapa ${p.step})`}</td></tr>`)], { empty: 'Nenhum login guardado.' })}
        ${d.aparelhos.length ? `<p class="small muted section">Aparelhos: ${d.aparelhos.map((a) => `${esc(a.agent)} (${esc(a.device)})`).join(', ')}</p>` : ''}</div>
      <div><h2>Últimas ações</h2><div class="card"><ul class="tl">${d.linha_do_tempo.length ? d.linha_do_tempo.map((e) => `<li><span class="muted">${dt(new Date(e.ts).toISOString())}</span><span>${esc({ view: 'tela', click: 'toque', leave: 'saiu', login: 'login', logout: 'saiu da conta', checkin: 'registro do dia', prep_start: 'início do preparo', prep_complete: 'preparo concluído', onboarding: 'questionário', login_denied: 'acesso negado' }[e.type] || e.type)}</span><span>${esc(e.label || (e.route ? rota(e.route) : ''))}</span></li>`).join('') : '<li class="muted">Sem ações medidas ainda.</li>'}</ul></div></div>
    </div>`);
  root.querySelectorAll('.hours i').forEach((i) => { i.style.height = `${Math.max(3, Number(i.dataset.h))}%`; });
}

// ---------- Páginas ----------

async function viewPages() {
  const d = await api(`/pages?${qs({ app: S.app, dias: S.dias })}`);
  const topo = d.funil[0]?.n || 0;
  frame('paginas', `
    <div class="head"><div class="grow"><h1>Páginas e jornada</h1><p class="muted">O que as pessoas abrem, por quanto tempo ficam e onde a jornada perde gente (últimos ${d.dias} dias, com a medição ligada).</p></div></div>
    <div class="grid g2"><div class="card"><h2>Funil</h2>${bars(d.funil.map((f) => ({ l: f.etapa, v: f.n, t: `${num(f.n)}${topo ? ` · ${pct(f.n / topo)}` : ''}` })))}
      <p class="small muted">Cada etapa conta pessoas distintas. “Abriram a tela de acesso” inclui quem ainda não tinha login.</p></div>
      <div class="card"><h2>Aparelhos</h2>${d.aparelhos.length ? bars(d.aparelhos.map((a) => ({ l: { mobile: 'Celular', tablet: 'Tablet', desktop: 'Computador' }[a.device] || a.device, v: a.visitas }))) : '<p class="muted">Sem dados ainda.</p>'}</div></div>
    <div class="section"><h2>Telas</h2>${table('<th>Tela</th><th class="num">Visualizações</th><th class="num">Pessoas</th><th class="num">Tempo médio</th><th class="num">Rolagem média</th><th class="num">Toques</th><th class="num">Toques por visita</th><th></th>',
      d.paginas.map((p) => `<tr><td>${esc(rota(p.route))}<div class="muted small">${esc(p.route)}</div></td><td class="num">${num(p.visualizacoes)}</td><td class="num">${num(p.pessoas)}</td><td class="num">${secs(p.tempo_medio_s)}</td><td class="num">${p.rolagem_media == null ? '—' : `${p.rolagem_media}%`}</td><td class="num">${num(p.cliques)}</td><td class="num">${p.cliques_por_visualizacao}</td><td><a href="#/mapa?rota=${encodeURIComponent(p.route)}">mapa de calor →</a></td></tr>`),
      { empty: 'Ainda não há uso medido. A medição começa quando esta versão do app entra no ar.' })}</div>`);
}

// ---------- Mapa de calor ----------

const WIDTH = { mobile: 390, tablet: 820, desktop: 1180 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function paint(canvas, points) {
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (!points.length) return;
  const max = Math.max(...points.map((p) => p[2]));
  const radius = 34;
  const shade = document.createElement('canvas');
  shade.width = canvas.width; shade.height = canvas.height;
  const sc = shade.getContext('2d');
  for (const [x, y, n] of points) {
    const px = x * canvas.width;
    const g = sc.createRadialGradient(px, y, 0, px, y, radius);
    const a = Math.min(1, 0.18 + 0.82 * (n / max));
    g.addColorStop(0, `rgba(0,0,0,${a})`); g.addColorStop(1, 'rgba(0,0,0,0)');
    sc.fillStyle = g; sc.fillRect(px - radius, y - radius, radius * 2, radius * 2);
  }
  const img = sc.getImageData(0, 0, shade.width, shade.height), d = img.data;
  const ramp = (t) => (t < 0.25 ? [40, 90, 255] : t < 0.5 ? [30, 200, 140] : t < 0.75 ? [250, 220, 40] : [235, 40, 30]);
  for (let i = 0; i < d.length; i += 4) {
    const t = d[i + 3] / 255;
    if (!t) continue;
    const [r, g, b] = ramp(t);
    d[i] = r; d[i + 1] = g; d[i + 2] = b; d[i + 3] = Math.min(235, 40 + t * 215);
  }
  ctx.putImageData(img, 0, 0);
}

const hm = { rota: '', aparelho: 'mobile' };
async function viewHeatmap(params) {
  const { rotas } = await api(`/heatmap/routes?${qs({ app: S.app })}`);
  if (params.get('rota')) hm.rota = params.get('rota');
  const doApp = S.apps?.find((a) => a.slug === S.app);
  const known = [...new Set([...Object.keys(ROTAS).filter((r) => r !== 'day/:date'), ...rotas.map((r) => r.route)])];
  if (!hm.rota) hm.rota = (rotas[0] && rotas[0].route) || 'home';
  const opt = (v, l, cur) => `<option value="${esc(v)}"${v === cur ? ' selected' : ''}>${esc(l)}</option>`;
  frame('mapa', `
    <div class="head"><div class="grow"><h1>Mapa de calor</h1><p class="muted">O app de verdade, com os toques das pessoas por cima. Vermelho = onde mais tocam.</p></div>
      <select id="hm-rota">${known.map((r) => opt(r, `${rota(r)}${rotas.some((x) => x.route === r) ? '' : ' (sem dados)'}`, hm.rota)).join('')}</select>
      <select id="hm-ap">${opt('mobile', 'Celular', hm.aparelho)}${opt('tablet', 'Tablet', hm.aparelho)}${opt('desktop', 'Computador', hm.aparelho)}</select></div>
    <div class="hm"><div class="hm-stage" id="stage"><p class="muted">Montando a tela…</p></div><div id="side"></div></div>`);
  root.querySelector('#hm-rota').addEventListener('change', (e) => { hm.rota = e.target.value; viewHeatmap(new URLSearchParams()); });
  root.querySelector('#hm-ap').addEventListener('change', (e) => { hm.aparelho = e.target.value; viewHeatmap(new URLSearchParams()); });

  const data = await api(`/heatmap?${qs({ app: S.app, rota: hm.rota, aparelho: hm.aparelho, dias: S.dias })}`);
  const reach = data.rolagem;
  root.querySelector('#side').innerHTML = `
    <div class="card"><div class="kpis"><div class="kpi"><div class="n">${num(data.visualizacoes)}</div><div class="l">visualizações</div></div><div class="kpi"><div class="n">${num(data.cliques)}</div><div class="l">toques</div></div></div>
      <h3>Até onde rolam</h3>${data.visualizacoes ? bars([['25', 'Chegam a 25%'], ['50', 'Chegam a 50%'], ['75', 'Chegam a 75%'], ['100', 'Chegam ao fim']].map(([k, l]) => ({ l, v: reach[k] ?? 0, t: reach[k] == null ? '—' : `${reach[k]}%` }))) : '<p class="muted small">Sem dados.</p>'}</div>
    <div class="card section"><h3>Onde mais tocam</h3>${data.elementos.length ? table('<th>Elemento</th><th class="num">Toques</th><th class="num">Pessoas</th>', data.elementos.map((x) => `<tr><td>${esc(x.label || x.el || '—')}<div class="muted small">${esc(x.el || '')}</div></td><td class="num">${x.cliques}</td><td class="num">${x.pessoas}</td></tr>`)) : '<p class="muted small">Nenhum toque medido nesta tela, neste aparelho e período.</p>'}</div>`;

  applySizes(root.querySelector('#side'));
  const stage = root.querySelector('#stage');
  if (!doApp?.self) { stage.innerHTML = '<p class="note warn-note">A visualização das telas só existe para o app deste painel. Para os outros apps use a tabela de elementos.</p>'; return; }
  if (hm.rota === 'day/:date') { stage.innerHTML = '<p class="note warn-note">Esta tela depende de um dia específico; veja os toques na tabela ao lado.</p>'; return; }
  try {
    const needLogin = hm.rota === 'login' || hm.rota === 'no-access' || hm.rota === 'onboarding';
    if (needLogin && hm.rota !== 'login') { stage.innerHTML = '<p class="note warn-note">Esta tela aparece só em situações da conta (sem assinatura ou questionário). Veja os toques na tabela ao lado.</p>'; return; }
    await api('/preview', { method: 'POST' });
    if (hm.rota === 'login') await fetch('/api/logout', { method: 'POST', headers: { 'x-app': '1', 'content-type': 'application/json' }, body: '{}', credentials: 'same-origin' });
    const width = WIDTH[hm.aparelho];
    const [path, hash] = [hm.rota === 'login' ? '/?frame=1' : '/?frame=1', hm.rota === 'login' ? '' : `#/${hm.rota.startsWith('steps/') ? 'steps' : hm.rota}`];
    stage.innerHTML = `<div class="frame" id="fr"><iframe id="ifr" title="App" data-w="" src="${path}${hash}"></iframe><canvas id="cv"></canvas></div>`;
    const fr = stage.querySelector('#fr'), ifr = stage.querySelector('#ifr'), cv = stage.querySelector('#cv');
    ifr.style.width = `${width}px`; ifr.style.height = '900px';
    await new Promise((ok) => { ifr.addEventListener('load', ok, { once: true }); });
    const doc = () => ifr.contentDocument;
    for (let i = 0; i < 40 && !(doc()?.querySelector('.shell, .auth')); i++) await sleep(150);
    if (hm.rota.startsWith('steps/')) {
      for (let i = 1; i < Number(hm.rota.split('/')[1]); i++) { doc().querySelector('#next')?.click(); await sleep(200); }
    }
    await sleep(500);
    const height = Math.max(data.altura_pagina || 0, doc().documentElement.scrollHeight, 600);
    ifr.style.height = `${height}px`;
    cv.width = width; cv.height = height; cv.style.width = `${width}px`; cv.style.height = `${height}px`;
    paint(cv, data.pontos);
    if (!data.pontos.length) fr.insertAdjacentHTML('afterend', '<p class="muted small">Ainda sem toques medidos aqui.</p>');
  } catch (err) {
    stage.innerHTML = `<p class="note warn-note">Não consegui montar a tela: ${esc(err.message)}</p>`;
  }
}

// ---------- Configurações ----------

async function viewConfig() {
  frame('config', `
    <div class="head"><div class="grow"><h1>Configurações</h1></div></div>
    <div class="grid g2">
      <div class="card"><h2>Acesso ao painel</h2><p>Você entrou como <b>${esc(S.me.email)}</b>.</p>
        <p class="small muted">Administradores são criados no servidor, pelo comando:</p>
        <pre class="code">docker exec -it mindrenew-original node --disable-warning=ExperimentalWarning src/cli.ts admin add email@empresa.com</pre>
        <p class="small muted">Troque a senha com <code>admin passwd</code> e liste com <code>admin list</code>. A senha gerada aparece uma vez.</p></div>
      <div class="card"><h2>Visualização das telas</h2><p>O mapa de calor abre o app com a conta de demonstração <b>${esc(S.me.preview_email)}</b>, em modo só leitura e sem contar como uso.</p>
        <p class="small muted">Ela precisa existir com acesso ativo. Para trocar a conta, mude <code>PREVIEW_EMAIL</code> no .env do app.</p></div>
      <div class="card"><h2>O que é medido</h2><ul class="plain"><li>Tela aberta, toque (elemento, texto do botão e posição), tempo na tela e até onde rolou.</li><li>Eventos do servidor: login, acesso negado, registro do dia, preparo, questionário.</li><li>Nunca: o que a pessoa digita, relato, fotos, peso e condições de saúde.</li><li>Respeita “não rastrear” do navegador. Eventos são guardados por ${esc('12 meses')}.</li></ul></div>
      <div class="card"><h2>Contas de teste</h2><p>Ficam fora das contagens por padrão (use a caixa “contas de teste” no topo para incluir). Domínios tratados como teste:</p><p><b>${esc((S.me.test_domains || []).join(', ') || '—')}</b></p></div>
    </div>`);
}

// ---------- Roteador ----------

async function render() {
  if (!S.me) return loginScreen();
  const [pathPart, query = ''] = location.hash.replace(/^#\/?/, '').split('?');
  const params = new URLSearchParams(query);
  const [view, arg] = pathPart.split('/');
  try {
    if (!S.apps) { S.apps = (await api('/apps')).apps; }
    if (!S.apps.some((a) => a.slug === S.app)) S.app = 'mindrenew';
    if (view === 'visao') await viewOverview();
    else if (view === 'leads') await viewLeads(params);
    else if (view === 'lead' && arg) await viewLead(Number(arg));
    else if (view === 'paginas') await viewPages();
    else if (view === 'mapa') await viewHeatmap(params);
    else if (view === 'config') await viewConfig();
    else await viewCatalog();
  } catch (err) {
    if (err.status === 401) { S.me = null; return loginScreen('Sua sessão terminou. Entre de novo.'); }
    frame('', `<div class="card empty">${esc(err.message)}</div>`);
  }
}

async function start() {
  try { S.me = await api('/me'); } catch { S.me = null; }
  await render();
}
window.addEventListener('hashchange', render);
start();
