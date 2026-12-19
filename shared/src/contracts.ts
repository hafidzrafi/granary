import { z } from 'zod';
import { SCHEDULE_CADENCES, isValidJakartaDate, isValidJakartaMonth } from './time.js';

export const uuidSchema = z.uuid({ error: 'Must be a valid UUID' });

export const jakartaDateSchema = z
  .string({ error: 'Date must be a string' })
  .refine(isValidJakartaDate, { error: 'Date must be a valid YYYY-MM-DD calendar date' });

export const jakartaMonthSchema = z
  .string({ error: 'Month must be a string' })
  .refine(isValidJakartaMonth, { error: 'Month must be a valid YYYY-MM string' });

export const MAX_RECORD_RUPIAH = 1_000_000_000_000_000;

export const rupiahSchema = z
  .number({ error: 'Amount must be a number' })
  .int({ error: 'Amount must be an integer Rupiah value' })
  .refine(Number.isSafeInteger, { error: 'Amount must be a safe integer Rupiah value' })
  .refine((n) => Math.abs(n) <= MAX_RECORD_RUPIAH, {
    error: `Amount must be within ±${String(MAX_RECORD_RUPIAH)} Rupiah`,
  });

export const positiveRupiahSchema = rupiahSchema.refine((n) => n > 0, {
  error: 'Amount must be greater than 0',
});

export const nonNegativeRupiahSchema = rupiahSchema.refine((n) => n >= 0, {
  error: 'Amount must be 0 or greater',
});

export const accountGroupKindSchema = z.enum(['asset', 'liability'], {
  error: 'Account group kind must be asset or liability',
});
export type AccountGroupKind = z.infer<typeof accountGroupKindSchema>;

export const categoryTypeSchema = z.enum(['income', 'expense'], {
  error: 'Category type must be income or expense',
});
export type CategoryType = z.infer<typeof categoryTypeSchema>;

export const transactionTypeSchema = z.enum(['income', 'expense', 'transfer'], {
  error: 'Transaction type must be income, expense, or transfer',
});
export type TransactionType = z.infer<typeof transactionTypeSchema>;

export const scheduleCadenceSchema = z.enum(SCHEDULE_CADENCES, {
  error: 'Repeat cadence must be one of the 14 supported intervals',
});

export const themeSchema = z.enum(['dark', 'light', 'system'], {
  error: 'Theme must be dark, light, or system',
});
export type ThemeMode = z.infer<typeof themeSchema>;

export const runwayBurnModeSchema = z.enum(['avg_3m', 'assigned_burn'], {
  error: 'Runway burn mode must be avg_3m or assigned_burn',
});
export type RunwayBurnMode = z.infer<typeof runwayBurnModeSchema>;

export const accountGroupSchema = z.object({
  id: uuidSchema,
  name: z.string().min(1, { error: 'Group name is required' }),
  kind: accountGroupKindSchema,
  sortOrder: z.number().int(),
});
export type AccountGroup = z.infer<typeof accountGroupSchema>;

