import { loadConfig } from './config.ts';
import { listAdmins, saveAdmin } from './admin.ts';
import { openDb } from './db.ts';
import { syncBuyers } from './sendtrace.ts';
import { UserError, listAccounts, setSubscription } from './service.ts';

const USO = `Uso:
  npm run account -- list
  npm run account -- grant   <email> [--until AAAA-MM-DD]   acesso ativo
  npm run account -- cancel  <email> --until AAAA-MM-DD     cancelada: acesso até o fim do período pago
  npm run account -- suspend <email>                        sem acesso (o histórico fica guardado)
  npm run account -- sync                                   busca os compradores no SendTrace agora
  npm run account -- sync --dry                             só mostra o que mudaria, sem gravar
  npm run account -- purge-legacy                           mostra as contas de outro produto que dá para apagar (nada é apagado)
  npm run account -- purge-legacy --apply                   apaga essas contas
  npm run account -- admin add <email>                      cria administrador do painel (gera e mostra a senha uma vez)
  npm run account -- admin passwd <email>                   troca a senha (gera e mostra uma vez)
  npm run account -- admin list                             lista os administradores`;

const [command, email, ...rest] = process.argv.slice(2);
const untilAt = rest.indexOf('--until');
const until = untilAt >= 0 ? rest[untilAt + 1] : undefined;
const cfg = loadConfig();
const db = openDb(cfg.dbFile);

try {
  if (command === 'list') {
    console.table(listAccounts(db));
  } else if (command === 'grant' && email) {
    setSubscription(db, email, { status: 'active', periodEnd: until });
    console.log(`Acesso ativo para ${email}.`);
  } else if (command === 'cancel' && email && until) {
    setSubscription(db, email, { status: 'canceled', periodEnd: until });
    console.log(`Assinatura de ${email} cancelada, com acesso até ${until}.`);
  } else if (command === 'suspend' && email) {
    setSubscription(db, email, { status: 'suspended' });
    console.log(`Acesso de ${email} suspenso.`);
  } else if (command === 'admin' && email === 'list') {
    console.table(listAdmins(db));
  } else if (command === 'admin' && (email === 'add' || email === 'passwd') && rest[0]) {
    const created = saveAdmin(db, rest[0]);
    console.log(`Administrador ${created.email}. Senha (aparece só agora, guarde): ${created.password}`);
  } else if (command === 'purge-legacy') {
    // Sobras da lista de outro produto: suspensas, de origem 'sendtrace', que nunca entraram, nunca registraram dia e nunca prepararam.
    const where = `s.source = 'sendtrace' AND s.status = 'suspended' AND a.first_access_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM checkins c WHERE c.account_id = a.id) AND NOT EXISTS (SELECT 1 FROM preparations p WHERE p.account_id = a.id)`;
    const n = Number((db.prepare(`SELECT COUNT(*) AS n FROM accounts a JOIN subscriptions s ON s.account_id = a.id WHERE ${where}`).get() as { n: number }).n);
    if (email === '--apply') {
      db.exec('BEGIN');
      db.exec(`DELETE FROM accounts WHERE id IN (SELECT a.id FROM accounts a JOIN subscriptions s ON s.account_id = a.id WHERE ${where})`);
      db.exec('COMMIT');
      console.log(`${n} contas apagadas.`);
    } else console.log(`${n} contas poderiam ser apagadas (rode com --apply para apagar).`);
  } else if (command === 'sync') {
    const dry = email === '--dry';
    console.table([await syncBuyers(cfg.sendtrace, db, fetch, new Date(), dry)]);
    console.log(dry ? 'Simulação: nada foi gravado.' : 'Sincronização concluída.');
  } else {
    console.log(USO);
    process.exitCode = 1;
  }
} catch (err) {
  if (err instanceof UserError) console.error(`Erro: ${err.message}`);
  else if (command === 'sync') console.error(`Erro na sincronização: ${(err as Error).message}`);
  else throw err;
  process.exitCode = 1;
}
