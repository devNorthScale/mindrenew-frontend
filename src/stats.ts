import type { Db } from './db.ts';

/**
 * Consultas de leitura do painel de info produtos. Tudo aqui só lê.
 * O painel mostra uso e situação de acesso, nunca o que a pessoa escreveu ou fotografou (relato, fotos, peso, condições neurológicas).
 */

const DAY = 86_400_000;
const rows = <T>(db: Db, sql: string, ...args: (string | number | null)[]) => db.prepare(sql).all(...args) as T[];
const one = <T>(db: Db, sql: string, ...args: (string | number | null)[]) => db.prepare(sql).get(...args) as T | undefined;

export type LeadStatus = 'nunca_entrou' | 'sem_registro' | 'ativo' | 'parado' | 'sem_acesso';
export const STATUS_LABEL: Record<LeadStatus, string> = {
  nunca_entrou: 'Comprou e nunca entrou',
  sem_registro: 'Entrou, sem nenhum registro',
  ativo: 'Ativo (últimos 7 dias)',
  parado: 'Parado (mais de 7 dias)',
  sem_acesso: 'Sem acesso',
};

export interface Scope {
  testDomains: string[];
  includeTest: boolean;
  now: Date;
}

/**
 * Uma linha por conta, com a situação já calculada. `origem`: comprador (veio da lista do SendTrace/Stripe do MindRenew),
 * manual (dado pelo comando ou pelo seed) ou legado (sobra da lista de outro produto, fica fora de tudo por padrão).
 */
function base(scope: Scope) {
  const domains = scope.testDomains;
  const isTest = domains.length ? `(substr(a.email, instr(a.email, '@') + 1) IN (${domains.map(() => '?').join(',')}))` : '0';
  const sql = `
    SELECT a.id, a.email, a.created_at, a.first_access_at, a.last_seen_at, a.onboarded_at, a.timezone,
           s.status AS sub_status, s.source AS source, s.current_period_end,
           CASE WHEN s.source LIKE 'sendtrace:%' THEN 'comprador' WHEN s.source = 'sendtrace' THEN 'legado' ELSE 'manual' END AS origem,
           ${isTest} AS is_test,
           (SELECT COUNT(*) FROM checkins c WHERE c.account_id = a.id) AS checkins,
           (SELECT COALESCE(SUM(points), 0) FROM checkins c WHERE c.account_id = a.id) AS points,
           CASE
             WHEN s.status IS NULL OR s.status = 'suspended'
               OR (s.status = 'canceled' AND (s.current_period_end IS NULL OR s.current_period_end <= ?)) THEN 'sem_acesso'
             WHEN a.first_access_at IS NULL THEN 'nunca_entrou'
             WHEN (SELECT COUNT(*) FROM checkins c WHERE c.account_id = a.id) = 0 THEN 'sem_registro'
             WHEN COALESCE(a.last_seen_at, a.first_access_at) >= ? THEN 'ativo'
             ELSE 'parado'
           END AS status
    FROM accounts a LEFT JOIN subscriptions s ON s.account_id = a.id`;
  return { sql, params: [...domains, scope.now.toISOString(), new Date(scope.now.getTime() - 7 * DAY).toISOString()] as (string | number)[] };
}

/** `WITH b AS (<base>) <resto>` com os parâmetros da base na frente. */
function withBase(db: Db, scope: Scope, rest: string, ...args: (string | number | null)[]) {
  const b = base(scope);
  return db.prepare(`WITH b AS (${b.sql}) ${rest}`).all(...b.params, ...args) as Record<string, unknown>[];
}

/** Filtro padrão: sem sobras de outro produto e, salvo pedido, sem contas de teste. */
const visible = (scope: Scope) => `origem != 'legado' ${scope.includeTest ? '' : 'AND is_test = 0'}`;

