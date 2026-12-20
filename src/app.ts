import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import Fastify from 'fastify';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { ROOT } from './config.ts';
import type { Config, Recipe } from './config.ts';
import type { Db } from './db.ts';
import { registerStripeAccess } from './stripe-access.mjs';
import { refreshBuyer, needsLookup, checkMindRenewLogin } from './sendtrace.ts';
import {
  UserError,
  accessOf,
  accountOfSession,
  addPhoto,
  checkin,
  completePrep,
  dayRecord,
  deleteUsageData,
  exportData,
  getState,
  hasAccess,
  login,
  logout,
  normalizeEmail,
  photoContent,
  progress,
  removeAvatar,
  removePhoto,
  savePreferences,
  saveProfile,
  setSubscription,
  setAvatar,
  setPrepStep,
  skipOnboarding,
  startPrep,
  updateTodayNote,
} from './service.ts';
import type { Account, ProfileInput } from './service.ts';
import { MAX_IMAGE_BYTES } from './uploads.ts';

const COOKIE = 'mr_session';
const WEB = resolve(ROOT, 'web');
const PAGES: Record<string, [file: string, type: string]> = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  // Páginas públicas: precisam abrir sem login, porque a tela de acesso aponta para elas.
  '/terms': ['terms.html', 'text/html; charset=utf-8'],
  '/privacy': ['privacy.html', 'text/html; charset=utf-8'],
};
const IMAGE_TYPES: Record<string, string> = { svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' };
/** Fotos chegam como o corpo da requisição, sem formulário. Só estas rotas aceitam mais que os 64 KB do resto da API. */
const UPLOAD = { bodyLimit: MAX_IMAGE_BYTES };
const CSP =
  // info.thenorthscales.com: medidor de uso do painel do time de info produto (script e envio dos eventos).
  "default-src 'self'; script-src 'self' https://info.thenorthscales.com; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; " +
  "img-src 'self' data: blob:; connect-src 'self' https://info.thenorthscales.com; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

const LOGIN_WINDOW_MS = 10 * 60 * 1000;
const LOGIN_MAX = 10;

export function buildApp(cfg: Config, db: Db, recipe: Recipe, clock: () => Date = () => new Date(), fetchFn: typeof fetch = fetch) {
  const app = Fastify({ bodyLimit: 64 * 1024, trustProxy: cfg.trustProxy });
  const attempts = new Map<string, number[]>();
  app.addContentTypeParser(['image/jpeg', 'image/png', 'image/webp'], { parseAs: 'buffer' }, (_req, data, done) => done(null, data));

  const tokenOf = (req: FastifyRequest) => {
    for (const part of (req.headers.cookie ?? '').split(';')) {
      const [name, ...rest] = part.trim().split('=');
      if (name === COOKIE) return rest.join('=');
    }
    return undefined;
  };
  const cookie = (value: string, expires: Date) =>
    `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Expires=${expires.toUTCString()}${cfg.cookieSecure ? '; Secure' : ''}`;

  /** Conta da sessão atual, ou 401. */
  const auth = (req: FastifyRequest): Account => {
    const account = accountOfSession(db, tokenOf(req), clock());
    if (!account) throw new UserError('Please sign in.', 401);
    return account;
  };
  /** Conta com assinatura que dá acesso, ou 402. Toda rota de conteúdo passa por aqui. */
  const member = (req: FastifyRequest): Account => {
    const account = auth(req);
    const sub = db.prepare('SELECT status, current_period_end, source, updated_at FROM subscriptions WHERE account_id = ?').get(account.id) as
      | Parameters<typeof accessOf>[0]
      | undefined;
    if (!accessOf(sub, clock()).hasAccess) throw new UserError('Your subscription is not active.', 402);
    return account;
  };
  const body = <T>(req: FastifyRequest) => (req.body && typeof req.body === 'object' ? req.body : {}) as T;

  app.addHook('onRequest', async (req, reply) => {
    reply.header('Content-Security-Policy', CSP);
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Referrer-Policy', 'same-origin');
    if (!req.url.startsWith('/api/')) return;
    reply.header('Cache-Control', 'no-store');
    if (req.method === 'GET' || req.method === 'HEAD') return;
    // Escritas só valem vindas da própria tela: outro site não consegue enviar este header nem esta origem.
    const origin = req.headers.origin;
    if (origin) {
      let host = '';
      try {
        host = new URL(origin).host;
      } catch {}
      if (host !== req.headers.host) return reply.code(403).send({ error: 'Request not allowed.' });
    }
    if (req.headers['x-app'] !== '1') return reply.code(403).send({ error: 'Request not allowed.' });
  });

  app.setErrorHandler((err: Error & { statusCode?: number }, _req, reply) => {
    if (err instanceof UserError) return reply.code(err.status).send({ error: err.message });
    if (err.statusCode === 413) return reply.code(413).send({ error: 'That photo is too large. Try a smaller one.' });
    if (err.statusCode && err.statusCode < 500) return reply.code(err.statusCode).send({ error: 'The request could not be processed.' });
    console.error(err);
    return reply.code(500).send({ error: 'Something went wrong. Please try again.' });
  });

  app.setNotFoundHandler((_req, reply) => reply.code(404).send({ error: 'Not found.' }));

  // ---------- Tela ----------

  for (const [url, [file, type]] of Object.entries(PAGES)) {
    app.get(url, (_req, reply) => reply.header('Cache-Control', 'no-cache').type(type).send(readFileSync(resolve(WEB, file))));
  }

  app.get('/img/:file', (req, reply) => {
    const { file } = req.params as { file: string };
    const match = /^[a-z0-9-]+\.(svg|png|jpg|webp)$/.exec(file);
    const path = resolve(WEB, 'img', file);
    if (!match || !existsSync(path)) return reply.code(404).send({ error: 'Not found.' });
    return reply.header('Cache-Control', 'public, max-age=3600').type(IMAGE_TYPES[match[1]]).send(readFileSync(path));
  });

  // ---------- Sessão ----------

  app.post('/api/login', async (req, reply) => {
    const now = clock();
    const recent = (attempts.get(req.ip) ?? []).filter((t) => now.getTime() - t < LOGIN_WINDOW_MS);
    if (recent.length >= LOGIN_MAX) throw new UserError('Too many attempts. Please wait a few minutes and try again.', 429);
    recent.push(now.getTime());
    attempts.set(req.ip, recent);

    const { email, timezone } = body<{ email?: unknown; timezone?: unknown }>(req);
    const address = normalizeEmail(email);
    const mindrenew = cfg.sendtrace.product === 'mindrenew';
    if (cfg.sendtrace.key && cfg.sendtrace.product &&
        (mindrenew ? needsLookup(db, address, now) : !hasAccess(db, address, now))) {
      try {
        await refreshBuyer(cfg.sendtrace, db, address, fetchFn, now);
      } catch {
        console.error('SendTrace lookup failed. Keeping the last verified access state.');
      }
    }
    if (mindrenew) checkMindRenewLogin(db, address);
    const session = login(db, email, timezone, now);
    reply.header('Set-Cookie', cookie(session.token, session.expiresAt));
    return { ok: true };
  });

  app.post('/api/logout', (req, reply) => {
    logout(db, tokenOf(req));
    reply.header('Set-Cookie', cookie('', new Date(0)));
    return { ok: true };
  });

  /** Único dado público: o endereço de suporte, para quem não consegue entrar. */
  app.get('/api/config', () => ({ supportEmail: cfg.supportEmail }));

  app.get('/api/state', (req) => getState(db, auth(req), recipe, cfg.supportEmail, clock()));

  // ---------- Questionário, perfil e preferências ----------

  app.post('/api/onboarding', (req) => {
    const account = member(req);
    const input = body<ProfileInput & { skip?: unknown }>(req);
    if (input.skip === true) skipOnboarding(db, account, clock());
    else saveProfile(db, account, input, clock());
    return { ok: true };
  });

  app.put('/api/profile', (req) => {
    saveProfile(db, member(req), body<ProfileInput>(req), clock());
    return { ok: true };
  });

  app.put('/api/preferences', (req) => {
    savePreferences(db, member(req), body<{ textSize?: unknown; highContrast?: unknown }>(req));
    return { ok: true };
  });

  // ---------- Rotina, progresso e preparo ----------

  app.post('/api/checkin', (req) => {
    const input = body<{ confirmed?: unknown; note?: unknown }>(req);
    return checkin(db, member(req), input.confirmed, input.note, clock());
  });

  app.get('/api/day', (req) => dayRecord(db, member(req), (req.query as { date?: string }).date, clock()));

  app.put('/api/checkin/today', (req) => updateTodayNote(db, member(req), body<{ note?: unknown }>(req).note, clock()));

  app.post('/api/checkin/photos', UPLOAD, (req) => addPhoto(db, cfg.uploadDir, member(req), req.body, clock()));

  // Fotos são da própria pessoa: abrir e remover valem mesmo sem assinatura ativa, como exportar e apagar.
  const sendImage = (reply: FastifyReply, image: ReturnType<typeof photoContent>) => {
    if (!image) return reply.code(404).send({ error: 'Not found.' });
    return reply.header('Cache-Control', 'private, max-age=86400').type(image.type).send(image.data);
  };

  app.get('/api/photos/:file', (req, reply) =>
    sendImage(reply, photoContent(db, cfg.uploadDir, auth(req), (req.params as { file: string }).file)),
  );

  app.delete('/api/photos/:file', (req) => {
    removePhoto(db, cfg.uploadDir, auth(req), (req.params as { file: string }).file);
    return { ok: true };
  });

  app.get('/api/avatar', (req, reply) => {
    const account = auth(req);
    return sendImage(reply, photoContent(db, cfg.uploadDir, account, account.avatar));
  });

  app.put('/api/avatar', UPLOAD, (req) => setAvatar(db, cfg.uploadDir, member(req), req.body));

  app.delete('/api/avatar', (req) => {
    removeAvatar(db, cfg.uploadDir, auth(req));
    return { ok: true };
  });

  app.get('/api/progress', (req) => progress(db, member(req), (req.query as { month?: string }).month, clock()));

  app.post('/api/prep/start', (req) => startPrep(db, member(req), clock()));

  app.post('/api/prep/step', (req) => setPrepStep(db, member(req), body<{ step?: unknown }>(req).step));

  app.post('/api/prep/complete', (req) => completePrep(db, member(req), clock()));

  // ---------- Privacidade ----------
  // Exportar e apagar valem mesmo sem assinatura ativa: os dados continuam sendo da pessoa.

  app.get('/api/export', (req, reply) => {
    reply.header('Content-Disposition', 'attachment; filename="mindrenew-my-data.json"');
    return exportData(db, auth(req), clock());
  });

  app.post('/api/delete-data', (req, reply) => {
    const account = auth(req);
    if (body<{ confirm?: unknown }>(req).confirm !== 'DELETE') throw new UserError('Type DELETE to confirm.');
    deleteUsageData(db, cfg.uploadDir, account);
    reply.header('Set-Cookie', cookie('', new Date(0)));
    return { ok: true };
  });

  registerStripeAccess(app, db, setSubscription, { request: fetchFn, clock: () => clock().getTime() });
  return app;
}