export const accountSchema = z.object({
  id: uuidSchema,
  groupId: uuidSchema,
  name: z.string().min(1, { error: 'Account name is required' }),
  currency: z.string().min(1).default('IDR'),
  initialBalance: rupiahSchema,
  initialBalanceDate: jakartaDateSchema.nullable().optional(),
  isOnBudget: z.boolean(),
  isHidden: z.boolean(),
  sortOrder: z.number().int(),
  note: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Account = z.infer<typeof accountSchema>;

export const createAccountSchema = z.object({
  groupId: uuidSchema,
  name: z.string().trim().min(1, { error: 'Account name is required' }).max(80),
  currency: z.string().trim().min(1).max(10).default('IDR'),
  initialBalance: rupiahSchema.default(0),
  initialBalanceDate: jakartaDateSchema.nullable().optional(),
  isOnBudget: z.boolean().optional(),
  isHidden: z.boolean().default(false),
  note: z.string().max(500).default(''),
});
export type CreateAccountInput = z.infer<typeof createAccountSchema>;

export const updateAccountSchema = z.object({
  groupId: uuidSchema.optional(),
  name: z.string().trim().min(1, { error: 'Account name cannot be empty' }).max(80).optional(),
  initialBalance: rupiahSchema.optional(),
  initialBalanceDate: jakartaDateSchema.nullable().optional(),
  isOnBudget: z.boolean().optional(),
  isHidden: z.boolean().optional(),
  sortOrder: z.number().int().optional(),
  note: z.string().max(500).optional(),
});
export type UpdateAccountInput = z.infer<typeof updateAccountSchema>;

export const reorderAccountsSchema = z.object({
  orderedIds: z
    .array(uuidSchema)
    .min(1, { error: 'At least one account ID is required' })
    .max(500, { error: 'At most 500 account IDs are allowed' }),
});
export type ReorderAccountsInput = z.infer<typeof reorderAccountsSchema>;

export const reorderAccountGroupsSchema = z.object({
  orderedIds: z
    .array(uuidSchema)
    .min(1, { error: 'At least one account group ID is required' })
    .max(100, { error: 'At most 100 account group IDs are allowed' }),
});
export type ReorderAccountGroupsInput = z.infer<typeof reorderAccountGroupsSchema>;

export const categorySchema = z.object({
  id: uuidSchema,
  parentId: uuidSchema.nullable(),
  type: categoryTypeSchema,
  name: z.string().min(1),
  icon: z.string(),
  isArchived: z.boolean(),
  sortOrder: z.number().int(),
});
export type Category = z.infer<typeof categorySchema>;

export const createCategorySchema = z.object({
  parentId: uuidSchema.nullable().optional(),
  type: categoryTypeSchema,
  name: z.string().trim().min(1, { error: 'Category name is required' }).max(60),
  icon: z.string().max(40).default(''),
  sortOrder: z.number().int().optional(),
});
export type CreateCategoryInput = z.infer<typeof createCategorySchema>;

export const updateCategorySchema = z.object({
  parentId: uuidSchema.nullable().optional(),
  name: z.string().trim().min(1, { error: 'Category name cannot be empty' }).max(60).optional(),
  icon: z.string().max(40).optional(),
  isArchived: z.boolean().optional(),
  sortOrder: z.number().int().optional(),
});
export type UpdateCategoryInput = z.infer<typeof updateCategorySchema>;

export const splitLineInputSchema = z.object({
  categoryId: uuidSchema,
  amount: positiveRupiahSchema,
  note: z.string().max(500).default(''),
});
export type SplitLineInput = z.infer<typeof splitLineInputSchema>;

function validateTransactionInvariants(
  data: {
    type: TransactionType;
    accountId: string;
    toAccountId?: string | null | undefined;
    categoryId?: string | null | undefined;
    amount: number;
    feeAmount: number;
    splits?: readonly SplitLineInput[] | undefined;
  },
  ctx: z.RefinementCtx,
): void {
  if (data.type === 'transfer') {
    if (data.toAccountId === undefined || data.toAccountId === null) {
      ctx.addIssue({
        code: 'custom',
        path: ['toAccountId'],
        message: 'Destination account is required for transfers',
      });
    } else if (data.toAccountId === data.accountId) {
      ctx.addIssue({
        code: 'custom',
        path: ['toAccountId'],
        message: 'Transfer source and destination accounts must differ',
      });
    }
    if (data.splits !== undefined && data.splits.length > 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['splits'],
        message: 'Transfer transactions cannot be split',
      });
    }
    if (!Number.isSafeInteger(data.amount + data.feeAmount)) {
      ctx.addIssue({
        code: 'custom',
        path: ['feeAmount'],
        message: 'Combined amount and fee must remain a safe integer Rupiah value',
      });
    }
  } else {
    if (data.toAccountId !== undefined && data.toAccountId !== null) {
      ctx.addIssue({
        code: 'custom',
        path: ['toAccountId'],
        message: 'Only transfer transactions can specify toAccountId',
      });
    }
    if (data.feeAmount !== 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['feeAmount'],
        message: 'Only transfer transactions can carry feeAmount',
      });
    }
  }

  if (data.splits !== undefined) {
    if (data.categoryId !== undefined && data.categoryId !== null) {
      ctx.addIssue({
        code: 'custom',
        path: ['categoryId'],
        message: 'Split parent transaction must not specify a single categoryId',
      });
    }
    let splitSum = 0;
    for (const line of data.splits) {
      splitSum += line.amount;
    }
    if (splitSum !== data.amount) {
      ctx.addIssue({
        code: 'custom',
        path: ['splits'],
        message: 'Split lines must sum to the parent transaction amount',
      });
    }
  }
}

