import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { SELF_APP, recordBatch, sha256 } from './analytics.ts';
import { ROOT } from './config.ts';
import type { Config } from './config.ts';
import type { Db } from './db.ts';
import { UserError, normalizeEmail } from './service.ts';
import { appUsage, heatmap, heatmapRoutes, leadCounts, leadDetail, leads, leadsCsv, overview, pages } from './stats.ts';
import type { Scope } from './stats.ts';

/**
 * Painel de info produtos: catálogo dos apps, leitura de uso, leads, páginas e mapa de calor.
 * Só atende no host configurado em ADMIN_HOST (ex.: info.thenorthscales.com); em qualquer outro host as rotas não existem.
 * É só leitura sobre os dados do app, mais o cadastro do catálogo e a visualização das telas.
 */

const ADMIN_COOKIE = 'mr_admin';
export const SESSION_COOKIE = 'mr_session';
const ADMIN_TTL_H = 12;
const PREVIEW_TTL_H = 2;
const WEB = resolve(ROOT, 'web', 'admin');
const FILES: Record<string, [file: string, type: string]> = {
  '/admin': ['index.html', 'text/html; charset=utf-8'],
  '/admin/': ['index.html', 'text/html; charset=utf-8'],
  '/admin/admin.js': ['admin.js', 'text/javascript; charset=utf-8'],
  '/admin/admin.css': ['admin.css', 'text/css; charset=utf-8'],
};

// ---------- Senhas ----------

export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString('hex')}$${scryptSync(password, salt, 64).toString('hex')}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [kind, saltHex, hashHex] = stored.split('$');
  if (kind !== 'scrypt' || !saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, 'hex');
  const actual = scryptSync(password, Buffer.from(saltHex, 'hex'), expected.length);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
// Hash de uma senha qualquer, para gastar o mesmo tempo quando o e-mail não existe.
const DUMMY = hashPassword('nao-existe');

/** Cria o administrador (ou troca a senha, se já existe). Devolve a senha gerada quando não vier uma. */
export function saveAdmin(db: Db, emailRaw: unknown, password?: string, now = new Date()): { email: string; password: string } {
  const email = normalizeEmail(emailRaw);
  const pass = password ?? randomBytes(12).toString('base64url');
  if (pass.length < 10) throw new UserError('A senha precisa ter pelo menos 10 caracteres.');
  db.prepare(
    `INSERT INTO admin_users (email, pass_hash, created_at) VALUES (?, ?, ?)
     ON CONFLICT(email) DO UPDATE SET pass_hash = excluded.pass_hash`,
  ).run(email, hashPassword(pass), now.toISOString());
  db.prepare('DELETE FROM admin_sessions WHERE admin_id = (SELECT id FROM admin_users WHERE email = ?)').run(email);
  return { email, password: pass };
}

export const listAdmins = (db: Db) => db.prepare('SELECT email, created_at, last_login_at FROM admin_users ORDER BY email').all();

// ---------- Saúde dos outros apps ----------

interface Health { ok: boolean; ms: number | null; status: number | null; checked_at: string }
const healthCache = new Map<string, { at: number; value: Health }>();

async function checkHealth(url: string | null, fetchFn: typeof fetch): Promise<Health | null> {
  if (!url) return null;
  const cached = healthCache.get(url);
  if (cached && Date.now() - cached.at < 60_000) return cached.value;
  const started = Date.now();
  let value: Health;
  try {
    const res = await fetchFn(new URL('/api/config', url), { signal: AbortSignal.timeout(4000), redirect: 'manual' });
    value = { ok: res.ok, ms: Date.now() - started, status: res.status, checked_at: new Date().toISOString() };
  } catch {
    value = { ok: false, ms: null, status: null, checked_at: new Date().toISOString() };
  }
  healthCache.set(url, { at: Date.now(), value });
  return value;
}

// ---------- Rotas ----------

export interface AdminDeps {
  cfg: Config;
  db: Db;
  clock: () => Date;
  fetchFn: typeof fetch;
  /** Header Set-Cookie da sessão do app (mesmo formato do login). */
  appCookie: (value: string, expires: Date) => string;
}

const APP_FIELDS = ['name', 'url', 'repo', 'container', 'vps', 'stripe_keyword', 'status', 'notes'] as const;
const text = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);

