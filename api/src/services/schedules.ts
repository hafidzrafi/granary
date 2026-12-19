import {
  assertSafeRupiah,
  createScheduleSchema,
  jakartaDate,
  jakartaDateSchema,
  jakartaNowIso,
  nextCadenceDate,
  parseDateParts,
  updateScheduleSchema,
  uuidSchema,
  type CreateScheduleInput,
  type Rupiah,
  type ScheduleCadence,
  type TransactionType,
  type UpdateScheduleInput,
} from '@granary/shared';
import type { Database } from 'node:sqlite';
import { withImmediateTx } from '../db/tx.js';
import { validateEntryReferences } from './bookmarks.js';
import { DomainError, parseWithSchema } from './settings.js';

interface ScheduleRow {
  readonly id: string;
  readonly type: TransactionType;
  readonly cadence: ScheduleCadence;
  readonly next_run_date: string;
  readonly end_date: string | null;
  readonly account_id: string;
  readonly to_account_id: string | null;
  readonly category_id: string | null;
  readonly amount: number;
  readonly fee_amount: number;
  readonly note: string;
  readonly description: string;
  readonly is_active: number;
  readonly created_at: string;
  readonly updated_at: string;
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
  readonly amount: Rupiah;
  readonly feeAmount: Rupiah;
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

interface AnchorTxRow {
  readonly tx_date: string;
  readonly created_at: string;
}

const MAX_SCHEDULE_OCCURRENCES_PER_RUN = 1_000;

const MONTHLY_OR_LONGER_CADENCES: ReadonlySet<ScheduleCadence> = new Set([
  'every_month',
  'every_2_months',
  'every_3_months',
  'every_4_months',
  'every_6_months',
  'annually',
]);

function mapScheduleRow(row: ScheduleRow): ScheduleRecord {
  return {
    id: row.id,
    type: row.type,
    cadence: row.cadence,
    nextRunDate: row.next_run_date,
    endDate: row.end_date,
    accountId: row.account_id,
    toAccountId: row.to_account_id,
    categoryId: row.category_id,
    amount: assertSafeRupiah(row.amount),
    feeAmount: assertSafeRupiah(row.fee_amount),
    note: row.note,
    description: row.description,
    isActive: row.is_active === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function validateScheduleWindow(nextRunDate: string, endDate: string | null, isActive: boolean): void {
  if (isActive && endDate !== null && endDate < nextRunDate) {
    throw new DomainError(
      'VALIDATION_ERROR',
      'endDate must be on or after nextRunDate for an active schedule',
      400,
    );
  }
}

function resolveScheduleAnchorDay(conn: Database, schedule: ScheduleRow): number | undefined {
  if (!MONTHLY_OR_LONGER_CADENCES.has(schedule.cadence)) {
    return undefined;
  }

  const firstTx = conn
    .prepare(
      `SELECT tx_date, created_at FROM transactions
       WHERE schedule_id = ? AND parent_tx_id IS NULL
       ORDER BY tx_date ASC, created_at ASC LIMIT 1`,
    )
    .get(schedule.id) as unknown as AnchorTxRow | undefined;

  const latestTx = conn
    .prepare(
      `SELECT tx_date, created_at FROM transactions
       WHERE schedule_id = ? AND parent_tx_id IS NULL
       ORDER BY created_at DESC, tx_date DESC LIMIT 1`,
    )
    .get(schedule.id) as unknown as AnchorTxRow | undefined;

  // Preserve the original start day across short months unless the schedule was manually edited after its last run.
  if (firstTx !== undefined && latestTx !== undefined && schedule.updated_at <= latestTx.created_at) {
    return parseDateParts(firstTx.tx_date).day;
  }

  return parseDateParts(schedule.next_run_date).day;
}

function jakartaDateStartIso(dateStr: string): string {
  return new Date(`${dateStr}T00:00:00+07:00`).toISOString();
}

/**
 * Generates transactions for all active schedules due on or before `upToDate` inside
 * a single BEGIN IMMEDIATE transaction, advancing `next_run_date` idempotently.
 */
export function runDueSchedules(
  db: Database,
  upToDate: string = jakartaDate(),
): RunDueSchedulesResult {
  const validUpToDate = parseWithSchema(jakartaDateSchema, upToDate);
  const now = jakartaNowIso();

  return withImmediateTx(db, (conn) => {
    const dueSchedules = conn
      .prepare(
        `SELECT id, type, cadence, next_run_date, end_date, account_id, to_account_id,
                category_id, amount, fee_amount, note, description, is_active, created_at, updated_at
         FROM schedules
         WHERE is_active = 1 AND next_run_date <= ?
         ORDER BY next_run_date ASC, created_at ASC, id ASC`,
      )
      .all(validUpToDate) as unknown as ScheduleRow[];

    const existingTxStmt = conn.prepare(
      'SELECT id FROM transactions WHERE schedule_id = ? AND tx_date = ? AND parent_tx_id IS NULL LIMIT 1',
    );
    const insertTxStmt = conn.prepare(
      `INSERT INTO transactions (
         id, parent_tx_id, is_split_parent, type, occurred_at, tx_date,
         account_id, to_account_id, category_id, amount, fee_amount,
         note, description, schedule_id, created_at, updated_at
       ) VALUES (?, NULL, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const updateScheduleStmt = conn.prepare(
      'UPDATE schedules SET next_run_date = ?, is_active = ?, updated_at = ? WHERE id = ?',
    );

    const generatedTransactionIds: string[] = [];
    const processedScheduleIds: string[] = [];
    let processedOccurrences = 0;

    for (const schedule of dueSchedules) {
      if (processedOccurrences >= MAX_SCHEDULE_OCCURRENCES_PER_RUN) {
        break;
      }

      if (schedule.end_date !== null && schedule.next_run_date > schedule.end_date) {
        updateScheduleStmt.run(schedule.next_run_date, 0, now, schedule.id);
        processedScheduleIds.push(schedule.id);
        continue;
      }

      const anchorDay = resolveScheduleAnchorDay(conn, schedule);
      let cursorDate = schedule.next_run_date;

      while (
        cursorDate <= validUpToDate &&
        (schedule.end_date === null || cursorDate <= schedule.end_date) &&
        processedOccurrences < MAX_SCHEDULE_OCCURRENCES_PER_RUN
      ) {
        const duplicate = existingTxStmt.get(schedule.id, cursorDate) as unknown as
          | { id: string }
          | undefined;

        if (duplicate === undefined) {
          const txId = crypto.randomUUID();
          insertTxStmt.run(
            txId,
            schedule.type,
            jakartaDateStartIso(cursorDate),
            cursorDate,
            schedule.account_id,
            schedule.to_account_id,
            schedule.category_id,
            schedule.amount,
            schedule.fee_amount,
            schedule.note,
            schedule.description,
            schedule.id,
            now,
            now,
          );
          generatedTransactionIds.push(txId);
        }

        processedOccurrences += 1;

        const nextDate = nextCadenceDate(cursorDate, schedule.cadence, anchorDay);
        if (nextDate <= cursorDate) {
          throw new DomainError(
            'SCHEDULE_STEP_ERROR',
            `Cadence ${schedule.cadence} failed to advance past ${cursorDate}`,
            500,
          );
        }
        cursorDate = nextDate;
      }

      const stillActive =
        schedule.end_date === null || cursorDate <= schedule.end_date ? 1 : 0;
      updateScheduleStmt.run(cursorDate, stillActive, now, schedule.id);
      processedScheduleIds.push(schedule.id);
    }

    return {
      upToDate: validUpToDate,
      generatedCount: generatedTransactionIds.length,
      generatedTransactionIds,
      processedScheduleIds,
    };
  });
}

/**
 * Manages recurring transaction schedules across the 14 supported Granary cadences.
 */
export class SchedulesService {
  private readonly db: Database;

  constructor(db: Database) {
    this.db = db;
  }

  list(options: { readonly activeOnly?: boolean } = {}): ScheduleRecord[] {
    const whereSql = options.activeOnly === true ? 'WHERE is_active = 1' : '';
    const rows = this.db
      .prepare(
        `SELECT id, type, cadence, next_run_date, end_date, account_id, to_account_id,
                category_id, amount, fee_amount, note, description, is_active, created_at, updated_at
         FROM schedules
         ${whereSql}
         ORDER BY is_active DESC, next_run_date ASC, created_at ASC, id ASC`,
      )
      .all() as unknown as ScheduleRow[];

    return rows.map(mapScheduleRow);
  }

  getById(id: string): ScheduleRecord {
    const validId = parseWithSchema(uuidSchema, id);
    const row = this.db
      .prepare(
        `SELECT id, type, cadence, next_run_date, end_date, account_id, to_account_id,
                category_id, amount, fee_amount, note, description, is_active, created_at, updated_at
         FROM schedules WHERE id = ?`,
      )
      .get(validId) as unknown as ScheduleRow | undefined;

    if (row === undefined) {
      throw new DomainError('SCHEDULE_NOT_FOUND', `Schedule not found: ${validId}`, 404);
    }
    return mapScheduleRow(row);
  }

  create(input: CreateScheduleInput): ScheduleRecord {
    const parsed = parseWithSchema(createScheduleSchema, input);
    const toAccountId = parsed.toAccountId ?? null;
    const categoryId = parsed.categoryId ?? null;
    const endDate = parsed.endDate ?? null;

    validateScheduleWindow(parsed.nextRunDate, endDate, parsed.isActive);

    const id = crypto.randomUUID();
    const now = jakartaNowIso();

    withImmediateTx(this.db, (conn) => {
      validateEntryReferences(conn, {
        type: parsed.type,
        accountId: parsed.accountId,
        toAccountId,
        categoryId,
        feeAmount: parsed.feeAmount,
      });

      conn
        .prepare(
          `INSERT INTO schedules (
             id, type, cadence, next_run_date, end_date, account_id, to_account_id,
             category_id, amount, fee_amount, note, description, is_active, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          parsed.type,
          parsed.cadence,
          parsed.nextRunDate,
          endDate,
          parsed.accountId,
          toAccountId,
          categoryId,
          parsed.amount,
          parsed.feeAmount,
          parsed.note,
          parsed.description,
          parsed.isActive ? 1 : 0,
          now,
          now,
        );
    });

    return this.getById(id);
  }

  update(id: string, input: UpdateScheduleInput): ScheduleRecord {
    const validId = parseWithSchema(uuidSchema, id);
    const parsed = parseWithSchema(updateScheduleSchema, input);
    const existing = this.getById(validId);

    const nextType = parsed.type ?? existing.type;
    const nextCadence = parsed.cadence ?? existing.cadence;
    const nextRunDate = parsed.nextRunDate ?? existing.nextRunDate;
    const nextEndDate = parsed.endDate !== undefined ? parsed.endDate : existing.endDate;
    const nextAccountId = parsed.accountId ?? existing.accountId;
    const nextToAccountId =
      parsed.toAccountId !== undefined ? parsed.toAccountId : existing.toAccountId;
    const nextCategoryId =
      parsed.categoryId !== undefined ? parsed.categoryId : existing.categoryId;
    const nextAmount = parsed.amount ?? existing.amount;
    const nextFeeAmount = parsed.feeAmount ?? existing.feeAmount;
    const nextIsActive = parsed.isActive ?? existing.isActive;
    const now = jakartaNowIso();

    validateScheduleWindow(nextRunDate, nextEndDate, nextIsActive);

    withImmediateTx(this.db, (conn) => {
      validateEntryReferences(conn, {
        type: nextType,
        accountId: nextAccountId,
        toAccountId: nextToAccountId,
        categoryId: nextCategoryId,
        feeAmount: nextFeeAmount,
      });

      conn
        .prepare(
          `UPDATE schedules
           SET type = ?, cadence = ?, next_run_date = ?, end_date = ?,
               account_id = ?, to_account_id = ?, category_id = ?,
               amount = ?, fee_amount = ?, note = ?, description = ?,
               is_active = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          nextType,
          nextCadence,
          nextRunDate,
          nextEndDate,
          nextAccountId,
          nextToAccountId,
          nextCategoryId,
          nextAmount,
          nextFeeAmount,
          parsed.note ?? existing.note,
          parsed.description ?? existing.description,
          nextIsActive ? 1 : 0,
          now,
          validId,
        );
    });

    return this.getById(validId);
  }

  delete(id: string): void {
    const validId = parseWithSchema(uuidSchema, id);
    withImmediateTx(this.db, (conn) => {
      const res = conn.prepare('DELETE FROM schedules WHERE id = ?').run(validId);
      if (res.changes === 0) {
        throw new DomainError('SCHEDULE_NOT_FOUND', `Schedule not found: ${validId}`, 404);
      }
    });
  }

  runDue(upToDate?: string): RunDueSchedulesResult {
    return runDueSchedules(this.db, upToDate);
  }
}