export const createTransactionSchema = z
  .object({
    type: transactionTypeSchema,
    occurredAt: z.iso.datetime({ error: 'occurredAt must be an ISO-8601 timestamp' }).optional(),
    txDate: jakartaDateSchema,
    accountId: uuidSchema,
    toAccountId: uuidSchema.nullable().optional(),
    categoryId: uuidSchema.nullable().optional(),
    amount: positiveRupiahSchema,
    feeAmount: nonNegativeRupiahSchema.default(0),
    note: z.string().max(500).default(''),
    description: z.string().max(2000).default(''),
    tags: z
      .array(z.string().trim().min(1).max(64))
      .max(50, { error: 'At most 50 tags are allowed' })
      .default([]),
    splits: z
      .array(splitLineInputSchema)
      .min(2, { error: 'Split transactions require at least 2 split lines' })
      .max(100, { error: 'At most 100 split lines are allowed' })
      .optional(),
  })
  .superRefine(validateTransactionInvariants);
export type CreateTransactionInput = z.infer<typeof createTransactionSchema>;

export const updateTransactionSchema = z
  .object({
    type: transactionTypeSchema.optional(),
    occurredAt: z.iso.datetime({ error: 'occurredAt must be an ISO-8601 timestamp' }).optional(),
    txDate: jakartaDateSchema.optional(),
    accountId: uuidSchema.optional(),
    toAccountId: uuidSchema.nullable().optional(),
    categoryId: uuidSchema.nullable().optional(),
    amount: positiveRupiahSchema.optional(),
    feeAmount: nonNegativeRupiahSchema.optional(),
    note: z.string().max(500).optional(),
    description: z.string().max(2000).optional(),
    tags: z
      .array(z.string().trim().min(1).max(64))
      .max(50, { error: 'At most 50 tags are allowed' })
      .optional(),
    splits: z
      .array(splitLineInputSchema)
      .min(2, { error: 'Split transactions require at least 2 split lines' })
      .max(100, { error: 'At most 100 split lines are allowed' })
      .nullable()
      .optional(),
  })
  .refine(
    (d) =>
      d.amount === undefined ||
      d.feeAmount === undefined ||
      Number.isSafeInteger(d.amount + d.feeAmount),
    {
      error: 'Combined amount and fee must remain a safe integer Rupiah value',
      path: ['feeAmount'],
    },
  );
export type UpdateTransactionInput = z.infer<typeof updateTransactionSchema>;

const bulkIdsSchema = z
  .array(uuidSchema)
  .min(1, { error: 'At least one transaction ID is required' })
  .max(500, { error: 'At most 500 transaction IDs are allowed per bulk action' });

export const bulkTransactionActionSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('delete'),
    ids: bulkIdsSchema,
  }),
  z.object({
    action: z.literal('update_date'),
    ids: bulkIdsSchema,
    txDate: jakartaDateSchema,
  }),
  z.object({
    action: z.literal('update_category'),
    ids: bulkIdsSchema,
    categoryId: uuidSchema,
  }),
  z.object({
    action: z.literal('update_account'),
    ids: bulkIdsSchema,
    accountId: uuidSchema,
  }),
  z.object({
    action: z.literal('update_note'),
    ids: bulkIdsSchema,
    note: z.string().max(500),
  }),
]);
export type BulkTransactionActionInput = z.infer<typeof bulkTransactionActionSchema>;

