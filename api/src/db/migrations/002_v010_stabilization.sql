ALTER TABLE accounts ADD COLUMN initial_balance_date TEXT NULL;

UPDATE accounts
SET initial_balance_date = MIN(
  date(created_at, '+7 hours'),
  COALESCE(
    (SELECT MIN(tx_date) FROM transactions WHERE account_id = accounts.id OR to_account_id = accounts.id),
    date(created_at, '+7 hours')
  )
)
WHERE initial_balance_date IS NULL;

CREATE TABLE schedules_new (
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
      'twice_a_month',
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

INSERT INTO schedules_new (
  id,
  type,
  cadence,
  next_run_date,
  end_date,
  account_id,
  to_account_id,
  category_id,
  amount,
  fee_amount,
  note,
  description,
  is_active,
  created_at,
  updated_at
)
SELECT
  id,
  type,
  cadence,
  next_run_date,
  end_date,
  account_id,
  to_account_id,
  category_id,
  amount,
  fee_amount,
  note,
  description,
  is_active,
  created_at,
  updated_at
FROM schedules;

DROP TABLE schedules;
ALTER TABLE schedules_new RENAME TO schedules;
