-- Granary v0.1.1 additive performance indexes
-- Zero data mutation; safe to apply online on live WAL SQLite databases.

CREATE INDEX IF NOT EXISTS idx_transactions_schedule_id
  ON transactions (schedule_id)
  WHERE schedule_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_notes_pinned_date
  ON notes (is_pinned DESC, note_date DESC);
