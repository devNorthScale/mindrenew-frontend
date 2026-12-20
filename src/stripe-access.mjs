import { createHmac, timingSafeEqual, randomUUID } from 'node:crypto';

const skip = reason => ({ result: reason, welcomePending: false });
const product = 'MindRenew - Memory & Everyday Wellness';
const goodId = id => typeof id === 'string' && /^pi_[a-zA-Z0-9]{8,128}$/.test(id);
const matches = (a, b) => {
  const x = Buffer.from(a || ''), y = Buffer.from(b || '');
  return x.length === y.length && timingSafeEqual(x, y);
};

function verifiedEvent(body, secret, now) {
  if (typeof body?.signature !== 'string' || typeof body.payload !== 'string') return;
  const parts = body.signature.split(',').map(p => p.trim());
  const ts = parts.find(p => /^t=\d+$/.test(p))?.slice(2);
  if (!ts || Math.abs(now / 1000 - Number(ts)) > 300) return;
  const bytes = Buffer.from(body.payload, 'base64');
  const digest = createHmac('sha256', secret).update(ts + '.').update(bytes).digest('hex');
  if (!parts.some(p => p.startsWith('v1=') && matches(p.slice(3), digest))) return;
  try { return JSON.parse(bytes.toString('utf8')); } catch { return; }
}

// KashPay uses either the title alone or "<buyer> - <title>".
function isMindRenew(description) {
  if (typeof description !== 'string') return false;
  const text = description.trim().replace(/\s+/g, ' ').toLowerCase();
  const title = product.toLowerCase();
  return text === title || text.endsWith(' - ' + title);
}

function front(p) {
  return p?.object === 'payment_intent' && goodId(p.id) && p.status === 'succeeded'
    && p.currency === 'usd' && Number.isSafeInteger(p.amount) && p.amount > 0 && p.amount === p.amount_received
    && isMindRenew(p.description)
    && /^checkout_attempt_[\w-]+$/.test(p.metadata?.kashpay_checkout_attempt_id || '');
}

function atomic(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const value = fn(); db.exec('COMMIT'); return value; }
  catch (e) { db.exec('ROLLBACK'); throw e; }
}

