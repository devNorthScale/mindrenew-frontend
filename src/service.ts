import { createHash, randomBytes } from 'node:crypto';
import type { Recipe } from './config.ts';
import { addHours, isMonth, isValidTimeZone, localDate } from './dates.ts';
import type { Db } from './db.ts';
import { imageType, isImageName, readImage, removeAllImages, removeImage, storeImage } from './uploads.ts';

/** Erro causado pela entrada do usuário. O servidor responde com `status` e a mensagem, em inglês, vai para a tela. */
export class UserError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export const POINTS_PER_DAY = 100;
export const SERVICES_DELAY_DAYS = 7;
export const PREP_STEPS = 4;
export const NOTE_MAX = 500;
/** As fotos são o diário pessoal de quem registra; duas por dia bastam e seguram o uso de disco. */
export const PHOTOS_PER_DAY = 2;
const SESSION_DAYS = 30;
const SERVICES = ['Expert Support', 'MindRenew Academy', 'MindRenew Family'];
const GENDERS = new Set(['female', 'male', 'nonbinary', 'undisclosed']);
/** Opções do questionário, na ordem da tela. "other" abre o campo para escrever qual. */
const NEURO_OPTIONS = ['alzheimers', 'vascular_dementia', 'lewy_body_dementia', 'frontotemporal_dementia', 'mixed_dementia', 'mci', 'amnesia', 'other'];
const SUB_STATUSES = new Set(['active', 'canceled', 'suspended']);

export interface Account {
  id: number;
  email: string;
  created_at: string;
  first_access_at: string | null;
  onboarded_at: string | null;
  timezone: string | null;
  services_unlock_at: string | null;
  name: string | null;
  age: number | null;
  gender: string | null;
  weight: number | null;
  weight_unit: string | null;
  neuro_conditions: string | null;
  neuro_detail: string | null;
  neuro_consent_at: string | null;
  text_size: string;
  high_contrast: number;
  avatar: string | null;
}

interface Subscription {
  status: string;
  current_period_end: string | null;
  source: string;
  updated_at: string;
}

const iso = (d: Date) => d.toISOString();
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const one = <T>(db: Db, sql: string, ...args: (string | number | null)[]) => db.prepare(sql).get(...args) as T | undefined;
const all = <T>(db: Db, sql: string, ...args: (string | number | null)[]) => db.prepare(sql).all(...args) as T[];

export function normalizeEmail(raw: unknown): string {
  const email = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new UserError('Enter a valid email address.');
  return email;
}

// ---------- Assinatura e acesso ----------

export interface SubscriptionInput {
  status: string;
  periodEnd?: string | null;
  source?: string;
}

/** Cria a conta se não existir e grava o direito de acesso. É o ponto de entrada da plataforma de pagamento. */
export function setSubscription(db: Db, emailRaw: unknown, input: SubscriptionInput, now = new Date()): number {
  const email = normalizeEmail(emailRaw);
  if (!SUB_STATUSES.has(input.status)) throw new UserError('Invalid subscription status.');
  let periodEnd: string | null = null;
  if (input.periodEnd) {
    const d = new Date(input.periodEnd);
    if (Number.isNaN(d.getTime())) throw new UserError('Invalid period end date.');
    periodEnd = iso(d);
  }
  db.prepare('INSERT INTO accounts (email, created_at) VALUES (?, ?) ON CONFLICT(email) DO NOTHING').run(email, iso(now));
  const { id } = one<{ id: number }>(db, 'SELECT id FROM accounts WHERE email = ?', email)!;
  db.prepare(
    `INSERT INTO subscriptions (account_id, status, current_period_end, source, updated_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(account_id) DO UPDATE SET status = excluded.status, current_period_end = excluded.current_period_end,
       source = excluded.source, updated_at = excluded.updated_at`,
  ).run(id, input.status, periodEnd, input.source ?? 'manual', iso(now));
  return id;
}

