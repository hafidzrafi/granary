import type { Database } from 'node:sqlite';
import {
  createAccountSchema,
  reorderAccountGroupsSchema,
  reorderAccountsSchema,
  updateAccountSchema,
} from '@granary/shared';
import { Router, type Request } from 'express';
import { z } from 'zod';
import { AccountsService } from '../services/accounts.js';
import { parseWithSchema } from '../services/settings.js';

type TypedReq = Request<Record<string, string>, unknown, unknown>;

const ledgerQuerySchema = z.object({
  view: z.enum(['daily', 'monthly', 'annually']).default('daily'),
  anchor: z.string().optional(),
});

const totalStatsQuerySchema = z.object({
  months: z.coerce.number().int().min(1).max(24).default(6),
  asOfMonth: z.string().optional(),
});

export function createAccountsRouter(db: Database): Router {
  const router = Router();
  const service = new AccountsService(db);

  router.get('/groups', (_req, res) => {
    res.json(service.listGroups());
  });

  router.patch('/groups/reorder', (req: TypedReq, res) => {
    const input = parseWithSchema(reorderAccountGroupsSchema, req.body);
    service.reorderAccountGroups(input);
    res.json({ ok: true });
  });

  router.get('/stats', (req: TypedReq, res) => {
    const query = parseWithSchema(totalStatsQuerySchema, req.query);
    res.json(service.getTotalStats(query.months, query.asOfMonth));
  });

  router.patch('/reorder', (req: TypedReq, res) => {
    const input = parseWithSchema(reorderAccountsSchema, req.body);
    service.reorderAccounts(input);
    res.json({ ok: true });
  });

  router.get('/', (req: TypedReq, res) => {
    const includeHidden = req.query['includeHidden'] === 'true';
    const asOfDate =
      typeof req.query['asOfDate'] === 'string' ? req.query['asOfDate'] : undefined;
    res.json(service.listAccounts({ includeHidden, asOfDate }));
  });

  router.post('/', (req: TypedReq, res) => {
    const input = parseWithSchema(createAccountSchema, req.body);
    res.status(201).json(service.createAccount(input));
  });

  router.get('/:id', (req: TypedReq, res) => {
    const id = req.params['id'] ?? '';
    const asOfDate =
      typeof req.query['asOfDate'] === 'string' ? req.query['asOfDate'] : undefined;
    res.json(service.getAccount(id, asOfDate));
  });

  router.patch('/:id', (req: TypedReq, res) => {
    const id = req.params['id'] ?? '';
    const input = parseWithSchema(updateAccountSchema, req.body);
    res.json(service.updateAccount(id, input));
  });

  router.delete('/:id', (req: TypedReq, res) => {
    const id = req.params['id'] ?? '';
    service.deleteAccount(id);
    res.status(204).end();
  });

  router.get('/:id/ledger', (req: TypedReq, res) => {
    const id = req.params['id'] ?? '';
    const query = parseWithSchema(ledgerQuerySchema, req.query);
    res.json(service.getAccountLedger(id, { view: query.view, anchor: query.anchor }));
  });

  return router;
}
