import type { Database } from 'node:sqlite';
import {
  filterSummaryQuerySchema,
  jakartaMonthSchema,
  statsQuerySchema,
  uuidSchema,
} from '@granary/shared';
import { Router, type Request } from 'express';
import { z } from 'zod';
import { parseWithSchema } from '../services/settings.js';
import { StatsService } from '../services/stats.js';

type TypedReq = Request<Record<string, string>, unknown, unknown>;

const drillDownQuerySchema = z.object({
  anchorMonth: jakartaMonthSchema.optional(),
  subcategoryId: uuidSchema.optional(),
});

export function createStatsRouter(db: Database): Router {
  const router = Router();
  const statsService = new StatsService(db);

  router.get('/stats', (req: TypedReq, res) => {
    const query = parseWithSchema(statsQuerySchema, req.query);
    res.json(statsService.getStats(query));
  });

  router.get('/stats/category/:categoryId', (req: TypedReq, res) => {
    const categoryId = req.params['categoryId'] ?? '';
    const query = parseWithSchema(drillDownQuerySchema, req.query);
    res.json(statsService.getCategoryDrillDown(categoryId, query));
  });

  router.get('/filter/summary', (req: TypedReq, res) => {
    const query = parseWithSchema(filterSummaryQuerySchema, req.query);
    res.json(statsService.getFilterSummary(query));
  });

  return router;
}
