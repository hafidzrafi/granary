import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { IncomingMessage, ServerResponse, type RequestListener } from 'node:http';
import { Socket } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Database } from 'node:sqlite';
import type { Express } from 'express';
import { pino } from 'pino';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { openDatabase } from '../src/db/connection.js';
import { migrateDatabase } from '../src/db/migrate.js';
import { DEFAULT_ACCOUNT_GROUPS, seedDefaults } from '../src/db/seed.js';

const SALARY_ID = '20000000-0000-4000-8000-000000000001';
const FOOD_ID = '20000000-0000-4000-8000-000000000101';
const SHOPPING_ID = '20000000-0000-4000-8000-000000000108';

let db: Database;
let app: Express;
const tempDirs: string[] = [];

function groupByName(name: string): string {
  const found = DEFAULT_ACCOUNT_GROUPS.find((g) => g.name === name);
  if (found === undefined) {
    throw new Error(`Missing group ${name}`);
  }
  return found.id;
}

async function dispatchRaw(
  method: string,
  routePath: string,
  options: { headers?: Record<string, string>; body?: Buffer } = {},
): Promise<{ status: number; body: Buffer }> {
  return await new Promise((resolve, reject) => {
    const socket = new Socket();
    const req = new IncomingMessage(socket);
    req.method = method;
    req.url = routePath;
    const headers: Record<string, string> = { ...(options.headers ?? {}) };
    if (options.body !== undefined) {
      headers['content-length'] = String(options.body.byteLength);
    }
    req.headers = headers;

    const res = new ServerResponse(req);
    const chunks: Buffer[] = [];
    let finished = false;

    const finishResponse = (): void => {
      if (finished) {
        return;
      }
      finished = true;
      res.emit('finish');
      res.emit('close');
      resolve({ status: res.statusCode, body: Buffer.concat(chunks) });
    };

    const appendChunk = (chunk: unknown): void => {
      if (typeof chunk === 'string') {
        chunks.push(Buffer.from(chunk));
      } else if (Buffer.isBuffer(chunk)) {
        chunks.push(chunk);
      } else if (chunk instanceof Uint8Array) {
        chunks.push(Buffer.from(chunk));
      }
    };

    res.write = ((chunk: unknown, ...args: unknown[]): boolean => {
      appendChunk(chunk);
      const cb = args.find((a) => typeof a === 'function') as (() => void) | undefined;
      if (cb !== undefined) {
        cb();
      }
      return true;
    }) as typeof res.write;

    res.end = ((chunk?: unknown, ...args: unknown[]): ServerResponse => {
      if (typeof chunk !== 'function') {
        appendChunk(chunk);
      }
      const cb = (
        typeof chunk === 'function' ? chunk : args.find((a) => typeof a === 'function')
      ) as (() => void) | undefined;
      if (cb !== undefined) {
        cb();
      }
      finishResponse();
      return res;
    }) as typeof res.end;

    res.on('error', reject);

    if (options.body !== undefined) {
      req.push(options.body);
    }
    req.push(null);

    const listener = app as unknown as RequestListener;
    listener(req, res);
  });
}

async function apiJson(
  method: string,
  routePath: string,
  body?: unknown,
): Promise<{ status: number; data: unknown }> {
  const payload = body !== undefined ? Buffer.from(JSON.stringify(body), 'utf8') : undefined;
  const res = await dispatchRaw(method, routePath, {
    headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: payload,
  });
  const text = res.body.toString('utf8');
  const data: unknown = text.length > 0 ? JSON.parse(text) : undefined;
  return { status: res.status, data };
}

beforeEach(() => {
  db = openDatabase(':memory:');
  migrateDatabase(db);
  seedDefaults(db);

  app = createApp({
    db,
    logger: pino({ level: 'silent', redact: ['req.headers.authorization', 'req.headers.cookie'] }),
  });
});

