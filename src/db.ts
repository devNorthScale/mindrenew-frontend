import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ROOT } from './config.ts';

export type Db = DatabaseSync;

/**
 * Mudanças para bancos criados por versões anteriores, em ordem. Cada uma roda uma vez só: o número da última aplicada
 * fica em `PRAGMA user_version`. Banco novo já nasce do `schema.sql` na forma final e não passa por aqui.
 * Para mudar o banco: altere o `schema.sql` e acrescente um item no fim desta lista (nunca edite os que já existem).
 */
const MIGRATIONS = [
  // 1 — Alterações no MVP: condições neurológicas em lista, foto de perfil, relato do dia e serviços em 7 dias.
  `ALTER TABLE accounts RENAME COLUMN neuro_condition TO neuro_conditions;
   UPDATE accounts SET neuro_conditions = '["other"]' WHERE neuro_conditions = 'yes';
   UPDATE accounts SET neuro_conditions = NULL, neuro_detail = NULL, neuro_consent_at = NULL WHERE neuro_conditions = 'none';
   ALTER TABLE accounts ADD COLUMN avatar TEXT;
   ALTER TABLE checkins ADD COLUMN note TEXT;
   UPDATE accounts SET services_unlock_at = strftime('%Y-%m-%dT%H:%M:%fZ', first_access_at, '+7 days') WHERE first_access_at IS NOT NULL;`,
  // 2 — Painel de info produtos: sessão de visualização (só leitura) e última vez que a conta usou o app. As tabelas novas vêm do schema.sql.
  `ALTER TABLE sessions ADD COLUMN preview INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE accounts ADD COLUMN last_seen_at TEXT;`,
];

export function openDb(file: string): Db {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON');
  if (file !== ':memory:') db.exec('PRAGMA journal_mode = WAL');

  const existing = !!db.prepare("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = 'accounts'").get();
  db.exec(readFileSync(resolve(ROOT, 'src', 'schema.sql'), 'utf8'));
  if (!existing) {
    db.exec(`PRAGMA user_version = ${MIGRATIONS.length}`);
    return db;
  }
  const applied = Number((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version);
  for (let version = applied; version < MIGRATIONS.length; version++) {
    db.exec('BEGIN');
    try {
      db.exec(MIGRATIONS[version]);
      db.exec(`PRAGMA user_version = ${version + 1}`);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
  return db;
}
