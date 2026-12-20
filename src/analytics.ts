import { createHash } from 'node:crypto';
import type { Db } from './db.ts';

/**
 * Medição de uso do app. Regras:
 * - Nada digitado pela pessoa entra aqui (relato, e-mail, nome): só a rota, o elemento tocado, o texto do botão e a posição.
 * - Sessões de visualização do painel (`preview`) nunca medem.
 * - Quem não entrou ainda é só um id anônimo do aparelho.
 */

export const SELF_APP = 'mindrenew';

const CLIENT_TYPES = new Set(['view', 'click', 'leave']);
const ID_RE = /^[A-Za-z0-9-]{8,64}$/;
const ROUTE_RE = /^[a-z0-9:/_-]{1,40}$/;
const MAX_EVENTS = 40;
/** Idade máxima aceita para um evento que chega atrasado (a tela manda "há quantos ms"). */
const MAX_AGE_MS = 10 * 60_000;

export const deviceOf = (width: number): string => (width <= 600 ? 'mobile' : width <= 1024 ? 'tablet' : 'desktop');

/** Sistema e navegador em poucas palavras, sem guardar o texto completo do user agent. */
export function agentOf(ua: string): string {
  const os = /iPhone|iPad|iPod/.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac OS X|Macintosh/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : 'Outro';
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox|FxiOS/.test(ua) ? 'Firefox' : /Chrome|CriOS/.test(ua) ? 'Chrome' : /Safari/.test(ua) ? 'Safari' : 'Outro';
  return `${os} ${browser}`;
}

const clean = (value: unknown, max: number): string | null => {
  if (typeof value !== 'string') return null;
  // eslint-disable-next-line no-control-regex
  const text = value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
  return text || null;
};
const int = (value: unknown, min: number, max: number): number | null => {
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : null;
};

/** Teto de eventos gravados por minuto, somando todas as origens. Passou disso, o lote é descartado. */
const BUDGET_PER_MINUTE = 6000;
let budget = { minute: 0, used: 0 };
const spend = (now: number, n: number) => {
  const minute = Math.floor(now / 60_000);
  if (budget.minute !== minute) budget = { minute, used: 0 };
  if (budget.used + n > BUDGET_PER_MINUTE) return false;
  budget.used += n;
  return true;
};

export interface Ingest {
  app: string;
  accountId: number | null;
  userAgent: string;
  now: number;
}

/** Grava um lote da tela. Devolve quantos eventos valeram; o que estiver fora do formato é descartado sem erro. */
export function recordBatch(db: Db, ctx: Ingest, raw: unknown): number {
  const body = (raw && typeof raw === 'object' ? raw : {}) as { v?: unknown; s?: unknown; e?: unknown };
  if (typeof body.v !== 'string' || !ID_RE.test(body.v) || typeof body.s !== 'string' || !ID_RE.test(body.s) || !Array.isArray(body.e)) return 0;
  if (!spend(ctx.now, Math.min(body.e.length, MAX_EVENTS))) return 0;
  const agent = agentOf(ctx.userAgent);
  const insert = db.prepare(
    `INSERT INTO analytics_events (ts, app, account_id, visitor, sid, type, route, el, label, x, y, vw, vh, dh, dur, depth, device, agent)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  let saved = 0;
  for (const item of body.e.slice(0, MAX_EVENTS)) {
    const e = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
    const type = typeof e.t === 'string' ? e.t : '';
    if (!CLIENT_TYPES.has(type)) continue;
    let route = clean(e.r, 40);
    if (route === '' || route === null) route = ctx.accountId ? 'home' : 'login';
    if (!ROUTE_RE.test(route)) continue;
    // Quem não entrou só enxerga a tela de acesso: a rota vazia ou "home" dele é o login.
    if (!ctx.accountId && (route === 'home' || route === 'login')) route = 'login';
    const vw = int(e.vw, 0, 10_000);
    const x = Number(e.x);
    insert.run(
      ctx.now - (int(e.a, 0, MAX_AGE_MS) ?? 0),
      ctx.app,
      ctx.accountId,
      body.v,
      body.s,
      type,
      route,
      type === 'click' ? clean(e.el, 60) : null,
      type === 'click' ? clean(e.lb, 40) : null,
      type === 'click' && Number.isFinite(x) ? Math.round(Math.min(1, Math.max(0, x)) * 1000) / 1000 : null,
      type === 'click' ? int(e.y, 0, 100_000) : null,
      vw,
      int(e.vh, 0, 10_000),
      int(e.dh, 0, 100_000),
      type === 'leave' ? int(e.d, 0, 3_600_000) : null,
      type === 'leave' ? int(e.sd, 0, 100) : null,
      vw === null ? null : deviceOf(vw),
      agent,
    );
    saved++;
  }
  return saved;
}

export type ServerEventType = 'login' | 'login_denied' | 'logout' | 'checkin' | 'prep_start' | 'prep_complete' | 'onboarding';

/** Eventos que o servidor mesmo registra: valem mesmo se a tela bloquear a medição. */
export function recordServerEvent(db: Db, type: ServerEventType, accountId: number | null, now: Date, app = SELF_APP): void {
  db.prepare(
    `INSERT INTO analytics_events (ts, app, account_id, visitor, sid, type) VALUES (?, ?, ?, 'server', 'server', ?)`,
  ).run(now.getTime(), app, accountId, type);
}

/** Apaga eventos mais antigos que o prazo de guarda. */
export function purgeOldEvents(db: Db, keepDays: number, now: Date): number {
  const r = db.prepare('DELETE FROM analytics_events WHERE ts < ?').run(now.getTime() - keepDays * 86_400_000);
  return Number(r.changes);
}

/** Dados do catálogo de apps. O app atual e os dois que moram no mesmo servidor entram na primeira vez que o painel sobe. */
export function seedApps(db: Db, now: Date): void {
  const stamp = now.toISOString();
  const insert = db.prepare(
    `INSERT OR IGNORE INTO apps (slug, name, self, url, repo, container, port, vps, stripe_keyword, status, notes, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)`,
  );
  insert.run(
    'mindrenew', 'MindRenew', 1, 'https://access.appmindrenew.com/', 'https://github.com/devNorthScale/mindrenew-frontend', 'mindrenew-original', 4320,
    '179.66.159.4', 'mindrenew', 'App de acesso do MindRenew (Honey Recipe). O acesso vem do SendTrace/Stripe. Garantia de 60 dias.', stamp, stamp,
  );
  insert.run(
    'newlung', 'NewLung', 0, 'https://access.appnewlung.com/', null, 'newlung-app', 4340,
    '179.66.159.4', 'newlung|lungnew', 'App de acesso do NewLung (só recorrente mensal). Código em /opt/newlung no servidor. Ainda não envia eventos de uso.', stamp, stamp,
  );
  insert.run(
    'mindrenew-digistore', 'MindRenew (Digistore)', 0, 'https://app.themindrenew.com/', null, 'mindrenew-digistore', 4331,
    '179.66.159.4', null, 'Outro app do MindRenew, com banco próprio (Digistore24). Ainda não envia eventos de uso.', stamp, stamp,
  );
}

export const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
