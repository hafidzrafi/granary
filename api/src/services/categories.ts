import { randomUUID } from 'node:crypto';
import type { Database } from 'node:sqlite';
import type { z } from 'zod';
import {
  type Category,
  type CategoryType,
  createCategorySchema,
  formatValidationError,
  updateCategorySchema,
} from '@granary/shared';
import { SYSTEM_TRANSFER_FEE_CATEGORY_ID } from '../db/seed.js';
import { DomainError } from './accounts.js';

export interface CategoryTreeNode extends Category {
  readonly children: readonly Category[];
}

interface CategoryDbRow {
  id: string;
  parent_id: string | null;
  type: CategoryType;
  name: string;
  icon: string;
  is_archived: number;
  sort_order: number;
}

function mapCategoryRow(row: CategoryDbRow): Category {
  return {
    id: row.id,
    parentId: row.parent_id,
    type: row.type,
    name: row.name,
    icon: row.icon,
    isArchived: row.is_archived === 1,
    sortOrder: row.sort_order,
  };
}

export class CategoriesService {
  private readonly db: Database;

  constructor(db: Database) {
    this.db = db;
  }

  listCategories(options?: {
    type?: CategoryType;
    includeArchived?: boolean;
  }): CategoryTreeNode[] {
    const includeArchived = options?.includeArchived ?? false;
    const conditions: string[] = [];
    const params: string[] = [];

    if (options?.type !== undefined) {
      conditions.push('type = ?');
      params.push(options.type);
    }
    if (!includeArchived) {
      conditions.push('is_archived = 0');
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const rows = this.db
      .prepare(
        `SELECT id, parent_id, type, name, icon, is_archived, sort_order
         FROM categories
         ${whereClause}
         ORDER BY sort_order ASC, name ASC`,
      )
      .all(...params) as unknown as CategoryDbRow[];

    const mapped = rows.map(mapCategoryRow);
    const childrenByParent = new Map<string, Category[]>();
    const roots: Category[] = [];

    for (const cat of mapped) {
      if (cat.parentId === null) {
        roots.push(cat);
      } else {
        const list = childrenByParent.get(cat.parentId);
        if (list !== undefined) {
          list.push(cat);
        } else {
          childrenByParent.set(cat.parentId, [cat]);
        }
      }
    }

    return roots.map((root) => ({
      ...root,
      children: childrenByParent.get(root.id) ?? [],
    }));
  }

  getCategory(id: string): Category {
    const row = this.db
      .prepare(
        'SELECT id, parent_id, type, name, icon, is_archived, sort_order FROM categories WHERE id = ?',
      )
      .get(id) as unknown as CategoryDbRow | undefined;

    if (row === undefined) {
      throw new DomainError('CATEGORY_NOT_FOUND', `Category not found: ${id}`, 404);
    }
    return mapCategoryRow(row);
  }

  createCategory(rawInput: z.input<typeof createCategorySchema>): Category {
    const parsed = createCategorySchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError(
        'VALIDATION_ERROR',
        formatValidationError(parsed.error),
        400,
        parsed.error.issues,
      );
    }
    const input = parsed.data;
    const parentId = input.parentId ?? null;

    if (parentId !== null) {
      this.assertValidParent(parentId, input.type);
    }

    const sortOrder =
      input.sortOrder ??
      (
        this.db
          .prepare(
            'SELECT COALESCE(MAX(sort_order), 0) AS max_order FROM categories WHERE type = ? AND parent_id IS ?',
          )
          .get(input.type, parentId) as unknown as { max_order: number }
      ).max_order + 1;

    const id = randomUUID();
    this.db
      .prepare(
        `INSERT INTO categories (id, parent_id, type, name, icon, is_archived, sort_order)
         VALUES (?, ?, ?, ?, ?, 0, ?)`,
      )
      .run(id, parentId, input.type, input.name, input.icon, sortOrder);

    return this.getCategory(id);
  }

