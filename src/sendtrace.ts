import type { SendTraceConfig } from './config.ts';
import type { Db } from './db.ts';
import { applyBuyers, normalizeEmail, setSubscription, UserError } from './service.ts';
import type { BuyerRow } from './service.ts';

// Rota do SendTrace feita para este app: devolve só e-mail e situação dos compradores de um produto.
const ROUTE = '/api/acesso/compradores';
const PAGE_SIZE = 10_000;
const MAX_PAGES = 100;

type Fetch = typeof fetch;

export async function fetchBuyers(
  cfg: SendTraceConfig,
  fetchFn: Fetch = fetch,
  opts: { email?: string; pageSize?: number } = {},
): Promise<BuyerRow[]> {
  if (!cfg.key) throw new Error('SENDTRACE_KEY não configurada.');
  if (!/^[a-z0-9_-]{1,60}$/.test(cfg.product)) throw new Error('SENDTRACE_PRODUCT inválido.');
  if (cfg.product === 'neurorecallpro') throw new Error('Legacy SendTrace product disabled.');
  const pageSize = opts.pageSize ?? PAGE_SIZE;

  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > PAGE_SIZE) throw new Error('Invalid page size.');
  const seen = new Set<string>();
  const rows: BuyerRow[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const query = new URLSearchParams({ produto: cfg.product, pagina: String(page), por_pagina: String(pageSize) });
    if (opts.email) query.set('email', opts.email);
    const res = await fetchFn(`${cfg.url}${ROUTE}?${query}`, {
      redirect: 'error',
      headers: { authorization: `Bearer ${cfg.key}` },
      // A consulta de uma pessoa acontece durante o login, então não pode demorar.
      signal: AbortSignal.timeout(opts.email ? 8_000 : 30_000),
    });
    if (!res.ok) throw new Error(`o SendTrace respondeu HTTP ${res.status}.`);
    const data = (await res.json().catch(() => null)) as {
      produto?: unknown; pagina?: unknown; por_pagina?: unknown; tem_mais?: unknown;
      compradores?: { email?: unknown; ativo?: unknown }[];
    } | null;
    if (!data || !Array.isArray(data.compradores)) throw new Error('resposta inesperada do SendTrace.');
    if (cfg.product === 'mindrenew') {
      if (data.produto !== cfg.product || data.pagina !== page || data.por_pagina !== pageSize ||
          typeof data.tem_mais !== 'boolean' || data.compradores.length > pageSize ||
          (data.tem_mais && !data.compradores.length)) throw new Error('Invalid MindRenew page.');
      for (const buyer of data.compradores) {
        if (buyer?.ativo !== true) throw new Error('Invalid MindRenew membership.');
        const email = normalizeEmail(buyer.email);
        if ((opts.email && email !== opts.email) || seen.has(email)) throw new Error('Invalid MindRenew buyer list.');
        seen.add(email);
        rows.push({ email, active: true });
      }
    } else {
      for (const buyer of data.compradores) rows.push({ email: String(buyer.email ?? ''), active: buyer.ativo === true });
    }
    if (data.tem_mais !== true) return rows;
  }
  throw new Error('a lista de compradores passou do limite de páginas.');
}

const MR_SOURCE = 'sendtrace:mindrenew';
const CACHE_MS = 3 * 60_000;

function subscription(db: Db, email: string) {
  return db.prepare(`SELECT s.source, s.status, s.updated_at FROM subscriptions s
    JOIN accounts a ON a.id=s.account_id WHERE a.email=?`).get(email) as
    {source: string; status: string; updated_at: string} | undefined;
}

export function needsLookup(db: Db, email: string, now: Date) {
  const sub = subscription(db, email);
  if (!sub || sub.source === 'sendtrace') return true;
  if (sub.source !== MR_SOURCE) return false;
  const age = now.getTime() - Date.parse(sub.updated_at);
  return sub.status !== 'active' || !(age >= 0 && age < CACHE_MS);
}

export function checkMindRenewLogin(db: Db, email: string) {
  const sub = subscription(db, email);
  if (!sub || sub.source === 'sendtrace' || (sub.source === MR_SOURCE && sub.status !== 'active')) {
    throw new UserError("We couldn't find an active account for this email.", 403);
  }
}

// Only a complete, validated list can revoke access by absence.
// SendTrace owns renewal deadlines, partial refunds and lifetime purchases.
function reconcile(db: Db, rows: BuyerRow[], now: Date, dryRun: boolean, scope?: string) {
  const result = { received: rows.length, created: 0, activated: 0, suspended: 0, unchanged: 0, manual: 0, ignored: 0, invalid: 0 };
  const active = new Set(rows.map(row => row.email));
  const timestamp = now.toISOString();
  db.exec('BEGIN IMMEDIATE');
  try {
    const prior = db.prepare(`SELECT a.email,s.account_id,s.source,s.status,s.updated_at
      FROM subscriptions s JOIN accounts a ON a.id=s.account_id
      WHERE s.source IN ('sendtrace', 'sendtrace:mindrenew') AND s.status <> 'suspended'
      ${scope ? 'AND a.email=?' : ''}`).all(...(scope ? [scope] : []));
    const suspend = db.prepare(`UPDATE subscriptions SET status='suspended',current_period_end=NULL,
      updated_at=? WHERE account_id=?`);
    const invalidate = db.prepare('DELETE FROM sessions WHERE account_id=?');
    for (const sub of prior) {
      if (active.has(String(sub.email)) || (sub.source === MR_SOURCE && String(sub.updated_at) > timestamp)) continue;
      suspend.run(timestamp, sub.account_id);
      invalidate.run(sub.account_id);
      result.suspended++;
    }
    for (const email of active) {
      const sub = subscription(db, email);
      if (sub && sub.source !== MR_SOURCE && sub.source !== 'sendtrace') {
        result.manual++;
        continue;
      }
      // A newer check completed while this request was in transit.
      if (sub?.source === MR_SOURCE && sub.updated_at > timestamp) {
        result.ignored++;
        continue;
      }
      setSubscription(db, email, {status: 'active', source: MR_SOURCE}, now);
      if (!sub) result.created++;
      else if (sub.status === 'active') result.unchanged++;
      else result.activated++;
    }
    db.exec(dryRun ? 'ROLLBACK' : 'COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export async function syncBuyers(cfg: SendTraceConfig, db: Db, fetchFn: Fetch = fetch, now = new Date(), dryRun = false) {
  const rows = await fetchBuyers(cfg, fetchFn);
  return cfg.product === 'mindrenew' ? reconcile(db, rows, now, dryRun) : applyBuyers(db, rows, now, dryRun);
}

export async function refreshBuyer(cfg: SendTraceConfig, db: Db, raw: string, fetchFn: Fetch = fetch, now = new Date()) {
  const email = normalizeEmail(raw);
  const rows = await fetchBuyers(cfg, fetchFn, { email });
  return cfg.product === 'mindrenew' ? reconcile(db, rows, now, false, email) : applyBuyers(db, rows, now);
}
