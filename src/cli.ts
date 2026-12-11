import { loadConfig } from './config.ts';
import { openDb } from './db.ts';
import { syncBuyers } from './sendtrace.ts';
import { UserError, listAccounts, setSubscription } from './service.ts';

const USO = `Uso:
  npm run account -- list
  npm run account -- grant   <email> [--until AAAA-MM-DD]   acesso ativo
  npm run account -- cancel  <email> --until AAAA-MM-DD     cancelada: acesso até o fim do período pago
  npm run account -- suspend <email>                        sem acesso (o histórico fica guardado)
  npm run account -- sync                                   busca os compradores no SendTrace agora
  npm run account -- sync --dry                             só mostra o que mudaria, sem gravar`;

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
