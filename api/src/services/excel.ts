import { Readable } from 'node:stream';
import {
  assertSafeRupiah,
  formatDateParts,
  isValidJakartaDate,
  jakartaDate,
  jakartaDateSchema,
  jakartaNowIso,
  parseIdr,
  sumRupiah,
  type CategoryType,
  type Rupiah,
  type TransactionType,
} from '@granary/shared';
import ExcelJS from 'exceljs';
import type { Database } from 'node:sqlite';
import { withImmediateTx } from '../db/tx.js';
import { DomainError, parseWithSchema } from './settings.js';

export interface ExcelExportOptions {
  readonly from?: string;
  readonly to?: string;
}

export interface ExcelImportOptions {
  readonly dryRun: boolean;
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
  readonly amount: Rupiah;
  readonly feeAmount: Rupiah;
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

interface ExportTransactionRow {
  readonly id: string;
  readonly parent_tx_id: string | null;
  readonly is_split_parent: number;
  readonly type: TransactionType;
  readonly occurred_at: string;
  readonly tx_date: string;
  readonly account_id: string;
  readonly to_account_id: string | null;
  readonly category_id: string | null;
  readonly amount: number;
  readonly fee_amount: number;
  readonly note: string;
  readonly description: string;
}

interface AccountLookupRow {
  readonly id: string;
  readonly name: string;
  readonly is_on_budget: number;
}

interface CategoryLookupRow {
  readonly id: string;
  readonly parent_id: string | null;
  readonly type: CategoryType;
  readonly name: string;
}

interface TagLinkRow {
  readonly transaction_id: string;
  readonly name: string;
}

interface ParsedExcelRow {
  readonly rowNumber: number;
  readonly txDate: string;
  readonly occurredAt: string;
  readonly type: TransactionType;
  readonly accountId: string;
  readonly accountName: string;
  readonly toAccountId: string | null;
  readonly toAccountName: string | null;
  readonly categoryId: string | null;
  readonly categoryName: string | null;
  readonly subcategoryName: string | null;
  readonly amount: Rupiah;
  readonly feeAmount: Rupiah;
  readonly note: string;
  readonly description: string;
  readonly tags: readonly string[];
  readonly splitGroup: string | null;
  readonly parentNote: string | null;
}

interface ColumnMap {
  readonly date?: number;
  readonly occurredAt?: number;
  readonly type?: number;
  readonly account?: number;
  readonly toAccount?: number;
  readonly category?: number;
  readonly subcategory?: number;
  readonly amount?: number;
  readonly fee?: number;
  readonly note?: number;
  readonly description?: number;
  readonly tags?: number;
  readonly splitGroup?: number;
  readonly parentNote?: number;
}

const EXPORT_HEADERS = [
  'Date',
  'Occurred At',
  'Type',
  'Account',
  'To Account',
  'Category',
  'Subcategory',
  'Amount',
  'Fee',
  'Note',
  'Description',
  'Tags',
  'Split Group',
  'Parent Note',
] as const;

const HEADER_ALIASES: ReadonlyMap<string, keyof ColumnMap> = new Map([
  ['date', 'date'],
  ['tx_date', 'date'],
  ['tx date', 'date'],
  ['occurred at', 'occurredAt'],
  ['occurred_at', 'occurredAt'],
  ['type', 'type'],
  ['income/expense', 'type'],
  ['account', 'account'],
  ['from account', 'account'],
  ['to account', 'toAccount'],
  ['to_account', 'toAccount'],
  ['destination account', 'toAccount'],
  ['category', 'category'],
  ['subcategory', 'subcategory'],
  ['sub category', 'subcategory'],
  ['amount', 'amount'],
  ['idr', 'amount'],
  ['fee', 'fee'],
  ['fee amount', 'fee'],
  ['fee_amount', 'fee'],
  ['note', 'note'],
  ['description', 'description'],
  ['tags', 'tags'],
  ['split group', 'splitGroup'],
  ['split_group', 'splitGroup'],
  ['parent note', 'parentNote'],
  ['parent_note', 'parentNote'],
]);

function unwrapCellValue(value: ExcelJS.CellValue): unknown {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === 'object' && !(value instanceof Date)) {
    if ('result' in value && value.result !== undefined) {
      return value.result;
    }
    if ('richText' in value && Array.isArray(value.richText)) {
      return value.richText.map((part) => part.text).join('');
    }
    if ('text' in value && typeof value.text === 'string') {
      return value.text;
    }
  }
  return value;
}

