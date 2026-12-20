import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildApp } from '../src/app.ts';
import { saveAdmin, verifyPassword, hashPassword } from '../src/admin.ts';
import { loadConfig, loadRecipe } from '../src/config.ts';
import { openDb } from '../src/db.ts';
import { setSubscription } from '../src/service.ts';

const ADMIN_HOST = 'info.test';
const BUYER = 'comprador@exemplo.com';

/** App em memória com o painel ligado em `info.test`. */
function setup(start = '2026-12-20T15:00:00Z') {
  let now = new Date(start);
  const db = openDb(':memory:');
  const cfg = { ...loadConfig({ ADMIN_HOST, PREVIEW_EMAIL: 'demo@example.com' }), uploadDir: '/tmp/x-nao-usado', cookieSecure: false };
  const app = buildApp(cfg, db, loadRecipe(), () => now);
  const jar: Record<string, string> = {};

  async function call(method: 'GET' | 'POST' | 'PUT', url: string, opts: { body?: unknown; host?: string; headers?: Record<string, string>; as?: string } = {}) {
    const who = opts.as ?? 'app';
    const res = await app.inject({
      method,
      url,
      headers: {
        host: opts.host ?? 'access.example.com',
        ...(jar[who] ? { cookie: jar[who] } : {}),
        ...(method === 'GET' ? {} : { 'x-app': '1', 'content-type': 'application/json' }),
        ...opts.headers,
      },
      payload: method === 'GET' ? undefined : JSON.stringify(opts.body ?? {}),
    });
    const set = res.headers['set-cookie'];
    if (typeof set === 'string') jar[who] = [jar[who], set.split(';')[0]].filter((c) => c && !c.startsWith(set.split('=')[0] + '=')).concat(set.split(';')[0]).join('; ');
    let json: any = null;
    try { json = res.json(); } catch {}
    return { status: res.statusCode, json, res };
  }
  const admin = (url: string, as = 'admin') => call('GET', url, { host: ADMIN_HOST, as });
  const adminPost = (url: string, body?: unknown) => call('POST', url, { host: ADMIN_HOST, as: 'admin', body });
  return { db, cfg, app, call, admin, adminPost, at: (iso: string) => void (now = new Date(iso)), now: () => now };
}

const batch = (events: unknown[], v = 'visitante-0001', s = 'sessao-00001') => ({ v, s, e: events });

test('senha: o hash confere e a senha errada não passa', () => {
  const h = hashPassword('uma-senha-bem-longa');
  assert.equal(verifyPassword('uma-senha-bem-longa', h), true);
  assert.equal(verifyPassword('outra-senha-qualquer', h), false);
  assert.equal(verifyPassword('x', 'lixo'), false);
});

test('painel: só existe no host configurado e exige login de administrador', async () => {
  const t = setup();
  assert.equal((await t.call('GET', '/admin')).status, 404, 'no host do app o painel não existe');
  assert.equal((await t.call('GET', '/admin/api/me')).status, 404);
  assert.equal((await t.admin('/admin/api/me')).status, 401, 'no host do painel sem login dá 401');
  const page = await t.call('GET', '/admin', { host: ADMIN_HOST });
  assert.equal(page.status, 200);
  assert.match(page.res.headers['content-type'] as string, /text\/html/);
  assert.match(page.res.headers['content-security-policy'] as string, /frame-src 'self'/);
  assert.equal((await t.call('GET', '/', { host: ADMIN_HOST })).status, 302, 'a raiz do host do painel leva ao painel');
  assert.equal((await t.call('GET', '/?frame=1', { host: ADMIN_HOST })).status, 200, 'dentro do painel a raiz abre o app');
  assert.equal((await t.call('POST', '/api/login', { host: ADMIN_HOST, body: { email: BUYER } })).status, 403, 'cliente não entra pelo host do painel');
});