// Provision schema independently of the webhook. It does not register routes or modify existing accounts.
export function initializeStripeTables(db) {
  atomic(db, () => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS mr_stripe_orders (
        payment TEXT PRIMARY KEY, event TEXT UNIQUE NOT NULL,
        account_id INTEGER REFERENCES accounts(id), months INTEGER, amount_cents INTEGER,
        state TEXT NOT NULL, created INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS mr_stripe_owner ON mr_stripe_orders(account_id,state);
      CREATE TABLE IF NOT EXISTS mr_stripe_welcome (
        delivery TEXT PRIMARY KEY, account_id INTEGER NOT NULL UNIQUE REFERENCES accounts(id),
        payment TEXT UNIQUE NOT NULL REFERENCES mr_stripe_orders(payment),
        first_name TEXT NOT NULL, started INTEGER NOT NULL, provider TEXT UNIQUE
      );
    `);
    if (!db.prepare('PRAGMA table_info(mr_stripe_orders)').all().some(col => col.name === 'amount_cents')) {
      db.exec('ALTER TABLE mr_stripe_orders ADD COLUMN amount_cents INTEGER');
    }
  });
}

// Explicit opt-in. Mount only on the original MindRenew app.
export function registerStripeAccess(app, db, setSubscription, {
  env = process.env, request = fetch, clock = Date.now
} = {}) {
  if (env.MR_STRIPE_ENABLED !== '1') return;
  const { MR_STRIPE_KEY: key, MR_STRIPE_SIGNING_SECRET: secret, MR_N8N_TOKEN: token } = env;
  if (!/^rk_live_\w+$/.test(key || '') || !/^whsec_\w+$/.test(secret || '') || !(token?.length >= 32)) {
    throw new Error('Missing Stripe or n8n configuration');
  }
  const auth = async (req, reply) => {
    if (!matches(req.headers.authorization, 'Bearer ' + token)) return reply.code(401).send({error:'Unauthorized'});
  };
  initializeStripeTables(db);
  const order = id => db.prepare('SELECT * FROM mr_stripe_orders WHERE payment=?').get(id);
  const owner = id => db.prepare('SELECT a.email, s.source, s.status FROM accounts a LEFT JOIN subscriptions s ON s.account_id=a.id WHERE a.id=?').get(id);
  const review = (id, event, now) => {
    db.prepare("INSERT OR IGNORE INTO mr_stripe_orders(payment,event,state,created) VALUES(?,?,'review',?)").run(id,event,now);
    return skip('review');
  };
  function reverse(id, event, now) {
    const existing = order(id);
    // A refund or dispute may arrive before the original payment.
    db.prepare(`INSERT INTO mr_stripe_orders(payment,event,state,created) VALUES(?,?,'blocked',?)
      ON CONFLICT(payment) DO UPDATE SET state='blocked'`).run(id, event, now);
    const account = existing?.account_id;
    if (!account) return skip('blocked');
    const another = db.prepare("SELECT 1 FROM mr_stripe_orders WHERE account_id=? AND state='paid'").get(account);
    if (!another) db.prepare("UPDATE subscriptions SET status='suspended', updated_at=? WHERE account_id=? AND source='stripe'").run(new Date(now).toISOString(),account);
    return skip('blocked');
  }

  app.post('/api/stripe/access', {preHandler:auth, bodyLimit:512*1024}, async (req, reply) => {
    const now = clock();
    const e = verifiedEvent(req.body, secret, now);
    if (e?.object !== 'event' || !/^evt_[a-zA-Z0-9]+$/.test(e.id || '') || !e.data?.object)
      return reply.code(400).send({error:'Invalid Stripe event'});
    const p = e.data.object;
    if (e.livemode !== true || p.livemode !== true) return skip('test');
    if (e.type === 'charge.refunded' || e.type === 'charge.dispute.created') {
      if (!goodId(p.payment_intent)) return skip('unrelated');
      if (e.type === 'charge.refunded' && p.refunded !== true) return skip('partial_refund');
      return atomic(db,()=>reverse(p.payment_intent,e.id,now));
    }
    if (e.type !== 'payment_intent.succeeded' || !front(p)) return skip('unrelated');
    const current = order(p.id);
    if (current && current.state !== 'paid') return skip(current.state);
    if (current && !db.prepare('SELECT 1 FROM mr_stripe_welcome WHERE payment=? AND provider IS NULL').get(p.id)) return skip('duplicate');
    let verified;
    try {
      const res = await request('https://api.stripe.com/v1/payment_intents/'+p.id+'?expand%5B%5D=customer', {
        headers:{Authorization:'Bearer '+key}, signal:AbortSignal.timeout(7000), redirect:'error'
      });
      if (!res.ok) throw new Error();
      verified = await res.json();
    } catch { return reply.code(503).send({error:'Stripe unavailable'}); }
    const c = verified?.customer;
    const email = typeof c?.email === 'string' ? c.email.trim().toLowerCase() : '';
    if (!front(verified) || verified.id !== p.id || verified.livemode !== true || verified.amount !== p.amount
      || verified.metadata.kashpay_checkout_attempt_id !== p.metadata.kashpay_checkout_attempt_id
      || c?.object !== 'customer' || c.deleted || c.livemode !== true || !c.id || c.id !== p.customer
      || !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(email) || email.length > 254)
      return review(p.id,e.id,now);
    return atomic(db, () => {
      const old = order(p.id);
      if (old && old.state !== 'paid') return skip(old.state);
      if (!old) {
        const prior = db.prepare('SELECT a.id,s.source,s.status FROM accounts a LEFT JOIN subscriptions s ON s.account_id=a.id WHERE a.email=?').get(email);
        if (prior?.source && prior.source !== 'stripe') return review(p.id,e.id,now);
        const id = setSubscription(db,email,{status:'active',source:'stripe'},new Date(now));
        db.prepare(`INSERT INTO mr_stripe_orders(payment,event,account_id,amount_cents,state,created)
          VALUES(?,?,?,?,'paid',?)`).run(p.id,e.id,id,verified.amount_received,now);
        const first = typeof c.name === 'string' ? c.name.trim().split(/\s+/)[0].slice(0,40) : '';
        db.prepare('INSERT OR IGNORE INTO mr_stripe_welcome(delivery,account_id,payment,first_name,started) VALUES(?,?,?,?,?)')
          .run(randomUUID(),id,p.id,first,now);
      }
      const row = db.prepare('SELECT * FROM mr_stripe_welcome WHERE payment=?').get(p.id);
      if (!row || row.provider) return skip('duplicate');
      const member = owner(row.account_id);
      if (member.email !== email || member.source !== 'stripe' || member.status !== 'active') return skip('review');
      // Keep the provider idempotency key stable. Stop before its 24h retention ends.
      if (now - row.started >= 23*3600000) return skip('review');
      return {accessGranted:true,welcomePending:true,deliveryId:row.delivery,email,name:row.first_name};
    });
  });
  app.post('/api/stripe/welcome', {preHandler:auth}, async (req,reply) => {
    const {deliveryId,providerId} = req.body || {};
    if (![deliveryId,providerId].every(x=>typeof x==='string' && /^[a-f0-9-]{36}$/i.test(x)))
      return reply.code(400).send({error:'Invalid delivery'});
    const changed = db.prepare('UPDATE mr_stripe_welcome SET provider=? WHERE delivery=? AND (provider IS NULL OR provider=?)').run(providerId,deliveryId,providerId);
    if (!changed.changes) return reply.code(409).send({error:'Unknown delivery'});
    return { result:'accepted_by_provider' };
  });
}