function cellAsTrimmedString(row: ExcelJS.Row, colIndex: number | undefined): string {
  if (colIndex === undefined) {
    return '';
  }
  const raw = unwrapCellValue(row.getCell(colIndex).value);
  if (raw === null || raw === undefined) {
    return '';
  }
  if (raw instanceof Date) {
    return formatDateParts(raw.getUTCFullYear(), raw.getUTCMonth() + 1, raw.getUTCDate());
  }
  if (typeof raw === 'string') {
    return raw.trim();
  }
  if (typeof raw === 'number' || typeof raw === 'boolean') {
    return String(raw).trim();
  }
  return '';
}

function parseExcelDateCell(value: unknown): string | null {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return formatDateParts(value.getUTCFullYear(), value.getUTCMonth() + 1, value.getUTCDate());
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    const excelEpochMs = Date.UTC(1899, 11, 30);
    const utcDate = new Date(excelEpochMs + Math.round(value) * 86_400_000);
    return formatDateParts(
      utcDate.getUTCFullYear(),
      utcDate.getUTCMonth() + 1,
      utcDate.getUTCDate(),
    );
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.length === 0) {
      return null;
    }
    if (isValidJakartaDate(trimmed)) {
      return trimmed;
    }
    try {
      return jakartaDate(trimmed);
    } catch {
      return null;
    }
  }
  return null;
}

function parseExcelAmountCell(value: unknown): Rupiah | null {
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) {
      return null;
    }
    return assertSafeRupiah(value);
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.length === 0) {
      return null;
    }
    try {
      return parseIdr(trimmed);
    } catch {
      return null;
    }
  }
  return null;
}

function parseTransactionType(raw: string): TransactionType | null {
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'income') return 'income';
  if (normalized === 'expense' || normalized === 'expenses') return 'expense';
  if (normalized === 'transfer') return 'transfer';
  return null;
}

function buildColumnMap(headerRow: ExcelJS.Row): ColumnMap {
  const map: Record<keyof ColumnMap, number | undefined> = {
    date: undefined,
    occurredAt: undefined,
    type: undefined,
    account: undefined,
    toAccount: undefined,
    category: undefined,
    subcategory: undefined,
    amount: undefined,
    fee: undefined,
    note: undefined,
    description: undefined,
    tags: undefined,
    splitGroup: undefined,
    parentNote: undefined,
  };

  headerRow.eachCell({ includeEmpty: false }, (cell, colNumber) => {
    const raw = unwrapCellValue(cell.value);
    if (typeof raw !== 'string') {
      return;
    }
    const key = HEADER_ALIASES.get(raw.trim().toLowerCase());
    if (key !== undefined && map[key] === undefined) {
      map[key] = colNumber;
    }
  });

  return map;
}

function normalizeTagNames(rawTags: string): string[] {
  if (rawTags.trim().length === 0) {
    return [];
  }
  const unique = new Set<string>();
  for (const part of rawTags.split(',')) {
    const trimmed = part.trim();
    if (trimmed.length > 0) {
      unique.add(trimmed);
    }
  }
  return [...unique];
}

function isCellEmptyValue(val: unknown): boolean {
  if (val === null || val === undefined) {
    return true;
  }
  if (typeof val === 'string') {
    return val.trim().length === 0;
  }
  return false;
}

function isRowEmpty(row: ExcelJS.Row, maxCol: number): boolean {
  for (let col = 1; col <= maxCol; col++) {
    const val = unwrapCellValue(row.getCell(col).value);
    if (!isCellEmptyValue(val)) {
      return false;
    }
  }
  return true;
}

function toPreviewRow(row: ParsedExcelRow): ExcelImportPreviewRow {
  return {
    rowNumber: row.rowNumber,
    txDate: row.txDate,
    type: row.type,
    accountName: row.accountName,
    toAccountName: row.toAccountName,
    categoryName: row.categoryName,
    subcategoryName: row.subcategoryName,
    amount: row.amount,
    feeAmount: row.feeAmount,
    note: row.note,
    description: row.description,
    tags: row.tags,
    splitGroup: row.splitGroup,
    parentNote: row.parentNote,
  };
}

