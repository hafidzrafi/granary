import {
  createNoteSchema,
  jakartaDateSchema,
  jakartaMonthSchema,
  jakartaNowIso,
  monthBounds,
  updateNoteSchema,
  uuidSchema,
  type CreateNoteInput,
  type UpdateNoteInput,
} from '@granary/shared';
import type { Database } from 'node:sqlite';
import { withImmediateTx } from '../db/tx.js';
import { DomainError, parseWithSchema } from './settings.js';

interface NoteRow {
  readonly id: string;
  readonly note_date: string;
  readonly title: string;
  readonly body: string;
  readonly color: string;
  readonly is_pinned: number;
  readonly created_at: string;
  readonly updated_at: string;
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

export interface ListNotesFilter {
  readonly from?: string;
  readonly to?: string;
  readonly month?: string;
  readonly pinnedOnly?: boolean;
}

function mapNoteRow(row: NoteRow): NoteRecord {
  return {
    id: row.id,
    noteDate: row.note_date,
    title: row.title,
    body: row.body,
    color: row.color,
    isPinned: row.is_pinned === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * Manages daily financial memo notes with pinning and Jakarta calendar filtering.
 */
export class NotesService {
  private readonly db: Database;

  constructor(db: Database) {
    this.db = db;
  }

  list(filter: ListNotesFilter = {}): NoteRecord[] {
    const clauses: string[] = [];
    const params: Array<string | number> = [];

    if (filter.month !== undefined) {
      const validMonth = parseWithSchema(jakartaMonthSchema, filter.month);
      const bounds = monthBounds(validMonth);
      clauses.push('note_date >= ? AND note_date <= ?');
      params.push(bounds.startDate, bounds.endDate);
    } else {
      if (filter.from !== undefined) {
        const fromDate = parseWithSchema(jakartaDateSchema, filter.from);
        clauses.push('note_date >= ?');
        params.push(fromDate);
      }
      if (filter.to !== undefined) {
        const toDate = parseWithSchema(jakartaDateSchema, filter.to);
        clauses.push('note_date <= ?');
        params.push(toDate);
      }
      if (filter.from !== undefined && filter.to !== undefined && filter.from > filter.to) {
        throw new DomainError('VALIDATION_ERROR', 'from date must not be after to date', 400);
      }
    }

    if (filter.pinnedOnly === true) {
      clauses.push('is_pinned = 1');
    }

    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = this.db
      .prepare(
        `SELECT id, note_date, title, body, color, is_pinned, created_at, updated_at
         FROM notes
         ${whereSql}
         ORDER BY is_pinned DESC, note_date DESC, updated_at DESC, id DESC`,
      )
      .all(...params) as unknown as NoteRow[];

    return rows.map(mapNoteRow);
  }

  getById(id: string): NoteRecord {
    const validId = parseWithSchema(uuidSchema, id);
    const row = this.db
      .prepare(
        `SELECT id, note_date, title, body, color, is_pinned, created_at, updated_at
         FROM notes WHERE id = ?`,
      )
      .get(validId) as unknown as NoteRow | undefined;

    if (row === undefined) {
      throw new DomainError('NOTE_NOT_FOUND', `Note not found: ${validId}`, 404);
    }
    return mapNoteRow(row);
  }

  create(input: CreateNoteInput): NoteRecord {
    const parsed = parseWithSchema(createNoteSchema, input);
    const id = crypto.randomUUID();
    const now = jakartaNowIso();

    withImmediateTx(this.db, (conn) => {
      conn
        .prepare(
          `INSERT INTO notes (id, note_date, title, body, color, is_pinned, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          parsed.noteDate,
          parsed.title,
          parsed.body,
          parsed.color,
          parsed.isPinned ? 1 : 0,
          now,
          now,
        );
    });

    return this.getById(id);
  }

  update(id: string, input: UpdateNoteInput): NoteRecord {
    const validId = parseWithSchema(uuidSchema, id);
    const parsed = parseWithSchema(updateNoteSchema, input);
    const existing = this.getById(validId);
    const now = jakartaNowIso();

    withImmediateTx(this.db, (conn) => {
      conn
        .prepare(
          `UPDATE notes
           SET note_date = ?, title = ?, body = ?, color = ?, is_pinned = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          parsed.noteDate ?? existing.noteDate,
          parsed.title ?? existing.title,
          parsed.body ?? existing.body,
          parsed.color ?? existing.color,
          (parsed.isPinned ?? existing.isPinned) ? 1 : 0,
          now,
          validId,
        );
    });

    return this.getById(validId);
  }

  delete(id: string): void {
    const validId = parseWithSchema(uuidSchema, id);
    withImmediateTx(this.db, (conn) => {
      const res = conn.prepare('DELETE FROM notes WHERE id = ?').run(validId);
      if (res.changes === 0) {
        throw new DomainError('NOTE_NOT_FOUND', `Note not found: ${validId}`, 404);
      }
    });
  }
}