const subscriptionOf = (db: Db, accountId: number) =>
  one<Subscription>(db, 'SELECT status, current_period_end, source, updated_at FROM subscriptions WHERE account_id = ?', accountId);

/** Cancelada mantém o acesso até o fim do período pago; suspensa bloqueia na hora. O histórico nunca é apagado. */
export function accessOf(sub: Subscription | undefined, now: Date) {
  if (!sub) return { status: 'none', hasAccess: false, currentPeriodEnd: null as string | null };
  const end = sub.current_period_end;
  const hasAccess = sub.status === 'active' || (sub.status === 'canceled' && !!end && new Date(end).getTime() > now.getTime());
  return { status: sub.status, hasAccess, currentPeriodEnd: end };
}

/** A conta deste e-mail existe e tem acesso agora? */
export function hasAccess(db: Db, emailRaw: unknown, now = new Date()): boolean {
  const account = one<{ id: number }>(db, 'SELECT id FROM accounts WHERE email = ?', normalizeEmail(emailRaw));
  return !!account && accessOf(subscriptionOf(db, account.id), now).hasAccess;
}

export function seedAccounts(db: Db, emails: string[], now = new Date()): void {
  for (const email of emails) {
    const account = one<{ id: number }>(db, 'SELECT id FROM accounts WHERE email = ?', normalizeEmail(email));
    if (!account || !subscriptionOf(db, account.id)) setSubscription(db, email, { status: 'active', source: 'seed' }, now);
  }
}

export function listAccounts(db: Db) {
  return all<Record<string, string | number | null>>(
    db,
    `SELECT a.email, s.status, s.current_period_end AS period_end, s.source, a.first_access_at,
            (SELECT COUNT(*) FROM checkins c WHERE c.account_id = a.id) AS days,
            (SELECT COALESCE(SUM(points), 0) FROM checkins c WHERE c.account_id = a.id) AS points
     FROM accounts a LEFT JOIN subscriptions s ON s.account_id = a.id ORDER BY a.email`,
  );
}

export interface BuyerRow {
  email: string;
  active: boolean;
}

/**
 * Aplica a lista de compradores vinda do SendTrace.
 * - Comprador sem reembolso ganha acesso; quem foi reembolsado ou teve chargeback fica suspenso.
 * - Acesso dado ou tirado à mão (`npm run account`) nunca é alterado por aqui.
 * - Quem não aparece na lista fica como está, então uma resposta vazia ou incompleta não bloqueia ninguém.
 * - Reembolsado que nunca teve conta não ganha conta: o app não guarda o e-mail dele.
 */
