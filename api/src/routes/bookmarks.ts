import type { Database } from 'node:sqlite';
import {
  createBookmarkSchema,
  updateBookmarkSchema,
  uuidSchema,
} from '@granary/shared';
import { Router, type Request } from 'express';
import { z } from 'zod';
import { BookmarksService } from '../services/bookmarks.js';
import { parseWithSchema } from '../services/settings.js';

type TypedReq = Request<Record<string, string>, unknown, unknown>;

const reorderBookmarksSchema = z.object({
  orderedIds: z.array(uuidSchema).min(1, { error: 'At least one bookmark ID is required' }),
});

export function createBookmarksRouter(db: Database): Router {
  const router = Router();
  const service = new BookmarksService(db);

  router.patch('/reorder', (req: TypedReq, res) => {
    const input = parseWithSchema(reorderBookmarksSchema, req.body);
    res.json(service.reorder(input.orderedIds));
  });

  router.get('/', (_req, res) => {
    res.json(service.list());
  });

  router.get('/:id', (req: TypedReq, res) => {
    const id = req.params['id'] ?? '';
    res.json(service.getById(id));
  });

  router.post('/', (req: TypedReq, res) => {
    const input = parseWithSchema(createBookmarkSchema, req.body);
    res.status(201).json(service.create(input));
  });

  router.patch('/:id', (req: TypedReq, res) => {
    const id = req.params['id'] ?? '';
    const input = parseWithSchema(updateBookmarkSchema, req.body);
    res.json(service.update(id, input));
  });

  router.delete('/:id', (req: TypedReq, res) => {
    const id = req.params['id'] ?? '';
    service.delete(id);
    res.status(204).end();
  });

  return router;
}
