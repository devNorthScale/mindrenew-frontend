-- Receita, registro diário e assinatura são estados independentes (PDF v3.0, pág. 15).

CREATE TABLE IF NOT EXISTS accounts (
  id                 INTEGER PRIMARY KEY,
  email              TEXT NOT NULL UNIQUE,   -- sempre em minúsculas
  created_at         TEXT NOT NULL,
  first_access_at    TEXT,                   -- primeiro login com acesso
  onboarded_at       TEXT,                   -- concluiu ou pulou o questionário
  timezone           TEXT,                   -- fuso IANA da conta, definido no primeiro acesso
  services_unlock_at TEXT,                   -- primeiro acesso + 7 dias; nunca reinicia
  name               TEXT,
  age                INTEGER,
  gender             TEXT,                   -- female | male | nonbinary | undisclosed
  weight             REAL,
  weight_unit        TEXT,                   -- kg | lb
  neuro_conditions   TEXT,                   -- lista JSON das opções marcadas (dado sensível)
  neuro_detail       TEXT,                   -- texto livre da opção "other"
  neuro_consent_at   TEXT,                   -- quando a pessoa consentiu em guardar a resposta
  text_size          TEXT NOT NULL DEFAULT 'normal',  -- normal | large | xlarge
  high_contrast      INTEGER NOT NULL DEFAULT 0,
  avatar             TEXT                    -- arquivo da foto de perfil, na pasta de envios
);

-- Direito de acesso. Quem escreve aqui é a plataforma de pagamento (futuro) ou o comando "npm run account".
CREATE TABLE IF NOT EXISTS subscriptions (
  account_id         INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  status             TEXT NOT NULL,          -- active | canceled | suspended
  current_period_end TEXT,                   -- fim do período pago (ISO); vazio = sem data
  source             TEXT NOT NULL DEFAULT 'manual',
  updated_at         TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,               -- sha256 do token; o token só existe no cookie
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

-- Cada preparo da receita. Concluir um preparo não registra a rotina do dia nem dá pontos.
CREATE TABLE IF NOT EXISTS preparations (
  id           INTEGER PRIMARY KEY,
  account_id   INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  started_at   TEXT NOT NULL,
  step         INTEGER NOT NULL DEFAULT 1,   -- 1 a 4
  completed_at TEXT
);
CREATE INDEX IF NOT EXISTS preparations_account ON preparations(account_id, id);

-- Um registro por data local da conta. A restrição UNIQUE é o que impede pontuar duas vezes no mesmo dia.
CREATE TABLE IF NOT EXISTS checkins (
  id         INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  local_date TEXT NOT NULL,                  -- AAAA-MM-DD no fuso da conta
  created_at TEXT NOT NULL,
  points     INTEGER NOT NULL DEFAULT 100,
  note       TEXT,                           -- relato opcional do dia
  UNIQUE (account_id, local_date)
);

-- Fotos anexadas ao registro do dia. O arquivo fica na pasta de envios, numa subpasta por conta.
CREATE TABLE IF NOT EXISTS checkin_photos (
  id         INTEGER PRIMARY KEY,
  checkin_id INTEGER NOT NULL REFERENCES checkins(id) ON DELETE CASCADE,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  file       TEXT NOT NULL UNIQUE,           -- nome aleatório + extensão; também é o identificador na API
  bytes      INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS checkin_photos_checkin ON checkin_photos(checkin_id, id);