export function applyBuyers(db: Db, rows: BuyerRow[], now = new Date(), dryRun = false) {
  const result = { received: rows.length, created: 0, activated: 0, suspended: 0, unchanged: 0, manual: 0, ignored: 0, invalid: 0 };
  const find = db.prepare(
    'SELECT s.status AS status, s.source AS source FROM accounts a LEFT JOIN subscriptions s ON s.account_id = a.id WHERE a.email = ?',
  );
  db.exec('BEGIN');
  try {
    for (const row of rows) {
      let email: string;
      try {
        email = normalizeEmail(row.email);
      } catch {
        result.invalid++;
        continue;
      }
      const current = find.get(email) as { status: string | null; source: string | null } | undefined;
      const status = row.active ? 'active' : 'suspended';
      if (current?.status && current.source !== 'sendtrace') result.manual++;
      else if (current?.status === status) result.unchanged++;
      else if (!current?.status && !row.active) result.ignored++;
      else {
        setSubscription(db, email, { status, source: 'sendtrace' }, now);
        if (!current?.status) result.created++;
        else if (row.active) result.activated++;
        else result.suspended++;
      }
    }
    // Na simulação, as mudanças são contadas e desfeitas.
    db.exec(dryRun ? 'ROLLBACK' : 'COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return result;
}

// ---------- Sessão ----------

/** Entrada só com o e-mail da compra, como define o PDF. Devolve o token que vai no cookie. */
export function login(db: Db, emailRaw: unknown, timezone: unknown, now = new Date()): { token: string; expiresAt: Date } {
  const email = normalizeEmail(emailRaw);
  const account = one<Account>(db, 'SELECT * FROM accounts WHERE email = ?', email);
  const sub = account && subscriptionOf(db, account.id);
  if (!account || !sub) throw new UserError("We couldn't find an active account for this email.", 403);

  if (!account.first_access_at && accessOf(sub, now).hasAccess) {
    // A contagem de 7 dias dos serviços começa aqui e não reinicia com novo login, novo preparo ou renovação.
    db.prepare('UPDATE accounts SET first_access_at = ?, services_unlock_at = ? WHERE id = ?').run(
      iso(now),
      iso(addHours(now, SERVICES_DELAY_DAYS * 24)),
      account.id,
    );
  }
  if (!account.timezone) {
    db.prepare('UPDATE accounts SET timezone = ? WHERE id = ?').run(isValidTimeZone(timezone) ? timezone : 'UTC', account.id);
  }

  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(iso(now));
  const token = randomBytes(32).toString('base64url');
  const expiresAt = addHours(now, SESSION_DAYS * 24);
  db.prepare('INSERT INTO sessions (token_hash, account_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(
    sha256(token),
    account.id,
    iso(now),
    iso(expiresAt),
  );
  return { token, expiresAt };
}

export function accountOfSession(db: Db, token: string | undefined, now = new Date()): Account | undefined {
  if (!token) return undefined;
  return one<Account>(
    db,
    'SELECT a.* FROM sessions s JOIN accounts a ON a.id = s.account_id WHERE s.token_hash = ? AND s.expires_at > ?',
    sha256(token),
    iso(now),
  );
}

export function logout(db: Db, token: string | undefined): void {
  if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(token));
}

// ---------- Estado para a tela ----------

const todayOf = (account: Account, now: Date) => localDate(now, account.timezone ?? 'UTC');

function pointsOf(db: Db, accountId: number) {
  const row = one<{ total: number; days: number }>(
    db,
    'SELECT COALESCE(SUM(points), 0) AS total, COUNT(*) AS days FROM checkins WHERE account_id = ?',
    accountId,
  )!;
  return { totalPoints: Number(row.total), daysRecorded: Number(row.days) };
}

interface Preparation {
  id: number;
  step: number;
  started_at: string;
  completed_at: string | null;
}

const lastPreparation = (db: Db, accountId: number) =>
  one<Preparation>(db, 'SELECT id, step, started_at, completed_at FROM preparations WHERE account_id = ? ORDER BY id DESC LIMIT 1', accountId);

export function prepState(db: Db, accountId: number) {
  const prep = lastPreparation(db, accountId);
  if (!prep) return { state: 'none' as const, step: 1, completedAt: null as string | null };
  if (!prep.completed_at) return { state: 'in_progress' as const, step: prep.step, completedAt: null as string | null };
  return { state: 'completed' as const, step: PREP_STEPS, completedAt: prep.completed_at };
}

function neuroConditionsOf(account: Account): string[] {
  try {
    const list: unknown = JSON.parse(account.neuro_conditions ?? '[]');
    return Array.isArray(list) ? list.filter((v) => NEURO_OPTIONS.includes(v)) : [];
  } catch {
    return [];
  }
}

/** O endereço muda quando a foto muda, para o navegador não mostrar a antiga. */
const avatarUrl = (account: Account) => (account.avatar ? `/api/avatar?v=${account.avatar.slice(0, 8)}` : null);

function profileOf(account: Account) {
  return {
    name: account.name,
    age: account.age,
    gender: account.gender,
    weight: account.weight,
    weightUnit: account.weight_unit,
    neuroConditions: neuroConditionsOf(account),
    neuroDetail: account.neuro_detail,
  };
}

export function getState(db: Db, account: Account, recipe: Recipe, supportEmail: string, now = new Date()) {
  const subscription = accessOf(subscriptionOf(db, account.id), now);
  const base = {
    account: {
      email: account.email,
      name: account.name,
      avatar: avatarUrl(account),
      onboarded: !!account.onboarded_at,
      textSize: account.text_size,
      highContrast: !!account.high_contrast,
    },
    subscription,
    supportEmail,
  };
  // Sem direito de acesso a tela só explica o estado da conta. O histórico continua guardado.
  if (!subscription.hasAccess) return base;

  const today = todayOf(account, now);
  const recorded = !!one(db, 'SELECT 1 AS x FROM checkins WHERE account_id = ? AND local_date = ?', account.id, today);
  const unlockAt = account.services_unlock_at;
  return {
    ...base,
    profile: profileOf(account),
    today: { date: today, recorded, noteMax: NOTE_MAX, maxPhotos: PHOTOS_PER_DAY },
    points: pointsOf(db, account.id),
    prep: prepState(db, account.id),
    // Nenhum serviço está publicado no MVP: passado o prazo, a tela troca a contagem por um aviso, sem abrir nada.
    services: { items: SERVICES, unlockAt, overdue: !!unlockAt && new Date(unlockAt).getTime() <= now.getTime() },
    recipe,
  };
}

// ---------- Questionário e preferências ----------

export interface ProfileInput {
  name?: unknown;
  age?: unknown;
  gender?: unknown;
  weight?: unknown;
  weightUnit?: unknown;
  neuroConditions?: unknown;
  neuroDetail?: unknown;
  neuroConsent?: unknown;
}

const blank = (v: unknown) => v === undefined || v === null || v === '';
const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** Todos os campos são opcionais. A condição neurológica só é guardada com consentimento explícito. */
export function saveProfile(db: Db, account: Account, input: ProfileInput, now = new Date()): void {
  const name = text(input.name, 60) || null;

  let age: number | null = null;
  if (!blank(input.age)) {
    age = Number(input.age);
    if (!Number.isInteger(age) || age < 18 || age > 120) throw new UserError('Enter an age between 18 and 120.');
  }

  let gender: string | null = null;
  if (!blank(input.gender)) {
    gender = String(input.gender);
    if (!GENDERS.has(gender)) throw new UserError('Choose one of the gender options.');
  }

  let weight: number | null = null;
  let weightUnit: string | null = null;
  if (!blank(input.weight)) {
    weight = Number(input.weight);
    weightUnit = String(input.weightUnit);
    if (weightUnit !== 'kg' && weightUnit !== 'lb') throw new UserError('Choose kg or lb for your weight.');
    const max = weightUnit === 'kg' ? 400 : 900;
    if (!Number.isFinite(weight) || weight < 20 || weight > max) throw new UserError('Enter a valid weight.');
    weight = Math.round(weight * 10) / 10;
  }

  // Seleção múltipla; nada marcado = sem resposta, e aí o detalhe e o consentimento também são apagados.
  let neuro: string | null = null;
  let neuroDetail: string | null = null;
  let consentAt: string | null = null;
  const chosen = input.neuroConditions ?? [];
  if (!Array.isArray(chosen) || chosen.some((v) => !NEURO_OPTIONS.includes(v))) {
    throw new UserError('Choose from the listed neurological conditions.');
  }
  if (chosen.length) {
    if (input.neuroConsent !== true) throw new UserError('Please confirm that we may store your answer about neurological conditions.');
    const list = NEURO_OPTIONS.filter((option) => chosen.includes(option));
    neuro = JSON.stringify(list);
    if (list.includes('other')) neuroDetail = text(input.neuroDetail, 200) || null;
    consentAt = account.neuro_consent_at ?? iso(now);
  }

  db.prepare(
    `UPDATE accounts SET name = ?, age = ?, gender = ?, weight = ?, weight_unit = ?, neuro_conditions = ?, neuro_detail = ?,
       neuro_consent_at = ?, onboarded_at = COALESCE(onboarded_at, ?) WHERE id = ?`,
  ).run(name, age, gender, weight, weightUnit, neuro, neuroDetail, consentAt, iso(now), account.id);
}

/** "Skip for now" também conta como primeiro acesso feito: o questionário não reaparece. */
export function skipOnboarding(db: Db, account: Account, now = new Date()): void {
  db.prepare('UPDATE accounts SET onboarded_at = COALESCE(onboarded_at, ?) WHERE id = ?').run(iso(now), account.id);
}

export function savePreferences(db: Db, account: Account, input: { textSize?: unknown; highContrast?: unknown }): void {
  const textSize = String(input.textSize ?? account.text_size);
  if (!['normal', 'large', 'xlarge'].includes(textSize)) throw new UserError('Choose one of the text sizes.');
  const highContrast = input.highContrast === undefined ? account.high_contrast : input.highContrast === true ? 1 : 0;
  db.prepare('UPDATE accounts SET text_size = ?, high_contrast = ? WHERE id = ?').run(textSize, highContrast, account.id);
}

// ---------- Registro diário ----------

function noteOf(raw: unknown): string | null {
  if (blank(raw)) return null;
  if (typeof raw !== 'string') throw new UserError('Invalid note.');
  const note = raw.trim();
  if (note.length > NOTE_MAX) throw new UserError(`Keep your note within ${NOTE_MAX} characters.`);
  return note || null;
}

/**
 * Registra que a pessoa tomou o mel hoje, com um relato opcional. 100 pontos por data local, uma vez.
 * Reenvios no mesmo dia devolvem o registro que já existe, sem mexer nele.
 */
export function checkin(db: Db, account: Account, confirmed: unknown, noteRaw: unknown, now = new Date()) {
  if (confirmed !== true) throw new UserError('Please confirm that you took your daily honey today.');
  const note = noteOf(noteRaw);
  const date = todayOf(account, now);
  const result = db
    .prepare(
      'INSERT INTO checkins (account_id, local_date, created_at, points, note) VALUES (?, ?, ?, ?, ?) ON CONFLICT(account_id, local_date) DO NOTHING',
    )
    .run(account.id, date, iso(now), POINTS_PER_DAY, note);
  const created = Number(result.changes) === 1;
  return { date, created, pointsAwarded: created ? POINTS_PER_DAY : 0, ...pointsOf(db, account.id) };
}

interface Checkin {
  id: number;
  local_date: string;
  note: string | null;
}

const checkinOn = (db: Db, account: Account, date: string) =>
  one<Checkin>(db, 'SELECT id, local_date, note FROM checkins WHERE account_id = ? AND local_date = ?', account.id, date);

/** O relato e as fotos só podem ser alterados no próprio dia do registro. */
function todayCheckin(db: Db, account: Account, now: Date): Checkin {
  const record = checkinOn(db, account, todayOf(account, now));
  if (!record) throw new UserError('Record today first.', 409);
  return record;
}

const photosOf = (db: Db, checkinId: number) =>
  all<{ file: string }>(db, 'SELECT file FROM checkin_photos WHERE checkin_id = ? ORDER BY id', checkinId).map((p) => ({
    id: p.file,
    url: `/api/photos/${p.file}`,
  }));

/** O registro de um dia, para a tela de detalhe. Só a própria conta enxerga. */
export function dayRecord(db: Db, account: Account, dateRaw: unknown, now = new Date()) {
  const today = todayOf(account, now);
  const date = typeof dateRaw === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dateRaw) ? dateRaw : today;
  const record = checkinOn(db, account, date);
  const base = { date, today, editable: date === today, noteMax: NOTE_MAX, maxPhotos: PHOTOS_PER_DAY };
  if (!record) return { ...base, recorded: false, note: null, photos: [] };
  return { ...base, recorded: true, note: record.note, photos: photosOf(db, record.id) };
}