export function registerAdmin(app: FastifyInstance, deps: AdminDeps): void {
  const { cfg, db, clock, fetchFn } = deps;
  if (!cfg.admin.host) return;
  const attempts = new Map<string, number[]>();

  const hostOf = (req: FastifyRequest) => String(req.headers.host ?? '').toLowerCase().replace(/:\d+$/, '');
  const onAdminHost = (req: FastifyRequest) => hostOf(req) === cfg.admin.host;
  const cookieOf = (req: FastifyRequest, name: string) => {
    for (const part of (req.headers.cookie ?? '').split(';')) {
      const [n, ...rest] = part.trim().split('=');
      if (n === name) return rest.join('=');
    }
    return undefined;
  };
  const adminCookie = (value: string, expires: Date) =>
    `${ADMIN_COOKIE}=${value}; Path=/admin; HttpOnly; SameSite=Strict; Expires=${expires.toUTCString()}${cfg.cookieSecure ? '; Secure' : ''}`;

  const requireAdmin = (req: FastifyRequest) => {
    if (!onAdminHost(req)) throw new UserError('Not found.', 404);
    const token = cookieOf(req, ADMIN_COOKIE);
    const admin = token
      ? (db.prepare(
          `SELECT u.id, u.email FROM admin_sessions s JOIN admin_users u ON u.id = s.admin_id WHERE s.token_hash = ? AND s.expires_at > ?`,
        ).get(sha256(token), clock().toISOString()) as { id: number; email: string } | undefined)
      : undefined;
    if (!admin) throw new UserError('Faça login.', 401);
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      const origin = req.headers.origin;
      if (req.headers['x-app'] !== '1' || (origin && new URL(origin).host !== req.headers.host)) throw new UserError('Request not allowed.', 403);
    }
    return admin;
  };

  const scopeOf = (q: Record<string, string | undefined>): Scope => ({
    testDomains: cfg.admin.testDomains,
    includeTest: q.teste === '1',
    now: clock(),
  });
  const daysOf = (q: Record<string, string | undefined>, fallback = 30) => Math.min(365, Math.max(1, Math.round(Number(q.dias) || fallback)));
  const appOf = (q: Record<string, string | undefined>) => {
    const slug = (q.app || SELF_APP).toLowerCase();
    if (!/^[a-z0-9-]{1,40}$/.test(slug) || !db.prepare('SELECT 1 FROM apps WHERE slug = ?').get(slug)) throw new UserError('App desconhecido.', 404);
    return slug;
  };
  const isSelf = (slug: string) => !!db.prepare('SELECT 1 FROM apps WHERE slug = ? AND self = 1').get(slug);
  const q = (req: FastifyRequest) => req.query as Record<string, string | undefined>;
  const send = (reply: FastifyReply, value: unknown) => reply.header('Cache-Control', 'no-store').send(value);

  // ----- Telas e arquivos
  for (const [url, [file, type]] of Object.entries(FILES)) {
    app.get(url, (req, reply) => {
      if (!onAdminHost(req)) return reply.code(404).send({ error: 'Not found.' });
      reply.header('Cache-Control', 'no-cache').header('X-Robots-Tag', 'noindex, nofollow');
      // O mapa de calor mostra as telas do app dentro do painel (mesma origem).
      reply.header('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data: blob:; connect-src 'self'; frame-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
      return reply.type(type).send(readFileSync(resolve(WEB, file)));
    });
  }

  // ----- Acesso
  app.post('/admin/api/login', async (req, reply) => {
    if (!onAdminHost(req)) throw new UserError('Not found.', 404);
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as { email?: unknown; password?: unknown };
    const key = `${req.ip}|${String(body.email ?? '').toLowerCase().slice(0, 80)}`;
    const now = clock();
    const recent = (attempts.get(key) ?? []).filter((t) => now.getTime() - t < 10 * 60_000);
    if (recent.length >= 8) throw new UserError('Muitas tentativas. Espere alguns minutos.', 429);
    recent.push(now.getTime());
    attempts.set(key, recent);
    if (attempts.size > 500) for (const [k, v] of attempts) if (!v.some((t) => now.getTime() - t < 10 * 60_000)) attempts.delete(k);

    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const user = db.prepare('SELECT id, pass_hash FROM admin_users WHERE email = ?').get(email) as { id: number; pass_hash: string } | undefined;
    const ok = verifyPassword(typeof body.password === 'string' ? body.password : '', user?.pass_hash ?? DUMMY);
    if (!user || !ok) throw new UserError('E-mail ou senha incorretos.', 401);

    const token = randomBytes(32).toString('base64url');
    const expires = new Date(now.getTime() + ADMIN_TTL_H * 3_600_000);
    db.prepare('DELETE FROM admin_sessions WHERE expires_at <= ?').run(now.toISOString());
    db.prepare('INSERT INTO admin_sessions (token_hash, admin_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(sha256(token), user.id, now.toISOString(), expires.toISOString());
    db.prepare('UPDATE admin_users SET last_login_at = ? WHERE id = ?').run(now.toISOString(), user.id);
    reply.header('Set-Cookie', adminCookie(token, expires));
    return { ok: true };
  });

  app.post('/admin/api/logout', (req, reply) => {
    const token = cookieOf(req, ADMIN_COOKIE);
    if (token) db.prepare('DELETE FROM admin_sessions WHERE token_hash = ?').run(sha256(token));
    reply.header('Set-Cookie', adminCookie('', new Date(0)));
    return { ok: true };
  });

  app.get('/admin/api/me', (req, reply) => send(reply, { email: requireAdmin(req).email, test_domains: cfg.admin.testDomains, preview_email: cfg.admin.previewEmail }));

  // ----- Catálogo
  app.get('/admin/api/apps', async (req, reply) => {
    requireAdmin(req);
    const list = db.prepare('SELECT * FROM apps ORDER BY self DESC, name').all() as Record<string, unknown>[];
    const usage = appUsage(db, 30, clock());
    const selfKpis = overview(db, scopeOf(q(req)), 30).kpis;
    const health = await Promise.all(list.map((a) => checkHealth(a.url as string | null, fetchFn)));
    return send(reply, {
      apps: list.map((a, i) => {
        const { track_key_hash: keyHash, ...rest } = a;
        const u = usage.get(String(a.slug));
        return {
          ...rest, self: !!a.self, saude: health[i], chave_de_medicao: !!keyHash,
          medindo: !!a.self || !!u,
          uso_30d: u ? { eventos: u.events, visitantes: u.visitors, contas: u.accounts, ultimo_evento: u.last ? new Date(u.last).toISOString() : null } : null,
          kpis: a.self ? selfKpis : null,
        };
      }),
    });
  });

  app.put('/admin/api/apps/:slug', (req, reply) => {
    requireAdmin(req);
    const slug = (req.params as { slug: string }).slug;
    const current = db.prepare('SELECT * FROM apps WHERE slug = ?').get(slug) as Record<string, unknown> | undefined;
    if (!current) throw new UserError('App desconhecido.', 404);
    const b = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const next: Record<string, unknown> = {};
    for (const f of APP_FIELDS) next[f] = f in b ? text(b[f], f === 'notes' ? 1000 : 200) : current[f];
    if (!next.name) throw new UserError('O app precisa de um nome.');
    if (!['active', 'paused', 'retired'].includes(String(next.status))) next.status = current.status;
    const port = 'port' in b ? Math.round(Number(b.port)) : Number(current.port);
    db.prepare(
      `UPDATE apps SET name = ?, url = ?, repo = ?, container = ?, port = ?, vps = ?, stripe_keyword = ?, status = ?, notes = ?, updated_at = ? WHERE slug = ?`,
    ).run(next.name as string, next.url as string | null, next.repo as string | null, next.container as string | null, Number.isFinite(port) && port > 0 ? port : null, next.vps as string | null, next.stripe_keyword as string | null, next.status as string, next.notes as string | null, clock().toISOString(), slug);
    return send(reply, { ok: true });
  });

  app.post('/admin/api/apps', (req, reply) => {
    requireAdmin(req);
    const b = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const slug = String(b.slug ?? '').toLowerCase();
    const name = text(b.name, 100);
    if (!/^[a-z0-9-]{2,40}$/.test(slug) || !name) throw new UserError('Informe um identificador (letras minúsculas, números e hífen) e um nome.');
    if (db.prepare('SELECT 1 FROM apps WHERE slug = ?').get(slug)) throw new UserError('Já existe um app com esse identificador.', 409);
    const stamp = clock().toISOString();
    db.prepare('INSERT INTO apps (slug, name, self, url, status, created_at, updated_at) VALUES (?, ?, 0, ?, ?, ?, ?)').run(slug, name, text(b.url, 200), 'active', stamp, stamp);
    return send(reply, { ok: true });
  });

  /** Gera a chave com que um app de fora envia eventos de uso. Aparece uma vez só. */
  app.post('/admin/api/apps/:slug/key', (req, reply) => {
    requireAdmin(req);
    const slug = (req.params as { slug: string }).slug;
    const row = db.prepare('SELECT self FROM apps WHERE slug = ?').get(slug) as { self: number } | undefined;
    if (!row) throw new UserError('App desconhecido.', 404);
    if (row.self) throw new UserError('Este app mede o próprio uso e não precisa de chave.');
    const key = `trk_${randomBytes(24).toString('base64url')}`;
    db.prepare('UPDATE apps SET track_key_hash = ?, updated_at = ? WHERE slug = ?').run(sha256(key), clock().toISOString(), slug);
    return send(reply, { key });
  });

  // ----- Leitura
  app.get('/admin/api/overview', (req, reply) => {
    requireAdmin(req);
    const slug = appOf(q(req));
    const days = daysOf(q(req));
    if (!isSelf(slug)) return send(reply, { app: slug, kpis: null, series: null });
    return send(reply, { app: slug, dias: days, ...overview(db, scopeOf(q(req)), days), contagem: leadCounts(db, scopeOf(q(req))) });
  });

  app.get('/admin/api/leads', (req, reply) => {
    requireAdmin(req);
    appOf(q(req));
    const p = q(req);
    return send(reply, leads(db, scopeOf(p), { status: p.status, origem: p.origem, q: p.q?.slice(0, 80), sort: p.sort, dir: p.dir, page: Number(p.pagina) || 1 }));
  });

  app.get('/admin/api/leads.csv', (req, reply) => {
    requireAdmin(req);
    return reply.header('Cache-Control', 'no-store').header('Content-Disposition', 'attachment; filename="leads-mindrenew.csv"').type('text/csv; charset=utf-8').send(leadsCsv(db, scopeOf(q(req))));
  });

  app.get('/admin/api/leads/:id', (req, reply) => {
    requireAdmin(req);
    const id = Number((req.params as { id: string }).id);
    const detail = Number.isInteger(id) ? leadDetail(db, { ...scopeOf(q(req)), includeTest: true }, id) : null;
    if (!detail) throw new UserError('Lead não encontrado.', 404);
    return send(reply, detail);
  });

  app.get('/admin/api/pages', (req, reply) => {
    requireAdmin(req);
    return send(reply, pages(db, appOf(q(req)), daysOf(q(req)), clock()));
  });

  app.get('/admin/api/heatmap/routes', (req, reply) => {
    requireAdmin(req);
    return send(reply, { rotas: heatmapRoutes(db, appOf(q(req)), daysOf(q(req), 90), clock()) });
  });

  app.get('/admin/api/heatmap', (req, reply) => {
    requireAdmin(req);
    const p = q(req);
    const route = String(p.rota ?? '');
    const device = ['mobile', 'tablet', 'desktop'].includes(String(p.aparelho)) ? String(p.aparelho) : 'mobile';
    if (!/^[a-z0-9:/_-]{1,40}$/.test(route)) throw new UserError('Informe a rota.');
    return send(reply, heatmap(db, appOf(p), route, device, daysOf(p, 90), clock()));
  });

  // ----- Visualização das telas (sessão só de leitura, sem medição) com a conta de demonstração
  app.post('/admin/api/preview', (req, reply) => {
    requireAdmin(req);
    const account = db.prepare(
      `SELECT a.id FROM accounts a JOIN subscriptions s ON s.account_id = a.id WHERE a.email = ? AND s.status = 'active'`,
    ).get(cfg.admin.previewEmail) as { id: number } | undefined;
    if (!account) throw new UserError('A conta de visualização não existe ou está sem acesso ativo.', 409);
    const now = clock();
    const token = randomBytes(32).toString('base64url');
    const expires = new Date(now.getTime() + PREVIEW_TTL_H * 3_600_000);
    db.prepare('INSERT INTO sessions (token_hash, account_id, created_at, expires_at, preview) VALUES (?, ?, ?, ?, 1)').run(sha256(token), account.id, now.toISOString(), expires.toISOString());
    reply.header('Set-Cookie', deps.appCookie(token, expires));
    return send(reply, { ok: true, expires_at: expires.toISOString() });
  });
}

// ---------- Medição de apps de fora ----------

/**
 * Apps do catálogo que não são este mandam eventos para cá com a chave de medição do app (trk_...).
 * A chave só grava eventos; vai no código da tela, então vale como identificação, não como segredo.
 */
export function registerExternalTracking(app: FastifyInstance, db: Db, clock: () => Date): void {
  const hits = new Map<string, number[]>();
  const cors = (reply: FastifyReply) =>
    reply.header('Access-Control-Allow-Origin', '*').header('Access-Control-Allow-Headers', 'authorization, content-type').header('Access-Control-Allow-Methods', 'POST, OPTIONS').header('Access-Control-Max-Age', '86400');
  app.options('/api/t/ext', (_req, reply) => cors(reply).code(204).send());
  app.post('/api/t/ext', (req, reply) => {
    cors(reply);
    const now = clock().getTime();
    const recent = (hits.get(req.ip) ?? []).filter((t) => now - t < 60_000);
    if (recent.length >= 120) return reply.code(429).send();
    recent.push(now);
    hits.set(req.ip, recent);
    if (hits.size > 1000) for (const [k, v] of hits) if (!v.some((t) => now - t < 60_000)) hits.delete(k);
    const key = String(req.headers.authorization ?? '').replace(/^Bearer\s+/i, '').trim();
    const row = key.startsWith('trk_')
      ? (db.prepare('SELECT slug FROM apps WHERE track_key_hash = ? AND self = 0').get(sha256(key)) as { slug: string } | undefined)
      : undefined;
    if (!row) return reply.code(401).send({ error: 'Invalid key.' });
    recordBatch(db, { app: row.slug, accountId: null, userAgent: String(req.headers['user-agent'] ?? ''), now }, req.body);
    return reply.code(204).send();
  });
}
