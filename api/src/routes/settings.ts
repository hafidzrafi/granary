import type { Database } from 'node:sqlite';
import { updateSettingsSchema } from '@granary/shared';
import { Router, type Request } from 'express';
import { z } from 'zod';
import { parseWithSchema, SettingsService } from '../services/settings.js';

type TypedReq = Request<Record<string, string>, unknown, unknown>;

const toggleOnBudgetSchema = z.object({
  isOnBudget: z.boolean({ error: 'isOnBudget must be a boolean' }),
});

export function createSettingsRouter(db: Database): Router {
  const router = Router();
  const service = new SettingsService(db);

  router.get('/', (_req, res) => {
    res.json(service.getSettings());
  });

  router.patch('/', (req: TypedReq, res) => {
    const input = parseWithSchema(updateSettingsSchema, req.body);
    res.json(service.updateSettings(input));
  });

  router.get('/transfer-expense', (_req, res) => {
    res.json(service.listTransferExpenseAccounts());
  });

  router.put('/transfer-expense/:accountId', (req: TypedReq, res) => {
    const accountId = req.params['accountId'] ?? '';
    const input = parseWithSchema(toggleOnBudgetSchema, req.body);
    res.json(service.setAccountOnBudget(accountId, input.isOnBudget));
  });

  return router;
}
