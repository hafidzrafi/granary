import { existsSync } from 'node:fs';
import { Worker } from 'node:worker_threads';
import {
  MAX_RECORD_RUPIAH,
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
import type {
  ExcelWorkerInput,
  ExcelWorkerOutput,
  ExtractedExcelRow,
  PrimitiveCellValue,
} from './excelWorker.js';
import { DomainError, isTransferExpenseEnabled, parseWithSchema } from './settings.js';
import { classifyTransfer } from './transactions.js';

export const MAX_EXCEL_BYTES = 10 * 1024 * 1024;
export const MAX_IMPORT_ROWS = 10_000;
const EXCEL_PARSE_TIMEOUT_MS = 15_000;
const EXCEL_WORKER_MAX_OLD_GEN_MB = 256;
const FORMULA_INJECTION_RE = /^[\t\r\n ]*[=+\-@]/;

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

function neutralizeFormulaCell(value: string): string {
  if (FORMULA_INJECTION_RE.test(value)) {
    return `'${value}`;
  }
  return value;
}

function unescapeFormulaCell(value: string): string {
  if (value.startsWith("'") && FORMULA_INJECTION_RE.test(value.slice(1))) {
    return value.slice(1);
  }
  return value;
}

const MAX_ZIP_UNCOMPRESSED_BYTES = 50 * 1024 * 1024;
const MAX_CONCURRENT_EXCEL_WORKERS = 1;
let activeExcelWorkers = 0;

function hasZipMagicBytes(buffer: Buffer): boolean {
  return (
    buffer.byteLength >= 4 &&
    buffer[0] === 0x50 &&
    buffer[1] === 0x4b &&
    buffer[2] === 0x03 &&
    buffer[3] === 0x04
  );
}

/**
 * Inspects the ZIP central directory fail-closed to reject zip bombs exceeding
 * MAX_ZIP_UNCOMPRESSED_BYTES, ZIP64 headers, or malformed archives before worker parsing.
 * Actual decompression remains additionally bounded by worker heap (256 MB) and timeout (15s).
 */
function assertSafeZipUncompressedSize(buffer: Buffer): void {
  const minEocdOffset = Math.max(0, buffer.byteLength - 65_557);
  let eocdOffset = -1;
  for (let i = buffer.byteLength - 22; i >= minEocdOffset; i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      const commentLen = buffer.readUInt16LE(i + 20);
      if (i + 22 + commentLen === buffer.byteLength) {
        eocdOffset = i;
        break;
      }
    }
  }
  if (eocdOffset === -1) {
    throw new DomainError('INVALID_EXCEL_FILE', 'Unable to parse Excel workbook', 400);
  }
  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  const cdSize = buffer.readUInt32LE(eocdOffset + 12);
  const cdOffset = buffer.readUInt32LE(eocdOffset + 16);
  if (
    totalEntries === 0xffff ||
    cdSize === 0xffffffff ||
    cdOffset === 0xffffffff ||
    cdOffset + cdSize > eocdOffset
  ) {
    throw new DomainError('INVALID_EXCEL_FILE', 'Unable to parse Excel workbook', 400);
  }
  const cdEnd = cdOffset + cdSize;
  let cursor = cdOffset;
  let seenEntries = 0;
  let totalUncompressed = 0;
  while (cursor + 46 <= cdEnd) {
    if (buffer.readUInt32LE(cursor) !== 0x02014b50) {
      throw new DomainError('INVALID_EXCEL_FILE', 'Unable to parse Excel workbook', 400);
    }
    const uncompressedSize = buffer.readUInt32LE(cursor + 24);
    const nameLen = buffer.readUInt16LE(cursor + 28);
    const extraLen = buffer.readUInt16LE(cursor + 30);
    const commentLen = buffer.readUInt16LE(cursor + 32);
    if (uncompressedSize === 0xffffffff) {
      throw new DomainError('INVALID_EXCEL_FILE', 'Unable to parse Excel workbook', 400);
    }
    totalUncompressed += uncompressedSize;
    if (totalUncompressed > MAX_ZIP_UNCOMPRESSED_BYTES) {
      throw new DomainError(
        'INVALID_EXCEL_FILE',
        'Excel archive uncompressed size exceeds 50 MB limit',
        400,
      );
    }
    seenEntries += 1;
    cursor += 46 + nameLen + extraLen + commentLen;
  }
  if (seenEntries !== totalEntries) {
    throw new DomainError('INVALID_EXCEL_FILE', 'Unable to parse Excel workbook', 400);
  }
}

