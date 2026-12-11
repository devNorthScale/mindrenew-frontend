import type { SendTraceConfig } from './config.ts';
import type { Db } from './db.ts';
import { applyBuyers } from './service.ts';
import type { BuyerRow } from './service.ts';

// Rota do SendTrace feita para este app: devolve só e-mail e situação dos compradores de um produto.
const ROUTE = '/api/acesso/compradores';
const PAGE_SIZE = 10_000;
const MAX_PAGES = 100;

type Fetch = typeof fetch;

/**
 * Lista de compradores do produto configurado. `ativo` é verdadeiro se a pessoa tem ao menos um pedido
 * sem reembolso e sem chargeback. Com `email`, consulta uma pessoa só (lista vazia se não comprou).
 */
export async function fetchBuyers(
  cfg: SendTraceConfig,
  fetchFn: Fetch = fetch,
  opts: { email?: string; pageSize?: number } = {},
): Promise<BuyerRow[]> {
  if (!cfg.key) throw new Error('SENDTRACE_KEY não configurada.');
  if (!/^[a-z0-9_-]{1,60}$/.test(cfg.product)) throw new Error('SENDTRACE_PRODUCT inválido.');
  const pageSize = opts.pageSize ?? PAGE_SIZE;

  const rows: BuyerRow[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const query = new URLSearchParams({ produto: cfg.product, pagina: String(page), por_pagina: String(pageSize) });
    if (opts.email) query.set('email', opts.email);
    const res = await fetchFn(`${cfg.url}${ROUTE}?${query}`, {
      headers: { authorization: `Bearer ${cfg.key}` },
      // A consulta de uma pessoa acontece durante o login, então não pode demorar.
      signal: AbortSignal.timeout(opts.email ? 8_000 : 30_000),
    });
    if (!res.ok) throw new Error(`o SendTrace respondeu HTTP ${res.status}.`);
    const data = (await res.json()) as { compradores?: { email?: unknown; ativo?: unknown }[]; tem_mais?: unknown };
    if (!Array.isArray(data.compradores)) throw new Error('resposta inesperada do SendTrace.');
    for (const buyer of data.compradores) rows.push({ email: String(buyer.email ?? ''), active: buyer.ativo === true });
    if (data.tem_mais !== true) return rows;
  }
  throw new Error('a lista de compradores passou do limite de páginas.');
}

export async function syncBuyers(cfg: SendTraceConfig, db: Db, fetchFn: Fetch = fetch, now = new Date(), dryRun = false) {
  return applyBuyers(db, await fetchBuyers(cfg, fetchFn), now, dryRun);
}

/** Confere uma pessoa só, na hora do login: cobre a compra feita depois da última sincronização. */
export async function refreshBuyer(cfg: SendTraceConfig, db: Db, email: string, fetchFn: Fetch = fetch, now = new Date()) {
  return applyBuyers(db, await fetchBuyers(cfg, fetchFn, { email }), now);
}
