import type { Database } from 'node:sqlite';
import {
  categoryTypeSchema,
  createCategorySchema,
  updateCategorySchema,
} from '@granary/shared';
import { Router, type Request } from 'express';
import { z } from 'zod';
import { CategoriesService } from '../services/categories.js';
import { parseWithSchema } from '../services/settings.js';

type TypedReq = Request<Record<string, string>, unknown, unknown>;

const listCategoriesQuerySchema = z.object({
  type: categoryTypeSchema.optional(),
  includeArchived: z.enum(['true', 'false']).optional(),
});

export function createCategoriesRouter(db: Database): Router {
  const router = Router();
  const service = new CategoriesService(db);

  router.get('/', (req: TypedReq, res) => {
    const query = parseWithSchema(listCategoriesQuerySchema, req.query);
    res.json(
      service.listCategories({
        type: query.type,
        includeArchived: query.includeArchived === 'true',
      }),
    );
  });

  router.get('/:id', (req: TypedReq, res) => {
    const id = req.params['id'] ?? '';
    res.json(service.getCategory(id));
  });

  router.post('/', (req: TypedReq, res) => {
    const input = parseWithSchema(createCategorySchema, req.body);
    res.status(201).json(service.createCategory(input));
  });

  router.patch('/:id', (req: TypedReq, res) => {
    const id = req.params['id'] ?? '';
    const input = parseWithSchema(updateCategorySchema, req.body);
    res.json(service.updateCategory(id, input));
  });

  router.delete('/:id', (req: TypedReq, res) => {
    const id = req.params['id'] ?? '';
    service.deleteCategory(id);
    res.status(204).end();
  });

  return router;
}