export function updateTodayNote(db: Db, account: Account, noteRaw: unknown, now = new Date()) {
  const record = todayCheckin(db, account, now);
  db.prepare('UPDATE checkins SET note = ? WHERE id = ?').run(noteOf(noteRaw), record.id);
  return dayRecord(db, account, record.local_date, now);
}

/** Anexa uma foto ao registro de hoje. `dir` é a pasta de envios. */
export function addPhoto(db: Db, dir: string, account: Account, data: unknown, now = new Date()) {
  const record = todayCheckin(db, account, now);
  const count = one<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM checkin_photos WHERE checkin_id = ?', record.id)!.n;
  if (Number(count) >= PHOTOS_PER_DAY) throw new UserError(`You can add up to ${PHOTOS_PER_DAY} photos per day.`);
  const file = storeImage(dir, account.id, data);
  if (!file) throw new UserError('Send a JPG, PNG or WebP image.');
  db.prepare('INSERT INTO checkin_photos (checkin_id, account_id, file, bytes, created_at) VALUES (?, ?, ?, ?, ?)').run(
    record.id,
    account.id,
    file,
    (data as Buffer).length,
    iso(now),
  );
  return { id: file, url: `/api/photos/${file}` };
}

/** Conteúdo de uma foto da própria conta, ou undefined. Vale para foto de registro e foto de perfil. */
export function photoContent(db: Db, dir: string, account: Account, file: unknown) {
  if (!isImageName(file)) return undefined;
  const mine = file === account.avatar || !!one(db, 'SELECT 1 AS x FROM checkin_photos WHERE account_id = ? AND file = ?', account.id, file);
  const data = mine ? readImage(dir, account.id, file) : null;
  return data ? { data, type: imageType(file) } : undefined;
}

