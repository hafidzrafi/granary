import type { Database } from 'node:sqlite';
import {
  createNoteSchema,
  jakartaDateSchema,
  jakartaMonthSchema,
  updateNoteSchema,
} from '@granary/shared';
import { Router, type Request } from 'express';
import { z } from 'zod';
import { NotesService } from '../services/notes.js';
import { parseWithSchema } from '../services/settings.js';

type TypedReq = Request<Record<string, string>, unknown, unknown>;

const listNotesQuerySchema = z.object({
  from: jakartaDateSchema.optional(),
  to: jakartaDateSchema.optional(),
  month: jakartaMonthSchema.optional(),
  pinnedOnly: z.enum(['true', 'false']).optional(),
});

export function createNotesRouter(db: Database): Router {
  const router = Router();
  const service = new NotesService(db);

  router.get('/', (req: TypedReq, res) => {
    const query = parseWithSchema(listNotesQuerySchema, req.query);
    res.json(
      service.list({
        from: query.from,
        to: query.to,
        month: query.month,
        pinnedOnly: query.pinnedOnly === 'true',
      }),
    );
  });

  router.get('/:id', (req: TypedReq, res) => {
    const id = req.params['id'] ?? '';
    res.json(service.getById(id));
  });

  router.post('/', (req: TypedReq, res) => {
    const input = parseWithSchema(createNoteSchema, req.body);
    res.status(201).json(service.create(input));
  });

  router.patch('/:id', (req: TypedReq, res) => {
    const id = req.params['id'] ?? '';
    const input = parseWithSchema(updateNoteSchema, req.body);
    res.json(service.update(id, input));
  });

  router.delete('/:id', (req: TypedReq, res) => {
    const id = req.params['id'] ?? '';
    service.delete(id);
    res.status(204).end();
  });

  return router;
}
