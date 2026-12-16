import { Readable } from 'node:stream';
import { parentPort, workerData } from 'node:worker_threads';
import ExcelJS from 'exceljs';

export type PrimitiveCellValue = string | number | boolean | Date | null;

export interface ExtractedExcelRow {
  readonly rowNumber: number;
  readonly date: PrimitiveCellValue;
  readonly occurredAt: PrimitiveCellValue;
  readonly type: PrimitiveCellValue;
  readonly account: PrimitiveCellValue;
  readonly toAccount: PrimitiveCellValue;
  readonly category: PrimitiveCellValue;
  readonly subcategory: PrimitiveCellValue;
  readonly amount: PrimitiveCellValue;
  readonly fee: PrimitiveCellValue;
  readonly note: PrimitiveCellValue;
  readonly description: PrimitiveCellValue;
  readonly tags: PrimitiveCellValue;
  readonly splitGroup: PrimitiveCellValue;
  readonly parentNote: PrimitiveCellValue;
}

export interface ExcelWorkerInput {
  readonly buffer: Uint8Array;
  readonly maxRows: number;
}

export type ExcelWorkerOutput =
  | {
      readonly ok: true;
      readonly rows: readonly ExtractedExcelRow[];
    }
  | {
      readonly ok: false;
      readonly errorCode:
        | 'INVALID_EXCEL_FILE'
        | 'INVALID_EXCEL_HEADERS'
        | 'EXCEL_ROW_LIMIT_EXCEEDED';
      readonly missingColumns?: readonly string[];
    };

interface ColumnMap {
  date?: number;
  occurredAt?: number;
  type?: number;
  account?: number;
  toAccount?: number;
  category?: number;
  subcategory?: number;
  amount?: number;
  fee?: number;
  note?: number;
  description?: number;
  tags?: number;
  splitGroup?: number;
  parentNote?: number;
}

const MAX_HEADER_CELLS = 256;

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

function unwrapCellValue(value: ExcelJS.CellValue): PrimitiveCellValue {
  if (value === null || value === undefined) {
    return null;
  }
  if (value instanceof Date) {
    return value;
  }
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'object') {
    if ('result' in value && value.result !== undefined) {
      return unwrapCellValue(value.result);
    }
    if ('richText' in value && Array.isArray(value.richText)) {
      return value.richText.map((part) => part.text).join('');
    }
    if ('text' in value && typeof value.text === 'string') {
      return value.text;
    }
  }
  return null;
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

function buildColumnMap(headerRow: ExcelJS.Row): ColumnMap {
  const map: ColumnMap = {};
  let inspected = 0;

  headerRow.eachCell({ includeEmpty: false }, (cell, colNumber) => {
    if (inspected >= MAX_HEADER_CELLS) {
      return;
    }
    inspected += 1;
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

function readMappedCell(row: ExcelJS.Row, colIndex: number | undefined): PrimitiveCellValue {
  if (colIndex === undefined) {
    return null;
  }
  return unwrapCellValue(row.getCell(colIndex).value);
}

async function runWorker(): Promise<void> {
  const port = parentPort;
  if (port === null) {
    return;
  }

  try {
    const input = workerData as ExcelWorkerInput;
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.read(Readable.from(Buffer.from(input.buffer)));

    const sheet = workbook.getWorksheet('Transactions') ?? workbook.worksheets[0];
    if (sheet === undefined) {
      port.postMessage({ ok: false, errorCode: 'INVALID_EXCEL_FILE' } satisfies ExcelWorkerOutput);
      return;
    }

    let headerRow: ExcelJS.Row | undefined;
    sheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
      if (rowNumber === 1) {
        headerRow = row;
      }
    });

    if (headerRow === undefined) {
      port.postMessage({ ok: false, errorCode: 'INVALID_EXCEL_FILE' } satisfies ExcelWorkerOutput);
      return;
    }

    const columnMap = buildColumnMap(headerRow);
    const missingColumns: string[] = [];
    if (columnMap.date === undefined) missingColumns.push('Date');
    if (columnMap.type === undefined) missingColumns.push('Type');
    if (columnMap.account === undefined) missingColumns.push('Account');
    if (columnMap.amount === undefined) missingColumns.push('Amount');

    if (missingColumns.length > 0) {
      port.postMessage({
        ok: false,
        errorCode: 'INVALID_EXCEL_HEADERS',
        missingColumns,
      } satisfies ExcelWorkerOutput);
      return;
    }

    const rows: ExtractedExcelRow[] = [];
    const scanState = { exceeded: false };

    sheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
      if (rowNumber <= 1 || scanState.exceeded) {
        return;
      }

      const extracted: ExtractedExcelRow = {
        rowNumber,
        date: readMappedCell(row, columnMap.date),
        occurredAt: readMappedCell(row, columnMap.occurredAt),
        type: readMappedCell(row, columnMap.type),
        account: readMappedCell(row, columnMap.account),
        toAccount: readMappedCell(row, columnMap.toAccount),
        category: readMappedCell(row, columnMap.category),
        subcategory: readMappedCell(row, columnMap.subcategory),
        amount: readMappedCell(row, columnMap.amount),
        fee: readMappedCell(row, columnMap.fee),
        note: readMappedCell(row, columnMap.note),
        description: readMappedCell(row, columnMap.description),
        tags: readMappedCell(row, columnMap.tags),
        splitGroup: readMappedCell(row, columnMap.splitGroup),
        parentNote: readMappedCell(row, columnMap.parentNote),
      };

      const allEmpty =
        isCellEmptyValue(extracted.date) &&
        isCellEmptyValue(extracted.occurredAt) &&
        isCellEmptyValue(extracted.type) &&
        isCellEmptyValue(extracted.account) &&
        isCellEmptyValue(extracted.toAccount) &&
        isCellEmptyValue(extracted.category) &&
        isCellEmptyValue(extracted.subcategory) &&
        isCellEmptyValue(extracted.amount) &&
        isCellEmptyValue(extracted.fee) &&
        isCellEmptyValue(extracted.note) &&
        isCellEmptyValue(extracted.description) &&
        isCellEmptyValue(extracted.tags) &&
        isCellEmptyValue(extracted.splitGroup) &&
        isCellEmptyValue(extracted.parentNote);

      if (allEmpty) {
        return;
      }

      if (rows.length >= input.maxRows) {
        scanState.exceeded = true;
        return;
      }

      rows.push(extracted);
    });

    if (scanState.exceeded) {
      port.postMessage({
        ok: false,
        errorCode: 'EXCEL_ROW_LIMIT_EXCEEDED',
      } satisfies ExcelWorkerOutput);
      return;
    }

    port.postMessage({ ok: true, rows } satisfies ExcelWorkerOutput);
  } catch {
    port.postMessage({ ok: false, errorCode: 'INVALID_EXCEL_FILE' } satisfies ExcelWorkerOutput);
  }
}

void runWorker();
