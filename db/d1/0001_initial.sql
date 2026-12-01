CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'member' CHECK(role IN ('owner', 'member')),
  otp_secret TEXT,
  otp_last_counter INTEGER,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) STRICT;
CREATE UNIQUE INDEX single_owner ON users(role) WHERE role = 'owner';

CREATE TABLE avatars (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  mime TEXT NOT NULL CHECK (mime IN ('image/jpeg', 'image/png', 'image/webp')),
  contents BLOB NOT NULL CHECK(length(contents) <= 307200)
) STRICT;
CREATE TABLE recovery_codes (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  digest TEXT NOT NULL,
  PRIMARY KEY(user_id, digest)
) STRICT;
CREATE TABLE sessions (
  digest TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
) STRICT;
CREATE INDEX sessions_user ON sessions(user_id);
CREATE TABLE login_attempts (
  bucket TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
) STRICT;
CREATE TABLE api_keys (
  digest TEXT PRIMARY KEY,
  id TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  scope TEXT NOT NULL CHECK(scope IN ('read', 'read_write')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  last_used_at TEXT
) STRICT;
CREATE TABLE oauth_clients (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  secret_hash TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  scope TEXT NOT NULL CHECK(scope IN ('read', 'read_write'))
) STRICT;
CREATE TABLE oauth_codes (
  digest TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_id TEXT NOT NULL REFERENCES oauth_clients(id) ON DELETE CASCADE,
  scope TEXT NOT NULL CHECK(scope IN ('read', 'read_write')),
  challenge TEXT NOT NULL,
  expires_at INTEGER NOT NULL
) STRICT;
CREATE TABLE oauth_tokens (
  access_hash TEXT PRIMARY KEY,
  refresh_hash TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_id TEXT REFERENCES oauth_clients(id) ON DELETE CASCADE,
  device_id TEXT,
  scope TEXT NOT NULL CHECK(scope IN ('read', 'read_write')),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  refresh_expires_at INTEGER NOT NULL
) STRICT;
CREATE INDEX oauth_tokens_user ON oauth_tokens(user_id);

CREATE TABLE accounts (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  classification TEXT NOT NULL CHECK(classification IN ('asset', 'liability')),
  currency TEXT NOT NULL DEFAULT 'VND' CHECK(length(currency) = 3),
  opening_balance TEXT NOT NULL DEFAULT '0',
  opening_date TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0, 1)),
  import_id TEXT REFERENCES imports(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) STRICT;
CREATE TABLE categories (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL COLLATE NOCASE,
  classification TEXT NOT NULL CHECK(classification IN ('income', 'expense')),
  color TEXT NOT NULL DEFAULT '#6578af',
  icon TEXT NOT NULL DEFAULT 'tag',
  parent_id TEXT REFERENCES categories(id) ON DELETE SET NULL,
  UNIQUE(name, classification)
) STRICT;
CREATE TABLE tags (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  color TEXT NOT NULL DEFAULT '#6578af'
) STRICT;
CREATE TABLE merchants (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE
) STRICT;
CREATE TABLE transfers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  date TEXT NOT NULL
) STRICT;
CREATE TABLE securities (
  id TEXT PRIMARY KEY,
  ticker TEXT NOT NULL COLLATE NOCASE,
  exchange TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL,
  currency TEXT NOT NULL CHECK(length(currency) = 3),
  UNIQUE(ticker, exchange)
) STRICT;
CREATE TABLE security_prices (
  security_id TEXT NOT NULL REFERENCES securities(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  price TEXT NOT NULL,
  PRIMARY KEY(security_id, date)
) STRICT;
CREATE TABLE exchange_rates (
  from_currency TEXT NOT NULL,
  to_currency TEXT NOT NULL,
  date TEXT NOT NULL,
  rate TEXT NOT NULL,
  PRIMARY KEY(from_currency, to_currency, date),
  CHECK(from_currency != to_currency)
) STRICT;
CREATE TABLE imports (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL CHECK(kind IN ('transactions', 'trades', 'accounts', 'mint', 'rates', 'prices')),
  filename TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft', 'processing', 'complete', 'reverting', 'failed')),
  headers TEXT NOT NULL CHECK(json_valid(headers)),
  mapping TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(mapping)),
  account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
  row_count INTEGER NOT NULL DEFAULT 0,
  processed INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) STRICT;