test('painel: login com senha, limite de tentativas, sair e escrita só da própria tela', async () => {
  const t = setup();
  const { password } = saveAdmin(t.db, 'Lucas@Exemplo.com', undefined, t.now());
  const wrong = await t.adminPost('/admin/api/login', { email: 'lucas@exemplo.com', password: 'errada-errada' });
  assert.equal(wrong.status, 401);
  assert.equal((await t.adminPost('/admin/api/login', { email: 'nao@existe.com', password: 'errada-errada' })).status, 401, 'mesma resposta para e-mail desconhecido');
  assert.equal((await t.adminPost('/admin/api/login', { email: 'lucas@exemplo.com', password })).status, 200);
  const me = await t.admin('/admin/api/me');
  assert.equal(me.json.email, 'lucas@exemplo.com');
  // escrita sem o header da tela é recusada
  const bad = await t.call('POST', '/admin/api/logout', { host: ADMIN_HOST, as: 'admin', headers: { 'x-app': '0' } });
  assert.equal(bad.status, 200, 'logout não exige o header');
  assert.equal((await t.admin('/admin/api/me')).status, 401, 'depois de sair, sem acesso');

  for (let i = 0; i < 9; i++) await t.adminPost('/admin/api/login', { email: 'lucas@exemplo.com', password: 'errada-errada' });
  assert.equal((await t.adminPost('/admin/api/login', { email: 'lucas@exemplo.com', password })).status, 429, 'depois de muitas tentativas até a senha certa espera');
});