afterEach(() => {
  db.close();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('HTTP REST API (/api/v1)', () => {
  it('serves health check and returns structured 400 Zod error envelopes', async () => {
    const health = await apiJson('GET', '/api/v1/health');
    expect(health.status).toBe(200);
    expect((health.data as { status: string }).status).toBe('ok');

    const bad = await apiJson('POST', '/api/v1/accounts', {
      groupId: 'not-a-uuid',
      name: '',
      initialBalance: 12.5,
    });
    expect(bad.status).toBe(400);
    const badBody = bad.data as { error: { code: string; message: string } };
    expect(badBody.error.code).toBe('VALIDATION_ERROR');
    expect(badBody.error.message.length).toBeGreaterThan(0);

    const missingRoute = await apiJson('GET', '/api/v1/does-not-exist');
    expect(missingRoute.status).toBe(404);
    expect((missingRoute.data as { error: { code: string } }).error.code).toBe('NOT_FOUND');
  });

  it('handles full account, category, manual split, budget moveMoney, stats, filter, and utility endpoints', async () => {
    const bankRes = await apiJson('POST', '/api/v1/accounts', {
      groupId: groupByName('Bank'),
      name: 'BCA Main',
      initialBalance: 1_000_000,
    });
    expect(bankRes.status).toBe(201);
    const bankId = (bankRes.data as { id: string }).id;

    const savingsRes = await apiJson('POST', '/api/v1/accounts', {
      groupId: groupByName('Savings'),
      name: 'Emergency',
      initialBalance: 0,
    });
    expect(savingsRes.status).toBe(201);
    const savingsId = (savingsRes.data as { id: string }).id;

    // Income
    const incRes = await apiJson('POST', '/api/v1/transactions', {
      type: 'income',
      txDate: '2026-12-01',
      accountId: bankId,
      categoryId: SALARY_ID,
      amount: 4_000_000,
      note: 'Salary',
    });
    expect(incRes.status).toBe(201);

    // Invalid split sum returns 400 envelope
    const badSplit = await apiJson('POST', '/api/v1/transactions', {
      type: 'expense',
      txDate: '2026-12-05',
      accountId: bankId,
      amount: 150_000,
      splits: [
        { categoryId: FOOD_ID, amount: 100_000 },
        { categoryId: SHOPPING_ID, amount: 40_000 },
      ],
    });
    expect(badSplit.status).toBe(400);
    expect((badSplit.data as { error: { code: string } }).error.code).toBe('VALIDATION_ERROR');

    // Valid split
    const splitRes = await apiJson('POST', '/api/v1/transactions', {
      type: 'expense',
      txDate: '2026-12-05',
      accountId: bankId,
      amount: 150_000,
      splits: [
        { categoryId: FOOD_ID, amount: 100_000, note: 'Groceries' },
        { categoryId: SHOPPING_ID, amount: 50_000, note: 'Soap' },
      ],
    });
    expect(splitRes.status).toBe(201);
    expect((splitRes.data as { splits: unknown[] }).splits).toHaveLength(2);

    // On-budget -> Off-budget transfer
    const xferRes = await apiJson('POST', '/api/v1/transactions', {
      type: 'transfer',
      txDate: '2026-12-06',
      accountId: bankId,
      toAccountId: savingsId,
      categoryId: SHOPPING_ID,
      amount: 500_000,
    });
    expect(xferRes.status).toBe(201);
    expect((xferRes.data as { transferKind: string }).transferKind).toBe('outflow');

    // Budget envelope assign + moveMoney + GET summary
    const assignRes = await apiJson('PUT', `/api/v1/budget/2026-12/envelopes/${FOOD_ID}`, {
      assigned: 1_000_000,
    });
    expect(assignRes.status).toBe(200);
    expect((assignRes.data as { readyToAssign: number }).readyToAssign).toBe(4_000_000);

    const moveRes = await apiJson('POST', '/api/v1/budget/2026-12/move', {
      fromCategoryId: FOOD_ID,
      toCategoryId: SHOPPING_ID,
      amount: 600_000,
    });
    expect(moveRes.status).toBe(200);

    const budgetSummary = await apiJson('GET', '/api/v1/budget/2026-12');
    expect(budgetSummary.status).toBe(200);
    const budgetData = budgetSummary.data as {
      readyToAssign: number;
      dailyAllowance: number;
      runway: { liquidCash: number };
    };
    expect(budgetData.readyToAssign).toBe(4_000_000);
    expect(budgetData.runway.liquidCash).toBe(4_350_000);

    // Stats & Filter Summary
    const statsRes = await apiJson(
      'GET',
      '/api/v1/stats?mode=monthly&type=expense&anchorDate=2026-12-15',
    );
    expect(statsRes.status).toBe(200);
    expect((statsRes.data as { totalAmount: number }).totalAmount).toBe(650_000);

    const filterRes = await apiJson(
      'GET',
      '/api/v1/filter/summary?from=2026-12-01&to=2026-12-31',
    );
    expect(filterRes.status).toBe(200);
    const filterData = filterRes.data as {
      income: { total: number };
      expenses: { total: number };
    };
    expect(filterData.income.total).toBe(4_000_000);
    expect(filterData.expenses.total).toBe(650_000);

    // Schedules, Bookmarks, Notes, Settings
    const schedRes = await apiJson('POST', '/api/v1/schedules', {
      type: 'expense',
      cadence: 'every_month',
      nextRunDate: '2026-12-10',
      accountId: bankId,
      categoryId: FOOD_ID,
      amount: 50_000,
      note: 'Subscription',
    });
    expect(schedRes.status).toBe(201);
    const runDueRes = await apiJson('POST', '/api/v1/schedules/run-due', {
      upToDate: '2026-12-15',
    });
    expect(runDueRes.status).toBe(200);
    expect((runDueRes.data as { generatedCount: number }).generatedCount).toBe(1);

    const noteRes = await apiJson('POST', '/api/v1/notes', {
      noteDate: '2026-12-15',
      title: 'Year end check',
      body: 'All reconciled',
      isPinned: true,
    });
    expect(noteRes.status).toBe(201);

    const settingsRes = await apiJson('PATCH', '/api/v1/settings', {
      theme: 'dark',
    });
    expect(settingsRes.status).toBe(200);
    expect((settingsRes.data as { theme: string }).theme).toBe('dark');
  });

  it('exports and imports .xlsx workbooks and downloads valid SQLite backups', async () => {
    const bankRes = await apiJson('POST', '/api/v1/accounts', {
      groupId: groupByName('Bank'),
      name: 'BCA Export',
      initialBalance: 0,
    });
    const bankId = (bankRes.data as { id: string }).id;

    await apiJson('POST', '/api/v1/transactions', {
      type: 'expense',
      txDate: '2026-12-15',
      accountId: bankId,
      categoryId: FOOD_ID,
      amount: 85_000,
      note: 'Ramen',
    });

    const exportRes = await dispatchRaw('GET', '/api/v1/export/excel?from=2026-12-01&to=2026-12-31');
    expect(exportRes.status).toBe(200);
    const xlsxBuf = exportRes.body;
    expect(xlsxBuf.byteLength).toBeGreaterThan(100);

    // Dry-run JSON base64 import
    const dryRunRes = await apiJson('POST', '/api/v1/import/excel', {
      workbookBase64: xlsxBuf.toString('base64'),
      dryRun: true,
    });
    expect(dryRunRes.status).toBe(200);
    const dryRunData = dryRunRes.data as {
      dryRun: boolean;
      valid: boolean;
      transactionCount: number;
    };
    expect(dryRunData.dryRun).toBe(true);
    expect(dryRunData.valid).toBe(true);
    expect(dryRunData.transactionCount).toBe(1);

    // Raw binary commit import
    const commitRes = await dispatchRaw('POST', '/api/v1/import/excel?dryRun=false', {
      headers: {
        'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      },
      body: xlsxBuf,
    });
    expect(commitRes.status).toBe(200);
    const commitJson = JSON.parse(commitRes.body.toString('utf8')) as { insertedCount: number };
    expect(commitJson.insertedCount).toBe(1);

    // SQLite backup download check
    const backupRes = await dispatchRaw('GET', '/api/v1/backup/sqlite');
    expect(backupRes.status).toBe(200);
    const backupBuf = backupRes.body;
    expect(backupBuf.subarray(0, 15).toString('utf8')).toBe('SQLite format 3');

    const tmpDir = mkdtempSync(path.join(tmpdir(), 'granary-http-backup-'));
    tempDirs.push(tmpDir);
    const snapPath = path.join(tmpDir, 'snap.sqlite');
    writeFileSync(snapPath, backupBuf);
    expect(existsSync(snapPath)).toBe(true);

    const restored = openDatabase(snapPath);
    try {
      const countRow = restored.prepare('SELECT COUNT(*) AS cnt FROM transactions').get() as {
        cnt: number;
      };
      expect(countRow.cnt).toBe(2);
    } finally {
      restored.close();
    }
  });
});
