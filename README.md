# MindRenew

Aplicativo web de rotina diária: organiza o preparo da Honey Recipe, registra a participação (100 pontos por dia) e mostra o progresso. Segue o documento "Ideação e Prototipação Visual — MindRenew" v3.0. A marca MindRenew é provisória.

Node 24 com Fastify, banco SQLite num arquivo, telas em HTML, CSS e JavaScript puros. Não há etapa de build.

## Como rodar no computador

1. Primeira vez: `npm install` e copiar `.env.example` para `.env`.
2. Dois cliques em `iniciar.bat` (ou `npm run serve`) e abrir http://127.0.0.1:4320.
3. Entrar com um e-mail que tenha acesso. Em desenvolvimento, os e-mails de `SEED_EMAILS` no `.env` ganham acesso ativo ao iniciar o servidor.

`npm test` roda os testes.

## Quem tem acesso

O login usa só o e-mail da compra, sem senha nem código, como define o documento. O direito de acesso fica na tabela `subscriptions`. Enquanto a plataforma de pagamento não estiver integrada, o acesso é dado pela linha de comando:

| Comando | Efeito |
|---|---|
| `npm run account -- list` | Lista contas, estado da assinatura, dias e pontos |
| `npm run account -- grant email@x.com` | Acesso ativo |
| `npm run account -- cancel email@x.com --until 2026-12-31` | Cancelada: mantém o acesso até a data |
| `npm run account -- suspend email@x.com` | Sem acesso; o histórico fica guardado |

A integração de pagamento deve chamar `setSubscription()` em `src/service.ts` a cada compra, renovação, cancelamento ou reembolso.

## Compradores pelo SendTrace

Com `SENDTRACE_KEY` no `.env`, o app busca a lista de compradores no SendTrace ao iniciar e a cada `SENDTRACE_SYNC_MINUTES` minutos (rota `/api/acesso/compradores`, que devolve só e-mail e situação).

- Tem acesso quem tem ao menos um pedido do produto `SENDTRACE_PRODUCT` sem reembolso e sem chargeback.
- Quem foi reembolsado ou teve chargeback em todos os pedidos fica suspenso; o histórico é mantido.
- Acesso dado ou tirado por `npm run account` nunca é alterado pela sincronização.
- Se o SendTrace falhar ou devolver lista vazia, ninguém perde o acesso.
- `npm run account -- sync --dry` mostra o que mudaria sem gravar; `npm run account -- sync` sincroniza na hora.

No login, quem ainda não tem acesso é conferido no SendTrace na hora, para cobrir a compra feita depois da última sincronização. A chave só abre essa rota e fica só no `.env` do servidor.

## Regras implementadas

