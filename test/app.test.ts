import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, test } from 'node:test';
import { buildApp } from '../src/app.ts';
import { loadConfig, loadRecipe } from '../src/config.ts';
import { openDb } from '../src/db.ts';
import { setSubscription } from '../src/service.ts';

const EMAIL = 'buyer@example.com';

// Pasta temporária para as fotos e os bancos em arquivo dos testes; some no fim.
const TMP = mkdtempSync(join(tmpdir(), 'mindrenew-test-'));
after(() => rmSync(TMP, { recursive: true, force: true }));

// O servidor reconhece a imagem pelos primeiros bytes; para os testes basta o começo de cada formato.
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 7)]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 7)]);

/** App em memória com relógio controlado. `at()` muda o "agora" do servidor. */
function setup(start = '2026-11-18T15:00:00Z') {
  let now = new Date(start);
  const db = openDb(':memory:');
  const uploadDir = mkdtempSync(join(TMP, 'uploads-'));
  const cfg = { ...loadConfig({}), supportEmail: 'help@example.com', uploadDir };
  const app = buildApp(cfg, db, loadRecipe(), () => now);
  setSubscription(db, EMAIL, { status: 'active' }, now);
  let cookie = '';

  /** Um Buffer em `body` vai como imagem (o tipo vem em `headers`); o resto vai em JSON, como a tela faz. */
  async function call(method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, body?: unknown, headers: Record<string, string> = {}) {
    const image = Buffer.isBuffer(body);
    const res = await app.inject({
      method,
      url,
      headers: {
        ...(cookie ? { cookie } : {}),
        ...(method === 'GET' ? {} : { 'x-app': '1', 'content-type': image ? 'image/jpeg' : 'application/json' }),
        ...headers,
      },
      payload: method === 'GET' ? undefined : image ? body : JSON.stringify(body ?? {}),
    });
    const set = res.headers['set-cookie'];
    if (typeof set === 'string') cookie = set.split(';')[0];
    let json: any = null;
    try {
      json = res.json();
    } catch {}
    return { status: res.statusCode, json, res };
  }

  return {
    db,
    uploadDir,
    call,
    at: (isoText: string) => void (now = new Date(isoText)),
    login: (timezone = 'America/New_York', email = EMAIL) => call('POST', '/api/login', { email, timezone }),
    state: async () => (await call('GET', '/api/state')).json,
    account: () => db.prepare('SELECT * FROM accounts WHERE email = ?').get(EMAIL) as Record<string, any>,
  };
}