/** Remover vale para qualquer dia: é a foto da própria pessoa. */
export function removePhoto(db: Db, dir: string, account: Account, file: unknown): void {
  if (!isImageName(file)) throw new UserError('Photo not found.', 404);
  const result = db.prepare('DELETE FROM checkin_photos WHERE account_id = ? AND file = ?').run(account.id, file);
  if (Number(result.changes) !== 1) throw new UserError('Photo not found.', 404);
  removeImage(dir, account.id, file);
}

// ---------- Foto de perfil ----------

export function setAvatar(db: Db, dir: string, account: Account, data: unknown) {
  const file = storeImage(dir, account.id, data);
  if (!file) throw new UserError('Send a JPG, PNG or WebP image.');
  db.prepare('UPDATE accounts SET avatar = ? WHERE id = ?').run(file, account.id);
  if (account.avatar) removeImage(dir, account.id, account.avatar);
  return { avatar: avatarUrl({ ...account, avatar: file }) };
}

export function removeAvatar(db: Db, dir: string, account: Account): void {
  db.prepare('UPDATE accounts SET avatar = NULL WHERE id = ?').run(account.id);
  if (account.avatar) removeImage(dir, account.id, account.avatar);
}

export function progress(db: Db, account: Account, monthRaw: unknown, now = new Date()) {
  const today = todayOf(account, now);
  const currentMonth = today.slice(0, 7);
  const month = isMonth(monthRaw) ? monthRaw : currentMonth;
  const days = all<{ local_date: string }>(
    db,
    'SELECT local_date FROM checkins WHERE account_id = ? AND local_date BETWEEN ? AND ? ORDER BY local_date',
    account.id,
    `${month}-01`,
    `${month}-31`,
  ).map((r) => r.local_date);
  const first = one<{ d: string | null }>(db, 'SELECT MIN(local_date) AS d FROM checkins WHERE account_id = ?', account.id)?.d;
  const firstMonth = (first && first < today ? first : today).slice(0, 7);
  return { month, currentMonth, firstMonth, today, days, monthCount: days.length, ...pointsOf(db, account.id) };
}