const queryNonNegativeRupiahSchema = z.preprocess((val) => {
  if (val === undefined || val === '') {
    return undefined;
  }
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!/^-?\d+$/.test(trimmed)) {
      return val;
    }
    return Number(trimmed);
  }
  return val;
}, nonNegativeRupiahSchema.optional());

export const transactionQuerySchema = z.object({
  from: jakartaDateSchema.optional(),
  to: jakartaDateSchema.optional(),
  accountId: uuidSchema.optional(),
  categoryId: uuidSchema.optional(),
  type: transactionTypeSchema.optional(),
  q: z.string().max(200).optional(),
  minAmount: queryNonNegativeRupiahSchema,
  maxAmount: queryNonNegativeRupiahSchema,
  tag: z.string().max(64).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  cursor: z.string().optional(),
});
export type TransactionQueryInput = z.infer<typeof transactionQuerySchema>;

export const setEnvelopeAssignedSchema = z.object({
  assigned: rupiahSchema,
});
export type SetEnvelopeAssignedInput = z.infer<typeof setEnvelopeAssignedSchema>;

export const envelopeTargetSchema = z.union([z.literal('READY_TO_ASSIGN'), uuidSchema]);
export type EnvelopeTarget = z.infer<typeof envelopeTargetSchema>;

export const moveMoneySchema = z
  .object({
    fromCategoryId: envelopeTargetSchema,
    toCategoryId: envelopeTargetSchema,
    amount: positiveRupiahSchema,
  })
  .refine((d) => d.fromCategoryId !== d.toCategoryId, {
    error: 'Source and destination envelopes must differ',
    path: ['toCategoryId'],
  });
export type MoveMoneyInput = z.infer<typeof moveMoneySchema>;

export const budgetTargetInputSchema = z.object({
  monthKey: z.union([z.literal('DEFAULT'), jakartaMonthSchema]),
  targetAmount: nonNegativeRupiahSchema,
});
export type BudgetTargetInput = z.infer<typeof budgetTargetInputSchema>;

export const createScheduleSchema = z
  .object({
    type: transactionTypeSchema,
    cadence: scheduleCadenceSchema,
    nextRunDate: jakartaDateSchema,
    endDate: jakartaDateSchema.nullable().optional(),
    accountId: uuidSchema,
    toAccountId: uuidSchema.nullable().optional(),
    categoryId: uuidSchema.nullable().optional(),
    amount: positiveRupiahSchema,
    feeAmount: nonNegativeRupiahSchema.default(0),
    note: z.string().max(500).default(''),
    description: z.string().max(2000).default(''),
    isActive: z.boolean().default(true),
  })
  .refine(
    (d) =>
      d.type !== 'transfer' ||
      (d.toAccountId !== undefined && d.toAccountId !== null && d.toAccountId !== d.accountId),
    {
      error: 'Transfer schedule requires distinct source and destination accounts',
      path: ['toAccountId'],
    },
  )
  .refine((d) => Number.isSafeInteger(d.amount + d.feeAmount), {
    error: 'Combined amount and fee must remain a safe integer Rupiah value',
    path: ['feeAmount'],
  });
export type CreateScheduleInput = z.infer<typeof createScheduleSchema>;

export const updateScheduleSchema = z
  .object({
    type: transactionTypeSchema.optional(),
    cadence: scheduleCadenceSchema.optional(),
    nextRunDate: jakartaDateSchema.optional(),
    endDate: jakartaDateSchema.nullable().optional(),
    accountId: uuidSchema.optional(),
    toAccountId: uuidSchema.nullable().optional(),
    categoryId: uuidSchema.nullable().optional(),
    amount: positiveRupiahSchema.optional(),
    feeAmount: nonNegativeRupiahSchema.optional(),
    note: z.string().max(500).optional(),
    description: z.string().max(2000).optional(),
    isActive: z.boolean().optional(),
  })
  .refine(
    (d) =>
      d.amount === undefined ||
      d.feeAmount === undefined ||
      Number.isSafeInteger(d.amount + d.feeAmount),
    {
      error: 'Combined amount and fee must remain a safe integer Rupiah value',
      path: ['feeAmount'],
    },
  );
