import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildApp } from '../src/app.ts';
import { loadConfig, loadRecipe } from '../src/config.ts';
import { openDb } from '../src/db.ts';
import { fetchBuyers, syncBuyers } from '../src/sendtrace.ts';
import { accessOf, applyBuyers, login, setSubscription } from '../src/service.ts';

const cfg = { url: 'https://sendtrace.test', key: 'chave-de-teste', product: 'produto-teste', minutes: 15 };

/** SendTrace de mentira: responde na rota /api/acesso/compradores como a documentação descreve. */
function fakeSendTrace(rows: { email: string; ativo: boolean }[]) {
  const calls: { path: string; auth: string; query: Record<string, string> }[] = [];
  const fetchFn = (async (input: string, init: RequestInit) => {
    const url = new URL(input);
    const query = Object.fromEntries(url.searchParams);
    calls.push({ path: url.origin + url.pathname, auth: (init.headers as Record<string, string>).authorization, query });
    if (query.produto !== 'produto-teste') return new Response('{"erro":"produto desconhecido"}', { status: 400 });
    const size = Number(query.por_pagina);
    const page = Number(query.pagina);
    const list = query.email ? rows.filter((r) => r.email === query.email) : rows;
    const slice = list.slice((page - 1) * size, page * size);
    return new Response(
      JSON.stringify({ produto: query.produto, pagina: page, por_pagina: size, tem_mais: page * size < list.length, compradores: slice }),
    );
  }) as unknown as typeof fetch;
  return { fetchFn, calls };
}

const statusOf = (db: ReturnType<typeof openDb>, email: string) =>
  db.prepare('SELECT s.status, s.source FROM accounts a JOIN subscriptions s ON s.account_id = a.id WHERE a.email = ?').get(email) as
    | { status: string; source: string }
    | undefined;

test('busca: pagina até tem_mais ser falso, manda a chave e o produto', async () => {
  const rows = Array.from({ length: 5 }, (_, i) => ({ email: `b${i}@example.com`, ativo: i !== 3 }));
  const { fetchFn, calls } = fakeSendTrace(rows);
  const buyers = await fetchBuyers(cfg, fetchFn, { pageSize: 2 });

  assert.equal(buyers.length, 5);
  assert.deepEqual(buyers[3], { email: 'b3@example.com', active: false });
  assert.equal(calls.length, 3);
  assert.equal(calls[0].path, 'https://sendtrace.test/api/acesso/compradores');
  assert.equal(calls[0].auth, 'Bearer chave-de-teste');
  assert.deepEqual(calls[2].query, { produto: 'produto-teste', pagina: '3', por_pagina: '2' });

  const one = await fetchBuyers(cfg, fetchFn, { email: 'b3@example.com' });
  assert.deepEqual(one, [{ email: 'b3@example.com', active: false }]);
  assert.equal(calls.at(-1)!.query.email, 'b3@example.com');
  assert.deepEqual(await fetchBuyers(cfg, fetchFn, { email: 'nobody@example.com' }), []);
});

test('busca: recusa produto fora do formato, falta de chave, erro HTTP e resposta fora do padrão', async () => {
  const { fetchFn } = fakeSendTrace([]);
  await assert.rejects(fetchBuyers({ ...cfg, product: 'x&email=a' }, fetchFn), /SENDTRACE_PRODUCT/);
  await assert.rejects(fetchBuyers({ ...cfg, key: '' }, fetchFn), /SENDTRACE_KEY/);
  await assert.rejects(fetchBuyers({ ...cfg, product: 'outro' }, fetchFn), /HTTP 400/);
  await assert.rejects(fetchBuyers(cfg, (async () => new Response('{}', { status: 401 })) as unknown as typeof fetch), /HTTP 401/);
  await assert.rejects(fetchBuyers(cfg, (async () => new Response('{"linhas":[]}')) as unknown as typeof fetch), /inesperada/);
});

