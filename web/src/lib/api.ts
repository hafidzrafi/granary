import {
  apiErrorSchema,
  type AccountGroup,
  type AccountGroupKind,
  type AppSettings,
  type BulkTransactionActionInput,
  type BudgetTargetInput,
  type Category,
  type CategoryType,
  type FilterSummaryQueryInput,
  type MoveMoneyInput,
  type RunwayBurnMode,
  type ScheduleCadence,
  type StatsQueryInput,
  type TransactionQueryInput,
  type TransactionType,
  type UpdateSettingsInput,
  type createAccountSchema,
  type createBookmarkSchema,
  type createCategorySchema,
  type createNoteSchema,
  type createScheduleSchema,
  type createTransactionSchema,
  type updateAccountSchema,
  type updateBookmarkSchema,
  type updateCategorySchema,
  type updateNoteSchema,
  type updateScheduleSchema,
  type updateTransactionSchema,
} from '@granary/shared';

const API_BASE = '/api/v1';

/** Input type of a shared Zod schema, so callers may omit fields that carry schema defaults. */
type SchemaInput<S extends { _zod: { input: unknown } }> = S['_zod']['input'];

export interface RequestOptions {
  readonly signal?: AbortSignal;
}

type QueryParams = object;

export class ApiError extends Error {
  readonly code: string;
  readonly status: number;
  readonly details: unknown;

  constructor(code: string, message: string, status: number, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Unexpected error';
}

function buildQuery(params: QueryParams | undefined): string {
  if (params === undefined) return '';
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params as Record<string, unknown>)) {
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      search.set(key, String(value));
    }
  }
  const encoded = search.toString();
  return encoded === '' ? '' : `?${encoded}`;
}

async function toApiError(response: Response): Promise<ApiError> {
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return new ApiError('HTTP_ERROR', `Request failed with status ${String(response.status)}`, response.status);
  }
  const parsed = apiErrorSchema.safeParse(body);
  if (parsed.success) {
    const { code, message, details } = parsed.data.error;
    return new ApiError(code, message, response.status, details);
  }
  return new ApiError('HTTP_ERROR', `Request failed with status ${String(response.status)}`, response.status);
}

export const SESSION_EXPIRED_EVENT = 'granary:session-expired';

