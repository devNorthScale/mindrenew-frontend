import { buildApp } from './app.ts';
import { loadConfig, loadRecipe } from './config.ts';
import { purgeOldEvents } from './analytics.ts';
import { openDb } from './db.ts';
import { syncBuyers } from './sendtrace.ts';
import { seedAccounts } from './service.ts';

const cfg = loadConfig();
const db = openDb(cfg.dbFile);
seedAccounts(db, cfg.seedEmails);

const app = buildApp(cfg, db, loadRecipe());
await app.listen({ host: cfg.host, port: cfg.port });
console.log(`MindRenew em http://${cfg.host}:${cfg.port}`);
console.log(cfg.admin.host ? `Painel de info produtos em ${cfg.admin.host}/admin` : 'Painel de info produtos desligado (falta ADMIN_HOST).');
// Eventos de uso mais antigos que o prazo de guarda saem uma vez por dia.
setInterval(() => {
  try {
    const n = purgeOldEvents(db, cfg.admin.keepDays, new Date());
    if (n) console.log(`Medição: ${n} eventos antigos apagados.`);
  } catch (err) {
    console.error(`Medição: limpeza falhou (${(err as Error).message}).`);
  }
}, 24 * 3_600_000).unref();

// Lista de compradores: busca no SendTrace ao iniciar e depois a cada N minutos. O log não leva e-mails.
if (cfg.sendtrace.key && !cfg.sendtrace.product) {
  console.error('SendTrace: falta SENDTRACE_PRODUCT no .env; sincronização desligada. Os acessos atuais foram mantidos.');
} else if (cfg.sendtrace.key) {
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      const r = await syncBuyers(cfg.sendtrace, db);
      console.log(
        `SendTrace: ${r.received} compradores lidos; ${r.created} contas novas, ${r.activated} reativadas, ${r.suspended} suspensas, ` +
          `${r.unchanged} sem mudança, ${r.manual} mantidas por ajuste manual, ${r.ignored + r.invalid} ignoradas.`,
      );
    } catch (err) {
      console.error(`SendTrace: sincronização falhou (${(err as Error).message}) Os acessos atuais foram mantidos.`);
    } finally {
      running = false;
    }
  };
  void run();
  setInterval(run, cfg.sendtrace.minutes * 60_000);
  console.log(`SendTrace: sincronizando "${cfg.sendtrace.product}" a cada ${cfg.sendtrace.minutes} min.`);
} else {
  console.log('SendTrace: sem SENDTRACE_KEY; acesso só por "npm run account".');
}