export type UpdateScheduleInput = z.infer<typeof updateScheduleSchema>;

const bookmarkFieldsSchema = z.object({
  name: z.string().trim().min(1, { error: 'Bookmark name is required' }).max(80),
  type: transactionTypeSchema,
  accountId: uuidSchema,
  toAccountId: uuidSchema.nullable().optional(),
  categoryId: uuidSchema.nullable().optional(),
  amount: nonNegativeRupiahSchema.default(0),
  feeAmount: nonNegativeRupiahSchema.default(0),
  note: z.string().max(500).default(''),
  description: z.string().max(2000).default(''),
});

export const createBookmarkSchema = bookmarkFieldsSchema.refine(
  (d) => Number.isSafeInteger(d.amount + d.feeAmount),
  {
    error: 'Combined amount and fee must remain a safe integer Rupiah value',
    path: ['feeAmount'],
  },
);
export type CreateBookmarkInput = z.infer<typeof createBookmarkSchema>;

export const updateBookmarkSchema = z
  .object({
    name: z.string().trim().min(1, { error: 'Bookmark name is required' }).max(80).optional(),
    type: transactionTypeSchema.optional(),
    accountId: uuidSchema.optional(),
    toAccountId: uuidSchema.nullable().optional(),
    categoryId: uuidSchema.nullable().optional(),
    amount: nonNegativeRupiahSchema.optional(),
    feeAmount: nonNegativeRupiahSchema.optional(),
    note: z.string().max(500).optional(),
    description: z.string().max(2000).optional(),
    sortOrder: z.number().int().optional(),
  })
  .refine(
    (d) =>
      d.amount === undefined ||
      d.feeAmount === undefined ||
      Number.isSafeInteger(d.amount + d.feeAmount),
    {
      error: 'Combined amount and fee must remain a safe integer Rupiah value',
      path: ['feeAmount'],
    },
  );
export type UpdateBookmarkInput = z.infer<typeof updateBookmarkSchema>;

export const createNoteSchema = z.object({
  noteDate: jakartaDateSchema,
  title: z.string().max(120).default(''),
  body: z.string().max(10_000).default(''),
  color: z.string().max(32).default('default'),
  isPinned: z.boolean().default(false),
});
export type CreateNoteInput = z.infer<typeof createNoteSchema>;

export const updateNoteSchema = z.object({
  noteDate: jakartaDateSchema.optional(),
  title: z.string().max(120).optional(),
  body: z.string().max(10_000).optional(),
  color: z.string().max(32).optional(),
  isPinned: z.boolean().optional(),
});
export type UpdateNoteInput = z.infer<typeof updateNoteSchema>;

export const statsQuerySchema = z.object({
  mode: z.enum(['weekly', 'monthly', 'annually', 'period']),
  type: categoryTypeSchema,
  anchorDate: jakartaDateSchema.optional(),
  from: jakartaDateSchema.optional(),
  to: jakartaDateSchema.optional(),
});
export type StatsQueryInput = z.infer<typeof statsQuerySchema>;

export const filterSummaryQuerySchema = z.object({
  from: jakartaDateSchema,
  to: jakartaDateSchema,
});
export type FilterSummaryQueryInput = z.infer<typeof filterSummaryQuerySchema>;

export const appSettingsSchema = z.object({
  theme: themeSchema,
  monthStartDay: z.number().int().min(1).max(28),
  runwayBurnMode: runwayBurnModeSchema,
  transferExpenseEnabled: z.boolean(),
});
export type AppSettings = z.infer<typeof appSettingsSchema>;

export const updateSettingsSchema = appSettingsSchema.partial();
export type UpdateSettingsInput = z.infer<typeof updateSettingsSchema>;

export const apiErrorSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    details: z.unknown().optional(),
  }),
});
export type ApiErrorEnvelope = z.infer<typeof apiErrorSchema>;

/**
 * Formats a ZodError into a human-readable validation summary using Zod 4 prettifyError.
 */
export function formatValidationError(error: z.ZodError): string {
  return z.prettifyError(error);
}