/**
 * Exports ledger transactions to Realbyte-compatible `.xlsx` workbooks and
 * imports `.xlsx` payloads with dry-run validation and atomic SQLite commits.
 */
export class ExcelService {
  private readonly db: Database;

  constructor(db: Database) {
    this.db = db;
  }

  async exportWorkbookBuffer(options: ExcelExportOptions = {}): Promise<Buffer> {
    const clauses: string[] = ['parent_tx_id IS NULL'];
    const params: string[] = [];

    if (options.from !== undefined) {
      const fromDate = parseWithSchema(jakartaDateSchema, options.from);
      clauses.push('tx_date >= ?');
      params.push(fromDate);
    }
    if (options.to !== undefined) {
      const toDate = parseWithSchema(jakartaDateSchema, options.to);
      clauses.push('tx_date <= ?');
      params.push(toDate);
    }
    if (options.from !== undefined && options.to !== undefined && options.from > options.to) {
      throw new DomainError('VALIDATION_ERROR', 'from date must not be after to date', 400);
    }

    const parentRows = this.db
      .prepare(
        `SELECT id, parent_tx_id, is_split_parent, type, occurred_at, tx_date,
                account_id, to_account_id, category_id, amount, fee_amount, note, description
         FROM transactions
         WHERE ${clauses.join(' AND ')}
         ORDER BY tx_date ASC, occurred_at ASC, id ASC`,
      )
      .all(...params) as unknown as ExportTransactionRow[];

    const accountRows = this.db
      .prepare('SELECT id, name, is_on_budget FROM accounts')
      .all() as unknown as AccountLookupRow[];
    const accountById = new Map<string, AccountLookupRow>();
    for (const acc of accountRows) {
      accountById.set(acc.id, acc);
    }

    const categoryRows = this.db
      .prepare('SELECT id, parent_id, type, name FROM categories')
      .all() as unknown as CategoryLookupRow[];
    const categoryById = new Map<string, CategoryLookupRow>();
    for (const cat of categoryRows) {
      categoryById.set(cat.id, cat);
    }

    const tagRows = this.db
      .prepare(
        `SELECT tt.transaction_id, t.name
         FROM transaction_tags tt
         JOIN tags t ON t.id = tt.tag_id
         ORDER BY t.name ASC`,
      )
      .all() as unknown as TagLinkRow[];
    const tagsByTxId = new Map<string, string[]>();
    for (const row of tagRows) {
      const existing = tagsByTxId.get(row.transaction_id);
      if (existing === undefined) {
        tagsByTxId.set(row.transaction_id, [row.name]);
      } else {
        existing.push(row.name);
      }
    }

    const splitChildrenStmt = this.db.prepare(
      `SELECT id, parent_tx_id, is_split_parent, type, occurred_at, tx_date,
              account_id, to_account_id, category_id, amount, fee_amount, note, description
       FROM transactions
       WHERE parent_tx_id = ?
       ORDER BY rowid ASC`,
    );

    const resolveCategoryLabels = (
      categoryId: string | null,
    ): { categoryName: string; subcategoryName: string } => {
      if (categoryId === null) {
        return { categoryName: '', subcategoryName: '' };
      }
      const cat = categoryById.get(categoryId);
      if (cat === undefined) {
        return { categoryName: '', subcategoryName: '' };
      }
      if (cat.parent_id === null) {
        return { categoryName: cat.name, subcategoryName: '' };
      }
      const parent = categoryById.get(cat.parent_id);
      return {
        categoryName: parent?.name ?? cat.name,
        subcategoryName: parent !== undefined ? cat.name : '',
      };
    };

    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'Granary';
    const sheet = workbook.addWorksheet('Transactions');

    const headerRow = sheet.addRow([...EXPORT_HEADERS]);
    headerRow.font = { bold: true };

    const addDataRow = (values: readonly (string | number)[]): void => {
      const added = sheet.addRow([...values]);
      added.getCell(8).numFmt = '#,##0';
      added.getCell(9).numFmt = '#,##0';
    };

    for (const tx of parentRows) {
      const accountName = accountById.get(tx.account_id)?.name ?? '';
      const toAccountName =
        tx.to_account_id !== null ? (accountById.get(tx.to_account_id)?.name ?? '') : '';
      const tagsLabel = (tagsByTxId.get(tx.id) ?? []).join(', ');

      if (tx.is_split_parent === 1) {
        const children = splitChildrenStmt.all(tx.id) as unknown as ExportTransactionRow[];
        if (children.length > 0) {
          for (const child of children) {
            const labels = resolveCategoryLabels(child.category_id);
            addDataRow([
              tx.tx_date,
              tx.occurred_at,
              tx.type,
              accountName,
              '',
              labels.categoryName,
              labels.subcategoryName,
              assertSafeRupiah(child.amount),
              0,
              child.note,
              tx.description,
              tagsLabel,
              tx.id,
              tx.note,
            ]);
          }
          continue;
        }
      }

      const labels = resolveCategoryLabels(tx.category_id);
      addDataRow([
        tx.tx_date,
        tx.occurred_at,
        tx.type,
        accountName,
        toAccountName,
        labels.categoryName,
        labels.subcategoryName,
        assertSafeRupiah(tx.amount),
        assertSafeRupiah(tx.fee_amount),
        tx.note,
        tx.description,
        tagsLabel,
        '',
        '',
      ]);
    }

    const rawBuffer = await workbook.xlsx.writeBuffer();
    if (Buffer.isBuffer(rawBuffer)) {
      return rawBuffer;
    }
    return Buffer.from(new Uint8Array(rawBuffer));
  }