test('medição: grava toque e tela, sem texto digitado, e visitante sem login vira "login"', async () => {
  const t = setup();
  setSubscription(t.db, BUYER, { status: 'active' }, t.now());
  const sent = batch([
    { t: 'view', r: '', vw: 390, vh: 800, dh: 900 },
    { t: 'click', r: '', el: 'button', lb: 'Access my account', x: 0.5, y: 700, vw: 390, vh: 800, dh: 900 },
    { t: 'leave', r: '', d: 4200, sd: 80, vw: 390 },
    { t: 'qualquer', r: 'home' },                 // tipo desconhecido: descartado
    { t: 'view', r: '../../etc/passwd' },          // rota inválida: descartada
    { t: 'click', r: 'home', x: 9, y: -5 },       // fora de faixa: ajustado
  ]);
  const r = await t.call('POST', '/api/t', { body: sent, headers: { 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) AppleWebKit Safari/605' } });
  assert.equal(r.status, 204);
  const rows = t.db.prepare('SELECT type, route, el, label, x, y, device, agent, account_id FROM analytics_events ORDER BY id').all() as Record<string, any>[];
  assert.deepEqual(rows.map((e) => [e.type, e.route]), [['view', 'login'], ['click', 'login'], ['leave', 'login'], ['click', 'login']]);
  assert.equal(rows[1].label, 'Access my account');
  assert.equal(rows[1].x, 0.5);
  assert.equal(rows[3].x, 1, 'posição fora da faixa vira 1');
  assert.equal(rows[3].y, 0, 'e y negativo vira 0');
  assert.equal(rows[0].device, 'mobile');
  assert.equal(rows[0].agent, 'iOS Safari');
  assert.equal(rows[0].account_id, null);

  // visitante com id inválido e corpo estranho não gravam nada
  assert.equal((await t.call('POST', '/api/t', { body: { v: 'x', s: 'y', e: [{ t: 'view', r: 'home' }] } })).status, 204);
  assert.equal(Number((t.db.prepare('SELECT COUNT(*) AS n FROM analytics_events').get() as any).n), 4);
  // escrita de outro site é recusada como no resto da API
  assert.equal((await t.call('POST', '/api/t', { body: sent, headers: { origin: 'https://outro.site' } })).status, 403);
});

test('medição: eventos do servidor (login, recusa, registro) e conta ligada ao evento da tela', async () => {
  const t = setup();
  setSubscription(t.db, BUYER, { status: 'active' }, t.now());
  assert.equal((await t.call('POST', '/api/login', { body: { email: 'ninguem@exemplo.com', timezone: 'UTC' } })).status, 403);
  assert.equal((await t.call('POST', '/api/login', { body: { email: BUYER, timezone: 'America/New_York' } })).status, 200);
  await t.call('POST', '/api/t', { body: batch([{ t: 'view', r: 'home', vw: 1280, vh: 800, dh: 1200 }]) });
  await t.call('POST', '/api/onboarding', { body: { skip: true } });
  await t.call('POST', '/api/checkin', { body: { confirmed: true, note: 'meu relato privado' } });
  await t.call('POST', '/api/checkin', { body: { confirmed: true } });   // repetido: não vira novo evento
  await t.call('POST', '/api/prep/start', { body: {} });
  await t.call('POST', '/api/prep/start', { body: {} });                  // já em andamento: não vira novo evento
  const types = (t.db.prepare('SELECT type, account_id FROM analytics_events ORDER BY id').all() as any[]);
  assert.deepEqual(types.map((e) => e.type), ['login_denied', 'login', 'view', 'onboarding', 'checkin', 'prep_start']);
  const id = (t.db.prepare('SELECT id FROM accounts WHERE email = ?').get(BUYER) as any).id;
  assert.equal(types[1].account_id, id);
  assert.equal(types[2].account_id, id, 'o toque da tela entra ligado à conta da sessão');
  assert.equal(types[0].account_id, null);
  assert.equal(JSON.stringify(t.db.prepare('SELECT * FROM analytics_events').all()).includes('relato privado'), false, 'o relato nunca vai para a medição');
  const seen = (t.db.prepare('SELECT last_seen_at FROM accounts WHERE id = ?').get(id) as any).last_seen_at;
  assert.equal(seen, null, 'última vez que usou só atualiza no /api/state');
  await t.call('GET', '/api/state');
  assert.ok((t.db.prepare('SELECT last_seen_at FROM accounts WHERE id = ?').get(id) as any).last_seen_at);
});

test('painel: situação dos leads, perfil de uso e privacidade do que a pessoa escreveu', async () => {
  const t = setup('2026-12-20T15:00:00Z');
  saveAdmin(t.db, 'adm@exemplo.com', 'senha-de-teste-123', t.now());
  await t.adminPost('/admin/api/login', { email: 'adm@exemplo.com', password: 'senha-de-teste-123' });

  const mk = (email: string, source: string, firstAccess: string | null, status = 'active') => {
    setSubscription(t.db, email, { status, source }, t.now());
    t.db.prepare('UPDATE accounts SET created_at = ?, first_access_at = ?, last_seen_at = ? WHERE email = ?').run('2026-12-18T10:00:00.000Z', firstAccess, firstAccess, email);
    return (t.db.prepare('SELECT id FROM accounts WHERE email = ?').get(email) as any).id as number;
  };
  const sem = mk('nunca@exemplo.com', 'sendtrace:mindrenew', null);
  const semReg = mk('entrou@exemplo.com', 'sendtrace:mindrenew', '2026-12-19T10:00:00.000Z');
  const ativo = mk('ativo@exemplo.com', 'sendtrace:mindrenew', '2026-12-20T09:00:00.000Z');
  const parado = mk('parado@exemplo.com', 'sendtrace:mindrenew', '2026-12-05T09:00:00.000Z');
  mk('reembolsado@exemplo.com', 'sendtrace:mindrenew', '2026-12-19T09:00:00.000Z', 'suspended');
  mk('velho@exemplo.com', 'sendtrace', null, 'suspended');        // sobra de outro produto
  mk('teste@example.com', 'manual', null);                         // conta de teste
  t.db.prepare("INSERT INTO checkins (account_id, local_date, created_at, points, note) VALUES (?, '2026-12-20', '2026-12-20T09:05:00.000Z', 100, 'relato secreto do cliente')").run(ativo);
  t.db.prepare("INSERT INTO checkins (account_id, local_date, created_at, points) VALUES (?, '2026-12-01', '2026-12-01T09:05:00.000Z', 100)").run(parado);
  t.db.prepare("UPDATE accounts SET neuro_conditions = '[\"alzheimers\"]', weight = 70 WHERE id = ?").run(ativo);

  const ov = (await t.admin('/admin/api/overview?dias=7')).json;
  assert.equal(ov.kpis.base_ativa, 4, 'testes, legado e sem acesso ficam fora da base');
  assert.equal(ov.kpis.nunca_entraram, 1);
  assert.equal(ov.kpis.sem_registro, 1);
  assert.equal(ov.kpis.ativos_7d, 1);
  assert.equal(ov.kpis.parados, 1);
  assert.equal(ov.kpis.entraram, 3);
  assert.equal(ov.kpis.taxa_entrada, 0.75);
  assert.equal(ov.kpis.sem_acesso, 1);
  assert.equal(ov.kpis.legado_fora, 1);
  assert.equal(ov.kpis.testes_fora, 1);
  assert.equal(ov.series.dias.length, 7);
  assert.equal(ov.series.novos_na_base.reduce((a: number, b: number) => a + b, 0), 4);

  const lista = (await t.admin('/admin/api/leads?status=nunca_entrou')).json;
  assert.equal(lista.total, 1);
  assert.equal(lista.items[0].email, 'nunca@exemplo.com');
  assert.equal((await t.admin('/admin/api/leads?origem=legado')).json.total, 1);
  assert.equal((await t.admin('/admin/api/leads?teste=1')).json.total, 6, 'com testes: 4 + reembolsado + teste');
  assert.equal((await t.admin('/admin/api/leads?q=ATIV')).json.items.length, 1);
  assert.equal((await t.admin('/admin/api/leads?q=%25')).json.total, 0, 'o % da busca não vira curinga');

  const perfil = (await t.admin(`/admin/api/leads/${ativo}`)).json;
  assert.equal(perfil.conta.status, 'ativo');
  assert.equal(perfil.perfil, 'Começando');
  assert.equal(perfil.resumo.registros, 1);
  const bruto = JSON.stringify(perfil);
  for (const segredo of ['relato secreto', 'alzheimers', 'weight']) assert.equal(bruto.includes(segredo), false, `o painel não mostra ${segredo}`);
  assert.equal((await t.admin(`/admin/api/leads/${sem}`)).json.perfil, 'Comprou e ainda não entrou');
  assert.equal((await t.admin(`/admin/api/leads/${semReg}`)).json.perfil, 'Entrou, mas ainda não registrou nenhum dia');
  assert.equal((await t.admin(`/admin/api/leads/${parado}`)).json.perfil, 'Experimentou e parou');
  assert.equal((await t.admin('/admin/api/leads/999999')).status, 404);

  const csv = await t.call('GET', '/admin/api/leads.csv', { host: ADMIN_HOST, as: 'admin' });
  assert.match(csv.res.headers['content-type'] as string, /text\/csv/);
  assert.match(csv.res.body, /email,origem,situacao/);
  assert.equal(csv.res.body.includes('relato secreto'), false);
});

test('painel: páginas, funil e mapa de calor agregam os toques', async () => {
  const t = setup();
  saveAdmin(t.db, 'adm@exemplo.com', 'senha-de-teste-123', t.now());
  await t.adminPost('/admin/api/login', { email: 'adm@exemplo.com', password: 'senha-de-teste-123' });
  const click = (x: number, y: number) => ({ t: 'click', r: 'home', el: 'button#record', lb: 'Record today', x, y, vw: 390, vh: 800, dh: 1500 });
  const e = [{ t: 'view', r: 'home', vw: 390, vh: 800, dh: 1500 }, click(0.5, 400), click(0.51, 402), click(0.9, 1200), { t: 'leave', r: 'home', d: 8000, sd: 60, vw: 390, dh: 1500 }];
  // Três pessoas diferentes, já logadas (quem não entrou só enxerga a tela de acesso).
  for (const who of ['u1', 'u2', 'u3']) {
    setSubscription(t.db, `${who}@exemplo.com`, { status: 'active' }, t.now());
    await t.call('POST', '/api/login', { as: who, body: { email: `${who}@exemplo.com`, timezone: 'UTC' } });
  }
  await t.call('POST', '/api/t', { as: 'u1', body: batch(e, 'visitante-aaaa', 'sessao-aaaa1') });
  await t.call('POST', '/api/t', { as: 'u2', body: batch(e, 'visitante-bbbb', 'sessao-bbbb1') });
  await t.call('POST', '/api/t', { as: 'u3', body: batch([{ t: 'view', r: 'home', vw: 1400, vh: 900, dh: 900 }], 'visitante-cccc', 'sessao-cccc1') });

  const hm = (await t.admin('/admin/api/heatmap?rota=home&aparelho=mobile')).json;
  assert.equal(hm.visualizacoes, 2);
  assert.equal(hm.cliques, 6);
  assert.equal(hm.altura_pagina, 1500);
  const total = hm.pontos.reduce((a: number, p: number[]) => a + p[2], 0);
  assert.equal(total, 6);
  assert.equal(hm.pontos[0][2], 4, 'os dois toques vizinhos caem na mesma célula, nas duas pessoas');
  assert.equal(hm.elementos[0].label, 'Record today');
  assert.equal(hm.elementos[0].cliques, 6);
  assert.equal(hm.elementos[0].pessoas, 2);
  assert.deepEqual(hm.rolagem, { '25': 100, '50': 100, '75': 0, '100': 0 });
  assert.equal((await t.admin('/admin/api/heatmap?rota=home&aparelho=desktop')).json.cliques, 0, 'desktop é medido à parte');
  assert.equal((await t.admin('/admin/api/heatmap?rota=../x')).status, 400);

  const rotas = (await t.admin('/admin/api/heatmap/routes')).json.rotas;
  assert.deepEqual(rotas.map((r: any) => [r.route, r.device, r.views]), [['home', 'mobile', 2], ['home', 'desktop', 1]]);
  const pages = (await t.admin('/admin/api/pages')).json;
  const home = pages.paginas.find((p: any) => p.route === 'home');
  assert.equal(home.visualizacoes, 3);
  assert.equal(home.pessoas, 3);
  assert.equal(home.tempo_medio_s, 8);
  assert.equal(home.cliques, 6);
  assert.equal(pages.funil[0].etapa, 'Abriram a tela de acesso');
});

test('visualização do painel: só leitura, sem medição e sem contar como uso', async () => {
  const t = setup();
  saveAdmin(t.db, 'adm@exemplo.com', 'senha-de-teste-123', t.now());
  await t.adminPost('/admin/api/login', { email: 'adm@exemplo.com', password: 'senha-de-teste-123' });
  assert.equal((await t.adminPost('/admin/api/preview')).status, 409, 'sem a conta de demonstração não abre');
  setSubscription(t.db, 'demo@example.com', { status: 'active' }, t.now());
  const open = await t.adminPost('/admin/api/preview');
  assert.equal(open.status, 200);
  // A sessão de visualização vale no host do painel (cookie do app, no mesmo navegador).
  const cookie = String(open.res.headers['set-cookie']).split(';')[0];
  const as = (method: 'GET' | 'POST', url: string, body?: unknown) =>
    t.app.inject({ method, url, headers: { host: ADMIN_HOST, cookie, ...(method === 'POST' ? { 'x-app': '1', 'content-type': 'application/json' } : {}) }, payload: method === 'POST' ? JSON.stringify(body ?? {}) : undefined });

  const state = (await as('GET', '/api/state')).json();
  assert.equal(state.preview, true);
  assert.equal(state.account.onboarded, true, 'a demonstração aparece sem o questionário');
  assert.equal((await as('POST', '/api/checkin', { confirmed: true })).statusCode, 403, 'não grava nada');
  assert.equal((await as('POST', '/api/prep/start', {})).statusCode, 403);
  assert.equal((await as('POST', '/api/t', batch([{ t: 'view', r: 'home' }]))).statusCode, 204);
  assert.equal(Number((t.db.prepare('SELECT COUNT(*) AS n FROM analytics_events').get() as any).n), 0, 'a visualização não mede');
  assert.equal((t.db.prepare("SELECT last_seen_at FROM accounts WHERE email = 'demo@example.com'").get() as any).last_seen_at, null, 'nem marca "última vez que usou"');
  assert.equal((await as('POST', '/api/logout', {})).statusCode, 200, 'mas sair funciona');
});

test('catálogo: apps do servidor, edição, chave de medição e medição de app de fora', async () => {
  const t = setup();
  saveAdmin(t.db, 'adm@exemplo.com', 'senha-de-teste-123', t.now());
  await t.adminPost('/admin/api/login', { email: 'adm@exemplo.com', password: 'senha-de-teste-123' });
  // evita sair para a rede nos testes
  const list = (await t.admin('/admin/api/apps')).json.apps as any[];
  assert.deepEqual(list.map((a) => a.slug), ['mindrenew', 'mindrenew-digistore', 'newlung']);
  assert.equal(list[0].self, true);
  assert.ok(list[0].kpis);
  assert.equal(list[2].medindo, false);
  assert.equal(JSON.stringify(list).includes('track_key_hash'), false);

  const put = await t.call('PUT', '/admin/api/apps/newlung', { host: ADMIN_HOST, as: 'admin', body: { notes: 'Teste de edição', status: 'paused' } });
  assert.equal(put.status, 200);
  assert.equal((t.db.prepare("SELECT status FROM apps WHERE slug = 'newlung'").get() as any).status, 'paused');
  assert.equal((await t.adminPost('/admin/api/apps/mindrenew/key')).status, 400, 'o app atual não usa chave');
  assert.equal((await t.adminPost('/admin/api/apps', { slug: 'Novo App!', name: 'X' })).status, 400);
  assert.equal((await t.adminPost('/admin/api/apps', { slug: 'novo-app', name: 'Novo App', url: 'https://novo.example.com/' })).status, 200);

  const { key } = (await t.adminPost('/admin/api/apps/newlung/key')).json;
  assert.match(key, /^trk_/);
  const send = (auth: string) => t.call('POST', '/api/t/ext', { headers: { authorization: auth, origin: 'https://access.appnewlung.com' }, body: batch([{ t: 'view', r: 'home', vw: 390 }], 'lung-visitante-1', 'lung-sessao-001') });
  assert.equal((await send('Bearer errada')).status, 401);
  assert.equal((await send(`Bearer ${key}`)).status, 204);
  const row = t.db.prepare("SELECT app, route FROM analytics_events WHERE app = 'newlung'").get() as any;
  assert.deepEqual({ ...row }, { app: 'newlung', route: 'login' });   // sem conta: a rota inicial é a tela de acesso
  const after = (await t.admin('/admin/api/apps')).json.apps as any[];
  assert.equal(after.find((a) => a.slug === 'newlung').medindo, true);
  assert.equal(after.find((a) => a.slug === 'newlung').chave_de_medicao, true);
});

test('cabeçalhos: o app pode aparecer dentro do painel (mesma origem) e não em outro site', async () => {
  const t = setup();
  const r = await t.call('GET', '/');
  assert.match(r.res.headers['content-security-policy'] as string, /frame-ancestors 'self'/);
  assert.equal(r.res.headers['x-frame-options'], 'SAMEORIGIN');
  assert.equal((await t.call('GET', '/track.js')).status, 200);
});