async function send(
  method: string,
  path: string,
  init: { query?: QueryParams; body?: BodyInit | null; headers?: Record<string, string>; signal?: AbortSignal },
): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}${buildQuery(init.query)}`, {
      method,
      headers: init.headers,
      body: init.body ?? null,
      signal: init.signal ?? null,
      redirect: 'manual',
    });
  } catch (error: unknown) {
    if (isAbortError(error)) throw error;
    throw new ApiError('NETWORK_ERROR', 'Cannot reach the Granary server', 0);
  }
  if (
    response.type === 'opaqueredirect' ||
    response.status === 401 ||
    response.status === 302
  ) {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(SESSION_EXPIRED_EVENT));
    }
    throw new ApiError('SESSION_EXPIRED', 'Session expired. Reload to sign in again.', 401);
  }
  if (!response.ok) {
    throw await toApiError(response);
  }
  return response;
}

async function request<T>(
  method: string,
  path: string,
  options: { query?: QueryParams; body?: unknown; signal?: AbortSignal } = {},
): Promise<T> {
  const hasBody = options.body !== undefined;
  const response = await send(method, path, {
    query: options.query,
    body: hasBody ? JSON.stringify(options.body) : null,
    headers: hasBody ? { 'Content-Type': 'application/json' } : undefined,
    signal: options.signal,
  });
  const payload: unknown = await response.json();
  return payload as T;
}

async function requestVoid(
  method: string,
  path: string,
  options: { query?: QueryParams; signal?: AbortSignal } = {},
): Promise<void> {
  await send(method, path, options);
}

/* Response shapes. Request inputs come from @granary/shared; the server defines no shared response schemas. */

export interface HealthResult {
  readonly status: string;
  readonly version: string;
  readonly db: boolean;
}

export interface AccountWithBalance {
  readonly id: string;
  readonly groupId: string;
  readonly groupName: string;
  readonly groupKind: AccountGroupKind;
  readonly name: string;
  readonly currency: string;
  readonly initialBalance: number;
  readonly initialBalanceDate: string | null;
  readonly balance: number;
  readonly isOnBudget: boolean;
  readonly isHidden: boolean;
  readonly sortOrder: number;
  readonly note: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface GroupedAccounts {
  readonly group: AccountGroup;
  readonly accounts: readonly AccountWithBalance[];
  readonly subtotal: number;
}

export interface NetWorthSummary {
  readonly assets: number;
  readonly liabilities: number;
  readonly total: number;
}

export interface AccountsListResult {
  readonly groups: readonly GroupedAccounts[];
  readonly accounts: readonly AccountWithBalance[];
  readonly summary: NetWorthSummary;
}

export interface AccountTotalStatsPoint {
  readonly month: string;
  readonly balance: number;
  readonly deposit: number;
  readonly withdrawal: number;
}

export interface AccountLedgerSplitLine {
  readonly id: string;
  readonly categoryId: string;
  readonly amount: number;
  readonly note: string;
}

export interface AccountLedgerTxRow {
  readonly id: string;
  readonly type: TransactionType;
  readonly occurredAt: string;
  readonly txDate: string;
  readonly accountId: string;
  readonly toAccountId: string | null;
  readonly categoryId: string | null;
  readonly amount: number;
  readonly feeAmount: number;
  readonly note: string;
  readonly description: string;
  readonly isSplitParent: boolean;
  readonly splits: readonly AccountLedgerSplitLine[];
}

export interface AccountLedgerPeriodItem {
  readonly period: string;
  readonly deposit: number;
  readonly withdrawal: number;
  readonly total: number;
  readonly balance: number;
}

export type AccountLedgerView = 'daily' | 'monthly' | 'annually';

export interface AccountLedgerResult {
  readonly account: AccountWithBalance;
  readonly view: AccountLedgerView;
  readonly summary: {
    readonly deposit: number;
    readonly withdrawal: number;
    readonly total: number;
    readonly balance: number;
  };
  readonly transactions: readonly AccountLedgerTxRow[];
  readonly items: readonly AccountLedgerPeriodItem[];
}

export interface CategoryTreeNode extends Category {
  readonly children: readonly Category[];
}

export type TransferClassification = 'internal' | 'outflow' | 'inflow' | 'off_budget';

export interface SplitLineDto {
  readonly id: string;
  readonly categoryId: string;
  readonly amount: number;
  readonly note: string;
}

export interface TransactionDto {
  readonly id: string;
  readonly parentTxId: string | null;
  readonly isSplitParent: boolean;
  readonly type: TransactionType;
  readonly transferKind: TransferClassification | null;
  readonly occurredAt: string;
  readonly txDate: string;
  readonly accountId: string;
  readonly toAccountId: string | null;
  readonly categoryId: string | null;
  readonly amount: number;
  readonly feeAmount: number;
  readonly note: string;
  readonly description: string;
  readonly scheduleId: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly splits: readonly SplitLineDto[];
  readonly tags: readonly string[];
}

export interface LedgerSummary {
  readonly income: number;
  readonly expenses: number;
  readonly total: number;
}

export interface TransactionListResult {
  readonly items: readonly TransactionDto[];
  readonly nextCursor: string | null;
  readonly summary: LedgerSummary;
}

export interface CalendarDayAggregate {
  readonly date: string;
  readonly income: number;
  readonly expenses: number;
  readonly total: number;
  readonly count: number;
}

export interface CalendarResult {
  readonly month: string;
  readonly summary: LedgerSummary;
  readonly days: readonly CalendarDayAggregate[];
}

export interface MonthlyWeekSummary {
  readonly weekIndex: number;
  readonly startDate: string;
  readonly endDate: string;
  readonly income: number;
  readonly expenses: number;
  readonly total: number;
}

export interface MonthlySummaryItem {
  readonly month: string;
  readonly income: number;
  readonly expenses: number;
  readonly total: number;
  readonly weeks: readonly MonthlyWeekSummary[];
}

export interface MonthlyResult {
  readonly year: string;
  readonly summary: LedgerSummary;
  readonly months: readonly MonthlySummaryItem[];
}

export interface BudgetEnvelopeItem {
  readonly categoryId: string;
  readonly name: string;
  readonly icon: string;
  readonly sortOrder: number;
  readonly isArchived: boolean;
  readonly rollover: number;
  readonly assigned: number;
  readonly activity: number;
  readonly available: number;
  readonly target: number | null;
}

export interface BudgetSummary {
  readonly month: string;
  readonly onBudgetCash: number;
  readonly readyToAssign: number;
  readonly totalAssigned: number;
  readonly totalActivity: number;
  readonly totalAvailable: number;
  readonly totalOverspending: number;
  readonly priorMonthsOverspending: number;
  readonly envelopes: readonly BudgetEnvelopeItem[];
}

export interface DailyAllowanceDetail {
  readonly month: string;
  readonly totalAvailable: number;
  readonly remainingDays: number;
  readonly dailyAllowance: number;
}

export interface FinancialRunwayResult {
  readonly mode: RunwayBurnMode;
  readonly month: string;
  readonly liquidCash: number;
  readonly burnRate: number;
  readonly runwayMonths: number | null;
  readonly runwayDays: number | null;
}

export interface BudgetMonthResult extends BudgetSummary {
  readonly ageOfMoney: number | null;
  readonly dailyAllowance: number;
  readonly dailyAllowanceDetail: DailyAllowanceDetail;
  readonly runway: FinancialRunwayResult;
}

export interface BudgetTargetRecord {
  readonly categoryId: string;
  readonly monthKey: string;
  readonly targetAmount: number;
  readonly updatedAt: string;
}

export interface CategoryBudgetTargetSummary {
  readonly categoryId: string;
  readonly categoryName: string;
  readonly defaultAmount: number | null;
  readonly overrides: Readonly<Record<string, number>>;
}

export interface ScheduleRecord {
  readonly id: string;
  readonly type: TransactionType;
  readonly cadence: ScheduleCadence;
  readonly nextRunDate: string;
  readonly endDate: string | null;
  readonly accountId: string;
  readonly toAccountId: string | null;
  readonly categoryId: string | null;
  readonly amount: number;
  readonly feeAmount: number;
  readonly note: string;
  readonly description: string;
  readonly isActive: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface RunDueSchedulesResult {
  readonly upToDate: string;
  readonly generatedCount: number;
  readonly generatedTransactionIds: readonly string[];
  readonly processedScheduleIds: readonly string[];
}

export interface BookmarkRecord {
  readonly id: string;
  readonly name: string;
  readonly type: TransactionType;
  readonly accountId: string;
  readonly toAccountId: string | null;
  readonly categoryId: string | null;
  readonly amount: number;
  readonly feeAmount: number;
  readonly note: string;
  readonly description: string;
  readonly sortOrder: number;
}

export interface NoteRecord {
  readonly id: string;
  readonly noteDate: string;
  readonly title: string;
  readonly body: string;
  readonly color: string;
  readonly isPinned: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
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

export interface StatsSubcategoryRow {
  readonly categoryId: string;
  readonly name: string;
  readonly icon: string;
  readonly amount: number;
  readonly percentage: number;
  readonly transactionCount: number;
}

export interface StatsCategoryRow {
  readonly categoryId: string | null;
  readonly name: string;
  readonly icon: string;
  readonly amount: number;
  readonly percentage: number;
  readonly transactionCount: number;
  readonly subcategories: readonly StatsSubcategoryRow[];
}

export interface StatsResult {
  readonly mode: StatsQueryInput['mode'];
  readonly type: CategoryType;
  readonly from: string;
  readonly to: string;
  readonly totalAmount: number;
  readonly totalIncome: number;
  readonly totalExpense: number;
  readonly categories: readonly StatsCategoryRow[];
}

export interface DrillDownMonthPoint {
  readonly month: string;
  readonly amount: number;
  readonly transactionCount: number;
}

export interface DrillDownTxItem {
  readonly id: string;
  readonly parentTxId: string | null;
  readonly type: TransactionType;
  readonly txDate: string;
  readonly occurredAt: string;
  readonly accountId: string;
  readonly accountName: string;
  readonly toAccountId: string | null;
  readonly toAccountName: string | null;
  readonly categoryId: string | null;
  readonly categoryName: string;
  readonly amount: number;
  readonly note: string;
  readonly description: string;
  readonly isTransferFee: boolean;
}

export interface DrillDownDayGroup {
  readonly txDate: string;
  readonly totalAmount: number;
  readonly items: readonly DrillDownTxItem[];
}

export interface CategoryDrillDownResult {
  readonly category: {
    readonly id: string;
    readonly parentId: string | null;
    readonly type: CategoryType;
    readonly name: string;
    readonly icon: string;
  };
  readonly anchorMonth: string;
  readonly from: string;
  readonly to: string;
  readonly totalAmount: number;
  readonly currentMonthAmount: number;
  readonly trend: readonly DrillDownMonthPoint[];
  readonly subcategories: readonly StatsSubcategoryRow[];
  readonly dailyFeed: readonly DrillDownDayGroup[];
}

export interface FilterRingCategory {
  readonly categoryId: string | null;
  readonly name: string;
  readonly icon: string;
  readonly amount: number;
  readonly percentage: number;
  readonly transactionCount: number;
}

export interface FilterAccountRow {
  readonly accountId: string;
  readonly accountName: string;
  readonly groupName: string;
  readonly kind: AccountGroupKind;
  readonly isOnBudget: boolean;
  readonly inflow: number;
  readonly outflow: number;
  readonly netChange: number;
  readonly volume: number;
  readonly percentage: number;
}

export interface FilterSummaryResult {
  readonly from: string;
  readonly to: string;
  readonly netCashflow: number;
  readonly income: { readonly total: number; readonly categories: readonly FilterRingCategory[] };
  readonly expenses: { readonly total: number; readonly categories: readonly FilterRingCategory[] };
  readonly accounts: {
    readonly totalVolume: number;
    readonly totalInflow: number;
    readonly totalOutflow: number;
    readonly items: readonly FilterAccountRow[];
  };
}

export interface ExcelImportError {
  readonly rowNumber: number;
  readonly field?: string;
  readonly message: string;
}

export interface ExcelImportPreviewRow {
  readonly rowNumber: number;
  readonly txDate: string;
  readonly type: TransactionType;
  readonly accountName: string;
  readonly toAccountName: string | null;
  readonly categoryName: string | null;
  readonly subcategoryName: string | null;
  readonly amount: number;
  readonly feeAmount: number;
  readonly note: string;
  readonly description: string;
  readonly tags: readonly string[];
  readonly splitGroup: string | null;
  readonly parentNote: string | null;
}

export interface ExcelImportResult {
  readonly dryRun: boolean;
  readonly valid: boolean;
  readonly totalRows: number;
  readonly transactionCount: number;
  readonly insertedCount: number;
  readonly errors: readonly ExcelImportError[];
  readonly preview: readonly ExcelImportPreviewRow[];
}

/* Request shapes. Schema defaults make fields optional on input. */

export type CreateTransactionRequest = SchemaInput<typeof createTransactionSchema>;
export type UpdateTransactionRequest = SchemaInput<typeof updateTransactionSchema>;
export type CreateAccountRequest = SchemaInput<typeof createAccountSchema>;
export type UpdateAccountRequest = SchemaInput<typeof updateAccountSchema>;
export type CreateCategoryRequest = SchemaInput<typeof createCategorySchema>;
export type UpdateCategoryRequest = SchemaInput<typeof updateCategorySchema>;
export type CreateScheduleRequest = SchemaInput<typeof createScheduleSchema>;
export type UpdateScheduleRequest = SchemaInput<typeof updateScheduleSchema>;
export type CreateBookmarkRequest = SchemaInput<typeof createBookmarkSchema>;
export type UpdateBookmarkRequest = SchemaInput<typeof updateBookmarkSchema>;
export type CreateNoteRequest = SchemaInput<typeof createNoteSchema>;
export type UpdateNoteRequest = SchemaInput<typeof updateNoteSchema>;

export type TransactionQuery = Partial<TransactionQueryInput>;

export interface AccountListQuery {
  readonly includeHidden?: boolean;
  readonly asOfDate?: string;
}

export interface AccountTotalStatsQuery {
  readonly months?: number;
  readonly asOfMonth?: string;
}

export interface AccountLedgerQuery {
  readonly view?: AccountLedgerView;
  readonly anchor?: string;
}

export interface CategoryListQuery {
  readonly type?: CategoryType;
  readonly includeArchived?: boolean;
}

export interface NoteListQuery {
  readonly from?: string;
  readonly to?: string;
  readonly month?: string;
  readonly pinnedOnly?: boolean;
}

export interface CategoryDrillDownQuery {
  readonly anchorMonth?: string;
  readonly subcategoryId?: string;
}

export interface ExportExcelQuery {
  readonly from?: string;
  readonly to?: string;
}

/**
 * Typed client for every /api/v1 route. Each method accepts an optional AbortSignal and rejects with
 * ApiError (code, message, status, details) on the server error envelope or a network failure.
 */
export const api = {
  health: (opts?: RequestOptions) => request<HealthResult>('GET', '/health', opts),

  accounts: {
    list: (query?: AccountListQuery, opts?: RequestOptions) =>
      request<AccountsListResult>('GET', '/accounts', { query, ...opts }),
    groups: (opts?: RequestOptions) => request<AccountGroup[]>('GET', '/accounts/groups', opts),
    reorderGroups: (orderedIds: readonly string[], opts?: RequestOptions) =>
      request<{ ok: boolean }>('PATCH', '/accounts/groups/reorder', { body: { orderedIds }, ...opts }),
    totalStats: (query?: AccountTotalStatsQuery, opts?: RequestOptions) =>
      request<AccountTotalStatsPoint[]>('GET', '/accounts/stats', { query, ...opts }),
    get: (id: string, opts?: RequestOptions) =>
      request<AccountWithBalance>('GET', `/accounts/${encodeURIComponent(id)}`, opts),
    create: (input: CreateAccountRequest, opts?: RequestOptions) =>
      request<AccountWithBalance>('POST', '/accounts', { body: input, ...opts }),
    update: (id: string, input: UpdateAccountRequest, opts?: RequestOptions) =>
      request<AccountWithBalance>('PATCH', `/accounts/${encodeURIComponent(id)}`, { body: input, ...opts }),
    remove: (id: string, opts?: RequestOptions) =>
      requestVoid('DELETE', `/accounts/${encodeURIComponent(id)}`, opts),
    reorder: (orderedIds: readonly string[], opts?: RequestOptions) =>
      request<{ ok: boolean }>('PATCH', '/accounts/reorder', { body: { orderedIds }, ...opts }),
    ledger: (id: string, query?: AccountLedgerQuery, opts?: RequestOptions) =>
      request<AccountLedgerResult>('GET', `/accounts/${encodeURIComponent(id)}/ledger`, { query, ...opts }),
  },

  categories: {
    list: (query?: CategoryListQuery, opts?: RequestOptions) =>
      request<CategoryTreeNode[]>('GET', '/categories', { query, ...opts }),
    get: (id: string, opts?: RequestOptions) =>
      request<Category>('GET', `/categories/${encodeURIComponent(id)}`, opts),
    create: (input: CreateCategoryRequest, opts?: RequestOptions) =>
      request<Category>('POST', '/categories', { body: input, ...opts }),
    update: (id: string, input: UpdateCategoryRequest, opts?: RequestOptions) =>
      request<Category>('PATCH', `/categories/${encodeURIComponent(id)}`, { body: input, ...opts }),
    remove: (id: string, opts?: RequestOptions) =>
      requestVoid('DELETE', `/categories/${encodeURIComponent(id)}`, opts),
  },

  transactions: {
    list: (query?: TransactionQuery, opts?: RequestOptions) =>
      request<TransactionListResult>('GET', '/transactions', { query, ...opts }),
    calendar: (month: string, opts?: RequestOptions) =>
      request<CalendarResult>('GET', '/transactions/calendar', { query: { month }, ...opts }),
    monthly: (year: string, opts?: RequestOptions) =>
      request<MonthlyResult>('GET', '/transactions/monthly', { query: { year }, ...opts }),
    get: (id: string, opts?: RequestOptions) =>
      request<TransactionDto>('GET', `/transactions/${encodeURIComponent(id)}`, opts),
    create: (input: CreateTransactionRequest, opts?: RequestOptions) =>
      request<TransactionDto>('POST', '/transactions', { body: input, ...opts }),
    update: (id: string, input: UpdateTransactionRequest, opts?: RequestOptions) =>
      request<TransactionDto>('PATCH', `/transactions/${encodeURIComponent(id)}`, { body: input, ...opts }),
    remove: (id: string, opts?: RequestOptions) =>
      requestVoid('DELETE', `/transactions/${encodeURIComponent(id)}`, opts),
    bulk: (input: BulkTransactionActionInput, opts?: RequestOptions) =>
      request<{ affected: number }>('POST', '/transactions/bulk', { body: input, ...opts }),
  },

  budget: {
    month: (month: string, opts?: RequestOptions) =>
      request<BudgetMonthResult>('GET', `/budget/${encodeURIComponent(month)}`, opts),
    setEnvelopeAssigned: (month: string, categoryId: string, assigned: number, opts?: RequestOptions) =>
      request<BudgetSummary>(
        'PUT',
        `/budget/${encodeURIComponent(month)}/envelopes/${encodeURIComponent(categoryId)}`,
        { body: { assigned }, ...opts },
      ),
    moveMoney: (month: string, input: MoveMoneyInput, opts?: RequestOptions) =>
      request<BudgetSummary>('POST', `/budget/${encodeURIComponent(month)}/move`, { body: input, ...opts }),
    listTargets: (opts?: RequestOptions) => request<BudgetTargetRecord[]>('GET', '/budget/targets', opts),
    categoryTargets: (categoryId: string, opts?: RequestOptions) =>
      request<CategoryBudgetTargetSummary>('GET', `/budget/targets/${encodeURIComponent(categoryId)}`, opts),
    upsertTarget: (categoryId: string, input: BudgetTargetInput, opts?: RequestOptions) =>
      request<BudgetTargetRecord>('PUT', `/budget/targets/${encodeURIComponent(categoryId)}`, {
        body: input,
        ...opts,
      }),
    deleteTarget: (categoryId: string, monthKey: string, opts?: RequestOptions) =>
      requestVoid(
        'DELETE',
        `/budget/targets/${encodeURIComponent(categoryId)}/${encodeURIComponent(monthKey)}`,
        opts,
      ),
  },

  schedules: {
    list: (query?: { activeOnly?: boolean }, opts?: RequestOptions) =>
      request<ScheduleRecord[]>('GET', '/schedules', { query, ...opts }),
    get: (id: string, opts?: RequestOptions) =>
      request<ScheduleRecord>('GET', `/schedules/${encodeURIComponent(id)}`, opts),
    create: (input: CreateScheduleRequest, opts?: RequestOptions) =>
      request<ScheduleRecord>('POST', '/schedules', { body: input, ...opts }),
    update: (id: string, input: UpdateScheduleRequest, opts?: RequestOptions) =>
      request<ScheduleRecord>('PATCH', `/schedules/${encodeURIComponent(id)}`, { body: input, ...opts }),
    remove: (id: string, opts?: RequestOptions) =>
      requestVoid('DELETE', `/schedules/${encodeURIComponent(id)}`, opts),
    runDue: (upToDate?: string, opts?: RequestOptions) =>
      request<RunDueSchedulesResult>('POST', '/schedules/run-due', {
        body: upToDate === undefined ? {} : { upToDate },
        ...opts,
      }),
  },

  bookmarks: {
    list: (opts?: RequestOptions) => request<BookmarkRecord[]>('GET', '/bookmarks', opts),
    get: (id: string, opts?: RequestOptions) =>
      request<BookmarkRecord>('GET', `/bookmarks/${encodeURIComponent(id)}`, opts),
    create: (input: CreateBookmarkRequest, opts?: RequestOptions) =>
      request<BookmarkRecord>('POST', '/bookmarks', { body: input, ...opts }),
    update: (id: string, input: UpdateBookmarkRequest, opts?: RequestOptions) =>
      request<BookmarkRecord>('PATCH', `/bookmarks/${encodeURIComponent(id)}`, { body: input, ...opts }),
    remove: (id: string, opts?: RequestOptions) =>
      requestVoid('DELETE', `/bookmarks/${encodeURIComponent(id)}`, opts),
    reorder: (orderedIds: readonly string[], opts?: RequestOptions) =>
      request<BookmarkRecord[]>('PATCH', '/bookmarks/reorder', { body: { orderedIds }, ...opts }),
  },

  notes: {
    list: (query?: NoteListQuery, opts?: RequestOptions) =>
      request<NoteRecord[]>('GET', '/notes', { query, ...opts }),
    get: (id: string, opts?: RequestOptions) =>
      request<NoteRecord>('GET', `/notes/${encodeURIComponent(id)}`, opts),
    create: (input: CreateNoteRequest, opts?: RequestOptions) =>
      request<NoteRecord>('POST', '/notes', { body: input, ...opts }),
    update: (id: string, input: UpdateNoteRequest, opts?: RequestOptions) =>
      request<NoteRecord>('PATCH', `/notes/${encodeURIComponent(id)}`, { body: input, ...opts }),
    remove: (id: string, opts?: RequestOptions) =>
      requestVoid('DELETE', `/notes/${encodeURIComponent(id)}`, opts),
  },

  settings: {
    get: (opts?: RequestOptions) => request<AppSettings>('GET', '/settings', opts),
    update: (input: UpdateSettingsInput, opts?: RequestOptions) =>
      request<AppSettings>('PATCH', '/settings', { body: input, ...opts }),
    transferExpenseAccounts: (opts?: RequestOptions) =>
      request<TransferExpenseAccountItem[]>('GET', '/settings/transfer-expense', opts),
    setAccountOnBudget: (accountId: string, isOnBudget: boolean, opts?: RequestOptions) =>
      request<TransferExpenseAccountItem>(
        'PUT',
        `/settings/transfer-expense/${encodeURIComponent(accountId)}`,
        { body: { isOnBudget }, ...opts },
      ),
  },

  stats: {
    get: (query: StatsQueryInput, opts?: RequestOptions) =>
      request<StatsResult>('GET', '/stats', { query, ...opts }),
    categoryDrillDown: (categoryId: string, query?: CategoryDrillDownQuery, opts?: RequestOptions) =>
      request<CategoryDrillDownResult>('GET', `/stats/category/${encodeURIComponent(categoryId)}`, {
        query,
        ...opts,
      }),
    filterSummary: (query: FilterSummaryQueryInput, opts?: RequestOptions) =>
      request<FilterSummaryResult>('GET', '/filter/summary', { query, ...opts }),
  },

  io: {
    exportExcelUrl: (query?: ExportExcelQuery): string => `${API_BASE}/export/excel${buildQuery(query)}`,
    exportExcel: async (query?: ExportExcelQuery, opts?: RequestOptions): Promise<Blob> => {
      const response = await send('GET', '/export/excel', { query, signal: opts?.signal });
      return response.blob();
    },
    importExcel: async (
      workbook: Blob,
      options: { readonly dryRun: boolean },
      opts?: RequestOptions,
    ): Promise<ExcelImportResult> => {
      const response = await send('POST', '/import/excel', {
        query: { dryRun: options.dryRun },
        body: workbook,
        headers: { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
        signal: opts?.signal,
      });
      const payload: unknown = await response.json();
      return payload as ExcelImportResult;
    },
    backupSqliteUrl: `${API_BASE}/backup/sqlite`,
    backupSqlite: async (
      opts?: RequestOptions,
    ): Promise<{ readonly blob: Blob; readonly filename: string }> => {
      const response = await send('GET', '/backup/sqlite', { signal: opts?.signal });
      const disposition = response.headers.get('content-disposition') ?? '';
      const match = /filename="([^"]+)"/.exec(disposition);
      const filename = match?.[1] ?? 'granary-backup.sqlite';
      return {
        blob: await response.blob(),
        filename,
      };
    },
  },
} as const;