  async importWorkbook(buffer: Buffer, options: ExcelImportOptions): Promise<ExcelImportResult> {
    if (buffer.byteLength === 0) {
      throw new DomainError('INVALID_EXCEL_FILE', 'Uploaded Excel file is empty', 400);
    }

    const workbook = new ExcelJS.Workbook();
    try {
      await workbook.xlsx.read(Readable.from(buffer));
    } catch (error: unknown) {
      throw new DomainError(
        'INVALID_EXCEL_FILE',
        error instanceof Error ? error.message : 'Unable to parse Excel workbook',
        400,
      );
    }

    const sheet = workbook.getWorksheet('Transactions') ?? workbook.worksheets[0];
    if (sheet === undefined || sheet.rowCount < 1) {
      throw new DomainError('INVALID_EXCEL_FILE', 'Workbook does not contain a readable worksheet', 400);
    }

    const columnMap = buildColumnMap(sheet.getRow(1));
    const missingColumns: string[] = [];
    if (columnMap.date === undefined) missingColumns.push('Date');
    if (columnMap.type === undefined) missingColumns.push('Type');
    if (columnMap.account === undefined) missingColumns.push('Account');
    if (columnMap.amount === undefined) missingColumns.push('Amount');
    if (missingColumns.length > 0) {
      throw new DomainError(
        'INVALID_EXCEL_HEADERS',
        `Missing required Excel columns: ${missingColumns.join(', ')}`,
        400,
        { missingColumns },
      );
    }

    const accountRows = this.db
      .prepare('SELECT id, name, is_on_budget FROM accounts')
      .all() as unknown as AccountLookupRow[];
    const accountsByName = new Map<string, AccountLookupRow[]>();
    for (const acc of accountRows) {
      const key = acc.name.trim().toLowerCase();
      const list = accountsByName.get(key);
      if (list === undefined) {
        accountsByName.set(key, [acc]);
      } else {
        list.push(acc);
      }
    }

    const categoryRows = this.db
      .prepare('SELECT id, parent_id, type, name FROM categories')
      .all() as unknown as CategoryLookupRow[];
    const topCategories = new Map<string, CategoryLookupRow>();
    const subCategories = new Map<string, CategoryLookupRow>();
    for (const cat of categoryRows) {
      if (cat.parent_id === null) {
        topCategories.set(`${cat.type}:${cat.name.trim().toLowerCase()}`, cat);
      } else {
        subCategories.set(`${cat.parent_id}:${cat.name.trim().toLowerCase()}`, cat);
      }
    }

    const resolveAccount = (name: string): { account?: AccountLookupRow; error?: string } => {
      const matches = accountsByName.get(name.trim().toLowerCase());
      if (matches === undefined || matches.length === 0) {
        return { error: `Unknown account: "${name}"` };
      }
      if (matches.length > 1) {
        return { error: `Ambiguous account name: "${name}"` };
      }
      return { account: matches[0] };
    };

    const errors: ExcelImportError[] = [];
    const parsedRows: ParsedExcelRow[] = [];
    const maxCol = sheet.columnCount;
    let totalRows = 0;

    for (let rowNumber = 2; rowNumber <= sheet.rowCount; rowNumber++) {
      const row = sheet.getRow(rowNumber);
      if (isRowEmpty(row, maxCol)) {
        continue;
      }
      totalRows += 1;

      const rawDate =
        columnMap.date !== undefined ? unwrapCellValue(row.getCell(columnMap.date).value) : null;
      const txDate = parseExcelDateCell(rawDate);
      if (txDate === null) {
        errors.push({ rowNumber, field: 'Date', message: 'Invalid or missing transaction date' });
      }

      const rawOccurredAt = cellAsTrimmedString(row, columnMap.occurredAt);
      let occurredAt =
        txDate !== null ? new Date(`${txDate}T00:00:00+07:00`).toISOString() : '';
      if (rawOccurredAt.length > 0) {
        const parsedMs = Date.parse(rawOccurredAt);
        if (!Number.isFinite(parsedMs)) {
          errors.push({ rowNumber, field: 'Occurred At', message: `Invalid timestamp: ${rawOccurredAt}` });
        } else {
          occurredAt = new Date(parsedMs).toISOString();
        }
      }

      const rawType = cellAsTrimmedString(row, columnMap.type);
      const txType = parseTransactionType(rawType);
      if (txType === null) {
        errors.push({
          rowNumber,
          field: 'Type',
          message: `Invalid transaction type: "${rawType}"`,
        });
      }

      const accountName = cellAsTrimmedString(row, columnMap.account);
      const srcResolved =
        accountName.length > 0
          ? resolveAccount(accountName)
          : { error: 'Account is required' };
      if (srcResolved.error !== undefined) {
        errors.push({ rowNumber, field: 'Account', message: srcResolved.error });
      }

      const toAccountNameRaw = cellAsTrimmedString(row, columnMap.toAccount);
      let dstAccount: AccountLookupRow | undefined;
      if (txType === 'transfer') {
        if (toAccountNameRaw.length === 0) {
          errors.push({
            rowNumber,
            field: 'To Account',
            message: 'Destination account is required for transfers',
          });
        } else {
          const dstResolved = resolveAccount(toAccountNameRaw);
          if (dstResolved.error !== undefined) {
            errors.push({ rowNumber, field: 'To Account', message: dstResolved.error });
          } else {
            dstAccount = dstResolved.account;
            if (
              srcResolved.account !== undefined &&
              dstAccount !== undefined &&
              dstAccount.id === srcResolved.account.id
            ) {
              errors.push({
                rowNumber,
                field: 'To Account',
                message: 'Transfer source and destination accounts must differ',
              });
            }
          }
        }
      } else if (toAccountNameRaw.length > 0) {
        errors.push({
          rowNumber,
          field: 'To Account',
          message: 'Only transfer rows may specify To Account',
        });
      }

      const rawAmount =
        columnMap.amount !== undefined
          ? unwrapCellValue(row.getCell(columnMap.amount).value)
          : null;
      const amount = parseExcelAmountCell(rawAmount);
      if (amount === null || amount <= 0) {
        errors.push({
          rowNumber,
          field: 'Amount',
          message: 'Amount must be a positive safe integer Rupiah value',
        });
      }

      const rawFee =
        columnMap.fee !== undefined ? unwrapCellValue(row.getCell(columnMap.fee).value) : null;
      let feeAmount: Rupiah = assertSafeRupiah(0);
      if (!isCellEmptyValue(rawFee)) {
        const parsedFee = parseExcelAmountCell(rawFee);
        if (parsedFee === null || parsedFee < 0) {
          errors.push({
            rowNumber,
            field: 'Fee',
            message: 'Fee must be a non-negative integer Rupiah value',
          });
        } else if (txType !== null && txType !== 'transfer' && parsedFee !== 0) {
          errors.push({
            rowNumber,
            field: 'Fee',
            message: 'Only transfer rows may carry a fee',
          });
        } else {
          feeAmount = parsedFee;
        }
      }

      const categoryNameRaw = cellAsTrimmedString(row, columnMap.category);
      const subcategoryNameRaw = cellAsTrimmedString(row, columnMap.subcategory);
      let categoryId: string | null = null;

      if (subcategoryNameRaw.length > 0 && categoryNameRaw.length === 0) {
        errors.push({
          rowNumber,
          field: 'Category',
          message: 'Parent category is required when subcategory is specified',
        });
      } else if (categoryNameRaw.length > 0 && txType !== null) {
        const expectedCatType: CategoryType = txType === 'transfer' ? 'expense' : txType;
        const parentCat = topCategories.get(
          `${expectedCatType}:${categoryNameRaw.toLowerCase()}`,
        );
        if (parentCat === undefined) {
          errors.push({
            rowNumber,
            field: 'Category',
            message: `Unknown ${expectedCatType} category: "${categoryNameRaw}"`,
          });
        } else if (subcategoryNameRaw.length > 0) {
          const subCat = subCategories.get(
            `${parentCat.id}:${subcategoryNameRaw.toLowerCase()}`,
          );
          if (subCat === undefined) {
            errors.push({
              rowNumber,
              field: 'Subcategory',
              message: `Unknown subcategory "${subcategoryNameRaw}" under "${parentCat.name}"`,
            });
          } else {
            categoryId = subCat.id;
          }
        } else {
          categoryId = parentCat.id;
        }
      } else if (
        txType === 'transfer' &&
        srcResolved.account !== undefined &&
        dstAccount !== undefined &&
        srcResolved.account.is_on_budget === 1 &&
        dstAccount.is_on_budget === 0
      ) {
        errors.push({
          rowNumber,
          field: 'Category',
          message: 'On-budget to off-budget transfers require an expense category',
        });
      }

      const splitGroupRaw = cellAsTrimmedString(row, columnMap.splitGroup);
      const splitGroup = splitGroupRaw.length > 0 ? splitGroupRaw : null;
      const parentNoteRaw = cellAsTrimmedString(row, columnMap.parentNote);
      const parentNote = parentNoteRaw.length > 0 ? parentNoteRaw : null;

      if (
        txDate !== null &&
        txType !== null &&
        srcResolved.account !== undefined &&
        amount !== null &&
        amount > 0
      ) {
        parsedRows.push({
          rowNumber,
          txDate,
          occurredAt,
          type: txType,
          accountId: srcResolved.account.id,
          accountName: srcResolved.account.name,
          toAccountId: dstAccount?.id ?? null,
          toAccountName: dstAccount?.name ?? null,
          categoryId,
          categoryName: categoryNameRaw.length > 0 ? categoryNameRaw : null,
          subcategoryName: subcategoryNameRaw.length > 0 ? subcategoryNameRaw : null,
          amount,
          feeAmount,
          note: cellAsTrimmedString(row, columnMap.note),
          description: cellAsTrimmedString(row, columnMap.description),
          tags: normalizeTagNames(cellAsTrimmedString(row, columnMap.tags)),
          splitGroup,
          parentNote,
        });
      }
    }

    const splitGroups = new Map<string, ParsedExcelRow[]>();
    const standaloneRows: ParsedExcelRow[] = [];

    for (const row of parsedRows) {
      if (row.splitGroup === null) {
        standaloneRows.push(row);
      } else {
        const group = splitGroups.get(row.splitGroup);
        if (group === undefined) {
          splitGroups.set(row.splitGroup, [row]);
        } else {
          group.push(row);
        }
      }
    }

    for (const [groupKey, lines] of splitGroups.entries()) {
      const firstLine = lines[0];
      if (firstLine === undefined) {
        continue;
      }
      if (lines.length < 2) {
        errors.push({
          rowNumber: firstLine.rowNumber,
          field: 'Split Group',
          message: `Split group "${groupKey}" requires at least 2 rows`,
        });
        continue;
      }
      for (const line of lines) {
        if (line.type === 'transfer') {
          errors.push({
            rowNumber: line.rowNumber,
            field: 'Type',
            message: 'Transfer transactions cannot be split',
          });
        }
        if (line.categoryId === null) {
          errors.push({
            rowNumber: line.rowNumber,
            field: 'Category',
            message: 'Every split line requires a category',
          });
        }
        if (
          line.txDate !== firstLine.txDate ||
          line.type !== firstLine.type ||
          line.accountId !== firstLine.accountId
        ) {
          errors.push({
            rowNumber: line.rowNumber,
            field: 'Split Group',
            message: `Split group "${groupKey}" lines must share Date, Type, and Account`,
          });
        }
      }
    }

    const transactionCount = standaloneRows.length + splitGroups.size;
    const preview = parsedRows.map(toPreviewRow);

    if (options.dryRun) {
      return {
        dryRun: true,
        valid: errors.length === 0,
        totalRows,
        transactionCount,
        insertedCount: 0,
        errors,
        preview,
      };
    }

    if (errors.length > 0) {
      throw new DomainError(
        'EXCEL_IMPORT_VALIDATION_FAILED',
        `Excel import failed validation with ${String(errors.length)} error(s)`,
        400,
        { errors },
      );
    }

    const now = jakartaNowIso();
    withImmediateTx(this.db, (conn) => {
      const insertTx = conn.prepare(
        `INSERT INTO transactions (
           id, parent_tx_id, is_split_parent, type, occurred_at, tx_date,
           account_id, to_account_id, category_id, amount, fee_amount,
           note, description, schedule_id, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
      );
      const findTag = conn.prepare('SELECT id FROM tags WHERE name = ?');
      const insertTag = conn.prepare('INSERT INTO tags (id, name) VALUES (?, ?)');
      const linkTag = conn.prepare(
        'INSERT OR IGNORE INTO transaction_tags (transaction_id, tag_id) VALUES (?, ?)',
      );

      const attachTags = (txId: string, tags: readonly string[]): void => {
        for (const tagName of tags) {
          const existing = findTag.get(tagName) as unknown as { id: string } | undefined;
          let tagId: string;
          if (existing !== undefined) {
            tagId = existing.id;
          } else {
            tagId = crypto.randomUUID();
            insertTag.run(tagId, tagName);
          }
          linkTag.run(txId, tagId);
        }
      };

      for (const row of standaloneRows) {
        const txId = crypto.randomUUID();
        insertTx.run(
          txId,
          null,
          0,
          row.type,
          row.occurredAt,
          row.txDate,
          row.accountId,
          row.toAccountId,
          row.categoryId,
          row.amount,
          row.feeAmount,
          row.note,
          row.description,
          now,
          now,
        );
        attachTags(txId, row.tags);
      }

      for (const lines of splitGroups.values()) {
        const firstLine = lines[0];
        if (firstLine === undefined) {
          continue;
        }
        const parentId = crypto.randomUUID();
        const totalAmount = sumRupiah(lines.map((line) => line.amount));
        const parentNote =
          lines.find((line) => line.parentNote !== null)?.parentNote ?? '';
        const mergedTags = [...new Set(lines.flatMap((line) => line.tags))];

        insertTx.run(
          parentId,
          null,
          1,
          firstLine.type,
          firstLine.occurredAt,
          firstLine.txDate,
          firstLine.accountId,
          null,
          null,
          totalAmount,
          0,
          parentNote,
          firstLine.description,
          now,
          now,
        );
        attachTags(parentId, mergedTags);

        for (const line of lines) {
          insertTx.run(
            crypto.randomUUID(),
            parentId,
            0,
            line.type,
            line.occurredAt,
            line.txDate,
            line.accountId,
            null,
            line.categoryId,
            line.amount,
            0,
            line.note,
            '',
            now,
            now,
          );
        }
      }
    });

    return {
      dryRun: false,
      valid: true,
      totalRows,
      transactionCount,
      insertedCount: transactionCount,
      errors: [],
      preview,
    };
  }
}