test('acesso: só e-mail autorizado entra, e sem sessão a API responde 401', async () => {
  const t = setup();
  assert.equal((await t.call('GET', '/api/state')).status, 401);

  const unknown = await t.login('UTC', 'nobody@example.com');
  assert.equal(unknown.status, 403);
  assert.match(unknown.json.error, /couldn't find an active account/);
  assert.equal((await t.login('UTC', 'not-an-email')).status, 400);

  assert.equal((await t.login()).status, 200);
  const state = await t.state();
  assert.equal(state.account.email, EMAIL);
  assert.equal(state.account.onboarded, false);
  assert.deepEqual(state.points, { totalPoints: 0, daysRecorded: 0 });
  assert.equal(state.recipe.steps.length, 4);

  await t.call('POST', '/api/logout');
  assert.equal((await t.call('GET', '/api/state')).status, 401);
});

test('escritas vindas de outro site são recusadas', async () => {
  const t = setup();
  await t.login();
  assert.equal((await t.call('POST', '/api/checkin', { confirmed: true }, { 'x-app': '' })).status, 403);
  assert.equal((await t.call('POST', '/api/checkin', { confirmed: true }, { origin: 'https://evil.example', host: 'localhost' })).status, 403);
  assert.equal((await t.state()).points.totalPoints, 0);
});

test('limite de tentativas de login', async () => {
  const t = setup();
  for (let i = 0; i < 10; i++) assert.equal((await t.login('UTC', 'nobody@example.com')).status, 403);
  assert.equal((await t.login()).status, 429);
  t.at('2026-11-18T15:11:00Z');
  assert.equal((await t.login()).status, 200);
});

test('questionário: pular marca o primeiro acesso; seleção múltipla de condições com consentimento', async () => {
  const t = setup();
  await t.login();

  assert.equal((await t.call('POST', '/api/onboarding', { age: 12 })).status, 400);
  assert.equal((await t.call('POST', '/api/onboarding', { weight: 150 })).status, 400, 'peso sem unidade');
  const noConsent = await t.call('POST', '/api/onboarding', { name: 'Sarah', neuroConditions: ['mci'] });
  assert.equal(noConsent.status, 400);
  assert.equal((await t.call('POST', '/api/onboarding', { neuroConditions: ['flu'], neuroConsent: true })).status, 400, 'opção fora da lista');
  assert.equal((await t.call('POST', '/api/onboarding', { neuroConditions: 'mci', neuroConsent: true })).status, 400, 'tem de ser uma lista');
  assert.equal((await t.state()).account.onboarded, false, 'erro de validação não conclui o questionário');

  const ok = await t.call('POST', '/api/onboarding', {
    name: '  Sarah ',
    age: '67',
    gender: 'female',
    weight: '150.26',
    weightUnit: 'lb',
    neuroConditions: ['other', 'alzheimers', 'mci', 'mci'],
    neuroDetail: 'Migraine',
    neuroConsent: true,
  });
  assert.equal(ok.status, 200);
  let state = await t.state();
  assert.equal(state.account.onboarded, true);
  assert.deepEqual(state.profile, {
    name: 'Sarah',
    age: 67,
    gender: 'female',
    weight: 150.3,
    weightUnit: 'lb',
    neuroConditions: ['alzheimers', 'mci', 'other'], // na ordem da tela, sem repetição
    neuroDetail: 'Migraine',
  });
  assert.ok(t.account().neuro_consent_at);

  // Sem "other" marcado, o texto livre não é guardado.
  await t.call('PUT', '/api/profile', { name: 'Sarah', neuroConditions: ['amnesia'], neuroDetail: 'Migraine', neuroConsent: true });
  assert.equal(t.account().neuro_detail, null);
  assert.equal(t.account().neuro_conditions, '["amnesia"]');

  // Desmarcar tudo apaga também o detalhe e o consentimento.
  assert.equal((await t.call('PUT', '/api/profile', { name: 'Sarah', neuroConditions: [] })).status, 200);
  state = await t.state();
  assert.deepEqual(state.profile.neuroConditions, []);
  assert.equal(t.account().neuro_conditions, null);
  assert.equal(state.profile.age, null, 'campo deixado em branco é limpo');
  assert.equal(t.account().neuro_detail, null);
  assert.equal(t.account().neuro_consent_at, null);

  const skipper = setup();
  await skipper.login();
  await skipper.call('POST', '/api/onboarding', { skip: true });
  assert.equal((await skipper.state()).account.onboarded, true);
});

test('registro diário: 100 pontos por data local, sem duplicar, no fuso da conta', async () => {
  const t = setup('2026-11-19T03:30:00Z'); // ainda é 18/11 às 22h30 em Nova York
  await t.login('America/New_York');
  assert.equal((await t.state()).today.date, '2026-11-18');

  assert.equal((await t.call('POST', '/api/checkin', {})).status, 400, 'sem a confirmação não registra');
  const first = await t.call('POST', '/api/checkin', { confirmed: true });
  assert.deepEqual(first.json, { date: '2026-11-18', created: true, pointsAwarded: 100, totalPoints: 100, daysRecorded: 1 });

  const again = await t.call('POST', '/api/checkin', { confirmed: true });
  assert.deepEqual(again.json, { date: '2026-11-18', created: false, pointsAwarded: 0, totalPoints: 100, daysRecorded: 1 });
  assert.equal((await t.state()).today.recorded, true);

  t.at('2026-11-19T05:30:00Z'); // 00h30 do dia 19 em Nova York
  assert.equal((await t.state()).today.recorded, false);
  const next = await t.call('POST', '/api/checkin', { confirmed: true });
  assert.equal(next.json.date, '2026-11-19');
  assert.equal(next.json.totalPoints, 200);
});

test('preparo: etapas, retomada e conclusão não dão pontos nem registram o dia; novo preparo mantém o histórico', async () => {
  const t = setup();
  await t.login();
  await t.call('POST', '/api/checkin', { confirmed: true });

  assert.equal((await t.call('POST', '/api/prep/step', { step: 2 })).status, 409, 'sem preparo iniciado');
  assert.deepEqual((await t.call('POST', '/api/prep/start')).json, { state: 'in_progress', step: 1, completedAt: null });
  assert.equal((await t.call('POST', '/api/prep/start')).json.step, 1, 'iniciar de novo devolve o preparo em andamento');
  assert.equal((await t.call('POST', '/api/prep/step', { step: 3 })).json.step, 3);
  assert.equal((await t.state()).prep.step, 3, 'a etapa fica salva para retomar');
  assert.equal((await t.call('POST', '/api/prep/complete')).status, 409, 'só conclui na última etapa');
  assert.equal((await t.call('POST', '/api/prep/step', { step: 5 })).status, 400);
  await t.call('POST', '/api/prep/step', { step: 4 });
  const done = await t.call('POST', '/api/prep/complete');
  assert.equal(done.json.state, 'completed');

  t.at('2026-11-19T15:00:00Z');
  let state = await t.state();
  assert.equal(state.today.recorded, false, 'concluir o preparo não registra a rotina');
  assert.equal(state.points.totalPoints, 100);

  assert.equal((await t.call('POST', '/api/prep/start')).json.state, 'in_progress');
  state = await t.state();
  assert.deepEqual(state.points, { totalPoints: 100, daysRecorded: 1 });
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM preparations').get()!.n, 2);
});

test('serviços: prazo de 7 dias conta do primeiro acesso e não reinicia', async () => {
  const t = setup('2026-11-18T15:00:00Z');
  await t.login();
  let state = await t.state();
  assert.equal(state.services.unlockAt, '2026-11-25T15:00:00.000Z');
  assert.equal(state.services.overdue, false);
  assert.deepEqual(state.services.items, ['Expert Support', 'MindRenew Academy', 'MindRenew Family']);

  t.at('2026-11-20T10:00:00Z');
  await t.login();
  await t.call('POST', '/api/prep/start');
  setSubscription(t.db, EMAIL, { status: 'active', periodEnd: '2026-12-18' }, new Date('2026-11-20T10:00:00Z'));
  state = await t.state();
  assert.equal(state.services.unlockAt, '2026-11-25T15:00:00.000Z', 'novo login, novo preparo e renovação não mexem no prazo');

  t.at('2026-11-25T14:59:00Z');
  assert.equal((await t.state()).services.overdue, false);
  t.at('2026-11-25T15:00:00Z');
  assert.equal((await t.state()).services.overdue, true);
});

test('assinatura: suspensa bloqueia sem apagar; cancelada vale até o fim do período pago', async () => {
  const t = setup('2026-11-18T15:00:00Z');
  await t.login();
  await t.call('POST', '/api/checkin', { confirmed: true });

  setSubscription(t.db, EMAIL, { status: 'suspended' });
  let state = await t.state();
  assert.equal(state.subscription.hasAccess, false);
  assert.equal(state.points, undefined, 'sem acesso a tela não recebe o conteúdo');
  assert.equal((await t.call('POST', '/api/checkin', { confirmed: true })).status, 402);
  assert.equal((await t.call('GET', '/api/progress')).status, 402);
  assert.equal((await t.call('GET', '/api/export')).status, 200, 'exportar continua disponível');

  setSubscription(t.db, EMAIL, { status: 'active' });
  state = await t.state();
  assert.equal(state.points.totalPoints, 100, 'ao reativar, o histórico volta');

  setSubscription(t.db, EMAIL, { status: 'canceled', periodEnd: '2026-11-30T00:00:00Z' });
  assert.equal((await t.state()).subscription.hasAccess, true);
  t.at('2026-11-30T00:00:01Z');
  assert.equal((await t.state()).subscription.hasAccess, false);
});

test('progresso: calendário do mês e total sem teto', async () => {
  const t = setup('2026-11-18T15:00:00Z');
  await t.login('UTC');
  const insert = t.db.prepare('INSERT INTO checkins (account_id, local_date, created_at, points) VALUES (?, ?, ?, 100)');
  const id = t.account().id;
  for (let d = 1; d <= 31; d++) insert.run(id, `2026-10-${String(d).padStart(2, '0')}`, '2026-10-01T00:00:00Z');
  for (const d of ['01', '02', '17']) insert.run(id, `2026-11-${d}`, '2026-11-01T00:00:00Z');

  const now = (await t.call('GET', '/api/progress')).json;
  assert.equal(now.month, '2026-11');
  assert.deepEqual(now.days, ['2026-11-01', '2026-11-02', '2026-11-17']);
  assert.equal(now.monthCount, 3);
  assert.equal(now.totalPoints, 3400, 'passa de 3.000');
  assert.equal(now.daysRecorded, 34);
  assert.equal(now.firstMonth, '2026-10');
  assert.equal(now.today, '2026-11-18');

  const october = (await t.call('GET', '/api/progress?month=2026-10')).json;
  assert.equal(october.monthCount, 31);
  assert.equal((await t.call('GET', '/api/progress?month=xx')).json.month, '2026-11');
});

test('privacidade: exportar e apagar dados de uso mantêm a assinatura e o prazo dos serviços', async () => {
  const t = setup();
  await t.login();
  await t.call('POST', '/api/onboarding', { name: 'Sarah', neuroConditions: ['mci'], neuroConsent: true });
  await t.call('POST', '/api/checkin', { confirmed: true, note: 'With warm water.' });
  const photo = (await t.call('POST', '/api/checkin/photos', JPG)).json;
  await t.call('PUT', '/api/avatar', PNG, { 'content-type': 'image/png' });
  const folder = join(t.uploadDir, String(t.account().id));
  assert.equal(readdirSync(folder).length, 2);
  await t.call('PUT', '/api/preferences', { textSize: 'large', highContrast: true });
  assert.equal((await t.call('PUT', '/api/preferences', { textSize: 'huge' })).status, 400);
  const before = t.account();
  assert.equal(before.text_size, 'large');

  const exported = (await t.call('GET', '/api/export')).json;
  assert.equal(exported.profile.name, 'Sarah');
  assert.equal(exported.checkins.length, 1);
  assert.equal(exported.checkins[0].note, 'With warm water.');
  assert.deepEqual(exported.checkins[0].photos, [photo.url]);
  assert.match(exported.profile.photo, /^\/api\/avatar/);
  assert.deepEqual(exported.profile.neuroConditions, ['mci']);
  assert.equal(exported.totalPoints, 100);

  assert.equal((await t.call('POST', '/api/delete-data', { confirm: 'delete' })).status, 400);
  assert.equal((await t.call('POST', '/api/delete-data', { confirm: 'DELETE' })).status, 200);
  assert.equal((await t.call('GET', '/api/state')).status, 401, 'a sessão é encerrada');

  const after = t.account();
  assert.equal(after.name, null);
  assert.equal(after.neuro_conditions, null);
  assert.equal(after.avatar, null);
  assert.equal(existsSync(folder), false, 'as fotos saem do disco');
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM checkin_photos').get()!.n, 0);
  assert.equal(after.onboarded_at, null);
  assert.equal(after.text_size, 'normal');
  assert.equal(after.services_unlock_at, before.services_unlock_at);
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM checkins').get()!.n, 0);

  await t.login();
  const state = await t.state();
  assert.equal(state.subscription.hasAccess, true);
  assert.equal(state.account.onboarded, false);
});

test('tela: páginas e imagens servidas, com cabeçalhos de segurança', async () => {
  const t = setup();
  const page = await t.call('GET', '/');
  assert.equal(page.status, 200);
  assert.match(String(page.res.headers['content-type']), /text\/html/);
  assert.match(String(page.res.headers['content-security-policy']), /script-src 'self'/);
  assert.equal((await t.call('GET', '/app.js')).status, 200);
  assert.equal((await t.call('GET', '/style.css')).status, 200);
  // Termos e política abrem sem login e apontam um para o outro.
  for (const [url, title, other] of [['/terms', 'Terms of Use', '/privacy'], ['/privacy', 'Privacy Policy', '/terms']]) {
    const legal = await t.call('GET', url);
    assert.equal(legal.status, 200, url);
    assert.match(String(legal.res.headers['content-type']), /text\/html/);
    assert.ok(legal.res.body.includes(`<h1>${title}</h1>`) && legal.res.body.includes(`href="${other}"`), url);
  }
  for (const image of ['logo.png', 'icon.png', 'hero.jpg', 'recipe.jpg', 'step-2.jpg']) assert.equal((await t.call('GET', `/img/${image}`)).status, 200, image);
  const recipe = loadRecipe();
  for (const image of [recipe.image, recipe.homeImage, ...recipe.ingredients.map((i) => i.image), ...recipe.steps.map((s) => s.image)]) {
    assert.equal((await t.call('GET', `/${image}`)).status, 200, `a receita aponta para ${image}`);
  }
  assert.equal((await t.call('GET', '/img/..%2Fapp.js')).status, 404);
  assert.equal((await t.call('GET', '/api/config')).json.supportEmail, 'help@example.com');
});

test('registro diário: relato opcional de até 500 caracteres, editável só no próprio dia', async () => {
  const t = setup('2026-11-18T15:00:00Z');
  await t.login('UTC');
  let state = await t.state();
  assert.deepEqual(state.today, { date: '2026-11-18', recorded: false, noteMax: 500, maxPhotos: 2 });
  assert.equal(state.recipe.dose, '1 level teaspoon (5 mL)');

  assert.equal((await t.call('PUT', '/api/checkin/today', { note: 'x' })).status, 409, 'sem registro de hoje não há o que editar');
  assert.equal((await t.call('POST', '/api/checkin', { confirmed: true, note: 'x'.repeat(501) })).status, 400);
  assert.equal((await t.state()).today.recorded, false, 'relato inválido não registra o dia');

  const saved = await t.call('POST', '/api/checkin', { confirmed: true, note: '  In my morning tea.\nFelt good. ' });
  assert.equal(saved.json.pointsAwarded, 100);
  let day = (await t.call('GET', '/api/day?date=2026-11-18')).json;
  assert.deepEqual(day, {
    date: '2026-11-18',
    today: '2026-11-18',
    editable: true,
    noteMax: 500,
    maxPhotos: 2,
    recorded: true,
    note: 'In my morning tea.\nFelt good.',
    photos: [],
  });

  // Registrar de novo no mesmo dia não troca o relato nem dá pontos; editar é pela rota própria.
  assert.equal((await t.call('POST', '/api/checkin', { confirmed: true, note: 'other' })).json.pointsAwarded, 0);
  assert.equal((await t.call('GET', '/api/day')).json.note, 'In my morning tea.\nFelt good.');
  assert.equal((await t.call('PUT', '/api/checkin/today', { note: 'With breakfast.' })).json.note, 'With breakfast.');
  assert.equal((await t.call('PUT', '/api/checkin/today', { note: '' })).json.note, null);

  // Um registro sem relato também vale.
  t.at('2026-11-19T15:00:00Z');
  assert.equal((await t.call('POST', '/api/checkin', { confirmed: true })).json.totalPoints, 200);
  day = (await t.call('GET', '/api/day?date=2026-11-18')).json;
  assert.equal(day.editable, false);
  assert.equal((await t.call('GET', '/api/day?date=2026-11-01')).json.recorded, false);
  assert.equal((await t.call('GET', '/api/day?date=nonsense')).json.date, '2026-11-19');
});

test('fotos do registro: só imagem, até 2 por dia, só a própria conta vê, e remover apaga do disco', async () => {
  const t = setup('2026-11-18T15:00:00Z');
  await t.login('UTC');
  assert.equal((await t.call('POST', '/api/checkin/photos', JPG)).status, 409, 'foto só entra em dia registrado');
  await t.call('POST', '/api/checkin', { confirmed: true });

  const fake = await t.call('POST', '/api/checkin/photos', Buffer.from('<svg onload="alert(1)"></svg>'));
  assert.equal(fake.status, 400, 'o conteúdo precisa ser mesmo uma imagem');
  assert.equal((await t.call('POST', '/api/checkin/photos', JPG, { 'content-type': 'text/html' })).status, 415);
  const big = await t.call('POST', '/api/checkin/photos', Buffer.concat([JPG, Buffer.alloc(3 * 1024 * 1024)]));
  assert.equal(big.status, 413);
  assert.match(big.json.error, /too large/);
  assert.equal((await t.call('POST', '/api/checkin/photos', JPG, { 'x-app': '' })).status, 403, 'outro site não envia foto');

  const first = await t.call('POST', '/api/checkin/photos', JPG);
  assert.equal(first.status, 200);
  assert.match(first.json.id, /^[a-f0-9]{32}\.jpg$/);
  const png = await t.call('POST', '/api/checkin/photos', PNG, { 'content-type': 'image/png' });
  assert.match(png.json.id, /\.png$/);
  const extra = await t.call('POST', '/api/checkin/photos', JPG);
  assert.equal(extra.status, 400, 'terceira foto do dia');
  assert.match(extra.json.error, /up to 2 photos/);

  const day = (await t.call('GET', '/api/day')).json;
  assert.equal(day.photos.length, 2);
  assert.equal(day.photos[0].url, first.json.url);
  const folder = join(t.uploadDir, String(t.account().id));
  assert.equal(readdirSync(folder).length, 2, 'a foto recusada não fica no disco');

  const shown = await t.call('GET', first.json.url);
  assert.equal(shown.status, 200);
  assert.equal(shown.res.headers['content-type'], 'image/jpeg');
  assert.equal(shown.res.headers['x-content-type-options'], 'nosniff');
  assert.match(String(shown.res.headers['cache-control']), /private/);
  assert.ok(shown.res.rawPayload.equals(JPG));
  assert.equal((await t.call('GET', '/api/photos/..%2F..%2Fmindrenew.db')).status, 404);

  // Outra conta não abre nem remove a foto, mesmo sabendo o endereço.
  setSubscription(t.db, 'other@example.com', { status: 'active' });
  await t.login('UTC', 'other@example.com');
  assert.equal((await t.call('GET', first.json.url)).status, 404);
  assert.equal((await t.call('DELETE', first.json.url)).status, 404);
  await t.call('POST', '/api/logout');
  assert.equal((await t.call('GET', first.json.url)).status, 401);

  // No dia seguinte o registro de ontem não recebe foto nova, mas a pessoa ainda pode remover as que enviou.
  await t.login('UTC');
  t.at('2026-11-19T15:00:00Z');
  assert.equal((await t.call('POST', '/api/checkin/photos', JPG)).status, 409);
  assert.equal((await t.call('DELETE', first.json.url)).status, 200);
  assert.equal((await t.call('GET', first.json.url)).status, 404);
  assert.equal(readdirSync(folder).length, 1);
  assert.equal((await t.call('GET', '/api/day?date=2026-11-18')).json.photos.length, 1);
  assert.equal((await t.state()).points.totalPoints, 100, 'fotos não mexem nos pontos');
});

test('foto de perfil: adicionar, trocar e remover', async () => {
  const t = setup();
  await t.login();
  assert.equal((await t.state()).account.avatar, null);
  assert.equal((await t.call('GET', '/api/avatar')).status, 404);
  assert.equal((await t.call('PUT', '/api/avatar', Buffer.from('not an image'))).status, 400);

  const added = await t.call('PUT', '/api/avatar', JPG);
  assert.equal(added.status, 200);
  assert.equal((await t.state()).account.avatar, added.json.avatar);
  assert.ok((await t.call('GET', added.json.avatar)).res.rawPayload.equals(JPG));

  const folder = join(t.uploadDir, String(t.account().id));
  const changed = await t.call('PUT', '/api/avatar', PNG, { 'content-type': 'image/png' });
  assert.notEqual(changed.json.avatar, added.json.avatar, 'o endereço muda junto com a foto');
  assert.equal((await t.call('GET', changed.json.avatar)).res.headers['content-type'], 'image/png');
  assert.equal(readdirSync(folder).length, 1, 'a foto antiga sai do disco');

  assert.equal((await t.call('DELETE', '/api/avatar')).status, 200);
  assert.equal((await t.state()).account.avatar, null);
  assert.equal(readdirSync(folder).length, 0);
});

test('banco de versão anterior é atualizado ao abrir, sem perder dados', () => {
  const file = join(mkdtempSync(join(TMP, 'db-')), 'old.db');
  const old = new DatabaseSync(file);
  // Forma do banco antes das "Alterações no MVP".
  old.exec(`
    CREATE TABLE accounts (
      id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, first_access_at TEXT, onboarded_at TEXT, timezone TEXT,
      services_unlock_at TEXT, name TEXT, age INTEGER, gender TEXT, weight REAL, weight_unit TEXT, neuro_condition TEXT, neuro_detail TEXT,
      neuro_consent_at TEXT, text_size TEXT NOT NULL DEFAULT 'normal', high_contrast INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE subscriptions (account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE, status TEXT NOT NULL,
      current_period_end TEXT, source TEXT NOT NULL DEFAULT 'manual', updated_at TEXT NOT NULL);
    CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL, expires_at TEXT NOT NULL);
    CREATE TABLE preparations (id INTEGER PRIMARY KEY, account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      started_at TEXT NOT NULL, step INTEGER NOT NULL DEFAULT 1, completed_at TEXT);
    CREATE TABLE checkins (id INTEGER PRIMARY KEY, account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      local_date TEXT NOT NULL, created_at TEXT NOT NULL, points INTEGER NOT NULL DEFAULT 100, UNIQUE (account_id, local_date));
    INSERT INTO accounts (id, email, created_at, first_access_at, services_unlock_at, neuro_condition, neuro_detail, neuro_consent_at) VALUES
      (1, 'yes@example.com', '2026-11-20T10:00:00.000Z', '2026-11-20T10:00:00.000Z', '2026-11-23T10:00:00.000Z', 'yes', 'Migraine', '2026-11-20T10:05:00.000Z'),
      (2, 'none@example.com', '2026-11-20T10:00:00.000Z', '2026-11-21T08:30:15.250Z', '2026-11-24T08:30:15.250Z', 'none', NULL, '2026-11-21T08:31:00.000Z'),
      (3, 'never@example.com', '2026-11-20T10:00:00.000Z', NULL, NULL, NULL, NULL, NULL);
    INSERT INTO subscriptions (account_id, status, source, updated_at) VALUES (1, 'active', 'sendtrace', '2026-11-20T10:00:00.000Z');
    INSERT INTO checkins (account_id, local_date, created_at) VALUES (1, '2026-11-20', '2026-11-20T10:10:00.000Z');
  `);
  old.close();

  const db = openDb(file);
  const row = (id: number) => db.prepare('SELECT * FROM accounts WHERE id = ?').get(id) as Record<string, any>;
  assert.equal(row(1).neuro_conditions, '["other"]');
  assert.equal(row(1).neuro_detail, 'Migraine');
  assert.equal(row(1).neuro_consent_at, '2026-11-20T10:05:00.000Z');
  assert.equal(row(1).services_unlock_at, '2026-11-27T10:00:00.000Z', 'o prazo passa a ser primeiro acesso + 7 dias');
  assert.equal(row(1).avatar, null);
  assert.equal(row(2).neuro_conditions, null, '"none" deixa de existir como resposta');
  assert.equal(row(2).neuro_consent_at, null);
  assert.equal(row(2).services_unlock_at, '2026-11-28T08:30:15.250Z');
  assert.equal(row(3).services_unlock_at, null, 'quem nunca entrou continua sem prazo');
  assert.deepEqual({ ...db.prepare('SELECT local_date, points, note FROM checkins').get() }, { local_date: '2026-11-20', points: 100, note: null });
  assert.equal(db.prepare("SELECT status FROM subscriptions WHERE account_id = 1").get()!.status, 'active');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM checkin_photos').get()!.n, 0);
  assert.equal(db.prepare('PRAGMA user_version').get()!.user_version, 2);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM pragma_table_info('sessions') WHERE name = 'preview'").get()!.n, 1, 'sessions ganha a coluna preview');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM pragma_table_info('accounts') WHERE name = 'last_seen_at'").get()!.n, 1, 'accounts ganha last_seen_at');
  db.close();

  // Abrir de novo não reaplica nada.
  const again = openDb(file);
  assert.equal((again.prepare('SELECT services_unlock_at FROM accounts WHERE id = 1').get() as any).services_unlock_at, '2026-11-27T10:00:00.000Z');
  again.close();

  // Banco novo já nasce na versão atual.
  const fresh = openDb(':memory:');
  assert.equal(fresh.prepare('PRAGMA user_version').get()!.user_version, 2);
});