const median = (values: number[]) => {
  if (!values.length) return null;
  const s = [...values].sort((x, y) => x - y);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

const dayKeys = (days: number, now: Date) => {
  const keys: string[] = [];
  for (let i = days - 1; i >= 0; i--) keys.push(new Date(now.getTime() - i * DAY).toISOString().slice(0, 10));
  return keys;
};

// ---------- Visão geral ----------

export function overview(db: Db, scope: Scope, days: number) {
  const list = withBase(db, scope, `SELECT * FROM b WHERE ${visible(scope)}`) as unknown as {
    status: LeadStatus; origem: string; created_at: string; first_access_at: string | null; checkins: number; points: number; is_test: number;
  }[];
  const withAccess = list.filter((r) => r.status !== 'sem_acesso');
  const count = (s: LeadStatus) => withAccess.filter((r) => r.status === s).length;
  const entered = withAccess.filter((r) => r.first_access_at);
  const hours = entered.map((r) => (Date.parse(r.first_access_at!) - Date.parse(r.created_at)) / 3_600_000).filter((h) => h >= 0);
  const counts = (extra: string) => Number((withBase(db, scope, `SELECT COUNT(*) AS n FROM b WHERE ${extra}`)[0] as { n: number }).n);

  const kpis = {
    base_ativa: withAccess.length,
    compradores: withAccess.filter((r) => r.origem === 'comprador').length,
    entraram: entered.length,
    nunca_entraram: count('nunca_entrou'),
    sem_registro: count('sem_registro'),
    ativos_7d: count('ativo'),
    parados: count('parado'),
    taxa_entrada: withAccess.length ? entered.length / withAccess.length : null,
    mediana_horas_ate_entrar: median(hours),
    registros: list.reduce((a, r) => a + Number(r.checkins), 0),
    pontos: list.reduce((a, r) => a + Number(r.points), 0),
    sem_acesso: list.filter((r) => r.status === 'sem_acesso').length,
    legado_fora: counts("origem = 'legado'"),
    testes_fora: scope.includeTest ? 0 : counts("origem != 'legado' AND is_test = 1"),
    preparos_concluidos: Number(
      (withBase(db, scope, `SELECT COUNT(*) AS n FROM preparations p WHERE p.completed_at IS NOT NULL AND p.account_id IN (SELECT id FROM b WHERE ${visible(scope)})`)[0] as { n: number }).n,
    ),
  };

  const keys = dayKeys(days, scope.now);
  const from = new Date(scope.now.getTime() - days * DAY).toISOString();
  const fromMs = scope.now.getTime() - days * DAY;
  const into = (query: Record<string, unknown>[]) => {
    const m = new Map(query.map((r) => [String(r.d), Number(r.n)]));
    return keys.map((k) => m.get(k) ?? 0);
  };
  const series = {
    dias: keys,
    novos_na_base: into(withBase(db, scope, `SELECT substr(created_at, 1, 10) AS d, COUNT(*) AS n FROM b WHERE ${visible(scope)} AND status != 'sem_acesso' AND created_at >= ? GROUP BY d`, from)),
    primeiros_acessos: into(withBase(db, scope, `SELECT substr(first_access_at, 1, 10) AS d, COUNT(*) AS n FROM b WHERE ${visible(scope)} AND first_access_at >= ? GROUP BY d`, from)),
    ativos: into(
      withBase(
        db, scope,
        `SELECT d, COUNT(DISTINCT account_id) AS n FROM (
           SELECT date(ts / 1000, 'unixepoch') AS d, account_id FROM analytics_events WHERE account_id IS NOT NULL AND visitor != 'server' AND ts >= ?
           UNION ALL SELECT substr(created_at, 1, 10), account_id FROM sessions WHERE preview = 0 AND created_at >= ?
           UNION ALL SELECT substr(created_at, 1, 10), account_id FROM checkins WHERE created_at >= ?
         ) WHERE account_id IN (SELECT id FROM b WHERE ${visible(scope)}) GROUP BY d`,
        fromMs, from, from,
      ),
    ),
    registros: into(withBase(db, scope, `SELECT substr(c.created_at, 1, 10) AS d, COUNT(*) AS n FROM checkins c WHERE c.created_at >= ? AND c.account_id IN (SELECT id FROM b WHERE ${visible(scope)}) GROUP BY d`, from)),
    visitas_login: into(withBase(db, scope, `SELECT date(ts / 1000, 'unixepoch') AS d, COUNT(DISTINCT visitor) AS n FROM analytics_events WHERE route = 'login' AND type = 'view' AND ts >= ? GROUP BY d`, fromMs)),
  };
  return { kpis, series, status_label: STATUS_LABEL };
}

// ---------- Leads ----------

export interface LeadsQuery {
  status?: string;
  origem?: string;
  q?: string;
  sort?: string;
  dir?: string;
  page?: number;
  perPage?: number;
}

const SORTS: Record<string, string> = {
  entrada: 'created_at', primeiro_acesso: 'first_access_at', ultimo_uso: 'COALESCE(last_seen_at, first_access_at)',
  registros: 'checkins', pontos: 'points', email: 'email',
};

export function leads(db: Db, scope: Scope, query: LeadsQuery) {
  const where: string[] = [];
  const args: (string | number)[] = [];
  if (query.origem === 'legado') where.push("origem = 'legado'");
  else where.push(visible(scope));
  if (query.origem === 'comprador' || query.origem === 'manual') { where.push('origem = ?'); args.push(query.origem); }
  if (query.status && query.status in STATUS_LABEL) { where.push('status = ?'); args.push(query.status); }
  if (query.q) { where.push("email LIKE ? ESCAPE '\\'"); args.push(`%${query.q.toLowerCase().replace(/[\\%_]/g, (c) => `\\${c}`)}%`); }
  const perPage = Math.min(200, Math.max(10, query.perPage ?? 50));
  const page = Math.max(1, query.page ?? 1);
  const order = SORTS[query.sort ?? ''] ?? 'created_at';
  const dir = query.dir === 'asc' ? 'ASC' : 'DESC';
  const filter = where.join(' AND ');
  const total = Number((withBase(db, scope, `SELECT COUNT(*) AS n FROM b WHERE ${filter}`, ...args)[0] as { n: number }).n);
  const items = withBase(
    db, scope,
    `SELECT id, email, origem, source, is_test, status, created_at, first_access_at, last_seen_at, checkins, points, onboarded_at, current_period_end,
            (SELECT COUNT(*) FROM analytics_events e WHERE e.account_id = b.id AND e.type = 'login') AS logins,
            (SELECT COUNT(*) FROM analytics_events e WHERE e.account_id = b.id AND e.type = 'view') AS telas,
            (SELECT e.device FROM analytics_events e WHERE e.account_id = b.id AND e.device IS NOT NULL ORDER BY e.ts DESC LIMIT 1) AS aparelho
       FROM b WHERE ${filter} ORDER BY ${order} ${dir} NULLS LAST, id DESC LIMIT ? OFFSET ?`,
    ...args, perPage, (page - 1) * perPage,
  );
  return { total, page, per_page: perPage, items: items.map((r) => ({ ...r, status_label: STATUS_LABEL[r.status as LeadStatus] })) };
}

/** Contagem por situação, para os filtros da lista. */
export function leadCounts(db: Db, scope: Scope) {
  const r = withBase(db, scope, `SELECT status, COUNT(*) AS n FROM b WHERE ${visible(scope)} GROUP BY status`);
  return Object.fromEntries(r.map((x) => [String(x.status), Number(x.n)]));
}

function hourHistogram(times: number[], timezone: string | null) {
  const hist = new Array(24).fill(0);
  let fmt: Intl.DateTimeFormat;
  try {
    fmt = new Intl.DateTimeFormat('en-US', { hour: 'numeric', hourCycle: 'h23', timeZone: timezone || 'UTC' });
  } catch {
    fmt = new Intl.DateTimeFormat('en-US', { hour: 'numeric', hourCycle: 'h23', timeZone: 'UTC' });
  }
  for (const t of times) hist[Number(fmt.format(new Date(t))) % 24]++;
  return hist;
}

export function leadDetail(db: Db, scope: Scope, id: number) {
  const account = withBase(db, scope, 'SELECT * FROM b WHERE id = ?', id)[0] as Record<string, unknown> | undefined;
  if (!account) return null;
  const status = account.status as LeadStatus;
  const sessions = rows<{ created_at: string }>(db, 'SELECT created_at FROM sessions WHERE account_id = ? AND preview = 0 ORDER BY created_at DESC LIMIT 20', id);
  const checkins = rows<{ local_date: string; created_at: string; points: number }>(
    db, 'SELECT local_date, created_at, points FROM checkins WHERE account_id = ? ORDER BY local_date DESC LIMIT 90', id,
  );
  const preps = rows(db, 'SELECT started_at, completed_at, step FROM preparations WHERE account_id = ? ORDER BY id DESC LIMIT 10', id);
  const telas = rows(db, "SELECT route, COUNT(*) AS views FROM analytics_events WHERE account_id = ? AND type = 'view' GROUP BY route ORDER BY views DESC", id);
  const tempo = rows<{ route: string; ms: number; depth: number }>(
    db, "SELECT route, SUM(dur) AS ms, CAST(AVG(depth) AS INTEGER) AS depth FROM analytics_events WHERE account_id = ? AND type = 'leave' GROUP BY route", id,
  );
  const cliques = rows(
    db, "SELECT route, el, label, COUNT(*) AS n FROM analytics_events WHERE account_id = ? AND type = 'click' GROUP BY route, el, label ORDER BY n DESC LIMIT 20", id,
  );
  const aparelhos = rows(db, 'SELECT device, agent, COUNT(*) AS n FROM analytics_events WHERE account_id = ? AND device IS NOT NULL GROUP BY device, agent ORDER BY n DESC', id);
  const views = rows<{ ts: number }>(db, "SELECT ts FROM analytics_events WHERE account_id = ? AND type = 'view' ORDER BY ts DESC LIMIT 500", id);
  const timeline = rows(
    db, "SELECT ts, type, route, label FROM analytics_events WHERE account_id = ? AND (type != 'click' OR label IS NOT NULL) ORDER BY ts DESC, id DESC LIMIT 80", id,
  );
  const events = Number((one<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM analytics_events WHERE account_id = ?', id))!.n);

  const signals: string[] = [];
  const days = new Set(checkins.map((c) => c.local_date)).size;
  if (account.first_access_at) {
    const hours = (Date.parse(String(account.first_access_at)) - Date.parse(String(account.created_at))) / 3_600_000;
    if (hours >= 0) signals.push(hours < 1 ? 'Entrou em menos de 1 hora depois de entrar na base' : `Entrou ${hours < 48 ? Math.round(hours) + ' h' : Math.round(hours / 24) + ' dias'} depois de entrar na base`);
  }
  if (days) signals.push(`${days} dia${days > 1 ? 's' : ''} registrado${days > 1 ? 's' : ''}`);
  const done = preps.filter((p) => (p as { completed_at: string | null }).completed_at).length;
  if (preps.length) signals.push(done ? `${done} preparo${done > 1 ? 's' : ''} concluído${done > 1 ? 's' : ''}` : 'Começou o preparo e não concluiu');
  const hist = hourHistogram(views.map((v) => v.ts), (account.timezone as string | null) ?? null);
  const peak = hist.indexOf(Math.max(...hist));
  if (views.length >= 5) signals.push(`Usa mais perto das ${String(peak).padStart(2, '0')}h (horário da conta)`);
  const perfil =
    status === 'sem_acesso' ? 'Sem acesso' :
    status === 'nunca_entrou' ? 'Comprou e ainda não entrou' :
    status === 'sem_registro' ? 'Entrou, mas ainda não registrou nenhum dia' :
    status === 'parado' ? (days >= 5 ? 'Era engajado e parou' : 'Experimentou e parou') :
    days >= 5 ? 'Engajado' : 'Começando';

  return {
    conta: {
      id, email: account.email, origem: account.origem, source: account.source, teste: !!account.is_test,
      status, status_label: STATUS_LABEL[status], assinatura: account.sub_status, fim_do_periodo: account.current_period_end,
      entrou_na_base: account.created_at, primeiro_acesso: account.first_access_at, ultimo_uso: account.last_seen_at, fuso: account.timezone,
      respondeu_questionario: !!account.onboarded_at,
    },
    perfil, sinais: signals,
    resumo: { registros: Number(account.checkins), pontos: Number(account.points), eventos: events, logins_guardados: sessions.length },
    logins: sessions, registros: checkins, preparos: preps,
    telas, tempo, cliques, aparelhos, horarios: hist, linha_do_tempo: timeline,
  };
}

// ---------- Páginas, funil e mapa de calor ----------

const USER = "COALESCE('a' || account_id, 'v' || visitor)";

export function pages(db: Db, app: string, days: number, now: Date) {
  const from = now.getTime() - days * DAY;
  const views = rows<{ route: string; views: number; users: number }>(
    db, `SELECT route, COUNT(*) AS views, COUNT(DISTINCT ${USER}) AS users FROM analytics_events WHERE app = ? AND type = 'view' AND ts >= ? AND route IS NOT NULL GROUP BY route`, app, from,
  );
  const leave = new Map(rows<{ route: string; dur: number; depth: number; n: number }>(
    db, "SELECT route, AVG(dur) AS dur, AVG(depth) AS depth, COUNT(*) AS n FROM analytics_events WHERE app = ? AND type = 'leave' AND ts >= ? AND dur > 0 GROUP BY route", app, from,
  ).map((r) => [r.route, r]));
  const clicks = new Map(rows<{ route: string; n: number }>(db, "SELECT route, COUNT(*) AS n FROM analytics_events WHERE app = ? AND type = 'click' AND ts >= ? GROUP BY route", app, from).map((r) => [r.route, r.n]));
  const list = views
    .map((v) => ({
      route: v.route, visualizacoes: v.views, pessoas: v.users,
      tempo_medio_s: leave.get(v.route) ? Math.round(Number(leave.get(v.route)!.dur) / 1000) : null,
      rolagem_media: leave.get(v.route) ? Math.round(Number(leave.get(v.route)!.depth)) : null,
      cliques: clicks.get(v.route) ?? 0,
      cliques_por_visualizacao: v.views ? Math.round(((clicks.get(v.route) ?? 0) / v.views) * 100) / 100 : 0,
    }))
    .sort((a, b) => b.visualizacoes - a.visualizacoes);

  const distinct = (column: 'visitor' | 'account_id', where: string) =>
    Number((one<{ n: number }>(db, `SELECT COUNT(DISTINCT ${column}) AS n FROM analytics_events WHERE app = ? AND ts >= ? AND ${where}`, app, from))!.n);
  const funil = [
    { etapa: 'Abriram a tela de acesso', n: distinct('visitor', "type = 'view' AND route = 'login'") },
    { etapa: 'Entraram (login)', n: distinct('account_id', "account_id IS NOT NULL AND type = 'login'") },
    { etapa: 'Viram a Home', n: distinct('account_id', "account_id IS NOT NULL AND type = 'view' AND route = 'home'") },
    { etapa: 'Abriram a receita', n: distinct('account_id', "account_id IS NOT NULL AND type = 'view' AND route = 'recipe'") },
    { etapa: 'Começaram o preparo', n: distinct('account_id', "account_id IS NOT NULL AND type = 'prep_start'") },
    { etapa: 'Registraram o dia', n: distinct('account_id', "account_id IS NOT NULL AND type = 'checkin'") },
    {
      etapa: 'Voltaram em 2 dias diferentes ou mais',
      n: Number((one<{ n: number }>(db, `SELECT COUNT(*) AS n FROM (SELECT account_id FROM analytics_events WHERE app = ? AND ts >= ? AND account_id IS NOT NULL AND visitor != 'server' GROUP BY account_id HAVING COUNT(DISTINCT date(ts / 1000, 'unixepoch')) >= 2)`, app, from))!.n),
    },
  ];
  const devices = rows(db, "SELECT device, COUNT(DISTINCT sid) AS visitas FROM analytics_events WHERE app = ? AND ts >= ? AND device IS NOT NULL AND type = 'view' GROUP BY device ORDER BY visitas DESC", app, from);
  return { dias: days, paginas: list, funil, aparelhos: devices };
}

export function heatmap(db: Db, app: string, route: string, device: string, days: number, now: Date) {
  const from = now.getTime() - days * DAY;
  const where = "app = ? AND route = ? AND device = ? AND ts >= ?";
  const args = [app, route, device, from];
  const views = Number(one<{ n: number }>(db, `SELECT COUNT(*) AS n FROM analytics_events WHERE ${where} AND type = 'view'`, ...args)!.n);
  const clicks = Number(one<{ n: number }>(db, `SELECT COUNT(*) AS n FROM analytics_events WHERE ${where} AND type = 'click' AND x IS NOT NULL`, ...args)!.n);
  const cells = rows<{ bx: number; by: number; n: number }>(
    db, `SELECT CAST(x * 50 AS INTEGER) AS bx, y / 8 AS by, COUNT(*) AS n FROM analytics_events WHERE ${where} AND type = 'click' AND x IS NOT NULL GROUP BY bx, by ORDER BY n DESC LIMIT 4000`, ...args,
  );
  const height = one<{ h: number | null }>(db, `SELECT CAST(AVG(dh) AS INTEGER) AS h FROM analytics_events WHERE ${where} AND dh > 0`, ...args)?.h ?? null;
  const elements = rows(
    db, `SELECT el, label, COUNT(*) AS cliques, COUNT(DISTINCT ${USER}) AS pessoas FROM analytics_events WHERE ${where} AND type = 'click' GROUP BY el, label ORDER BY cliques DESC LIMIT 25`, ...args,
  );
  const depth = rows<{ depth: number }>(db, `SELECT depth FROM analytics_events WHERE ${where} AND type = 'leave' AND depth IS NOT NULL`, ...args);
  const reach = (limit: number) => (depth.length ? Math.round((depth.filter((d) => d.depth >= limit).length / depth.length) * 100) : null);
  return {
    route, device, dias: days, visualizacoes: views, cliques: clicks, altura_pagina: height,
    pontos: cells.map((c) => [Math.round(((c.bx + 0.5) / 50) * 1000) / 1000, c.by * 8 + 4, c.n]),
    elementos: elements,
    rolagem: { '25': reach(25), '50': reach(50), '75': reach(75), '100': reach(100) },
  };
}

/** Rotas e aparelhos com eventos, para montar os seletores do mapa de calor. */
export function heatmapRoutes(db: Db, app: string, days: number, now: Date) {
  return rows(
    db,
    `SELECT route, device, SUM(type = 'view') AS views, SUM(type = 'click') AS clicks FROM analytics_events
      WHERE app = ? AND ts >= ? AND route IS NOT NULL AND device IS NOT NULL GROUP BY route, device ORDER BY views DESC`,
    app, now.getTime() - days * DAY,
  );
}

/** Resumo de uso por app do catálogo (só quem envia eventos aparece). */
export function appUsage(db: Db, days: number, now: Date) {
  const r = rows<{ app: string; events: number; visitors: number; accounts: number; last: number }>(
    db,
    `SELECT app, COUNT(*) AS events, COUNT(DISTINCT CASE WHEN visitor != 'server' THEN visitor END) AS visitors,
            COUNT(DISTINCT account_id) AS accounts, MAX(ts) AS last
       FROM analytics_events WHERE ts >= ? GROUP BY app`,
    now.getTime() - days * DAY,
  );
  return new Map(r.map((x) => [x.app, x]));
}

/** Exporta a lista de leads para planilha. Só colunas de situação e uso. */
export function leadsCsv(db: Db, scope: Scope): string {
  const list = withBase(
    db, scope,
    `SELECT email, origem, status, created_at, first_access_at, last_seen_at, checkins, points FROM b WHERE ${visible(scope)} ORDER BY created_at DESC`,
  );
  const head = ['email', 'origem', 'situacao', 'entrou_na_base', 'primeiro_acesso', 'ultimo_uso', 'registros', 'pontos'];
  // Prefixo apóstrofo contra injeção de fórmula em planilha.
  const cell = (v: unknown) => `"${String(v ?? '').replace(/^[=+\-@]/, "'$&").replace(/"/g, '""')}"`;
  return [head.join(','), ...list.map((r) => [r.email, r.origem, STATUS_LABEL[r.status as LeadStatus], r.created_at, r.first_access_at, r.last_seen_at, r.checkins, r.points].map(cell).join(','))].join('\n');
}