// ---------- Preparo da receita ----------

/** Começa um preparo novo ou devolve o que está em andamento. Pode refazer a qualquer momento, sem mexer nos pontos. */
export function startPrep(db: Db, account: Account, now = new Date()) {
  const last = lastPreparation(db, account.id);
  if (!last || last.completed_at) {
    db.prepare('INSERT INTO preparations (account_id, started_at, step) VALUES (?, ?, 1)').run(account.id, iso(now));
  }
  return prepState(db, account.id);
}

function prepInProgress(db: Db, account: Account): Preparation {
  const last = lastPreparation(db, account.id);
  if (!last || last.completed_at) throw new UserError('Start a preparation first.', 409);
  return last;
}

export function setPrepStep(db: Db, account: Account, stepRaw: unknown) {
  const prep = prepInProgress(db, account);
  const step = Number(stepRaw);
  if (!Number.isInteger(step) || step < 1 || step > PREP_STEPS) throw new UserError('Invalid step.');
  db.prepare('UPDATE preparations SET step = ? WHERE id = ?').run(step, prep.id);
  return prepState(db, account.id);
}

/** Salva a data do preparo. Não registra a rotina do dia e não dá pontos. */
export function completePrep(db: Db, account: Account, now = new Date()) {
  const prep = prepInProgress(db, account);
  if (prep.step !== PREP_STEPS) throw new UserError('Finish every step before completing the preparation.', 409);
  db.prepare('UPDATE preparations SET completed_at = ? WHERE id = ?').run(iso(now), prep.id);
  return prepState(db, account.id);
}

