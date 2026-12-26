import type { Database } from 'node:sqlite';
import {
  budgetTargetInputSchema,
  jakartaMonth,
  monthBounds,
  moveMoneySchema,
  remainingDaysInMonth,
  setEnvelopeAssignedSchema,
} from '@granary/shared';
import { Router, type Request } from 'express';
import { BudgetService } from '../services/budget.js';
import { MetricsService } from '../services/metrics.js';
import { parseWithSchema } from '../services/settings.js';

type TypedReq = Request<Record<string, string>, unknown, unknown>;

export function createBudgetRouter(db: Database): Router {
  const router = Router();
  const budgetService = new BudgetService(db);
  const metricsService = new MetricsService(db);

  router.get('/targets', (_req, res) => {
    res.json(budgetService.listTargets());
  });

  router.get('/targets/:categoryId', (req: TypedReq, res) => {
    const categoryId = req.params['categoryId'] ?? '';
    res.json(budgetService.getCategoryTargets(categoryId));
  });

  router.put('/targets/:categoryId', (req: TypedReq, res) => {
    const categoryId = req.params['categoryId'] ?? '';
    const input = parseWithSchema(budgetTargetInputSchema, req.body);
    res.json(budgetService.upsertTarget(categoryId, input));
  });

  router.delete('/targets/:categoryId/:monthKey', (req: TypedReq, res) => {
    const categoryId = req.params['categoryId'] ?? '';
    const monthKey = req.params['monthKey'] ?? '';
    budgetService.deleteTarget(categoryId, monthKey);
    res.status(204).end();
  });

  router.get('/:month', (req: TypedReq, res) => {
    const month = req.params['month'] ?? '';
    const { summary, liquidOnBudgetAssets } = budgetService.getBudgetSummaryWithLiquid(month);
    const ageOfMoney = metricsService.computeAgeOfMoney(monthBounds(summary.month).endDate);
    const nowMonth = jakartaMonth();
    const remainingDays =
      month === nowMonth
        ? remainingDaysInMonth()
        : month > nowMonth
          ? monthBounds(month).daysInMonth
          : 1;
    const availableTotal = Math.max(0, summary.totalAvailable);
    const dailyAllowanceDetail = {
      month,
      totalAvailable: availableTotal,
      remainingDays,
      dailyAllowance: Math.floor(availableTotal / remainingDays),
    };
    const runway = metricsService.computeFinancialRunway(undefined, month, undefined, {
      liquidCash: liquidOnBudgetAssets,
    });

    res.json({
      ...summary,
      ageOfMoney,
      dailyAllowance: dailyAllowanceDetail.dailyAllowance,
      dailyAllowanceDetail,
      runway,
    });
  });

  router.put('/:month/envelopes/:categoryId', (req: TypedReq, res) => {
    const month = req.params['month'] ?? '';
    const categoryId = req.params['categoryId'] ?? '';
    const input = parseWithSchema(setEnvelopeAssignedSchema, req.body);
    res.json(budgetService.setEnvelopeAssigned(month, categoryId, input.assigned));
  });

  router.post('/:month/move', (req: TypedReq, res) => {
    const month = req.params['month'] ?? '';
    const input = parseWithSchema(moveMoneySchema, req.body);
    res.json(budgetService.moveMoney(month, input));
  });

  return router;
}
