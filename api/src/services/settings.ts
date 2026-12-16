import {
  appSettingsSchema,
  formatValidationError,
  jakartaNowIso,
  updateSettingsSchema,
  uuidSchema,
  type AccountGroupKind,
  type AppSettings,
  type UpdateSettingsInput,
} from '@granary/shared';
import type { Database } from 'node:sqlite';
import type { z } from 'zod';
import { withImmediateTx } from '../db/tx.js';

/**
 * Domain error carrying machine-readable code, HTTP status code, and optional details.
 */
export class DomainError extends Error {
  readonly code: string;
  readonly statusCode: number;
  readonly details?: unknown;

  constructor(code: string, message: string, statusCode: number, details?: unknown) {
    super(message);
    this.name = 'DomainError';
    this.code = code;
    this.statusCode = statusCode;
    if (details !== undefined) {
      this.details = details;
    }
  }
}

/**
 * Validates unknown input against a Zod schema, throwing a 400 DomainError on failure.
 */
export function parseWithSchema<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new DomainError('VALIDATION_ERROR', formatValidationError(result.error), 400, result.error.issues);
  }
  return result.data;
}

/**
 * Reads whether Transfer-Expense classification is enabled in app_settings (defaults to true).
 */
export function isTransferExpenseEnabled(db: Database): boolean {
  const row = db
    .prepare("SELECT value FROM app_settings WHERE key = 'transfer_expense_enabled'")
    .get() as { value: string } | undefined;
  if (row === undefined) {
    return true;
  }
  const normalized = row.value.trim().toLowerCase();
  return normalized !== '0' && normalized !== 'false';
}

interface SettingRow {
  readonly key: string;
  readonly value: string;
}

interface TransferExpenseAccountRow {
  readonly id: string;
  readonly group_id: string;
  readonly group_name: string;
  readonly group_kind: AccountGroupKind;
  readonly name: string;
  readonly is_on_budget: number;
  readonly is_hidden: number;
  readonly sort_order: number;
}

export interface TransferExpenseAccountItem {
  readonly id: string;
  readonly groupId: string;
  readonly groupName: string;
  readonly groupKind: AccountGroupKind;
  readonly name: string;
  readonly isOnBudget: boolean;
  readonly isHidden: boolean;
  readonly sortOrder: number;
}

function mapTransferExpenseAccount(row: TransferExpenseAccountRow): TransferExpenseAccountItem {
  return {
    id: row.id,
    groupId: row.group_id,
    groupName: row.group_name,
    groupKind: row.group_kind,
    name: row.name,
    isOnBudget: row.is_on_budget === 1,
    isHidden: row.is_hidden === 1,
    sortOrder: row.sort_order,
  };
}

/**
 * Reads application preferences and Transfer-Expense account flags from SQLite.
 */
export class SettingsService {
  private readonly db: Database;

  constructor(db: Database) {
    this.db = db;
  }

  getSettings(): AppSettings {
    const rows = this.db
      .prepare('SELECT key, value FROM app_settings')
      .all() as unknown as SettingRow[];

    const byKey = new Map<string, string>();
    for (const row of rows) {
      byKey.set(row.key, row.value);
    }

    const rawMonthStartDay = Number(byKey.get('month_start_day') ?? '1');
    const rawTheme = byKey.get('theme') ?? 'system';
    const rawBurnMode = byKey.get('runway_burn_mode') ?? 'avg_3m';
    const rawTransferExpense = byKey.get('transfer_expense_enabled') ?? '1';

    return parseWithSchema(appSettingsSchema, {
      theme: rawTheme,
      monthStartDay: rawMonthStartDay,
      runwayBurnMode: rawBurnMode,
      transferExpenseEnabled: rawTransferExpense === '1' || rawTransferExpense === 'true',
    });
  }

  updateSettings(input: UpdateSettingsInput): AppSettings {
    const parsed = parseWithSchema(updateSettingsSchema, input);
    const now = jakartaNowIso();

    withImmediateTx(this.db, (conn) => {
      const upsert = conn.prepare(
        `INSERT INTO app_settings (key, value, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      );

      if (parsed.theme !== undefined) {
        upsert.run('theme', parsed.theme, now);
      }
      if (parsed.monthStartDay !== undefined) {
        upsert.run('month_start_day', String(parsed.monthStartDay), now);
      }
      if (parsed.runwayBurnMode !== undefined) {
        upsert.run('runway_burn_mode', parsed.runwayBurnMode, now);
      }
      if (parsed.transferExpenseEnabled !== undefined) {
        upsert.run('transfer_expense_enabled', parsed.transferExpenseEnabled ? '1' : '0', now);
      }
    });

    return this.getSettings();
  }

  listTransferExpenseAccounts(): TransferExpenseAccountItem[] {
    const rows = this.db
      .prepare(
        `SELECT a.id, a.group_id, g.name AS group_name, g.kind AS group_kind,
                a.name, a.is_on_budget, a.is_hidden, a.sort_order
         FROM accounts a
         JOIN account_groups g ON g.id = a.group_id
         ORDER BY g.sort_order ASC, a.sort_order ASC, a.name ASC`,
      )
      .all() as unknown as TransferExpenseAccountRow[];

    return rows.map(mapTransferExpenseAccount);
  }

  setAccountOnBudget(accountId: string, isOnBudget: boolean): TransferExpenseAccountItem {
    const validId = parseWithSchema(uuidSchema, accountId);
    if (typeof isOnBudget !== 'boolean') {
      throw new DomainError('VALIDATION_ERROR', 'isOnBudget must be a boolean', 400);
    }

    const now = jakartaNowIso();
    const updatedRow = withImmediateTx(this.db, (conn) => {
      const res = conn
        .prepare('UPDATE accounts SET is_on_budget = ?, updated_at = ? WHERE id = ?')
        .run(isOnBudget ? 1 : 0, now, validId);

      if (res.changes === 0) {
        throw new DomainError('ACCOUNT_NOT_FOUND', `Account not found: ${validId}`, 404);
      }

      const row = conn
        .prepare(
          `SELECT a.id, a.group_id, g.name AS group_name, g.kind AS group_kind,
                  a.name, a.is_on_budget, a.is_hidden, a.sort_order
           FROM accounts a
           JOIN account_groups g ON g.id = a.group_id
           WHERE a.id = ?`,
        )
        .get(validId) as unknown as TransferExpenseAccountRow | undefined;

      if (row === undefined) {
        throw new DomainError('ACCOUNT_NOT_FOUND', `Account not found: ${validId}`, 404);
      }
      return row;
    });

    return mapTransferExpenseAccount(updatedRow);
  }
}