// ---------- Privacidade ----------

export function exportData(db: Db, account: Account, now = new Date()) {
  return {
    exportedAt: iso(now),
    account: { email: account.email, createdAt: account.created_at, firstAccessAt: account.first_access_at, timezone: account.timezone },
    profile: { ...profileOf(account), neuroConsentAt: account.neuro_consent_at, photo: avatarUrl(account) },
    preferences: { textSize: account.text_size, highContrast: !!account.high_contrast },
    subscription: accessOf(subscriptionOf(db, account.id), now),
    ...pointsOf(db, account.id),
    // As fotos vão como endereços: com a sessão aberta, cada uma abre e pode ser salva pelo navegador.
    checkins: all<{ id: number; date: string; points: number; recordedAt: string; note: string | null }>(
      db,
      'SELECT id, local_date AS date, points, created_at AS recordedAt, note FROM checkins WHERE account_id = ? ORDER BY local_date',
      account.id,
    ).map(({ id, ...row }) => ({ ...row, photos: photosOf(db, id).map((p) => p.url) })),
    preparations: all(db, 'SELECT started_at AS startedAt, completed_at AS completedAt FROM preparations WHERE account_id = ? ORDER BY id', account.id),
  };
}

/**
 * Apaga os dados de uso: questionário, registros com relatos e fotos, foto de perfil, pontos, preparos e preferências.
 * A conta e a assinatura ficam, porque o direito de acesso vem da compra; o prazo dos serviços também não reinicia.
 */
export function deleteUsageData(db: Db, dir: string, account: Account): void {
  db.exec('BEGIN');
  try {
    db.prepare('DELETE FROM checkin_photos WHERE account_id = ?').run(account.id);
    db.prepare('DELETE FROM checkins WHERE account_id = ?').run(account.id);
    db.prepare('DELETE FROM preparations WHERE account_id = ?').run(account.id);
    db.prepare('DELETE FROM sessions WHERE account_id = ?').run(account.id);
    db.prepare(
      `UPDATE accounts SET name = NULL, age = NULL, gender = NULL, weight = NULL, weight_unit = NULL, neuro_conditions = NULL,
         neuro_detail = NULL, neuro_consent_at = NULL, onboarded_at = NULL, text_size = 'normal', high_contrast = 0, avatar = NULL WHERE id = ?`,
    ).run(account.id);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  // Só depois de o banco confirmar: a pasta da conta guarda as fotos dos registros e a de perfil.
  removeAllImages(dir, account.id);
}