function resolveExcelWorkerUrl(): URL {
  const jsUrl = new URL('./excelWorker.js', import.meta.url);
  if (existsSync(jsUrl)) {
    return jsUrl;
  }
  const tsUrl = new URL('./excelWorker.ts', import.meta.url);
  if (existsSync(tsUrl)) {
    return tsUrl;
  }
  return jsUrl;
}

function parseWorkbookInWorker(buffer: Buffer): Promise<readonly ExtractedExcelRow[]> {
  if (activeExcelWorkers >= MAX_CONCURRENT_EXCEL_WORKERS) {
    return Promise.reject(
      new DomainError('TOO_MANY_REQUESTS', 'Another Excel import is currently in progress', 429),
    );
  }
  assertSafeZipUncompressedSize(buffer);
  activeExcelWorkers += 1;

  return new Promise((resolve, reject) => {
    let released = false;
    const releaseSlot = (): void => {
      if (released) {
        return;
      }
      released = true;
      activeExcelWorkers = Math.max(0, activeExcelWorkers - 1);
    };

    const workerInput: ExcelWorkerInput = {
      buffer: new Uint8Array(buffer),
      maxRows: MAX_IMPORT_ROWS,
    };

    let worker: Worker;
    try {
      worker = new Worker(resolveExcelWorkerUrl(), {
        workerData: workerInput,
        resourceLimits: {
          maxOldGenerationSizeMb: EXCEL_WORKER_MAX_OLD_GEN_MB,
        },
      });
    } catch {
      releaseSlot();
      reject(new DomainError('INVALID_EXCEL_FILE', 'Failed to start Excel parser worker', 500));
      return;
    }

    worker.once('exit', releaseSlot);

    let settled = false;

    const cleanup = (): Promise<void> => {
      clearTimeout(timer);
      return worker.terminate().then(
        () => {
          releaseSlot();
        },
        () => {
          releaseSlot();
        },
      );
    };

    const settleResolve = (rows: readonly ExtractedExcelRow[]): void => {
      if (settled) {
        return;
      }
      settled = true;
      void cleanup().finally(() => {
        resolve(rows);
      });
    };

    const settleReject = (err: DomainError): void => {
      if (settled) {
        return;
      }
      settled = true;
      void cleanup().finally(() => {
        reject(err);
      });
    };

    const timer = setTimeout(() => {
      settleReject(new DomainError('INVALID_EXCEL_FILE', 'Excel workbook parsing timed out', 400));
    }, EXCEL_PARSE_TIMEOUT_MS);

    worker.on('message', (msg: ExcelWorkerOutput) => {
      if (msg.ok) {
        settleResolve(msg.rows);
        return;
      }
      if (msg.errorCode === 'INVALID_EXCEL_HEADERS') {
        const missing = msg.missingColumns ?? [];
        settleReject(
          new DomainError(
            'INVALID_EXCEL_HEADERS',
            `Missing required Excel columns: ${missing.join(', ')}`,
            400,
            { missingColumns: missing },
          ),
        );
        return;
      }
      if (msg.errorCode === 'EXCEL_ROW_LIMIT_EXCEEDED') {
        settleReject(
          new DomainError(
            'EXCEL_ROW_LIMIT_EXCEEDED',
            `Excel import exceeds maximum of ${String(MAX_IMPORT_ROWS)} rows`,
            400,
          ),
        );
        return;
      }
      settleReject(new DomainError('INVALID_EXCEL_FILE', 'Unable to parse Excel workbook', 400));
    });

    worker.on('error', () => {
      settleReject(new DomainError('INVALID_EXCEL_FILE', 'Unable to parse Excel workbook', 400));
    });

    worker.on('exit', () => {
      settleReject(new DomainError('INVALID_EXCEL_FILE', 'Unable to parse Excel workbook', 400));
    });
  });
}

function primitiveAsTrimmedString(raw: PrimitiveCellValue, unescapeFormula = false): string {
  if (raw === null) {
    return '';
  }
  if (raw instanceof Date) {
    return formatDateParts(raw.getUTCFullYear(), raw.getUTCMonth() + 1, raw.getUTCDate());
  }
  if (typeof raw === 'string') {
    const text = unescapeFormula ? unescapeFormulaCell(raw) : raw;
    return text.trim();
  }
  if (typeof raw === 'number' || typeof raw === 'boolean') {
    return String(raw).trim();
  }
  return '';
}