- **Registro diário:** é a atividade principal da Home ("Record today"). A pessoa confirma que tomou o mel, pode escrever um relato de até 500 caracteres e anexar até 2 fotos. Um registro por data local da conta vale 100 pontos. O servidor calcula a data pelo fuso da conta (gravado no primeiro acesso) e uma restrição do banco impede o segundo registro no mesmo dia. Reenvios devolvem o registro existente. Não há registro retroativo, e registrar não depende de ter feito o preparo.
- **Relato e fotos:** só a própria conta vê. No dia do registro dá para editar o relato e acrescentar fotos; em dias anteriores só dá para ver e remover fotos. No calendário de progresso, tocar num dia registrado abre o relato e as fotos dele.
- **Pontos:** somam sem teto. Abrir a receita ou concluir um preparo não pontua.
- **Preparo:** quatro etapas, com retomada da última etapa salva. Dá para preparar de novo a qualquer momento ("Prepare a new batch"); pontos e histórico não mudam.
- **Timer da geladeira:** a etapa 2 tem um timer de 15 minutos (`timerMinutes` no `recipe.json`). O horário de término fica guardado no aparelho, então sair da tela ou recarregar não zera a contagem. O alarme (som e vibração) toca com o app aberto no navegador; com o app fechado ou o celular bloqueado ele não toca, e ao voltar a tela mostra que o tempo acabou. O timer não bloqueia o botão "Next step".
- **Assinatura:** `active` dá acesso; `canceled` dá acesso até o fim do período pago; `suspended` bloqueia. Sem acesso, a tela explica o estado da conta e oferece suporte. Nada é apagado, e ao reativar o histórico volta.
- **Serviços:** a data de liberação é o primeiro acesso mais 7 dias, gravada uma vez. Os três serviços ficam sempre bloqueados nesta versão; passado o prazo, a contagem é trocada por um aviso.
- **Questionário:** nome, idade, gênero, peso e condições neurológicas, todos opcionais. As condições são de seleção múltipla (Alzheimer's disease, Vascular dementia, Lewy body dementia, Frontotemporal dementia, Mixed dementia, Mild cognitive impairment, Amnesia e Other, com campo para escrever qual). Só são gravadas com a caixa de consentimento marcada, e a data do consentimento fica registrada.
- **Foto de perfil:** a pessoa adiciona, troca ou remove a foto na tela de perfil. A foto é recortada em quadrado no aparelho antes do envio.
- **Privacidade:** a pessoa baixa os próprios dados em JSON (os relatos vão no arquivo; as fotos vão como endereços que abrem com a sessão ativa) e pode apagar os dados de uso (questionário, foto de perfil, registros com relatos e fotos, pontos, preparos e preferências). A conta e a assinatura ficam, porque o acesso vem da compra.
- **Termos e política:** `/terms` e `/privacy` são páginas públicas (`web/terms.html` e `web/privacy.html`), ligadas na tela de acesso, na caixa de consentimento do questionário e no perfil. A política descreve o que o app faz hoje: se mudar o que é guardado, o prazo dos backups, o login ou os serviços de terceiros, o texto precisa mudar junto, com a data de "Last updated". Os textos ainda não passaram por revisão jurídica.
- **Acessibilidade:** três tamanhos de texto e contraste alto, salvos na conta.

## Conteúdo e imagens

- `content/recipe.json`: ingredientes, medidas, dose diária, texto do rendimento e as quatro etapas. Trocar pelo texto aprovado não exige mexer em código.
- `web/img/`: logo (`logo.png`, assinatura completa; `icon.png` e `icon-180.png`, símbolo) e fotos, todas tiradas do PDF "Alterações no MVP". O PDF trouxe três fotos de referência; as fotos dos ingredientes e das etapas 1, 3 e 4 são recortes delas, e a logo é a "proposta corrigida" do documento. Para trocar, coloque os arquivos na pasta (png, jpg ou webp, nomes em minúsculas) e aponte para eles no `recipe.json`. A foto da tela de acesso é `web/img/hero.jpg`.

## Fotos dos usuários

- Ficam em `data/uploads/<id da conta>/`, com nome aleatório. Não são servidas como arquivo: só a rota da API entrega, e só para a conta dona.
- A tela reduz cada foto para no máximo 1280 px (512 px na de perfil) e regrava em JPG antes de enviar, o que também tira os dados embutidos pela câmera, como o local. O servidor aceita só JPG, PNG e WebP, reconhecidos pelo conteúdo, com até 3 MB.
- O limite é de 2 fotos por registro diário (`PHOTOS_PER_DAY` em `src/service.ts`): as fotos são o diário pessoal do cliente, e a empresa não as vê. Registros feitos antes dessa mudança mantêm as fotos que já tinham.
- Cada foto fica em torno de 150 a 400 KB. Com muitos usuários enviando fotos todos os dias o disco enche: acompanhe com `du -sh data/uploads` e `df -h`.
- O backup automático (`deploy/backup.sh`, todo dia às 03:15 no servidor) copia o banco e, desde 20/12/2026, as fotos (`uploads-*.tgz`), com 14 dias de guarda em `/var/backups/mindrenew`. Os backups ficam no próprio servidor: falta enviar uma cópia para fora dele.

## Mudanças no banco

Bancos criados por versões anteriores são atualizados sozinhos quando o servidor inicia (lista `MIGRATIONS` em `src/db.ts`, controlada por `PRAGMA user_version`). A atualização das "Alterações no MVP" converte a resposta antiga de condição neurológica ("yes" vira "Other", mantendo o texto escrito; "none" vira sem resposta) e recalcula o prazo dos serviços de todas as contas para primeiro acesso mais 7 dias.

## Segurança

- A sessão fica num cookie `HttpOnly` e `SameSite=Lax`; o banco guarda só o hash do token.
- Toda escrita exige o header `x-app` e a mesma origem, então outro site não consegue agir pelo navegador da pessoa.
- O login aceita 10 tentativas por IP a cada 10 minutos.
- A política de conteúdo (CSP) só permite scripts do próprio app.
- Fotos enviadas: tipo conferido pelo conteúdo, tamanho limitado, nome gerado pelo servidor, entrega só para a conta dona e com `nosniff`.
- **Limite conhecido:** como o login é só por e-mail, quem souber o e-mail de um comprador entra na conta dele. Isso é decisão do documento e segue pendente de revisão.

## Docker

Use o Dockerfile para construir a imagem.

```sh
docker build -t mindrenew-original .
```

No contêiner, defina `HOST=0.0.0.0` e monte um diretório persistente em `/app/data`. Use `.env.example` como referência para configurar o ambiente. Guarde a configuração real fora do repositório e faça backup do SQLite e das fotos.

## Estrutura

```
content/recipe.json   texto da receita e das etapas
src/
  server.ts           inicia o servidor
  app.ts              rotas, sessão por cookie e proteções
  service.ts          regras: acesso, questionário, registro com relato e fotos, preparo, privacidade
  uploads.ts          grava, lê e apaga as fotos enviadas
  dates.ts            data local no fuso da conta
  db.ts, schema.sql   SQLite, tabelas e atualização de bancos antigos
  config.ts           leitura do .env e do recipe.json
  sendtrace.ts        busca a lista de compradores no SendTrace
  cli.ts              comando "npm run account"
web/                  index.html, app.js, style.css e img/
test/app.test.ts      testes das regras, pela API
data/mindrenew.db     banco (criado sozinho, fora do git)
data/uploads/         fotos dos usuários (criada sozinha, fora do git)
```

## Fora desta versão

- Painel interno de suporte (por enquanto, a linha de comando).
- Telas internas dos três serviços, lembretes e notificações.
- Termos de uso e política de privacidade.

## Deploy automático

Tudo que entra na `main` sobe sozinho para o servidor dos info produtos (179.66.159.4). O GitHub não alcança a porta 22 do servidor, então é o servidor que busca: a cada minuto o script `info-autodeploy` (repositório `Lucras22/info-dash`, pasta `deploy/`) vê se a `main` mudou e, se mudou código (`src/`, `web/`, `content/`, `package*.json`, `Dockerfile`):

1. baixa o código e roda `npm test` num contêiner descartável: se falhar, **nada é alterado**;
2. guarda o código atual (`/root/mindrenew-codigo-antes-*.tgz`), a imagem atual (`mindrenew-original:anterior`) e roda o backup do banco;
3. troca só esses arquivos em `/opt/mindrenew` (nunca o `.env`, o banco nem as fotos) e recria só o contêiner `mindrenew-original`;
4. espera o contêiner ficar saudável e confere `https://access.appmindrenew.com/api/config`; se algo falhar, **volta sozinho** para a imagem e o código anteriores.

Commit que só muda documentação ou workflow não reinicia o app. Acompanhar: `tail -f /var/log/info-autodeploy.log` no servidor. Mudança de `.env` ou de compose não vai pelo deploy: faça no servidor.

## Medição de uso (painel do time de info)

O `index.html` carrega `https://info.thenorthscales.com/t.js` (`async`: se o painel cair, o app não é afetado). O `app.js` avisa qual tela está aberta e, depois do login, quem é (só o hash SHA-256 do e-mail sai do aparelho). Nada do que a pessoa digita é enviado. O painel é um sistema separado (`Lucras22/info-dash`); a política de privacidade descreve a medição e precisa de revisão jurídica.
