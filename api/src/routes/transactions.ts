import type { Database } from 'node:sqlite';
import {
  bulkTransactionActionSchema,
  createTransactionSchema,
  jakartaMonth,
  jakartaMonthSchema,
  transactionQuerySchema,
  updateTransactionSchema,
} from '@granary/shared';
import { Router, type Request } from 'express';
import { z } from 'zod';
import { parseWithSchema } from '../services/settings.js';
import { TransactionsService } from '../services/transactions.js';

type TypedReq = Request<Record<string, string>, unknown, unknown>;

const calendarQuerySchema = z.object({
  month: jakartaMonthSchema.default(() => jakartaMonth()),
});

const monthlyQuerySchema = z.object({
  year: z
    .string()
    .regex(/^\d{4}$/, { error: 'Year must be YYYY' })
    .default(() => jakartaMonth().slice(0, 4)),
});

export function createTransactionsRouter(db: Database): Router {
  const router = Router();
  const service = new TransactionsService(db);

  router.get('/calendar', (req: TypedReq, res) => {
    const query = parseWithSchema(calendarQuerySchema, req.query);
    res.json(service.getCalendar(query.month));
  });

  router.get('/monthly', (req: TypedReq, res) => {
    const query = parseWithSchema(monthlyQuerySchema, req.query);
    res.json(service.getMonthly(query.year));
  });

  router.post('/bulk', (req: TypedReq, res) => {
    const input = parseWithSchema(bulkTransactionActionSchema, req.body);
    res.json(service.bulkMutate(input));
  });

  router.get('/', (req: TypedReq, res) => {
    const query = parseWithSchema(transactionQuerySchema, req.query);
    res.json(service.listTransactions(query));
  });

  router.get('/:id', (req: TypedReq, res) => {
    const id = req.params['id'] ?? '';
    res.json(service.getTransaction(id));
  });

  router.post('/', (req: TypedReq, res) => {
    const input = parseWithSchema(createTransactionSchema, req.body);
    res.status(201).json(service.createTransaction(input));
  });

  router.patch('/:id', (req: TypedReq, res) => {
    const id = req.params['id'] ?? '';
    const input = parseWithSchema(updateTransactionSchema, req.body);
    res.json(service.updateTransaction(id, input));
  });

  router.delete('/:id', (req: TypedReq, res) => {
    const id = req.params['id'] ?? '';
    service.deleteTransaction(id);
    res.status(204).end();
  });

  return router;
}