CREATE TABLE import_rows (
  import_id TEXT NOT NULL REFERENCES imports(id) ON DELETE CASCADE,
  position INTEGER NOT NULL CHECK(position BETWEEN 1 AND 10000),
  cells TEXT NOT NULL CHECK(json_valid(cells)),
  PRIMARY KEY(import_id, position)
) STRICT;
CREATE TABLE entries (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'transaction' CHECK(kind IN ('transaction', 'transfer', 'trade', 'valuation')),
  date TEXT NOT NULL,
  name TEXT NOT NULL,
  amount TEXT NOT NULL,
  amount_key TEXT NOT NULL,
  currency TEXT NOT NULL CHECK(length(currency) = 3),
  notes TEXT,
  category_id TEXT REFERENCES categories(id) ON DELETE SET NULL,
  merchant_id TEXT REFERENCES merchants(id) ON DELETE SET NULL,
  transfer_id TEXT REFERENCES transfers(id) ON DELETE CASCADE,
  security_id TEXT REFERENCES securities(id),
  quantity TEXT,
  price TEXT,
  import_id TEXT REFERENCES imports(id) ON DELETE CASCADE,
  excluded INTEGER NOT NULL DEFAULT 0 CHECK(excluded IN (0, 1)),
  category_locked INTEGER NOT NULL DEFAULT 0,
  merchant_locked INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) STRICT;
CREATE INDEX entries_date ON entries(date DESC, id);
CREATE INDEX entries_account ON entries(account_id, date, id);
CREATE INDEX entries_amount ON entries(amount_key);
CREATE INDEX entries_transfer ON entries(transfer_id) WHERE transfer_id IS NOT NULL;
CREATE INDEX entries_import ON entries(import_id) WHERE import_id IS NOT NULL;
CREATE TABLE entry_tags (
  entry_id TEXT NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
  tag_id TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  PRIMARY KEY(entry_id, tag_id)
) STRICT;
CREATE INDEX entry_tags_tag ON entry_tags(tag_id, entry_id);
CREATE VIEW visible_accounts AS
  SELECT a.* FROM accounts a LEFT JOIN imports i ON a.import_id = i.id
  WHERE a.import_id IS NULL OR i.status = 'complete';
CREATE VIEW ledger AS
  SELECT e.* FROM entries e LEFT JOIN imports i ON e.import_id = i.id
  WHERE e.import_id IS NULL OR i.status = 'complete';

CREATE TABLE budgets (
  month TEXT PRIMARY KEY,
  expected_income TEXT NOT NULL DEFAULT '0',
  budgeted_spending TEXT NOT NULL DEFAULT '0'
) STRICT;
CREATE TABLE budget_categories (
  month TEXT NOT NULL REFERENCES budgets(month) ON DELETE CASCADE,
  category_id TEXT NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
  amount TEXT NOT NULL,
  PRIMARY KEY(month, category_id)
) STRICT;
CREATE TABLE rules (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  conditions TEXT NOT NULL CHECK(json_valid(conditions)),
  action TEXT NOT NULL CHECK(json_valid(action)),
  active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0, 1))
) STRICT;
CREATE TABLE jobs (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK(kind IN ('import', 'revert', 'rule', 'rebuild')),
  ref TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending', 'running', 'complete', 'failed')),
  cursor TEXT NOT NULL DEFAULT '',
  lease INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
) STRICT;
CREATE INDEX jobs_ready ON jobs(state, lease);
CREATE TABLE snapshots (
  id TEXT PRIMARY KEY,
  revision INTEGER NOT NULL,
  data TEXT NOT NULL CHECK(json_valid(data))
) STRICT;
CREATE TABLE ledger_revision (id INTEGER PRIMARY KEY CHECK(id = 1), revision INTEGER NOT NULL) STRICT;
INSERT INTO ledger_revision VALUES (1, 0);
