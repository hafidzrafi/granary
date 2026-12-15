import type { Database } from 'node:sqlite';
import {
  createScheduleSchema,
  jakartaDateSchema,
  updateScheduleSchema,
} from '@granary/shared';
import { Router, type Request } from 'express';
import { z } from 'zod';
import { SchedulesService } from '../services/schedules.js';
import { parseWithSchema } from '../services/settings.js';

type TypedReq = Request<Record<string, string>, unknown, unknown>;

const runDueBodySchema = z
  .object({
    upToDate: jakartaDateSchema.optional(),
  })
  .optional();

export function createSchedulesRouter(db: Database): Router {
  const router = Router();
  const service = new SchedulesService(db);

  router.post('/run-due', (req: TypedReq, res) => {
    const parsed = parseWithSchema(runDueBodySchema, req.body);
    res.json(service.runDue(parsed?.upToDate));
  });

  router.get('/', (req: TypedReq, res) => {
    const activeOnly = req.query['activeOnly'] === 'true';
    res.json(service.list({ activeOnly }));
  });

  router.get('/:id', (req: TypedReq, res) => {
    const id = req.params['id'] ?? '';
    res.json(service.getById(id));
  });

  router.post('/', (req: TypedReq, res) => {
    const input = parseWithSchema(createScheduleSchema, req.body);
    res.status(201).json(service.create(input));
  });

  router.patch('/:id', (req: TypedReq, res) => {
    const id = req.params['id'] ?? '';
    const input = parseWithSchema(updateScheduleSchema, req.body);
    res.json(service.update(id, input));
  });

  router.delete('/:id', (req: TypedReq, res) => {
    const id = req.params['id'] ?? '';
    service.delete(id);
    res.status(204).end();
  });

  return router;
}