  updateCategory(id: string, rawInput: z.input<typeof updateCategorySchema>): Category {
    const parsed = updateCategorySchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError(
        'VALIDATION_ERROR',
        formatValidationError(parsed.error),
        400,
        parsed.error.issues,
      );
    }
    const input = parsed.data;
    const existing = this.getCategory(id);

    if (id === SYSTEM_TRANSFER_FEE_CATEGORY_ID) {
      if (input.isArchived === true || input.parentId !== undefined) {
        throw new DomainError(
          'SYSTEM_CATEGORY_PROTECTED',
          'System Transfer Fee category cannot be archived or reparented',
          400,
        );
      }
    }

    const nextParentId = input.parentId === undefined ? existing.parentId : input.parentId;
    if (nextParentId !== null) {
      if (nextParentId === id) {
        throw new DomainError('CATEGORY_SELF_PARENT', 'Category cannot be its own parent', 400);
      }
      this.assertValidParent(nextParentId, existing.type);

      const childCheck = this.db
        .prepare('SELECT 1 AS has_child FROM categories WHERE parent_id = ? LIMIT 1')
        .get(id) as unknown as { has_child: number } | undefined;
      if (childCheck !== undefined) {
        throw new DomainError(
          'CATEGORY_MAX_DEPTH',
          'Category with subcategories cannot become a subcategory (maximum 2 levels)',
          400,
        );
      }
    }

    this.db
      .prepare(
        `UPDATE categories
         SET parent_id = ?, name = ?, icon = ?, is_archived = ?, sort_order = ?
         WHERE id = ?`,
      )
      .run(
        nextParentId,
        input.name ?? existing.name,
        input.icon ?? existing.icon,
        (input.isArchived ?? existing.isArchived) ? 1 : 0,
        input.sortOrder ?? existing.sortOrder,
        id,
      );

    return this.getCategory(id);
  }

  deleteCategory(id: string): void {
    if (id === SYSTEM_TRANSFER_FEE_CATEGORY_ID) {
      throw new DomainError(
        'SYSTEM_CATEGORY_PROTECTED',
        'System Transfer Fee category cannot be deleted',
        400,
      );
    }
    this.getCategory(id);

    const hasSubcategories = this.db
      .prepare('SELECT 1 AS used FROM categories WHERE parent_id = ? LIMIT 1')
      .get(id) as unknown as { used: number } | undefined;
    if (hasSubcategories !== undefined) {
      throw new DomainError(
        'CATEGORY_IN_USE',
        'Cannot delete category that still has subcategories',
        409,
      );
    }

    const checks = [
      'SELECT 1 AS used FROM transactions WHERE category_id = ? LIMIT 1',
      'SELECT 1 AS used FROM budget_envelopes WHERE category_id = ? LIMIT 1',
      'SELECT 1 AS used FROM category_budget_targets WHERE category_id = ? LIMIT 1',
      'SELECT 1 AS used FROM schedules WHERE category_id = ? LIMIT 1',
      'SELECT 1 AS used FROM bookmarks WHERE category_id = ? LIMIT 1',
    ];
    for (const sql of checks) {
      const ref = this.db.prepare(sql).get(id) as unknown as { used: number } | undefined;
      if (ref !== undefined) {
        throw new DomainError(
          'CATEGORY_IN_USE',
          'Cannot delete category referenced by financial records; archive it instead',
          409,
        );
      }
    }

    this.db.prepare('DELETE FROM categories WHERE id = ?').run(id);
  }

  private assertValidParent(parentId: string, childType: CategoryType): void {
    const parent = this.getCategory(parentId);
    if (parent.parentId !== null) {
      throw new DomainError(
        'CATEGORY_MAX_DEPTH',
        'Categories support at most 2 levels (parent and subcategory)',
        400,
      );
    }
    if (parent.type !== childType) {
      throw new DomainError(
        'CATEGORY_TYPE_MISMATCH',
        `Subcategory type (${childType}) must match parent category type (${parent.type})`,
        400,
      );
    }
  }
}

export { DomainError };
