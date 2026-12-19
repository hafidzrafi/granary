import { describe, expect, it } from 'vitest';
import {
  MAX_RECORD_RUPIAH,
  bulkTransactionActionSchema,
  createAccountSchema,
  createScheduleSchema,
  createTransactionSchema,
  formatValidationError,
  moveMoneySchema,
  reorderAccountGroupsSchema,
  reorderAccountsSchema,
  scheduleCadenceSchema,
  transactionQuerySchema,
  updateAccountSchema,
  updateBookmarkSchema,
  updateNoteSchema,
  updateSettingsSchema,
} from '../src/contracts.js';

const ACC_1 = '11111111-1111-4111-8111-111111111111';
const ACC_2 = '22222222-2222-4222-8222-222222222222';
const CAT_1 = '33333333-3333-4333-8333-333333333333';
const CAT_2 = '44444444-4444-4444-8444-444444444444';
const GRP_1 = '55555555-5555-4555-8555-555555555555';

describe('Zod 4 shared contracts', () => {
  it('validates single, transfer, and split transactions accurately', () => {
    const single = createTransactionSchema.safeParse({
      type: 'expense',
      txDate: '2026-12-15',
      accountId: ACC_1,
      categoryId: CAT_1,
      amount: 50_000,
      note: 'Lunch',
    });
    expect(single.success).toBe(true);

    const transfer = createTransactionSchema.safeParse({
      type: 'transfer',
      txDate: '2026-12-15',
      accountId: ACC_1,
      toAccountId: ACC_2,
      amount: 100_000,
      feeAmount: 2_500,
    });
    expect(transfer.success).toBe(true);

    const split = createTransactionSchema.safeParse({
      type: 'expense',
      txDate: '2026-12-15',
      accountId: ACC_1,
      amount: 100_000,
      splits: [
        { categoryId: CAT_1, amount: 60_000, note: 'Groceries' },
        { categoryId: CAT_2, amount: 40_000, note: 'Snacks' },
      ],
    });
    expect(split.success).toBe(true);
  });

  it('rejects split sum mismatches, transfer self-loops, and non-integer Rupiah with prettified errors', () => {
    const badSplit = createTransactionSchema.safeParse({
      type: 'expense',
      txDate: '2026-12-15',
      accountId: ACC_1,
      amount: 100_000,
      splits: [
        { categoryId: CAT_1, amount: 50_000 },
        { categoryId: CAT_2, amount: 40_000 },
      ],
    });
    expect(badSplit.success).toBe(false);
    if (!badSplit.success) {
      expect(formatValidationError(badSplit.error)).toContain('Split');
    }

    const selfTransfer = createTransactionSchema.safeParse({
      type: 'transfer',
      txDate: '2026-12-15',
      accountId: ACC_1,
      toAccountId: ACC_1,
      amount: 10_000,
    });
    expect(selfTransfer.success).toBe(false);

    const floatAmount = createAccountSchema.safeParse({
      groupId: GRP_1,
      name: 'Main Bank',
      initialBalance: 12.5,
    });
    expect(floatAmount.success).toBe(false);
  });

  it('validates moveMoney, schedules, bulk actions, and settings', () => {
    expect(
      moveMoneySchema.safeParse({
        fromCategoryId: 'READY_TO_ASSIGN',
        toCategoryId: CAT_1,
        amount: 250_000,
      }).success,
    ).toBe(true);

    expect(
      moveMoneySchema.safeParse({
        fromCategoryId: CAT_1,
        toCategoryId: CAT_1,
        amount: 10_000,
      }).success,
    ).toBe(false);

    expect(
      createScheduleSchema.safeParse({
        type: 'expense',
        cadence: 'end_of_month',
        nextRunDate: '2026-12-31',
        accountId: ACC_1,
        categoryId: CAT_1,
        amount: 500_000,
      }).success,
    ).toBe(true);

    expect(
      bulkTransactionActionSchema.safeParse({
        action: 'update_date',
        ids: [ACC_1],
        txDate: '2026-12-16',
      }).success,
    ).toBe(true);

    expect(
      updateSettingsSchema.safeParse({
        theme: 'dark',
        monthStartDay: 25,
        runwayBurnMode: 'assigned_burn',
      }).success,
    ).toBe(true);
  });

  it('coerces numeric query strings for minAmount/maxAmount and enforces caps and MAX_RECORD_RUPIAH', () => {
    const queryOk = transactionQuerySchema.safeParse({
      minAmount: '50000',
      maxAmount: '250000',
      limit: '25',
    });
    expect(queryOk.success).toBe(true);
    if (queryOk.success) {
      expect(queryOk.data.minAmount).toBe(50_000);
      expect(queryOk.data.maxAmount).toBe(250_000);
      expect(queryOk.data.limit).toBe(25);
    }

    expect(transactionQuerySchema.safeParse({ minAmount: '12.5' }).success).toBe(false);
    expect(transactionQuerySchema.safeParse({ maxAmount: '-1' }).success).toBe(false);
    expect(transactionQuerySchema.safeParse({ minAmount: '' }).success).toBe(true);

    // Ceiling enforcement
    expect(
      createTransactionSchema.safeParse({
        type: 'expense',
        txDate: '2026-12-15',
        accountId: ACC_1,
        categoryId: CAT_1,
        amount: MAX_RECORD_RUPIAH + 1,
      }).success,
    ).toBe(false);

    // Array max caps
    const tooManyIds = Array.from({ length: 501 }, () => ACC_1);
    expect(
      bulkTransactionActionSchema.safeParse({ action: 'delete', ids: tooManyIds }).success,
    ).toBe(false);
    expect(reorderAccountsSchema.safeParse({ orderedIds: tooManyIds }).success).toBe(false);

    const tooManyTags = Array.from({ length: 51 }, (_, i) => `tag-${String(i)}`);
    expect(
      createTransactionSchema.safeParse({
        type: 'expense',
        txDate: '2026-12-15',
        accountId: ACC_1,
        categoryId: CAT_1,
        amount: 10_000,
        tags: tooManyTags,
      }).success,
    ).toBe(false);

    const tooManySplits = Array.from({ length: 101 }, () => ({
      categoryId: CAT_1,
      amount: 1_000,
    }));
    expect(
      createTransactionSchema.safeParse({
        type: 'expense',
        txDate: '2026-12-15',
        accountId: ACC_1,
        amount: 101_000,
        splits: tooManySplits,
      }).success,
    ).toBe(false);
  });

  it('preserves omitted fields as undefined on partial updateNoteSchema and updateBookmarkSchema', () => {
    const notePatch = updateNoteSchema.parse({ isPinned: true });
    expect(notePatch).toEqual({ isPinned: true });
    expect(notePatch.title).toBeUndefined();
    expect(notePatch.body).toBeUndefined();
    expect(notePatch.color).toBeUndefined();
    expect(notePatch.noteDate).toBeUndefined();

    const bookmarkPatch = updateBookmarkSchema.parse({ name: 'Updated Coffee' });
    expect(bookmarkPatch).toEqual({ name: 'Updated Coffee' });
    expect(bookmarkPatch.amount).toBeUndefined();
    expect(bookmarkPatch.feeAmount).toBeUndefined();
    expect(bookmarkPatch.note).toBeUndefined();
    expect(bookmarkPatch.description).toBeUndefined();
  });

  it('validates twice_a_month cadence, initialBalanceDate, and reorderAccountGroupsSchema', () => {
    expect(scheduleCadenceSchema.safeParse('twice_a_month').success).toBe(true);
    const badCadence = scheduleCadenceSchema.safeParse('weekly_ish');
    expect(badCadence.success).toBe(false);
    if (!badCadence.success) {
      expect(formatValidationError(badCadence.error)).toContain('14 supported intervals');
    }

    expect(
      createAccountSchema.safeParse({
        groupId: GRP_1,
        name: 'BCA',
        initialBalance: 1_000_000,
        initialBalanceDate: '2026-12-01',
      }).success,
    ).toBe(true);
    expect(
      createAccountSchema.safeParse({
        groupId: GRP_1,
        name: 'BCA',
        initialBalanceDate: null,
      }).success,
    ).toBe(true);
    expect(
      updateAccountSchema.safeParse({
        initialBalanceDate: '2026-02-30',
      }).success,
    ).toBe(false);

    expect(reorderAccountGroupsSchema.safeParse({ orderedIds: [GRP_1] }).success).toBe(true);
    expect(reorderAccountGroupsSchema.safeParse({ orderedIds: [] }).success).toBe(false);
    const tooManyGroups = Array.from({ length: 101 }, () => GRP_1);
    expect(reorderAccountGroupsSchema.safeParse({ orderedIds: tooManyGroups }).success).toBe(false);
  });
});
