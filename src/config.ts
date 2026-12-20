import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const envFile = resolve(ROOT, '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

export interface Config {
  port: number;
  host: string;
  dbFile: string;
  uploadDir: string;
  cookieSecure: boolean;
  trustProxy: boolean;
  supportEmail: string;
  seedEmails: string[];
  sendtrace: SendTraceConfig;
  admin: AdminConfig;
}

/** Painel de info produtos: onde ele atende, qual conta alimenta a visualização das telas e o que é conta de teste. */
export interface AdminConfig {
  /** Host que atende o painel (ex.: info.thenorthscales.com). Vazio = painel desligado. */
  host: string;
  /** Conta usada na visualização das telas com o mapa de calor. Precisa existir e ter acesso ativo. */
  previewEmail: string;
  /** Domínios de e-mail tratados como teste (ficam fora das contagens por padrão). */
  testDomains: string[];
  /** Quantos dias de eventos de uso guardar. */
  keepDays: number;
}

/** Ligação com o SendTrace, de onde vem a lista de compradores. Sem `key` ou sem `product`, a sincronização fica desligada. */
export interface SendTraceConfig {
  url: string;
  key: string;
  product: string;
  minutes: number;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const dbFile = env.DB_FILE || 'data/mindrenew.db';
  const uploadDir = env.UPLOAD_DIR || 'data/uploads';
  return {
    port: Number(env.PORT) || 4320,
    host: env.HOST || '127.0.0.1',
    dbFile: isAbsolute(dbFile) ? dbFile : resolve(ROOT, dbFile),
    uploadDir: isAbsolute(uploadDir) ? uploadDir : resolve(ROOT, uploadDir),
    cookieSecure: env.COOKIE_SECURE === '1',
    trustProxy: env.TRUST_PROXY === '1',
    supportEmail: env.SUPPORT_EMAIL || 'support@example.com',
    seedEmails: (env.SEED_EMAILS || '').split(',').map((e) => e.trim()).filter(Boolean),
    admin: {
      host: (env.ADMIN_HOST || '').trim().toLowerCase(),
      previewEmail: (env.PREVIEW_EMAIL || 'mindrenew-teste04@example.com').trim().toLowerCase(),
      testDomains: (env.TEST_EMAIL_DOMAINS || 'example.com,example.invalid').split(',').map((d) => d.trim().toLowerCase()).filter(Boolean),
      keepDays: Math.max(30, Number(env.ANALYTICS_KEEP_DAYS) || 365),
    },
    sendtrace: {
      url: (env.SENDTRACE_URL || 'https://sendtrace.thenorthscales.com').replace(/\/+$/, ''),
      key: env.SENDTRACE_KEY || env.SENDTRACE_COMPRADORES_KEY || '',
      product: (env.SENDTRACE_PRODUCT || '').trim(),
      minutes: Math.max(5, Number(env.SENDTRACE_SYNC_MINUTES) || 15),
    },
  };
}

export interface RecipeStep {
  title: string;
  measure: string;
  heading: string;
  text: string;
  image: string;
  /** Minutos de espera da etapa; a tela mostra um timer com alarme. */
  timerMinutes?: number;
}

export interface Recipe {
  image: string;
  /** Foto do cartão da receita na Home. */
  homeImage: string;
  /** Dose diária, mostrada na Home e no registro do dia. */
  dose: string;
  /** Rendimento planejado do preparo. */
  batchNote: string;
  ingredients: { name: string; measure: string; image: string }[];
  note: string;
  steps: RecipeStep[];
}

/** O conteúdo da receita fica num arquivo só, para a revisão editorial trocar sem mexer em código. */
export function loadRecipe(): Recipe {
  return JSON.parse(readFileSync(resolve(ROOT, 'content', 'recipe.json'), 'utf8')) as Recipe;
}
