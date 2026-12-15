import { jakartaNowIso, type AccountGroupKind, type CategoryType } from '@granary/shared';
import type { Database } from 'node:sqlite';
import { withImmediateTx } from './tx.js';

export interface DefaultAccountGroupSeed {
  readonly id: string;
  readonly name: string;
  readonly kind: AccountGroupKind;
  readonly sortOrder: number;
  readonly defaultOnBudget: boolean;
}

export const DEFAULT_ACCOUNT_GROUPS: readonly DefaultAccountGroupSeed[] = [
  { id: '10000000-0000-4000-8000-000000000001', name: 'Cash', kind: 'asset', sortOrder: 1, defaultOnBudget: true },
  { id: '10000000-0000-4000-8000-000000000002', name: 'Bank', kind: 'asset', sortOrder: 2, defaultOnBudget: true },
  { id: '10000000-0000-4000-8000-000000000003', name: 'Debit Card', kind: 'asset', sortOrder: 3, defaultOnBudget: true },
  { id: '10000000-0000-4000-8000-000000000004', name: 'Savings', kind: 'asset', sortOrder: 4, defaultOnBudget: false },
  { id: '10000000-0000-4000-8000-000000000005', name: 'Prepaid', kind: 'asset', sortOrder: 5, defaultOnBudget: true },
  { id: '10000000-0000-4000-8000-000000000006', name: 'Investments', kind: 'asset', sortOrder: 6, defaultOnBudget: false },
  { id: '10000000-0000-4000-8000-000000000007', name: 'Insurance', kind: 'asset', sortOrder: 7, defaultOnBudget: false },
  { id: '10000000-0000-4000-8000-000000000008', name: 'Other', kind: 'asset', sortOrder: 8, defaultOnBudget: true },
  { id: '10000000-0000-4000-8000-000000000009', name: 'Overdraft', kind: 'liability', sortOrder: 9, defaultOnBudget: false },
  { id: '10000000-0000-4000-8000-000000000010', name: 'Loans', kind: 'liability', sortOrder: 10, defaultOnBudget: false },
];

export const SYSTEM_TRANSFER_FEE_CATEGORY_ID = '20000000-0000-4000-8000-000000000999';

export interface DefaultCategorySeed {
  readonly id: string;
  readonly type: CategoryType;
  readonly name: string;
  readonly icon: string;
  readonly sortOrder: number;
}

export const DEFAULT_CATEGORIES: readonly DefaultCategorySeed[] = [
  { id: '20000000-0000-4000-8000-000000000001', type: 'income', name: 'Salary', icon: 'briefcase', sortOrder: 1 },
  { id: '20000000-0000-4000-8000-000000000002', type: 'income', name: 'Allowance', icon: 'wallet', sortOrder: 2 },
  { id: '20000000-0000-4000-8000-000000000003', type: 'income', name: 'Bonus', icon: 'award', sortOrder: 3 },
  { id: '20000000-0000-4000-8000-000000000004', type: 'income', name: 'Investment Income', icon: 'trending-up', sortOrder: 4 },
  { id: '20000000-0000-4000-8000-000000000005', type: 'income', name: 'Other Income', icon: 'plus-circle', sortOrder: 5 },
  { id: '20000000-0000-4000-8000-000000000101', type: 'expense', name: 'Food', icon: 'utensils', sortOrder: 1 },
  { id: '20000000-0000-4000-8000-000000000102', type: 'expense', name: 'Transport', icon: 'car', sortOrder: 2 },
  { id: '20000000-0000-4000-8000-000000000103', type: 'expense', name: 'Household', icon: 'home', sortOrder: 3 },
  { id: '20000000-0000-4000-8000-000000000104', type: 'expense', name: 'Utilities', icon: 'zap', sortOrder: 4 },
  { id: '20000000-0000-4000-8000-000000000105', type: 'expense', name: 'Health', icon: 'heart-pulse', sortOrder: 5 },
  { id: '20000000-0000-4000-8000-000000000106', type: 'expense', name: 'Education', icon: 'book-open', sortOrder: 6 },
  { id: '20000000-0000-4000-8000-000000000107', type: 'expense', name: 'Social', icon: 'users', sortOrder: 7 },
  { id: '20000000-0000-4000-8000-000000000108', type: 'expense', name: 'Shopping', icon: 'shopping-bag', sortOrder: 8 },
  { id: '20000000-0000-4000-8000-000000000109', type: 'expense', name: 'Entertainment', icon: 'film', sortOrder: 9 },
  { id: '20000000-0000-4000-8000-000000000110', type: 'expense', name: 'Other Expense', icon: 'tag', sortOrder: 10 },
  { id: SYSTEM_TRANSFER_FEE_CATEGORY_ID, type: 'expense', name: 'Transfer Fee', icon: 'arrow-left-right', sortOrder: 999 },
];

export const DEFAULT_APP_SETTINGS: ReadonlyArray<readonly [string, string]> = [
  ['theme', 'system'],
  ['month_start_day', '1'],
  ['runway_burn_mode', 'avg_3m'],
  ['transfer_expense_enabled', '1'],
];

/**
 * Seeds default account groups, default categories (including system Transfer Fee),
 * and baseline app_settings idempotently.
 */
export function seedDefaults(db: Database): void {
  const now = jakartaNowIso();

  withImmediateTx(db, (conn) => {
    const insertGroup = conn.prepare(
      'INSERT OR IGNORE INTO account_groups (id, name, kind, sort_order) VALUES (?, ?, ?, ?)',
    );
    for (const group of DEFAULT_ACCOUNT_GROUPS) {
      insertGroup.run(group.id, group.name, group.kind, group.sortOrder);
    }

    const insertCategory = conn.prepare(
      'INSERT OR IGNORE INTO categories (id, parent_id, type, name, icon, is_archived, sort_order) VALUES (?, NULL, ?, ?, ?, 0, ?)',
    );
    for (const category of DEFAULT_CATEGORIES) {
      insertCategory.run(category.id, category.type, category.name, category.icon, category.sortOrder);
    }

    const insertSetting = conn.prepare(
      'INSERT OR IGNORE INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)',
    );
    for (const [key, value] of DEFAULT_APP_SETTINGS) {
      insertSetting.run(key, value, now);
    }
  });
}