test('aplicação: libera comprador, suspende reembolsado, reativa, e não mexe em ajuste manual', () => {
  const db = openDb(':memory:');
  setSubscription(db, 'manual-on@example.com', { status: 'active' });
  setSubscription(db, 'manual-off@example.com', { status: 'suspended' });

  const first = applyBuyers(db, [
    { email: ' Buyer@Example.com ', active: true },
    { email: 'refunded@example.com', active: false },
    { email: 'manual-on@example.com', active: false },
    { email: 'manual-off@example.com', active: true },
    { email: 'not-an-email', active: true },
  ]);
  assert.deepEqual(first, { received: 5, created: 1, activated: 0, suspended: 0, unchanged: 0, manual: 2, ignored: 1, invalid: 1 });
  assert.deepEqual({ ...statusOf(db, 'buyer@example.com') }, { status: 'active', source: 'sendtrace' });
  assert.equal(statusOf(db, 'refunded@example.com'), undefined, 'reembolsado sem conta não ganha conta');
  assert.equal(statusOf(db, 'manual-on@example.com')!.status, 'active');
  assert.equal(statusOf(db, 'manual-off@example.com')!.status, 'suspended');

  // O comprador entra, usa o app e depois é reembolsado: perde o acesso, mas o histórico fica.
  login(db, 'buyer@example.com', 'UTC');
  const id = (db.prepare('SELECT id FROM accounts WHERE email = ?').get('buyer@example.com') as { id: number }).id;
  db.prepare("INSERT INTO checkins (account_id, local_date, created_at, points) VALUES (?, '2026-11-20', '2026-11-20T10:00:00Z', 100)").run(id);

  const refund = applyBuyers(db, [{ email: 'buyer@example.com', active: false }]);
  assert.equal(refund.suspended, 1);
  assert.equal(statusOf(db, 'buyer@example.com')!.status, 'suspended');
  const sub = db.prepare('SELECT status, current_period_end, source, updated_at FROM subscriptions WHERE account_id = ?').get(id) as never;
  assert.equal(accessOf(sub, new Date()).hasAccess, false);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM checkins WHERE account_id = ?').get(id)!.n, 1);

  assert.equal(applyBuyers(db, [{ email: 'buyer@example.com', active: false }]).unchanged, 1);
  assert.equal(applyBuyers(db, [{ email: 'buyer@example.com', active: true }]).activated, 1);

  // Lista vazia (SendTrace com problema) não bloqueia ninguém.
  applyBuyers(db, []);
  assert.equal(statusOf(db, 'buyer@example.com')!.status, 'active');
});

test('simulação conta as mudanças e não grava; sincronização completa grava', async () => {
  const db = openDb(':memory:');
  const { fetchFn } = fakeSendTrace([
    { email: 'a@example.com', ativo: true },
    { email: 'b@example.com', ativo: true },
  ]);
  const dry = await syncBuyers(cfg, db, fetchFn, new Date(), true);
  assert.equal(dry.created, 2);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM accounts').get()!.n, 0);

  const real = await syncBuyers(cfg, db, fetchFn);
  assert.equal(real.created, 2);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM accounts').get()!.n, 2);
});

test('login: comprador que o app ainda não conhece é conferido no SendTrace na hora', async () => {
  const db = openDb(':memory:');
  const rows = [
    { email: 'new@example.com', ativo: true },
    { email: 'refunded@example.com', ativo: false },
  ];
  const { fetchFn, calls } = fakeSendTrace(rows);
  const app = buildApp({ ...loadConfig({}), sendtrace: cfg }, db, loadRecipe(), () => new Date('2026-11-23T15:00:00Z'), fetchFn);
  const post = (email: string) =>
    app.inject({ method: 'POST', url: '/api/login', headers: { 'x-app': '1', 'content-type': 'application/json' }, payload: JSON.stringify({ email }) });

  assert.equal((await post('New@Example.com')).statusCode, 200);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].query.email, 'new@example.com');
  assert.equal(statusOf(db, 'new@example.com')!.source, 'sendtrace');

  assert.equal((await post('new@example.com')).statusCode, 200);
  assert.equal(calls.length, 1, 'quem já tem acesso não gera nova consulta');

  assert.equal((await post('refunded@example.com')).statusCode, 403);
  assert.equal((await post('stranger@example.com')).statusCode, 403);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM accounts').get()!.n, 1, 'não cria conta para quem não tem acesso');
  assert.equal((await post('not-an-email')).statusCode, 400);

  // SendTrace fora do ar: quem já tem conta entra; quem não tem recebe a recusa normal, sem erro 500.
  const down = buildApp({ ...loadConfig({}), sendtrace: cfg }, db, loadRecipe(), () => new Date('2026-11-23T15:00:00Z'), (async () => {
    throw new Error('rede');
  }) as unknown as typeof fetch);
  const postDown = (email: string) =>
    down.inject({ method: 'POST', url: '/api/login', headers: { 'x-app': '1', 'content-type': 'application/json' }, payload: JSON.stringify({ email }) });
  assert.equal((await postDown('new@example.com')).statusCode, 200);
  assert.equal((await postDown('stranger@example.com')).statusCode, 403);
});

test('configuração: sem chave a sincronização fica desligada; aceita os dois nomes de variável', () => {
  assert.equal(loadConfig({}).sendtrace.key, '');
  assert.equal(loadConfig({}).sendtrace.product, '', 'o produto não tem valor padrão no código: vem só do .env');
  assert.equal(loadConfig({ SENDTRACE_PRODUCT: ' produto-teste ' }).sendtrace.product, 'produto-teste');
  assert.equal(loadConfig({ SENDTRACE_COMPRADORES_KEY: 'k' }).sendtrace.key, 'k');
  assert.equal(loadConfig({ SENDTRACE_SYNC_MINUTES: '1', SENDTRACE_URL: 'https://x.test/' }).sendtrace.minutes, 5);
  assert.equal(loadConfig({ SENDTRACE_URL: 'https://x.test/' }).sendtrace.url, 'https://x.test');
});