function parseExcelDateCell(value: PrimitiveCellValue): string | null {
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

function parseExcelAmountCell(value: PrimitiveCellValue): Rupiah | null {
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || Math.abs(value) > MAX_RECORD_RUPIAH) {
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
      const parsed = parseIdr(trimmed);
      if (Math.abs(parsed) > MAX_RECORD_RUPIAH) {
        return null;
      }
      return parsed;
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

function isCellEmptyValue(val: PrimitiveCellValue): boolean {
  if (val === null) {
    return true;
  }
  if (typeof val === 'string') {
    return val.trim().length === 0;
  }
  return false;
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
 * Exports ledger transactions to Granary `.xlsx` workbooks and
 * imports `.xlsx` payloads with isolated parsing, dry-run validation, and atomic SQLite commits.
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
      const safeValues = values.map((val) =>
        typeof val === 'string' ? neutralizeFormulaCell(val) : val,
      );
      const added = sheet.addRow(safeValues);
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
    if (buffer.byteLength > MAX_EXCEL_BYTES) {
      throw new DomainError('PAYLOAD_TOO_LARGE', 'Uploaded Excel file exceeds 10 MB limit', 413);
    }
    if (!hasZipMagicBytes(buffer)) {
      throw new DomainError('INVALID_EXCEL_FILE', 'Uploaded file is not a valid .xlsx workbook', 400);
    }

    const extractedRows = await parseWorkbookInWorker(buffer);
    const transferExpenseEnabled = isTransferExpenseEnabled(this.db);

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
    const totalRows = extractedRows.length;

    for (const row of extractedRows) {
      const { rowNumber } = row;

      const txDate = parseExcelDateCell(row.date);
      if (txDate === null) {
        errors.push({ rowNumber, field: 'Date', message: 'Invalid or missing transaction date' });
      }

      const rawOccurredAt = primitiveAsTrimmedString(row.occurredAt, true);
      let occurredAt =
        txDate !== null ? new Date(`${txDate}T00:00:00+07:00`).toISOString() : '';
      if (rawOccurredAt.length > 0) {
        const parsedMs = Date.parse(rawOccurredAt);
        if (!Number.isFinite(parsedMs)) {
          errors.push({
            rowNumber,
            field: 'Occurred At',
            message: `Invalid timestamp: ${rawOccurredAt}`,
          });
        } else {
          occurredAt = new Date(parsedMs).toISOString();
        }
      }

      const rawType = primitiveAsTrimmedString(row.type, true);
      const txType = parseTransactionType(rawType);
      if (txType === null) {
        errors.push({
          rowNumber,
          field: 'Type',
          message: `Invalid transaction type: "${rawType}"`,
        });
      }

      const accountName = primitiveAsTrimmedString(row.account, true);
      const srcResolved =
        accountName.length > 0
          ? resolveAccount(accountName)
          : { error: 'Account is required' };
      if (srcResolved.error !== undefined) {
        errors.push({ rowNumber, field: 'Account', message: srcResolved.error });
      }

      const toAccountNameRaw = primitiveAsTrimmedString(row.toAccount, true);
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

      const amount = parseExcelAmountCell(row.amount);
      if (amount === null || amount <= 0) {
        errors.push({
          rowNumber,
          field: 'Amount',
          message: 'Amount must be a positive safe integer Rupiah value',
        });
      }

      let feeAmount: Rupiah = assertSafeRupiah(0);
      if (!isCellEmptyValue(row.fee)) {
        const parsedFee = parseExcelAmountCell(row.fee);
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

      if (amount !== null && !Number.isSafeInteger(amount + feeAmount)) {
        errors.push({
          rowNumber,
          field: 'Fee',
          message: 'Combined amount and fee must remain a safe integer Rupiah value',
        });
      }

      const categoryNameRaw = primitiveAsTrimmedString(row.category, true);
      const subcategoryNameRaw = primitiveAsTrimmedString(row.subcategory, true);
      let categoryId: string | null = null;

      const resolveCategoryForType = (expectedCatType: CategoryType): string | null => {
        const parentCat = topCategories.get(
          `${expectedCatType}:${categoryNameRaw.toLowerCase()}`,
        );
        if (parentCat === undefined) {
          errors.push({
            rowNumber,
            field: 'Category',
            message: `Unknown ${expectedCatType} category: "${categoryNameRaw}"`,
          });
          return null;
        }
        if (subcategoryNameRaw.length > 0) {
          const subCat = subCategories.get(
            `${parentCat.id}:${subcategoryNameRaw.toLowerCase()}`,
          );
          if (subCat === undefined) {
            errors.push({
              rowNumber,
              field: 'Subcategory',
              message: `Unknown subcategory "${subcategoryNameRaw}" under "${parentCat.name}"`,
            });
            return null;
          }
          return subCat.id;
        }
        return parentCat.id;
      };

      if (subcategoryNameRaw.length > 0 && categoryNameRaw.length === 0) {
        errors.push({
          rowNumber,
          field: 'Category',
          message: 'Parent category is required when subcategory is specified',
        });
      } else if (txType === 'transfer') {
        if (srcResolved.account !== undefined && dstAccount !== undefined) {
          const transferKind = classifyTransfer(
            srcResolved.account.is_on_budget === 1,
            dstAccount.is_on_budget === 1,
            transferExpenseEnabled,
          );
          if (transferKind === 'outflow') {
            if (categoryNameRaw.length === 0) {
              errors.push({
                rowNumber,
                field: 'Category',
                message: 'On-budget to off-budget transfers require an expense category',
              });
            } else {
              categoryId = resolveCategoryForType('expense');
            }
          } else if (transferKind === 'inflow') {
            if (categoryNameRaw.length > 0) {
              categoryId = resolveCategoryForType('income');
            }
          } else if (categoryNameRaw.length > 0) {
            errors.push({
              rowNumber,
              field: 'Category',
              message: 'Internal and off-budget transfers cannot have a category',
            });
          }
        }
      } else if (categoryNameRaw.length > 0 && txType !== null) {
        categoryId = resolveCategoryForType(txType);
      }

      const note = primitiveAsTrimmedString(row.note, true);
      if (note.length > 500) {
        errors.push({
          rowNumber,
          field: 'Note',
          message: 'Note must be at most 500 characters',
        });
      }

      const description = primitiveAsTrimmedString(row.description, true);
      if (description.length > 2000) {
        errors.push({
          rowNumber,
          field: 'Description',
          message: 'Description must be at most 2000 characters',
        });
      }

      const tags = normalizeTagNames(primitiveAsTrimmedString(row.tags, true));
      if (tags.length > 50) {
        errors.push({
          rowNumber,
          field: 'Tags',
          message: 'At most 50 tags are allowed',
        });
      }
      if (tags.some((tag) => tag.length > 64)) {
        errors.push({
          rowNumber,
          field: 'Tags',
          message: 'Each tag must be at most 64 characters',
        });
      }

      const splitGroupRaw = primitiveAsTrimmedString(row.splitGroup, true);
      const splitGroup = splitGroupRaw.length > 0 ? splitGroupRaw : null;
      const parentNoteRaw = primitiveAsTrimmedString(row.parentNote, true);
      const parentNote = parentNoteRaw.length > 0 ? parentNoteRaw : null;
      if (parentNote !== null && parentNote.length > 500) {
        errors.push({
          rowNumber,
          field: 'Parent Note',
          message: 'Parent Note must be at most 500 characters',
        });
      }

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
          note,
          description,
          tags,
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
      if (lines.length > 100) {
        errors.push({
          rowNumber: firstLine.rowNumber,
          field: 'Split Group',
          message: `Split group "${groupKey}" exceeds maximum of 100 split lines`,
        });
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
      try {
        const totalAmount = sumRupiah(lines.map((line) => line.amount));
        if (totalAmount > MAX_RECORD_RUPIAH) {
          errors.push({
            rowNumber: firstLine.rowNumber,
            field: 'Amount',
            message: `Split group "${groupKey}" total exceeds maximum Rupiah limit`,
          });
        }
      } catch {
        errors.push({
          rowNumber: firstLine.rowNumber,
          field: 'Amount',
          message: `Split group "${groupKey}" total exceeds safe integer Rupiah range`,
        });
      }
      const mergedTags = new Set(lines.flatMap((line) => line.tags));
      if (mergedTags.size > 50) {
        errors.push({
          rowNumber: firstLine.rowNumber,
          field: 'Tags',
          message: `Split group "${groupKey}" exceeds maximum of 50 merged tags`,
        });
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
