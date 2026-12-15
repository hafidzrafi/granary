CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  applied_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS account_groups (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('asset', 'liability')),
  sort_order INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL REFERENCES account_groups(id),
  name TEXT NOT NULL,
  currency TEXT NOT NULL DEFAULT 'IDR',
  initial_balance INTEGER NOT NULL DEFAULT 0,
  is_on_budget INTEGER NOT NULL DEFAULT 1 CHECK (is_on_budget IN (0, 1)),
  is_hidden INTEGER NOT NULL DEFAULT 0 CHECK (is_hidden IN (0, 1)),
  sort_order INTEGER NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS categories (
  id TEXT PRIMARY KEY,
  parent_id TEXT NULL REFERENCES categories(id),
  type TEXT NOT NULL CHECK (type IN ('income', 'expense')),
  name TEXT NOT NULL,
  icon TEXT NOT NULL DEFAULT '',
  is_archived INTEGER NOT NULL DEFAULT 0 CHECK (is_archived IN (0, 1)),
  sort_order INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS schedules (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL CHECK (type IN ('income', 'expense', 'transfer')),
  cadence TEXT NOT NULL CHECK (
    cadence IN (
      'every_day',
      'weekdays',
      'weekends',
      'every_week',
      'every_2_weeks',
      'every_4_weeks',
      'every_month',
      'end_of_month',
      'every_2_months',
      'every_3_months',
      'every_4_months',
      'every_6_months',
      'annually'
    )
  ),
  next_run_date TEXT NOT NULL,
  end_date TEXT NULL,
  account_id TEXT NOT NULL REFERENCES accounts(id),
  to_account_id TEXT NULL REFERENCES accounts(id),
  category_id TEXT NULL REFERENCES categories(id),
  amount INTEGER NOT NULL CHECK (amount > 0),
  fee_amount INTEGER NOT NULL DEFAULT 0 CHECK (fee_amount >= 0),
  note TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS transactions (
  id TEXT PRIMARY KEY,
  parent_tx_id TEXT NULL REFERENCES transactions(id) ON DELETE CASCADE,
  is_split_parent INTEGER NOT NULL DEFAULT 0 CHECK (is_split_parent IN (0, 1)),
  type TEXT NOT NULL CHECK (type IN ('income', 'expense', 'transfer')),
  occurred_at TEXT NOT NULL,
  tx_date TEXT NOT NULL,
  account_id TEXT NOT NULL REFERENCES accounts(id),
  to_account_id TEXT NULL REFERENCES accounts(id),
  category_id TEXT NULL REFERENCES categories(id),
  amount INTEGER NOT NULL CHECK (amount > 0),
  fee_amount INTEGER NOT NULL DEFAULT 0 CHECK (fee_amount >= 0),
  note TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  schedule_id TEXT NULL REFERENCES schedules(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (
    (type = 'transfer' AND to_account_id IS NOT NULL AND to_account_id <> account_id)
    OR (type IN ('income', 'expense') AND to_account_id IS NULL AND fee_amount = 0)
  )
);

CREATE INDEX IF NOT EXISTS idx_transactions_tx_date_occurred_at
  ON transactions (tx_date, occurred_at);
CREATE INDEX IF NOT EXISTS idx_transactions_account_tx_date
  ON transactions (account_id, tx_date);
CREATE INDEX IF NOT EXISTS idx_transactions_to_account_tx_date
  ON transactions (to_account_id, tx_date);
CREATE INDEX IF NOT EXISTS idx_transactions_category_tx_date
  ON transactions (category_id, tx_date);
CREATE INDEX IF NOT EXISTS idx_transactions_parent_tx_id
  ON transactions (parent_tx_id);
CREATE INDEX IF NOT EXISTS idx_transactions_split_parent_tx_date
  ON transactions (is_split_parent, tx_date, type, account_id, to_account_id, category_id, amount, fee_amount);

CREATE TABLE IF NOT EXISTS tags (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE
);

CREATE TABLE IF NOT EXISTS transaction_tags (
  transaction_id TEXT NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
  tag_id TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  PRIMARY KEY (transaction_id, tag_id)
);

CREATE TABLE IF NOT EXISTS budget_envelopes (
  month TEXT NOT NULL,
  category_id TEXT NOT NULL REFERENCES categories(id),
  assigned INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (month, category_id)
);

CREATE TABLE IF NOT EXISTS category_budget_targets (
  category_id TEXT NOT NULL REFERENCES categories(id),
  month_key TEXT NOT NULL,
  target_amount INTEGER NOT NULL CHECK (target_amount >= 0),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (category_id, month_key)
);

CREATE TABLE IF NOT EXISTS bookmarks (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('income', 'expense', 'transfer')),
  account_id TEXT NOT NULL REFERENCES accounts(id),
  to_account_id TEXT NULL REFERENCES accounts(id),
  category_id TEXT NULL REFERENCES categories(id),
  amount INTEGER NOT NULL CHECK (amount >= 0),
  fee_amount INTEGER NOT NULL DEFAULT 0 CHECK (fee_amount >= 0),
  note TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS notes (
  id TEXT PRIMARY KEY,
  note_date TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  color TEXT NOT NULL DEFAULT 'default',
  is_pinned INTEGER NOT NULL DEFAULT 0 CHECK (is_pinned IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
