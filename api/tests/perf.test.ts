import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { IncomingMessage, ServerResponse, type RequestListener } from 'node:http';
import { Socket } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Database } from 'node:sqlite';
import type { Express } from 'express';
import { pino } from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { openDatabase } from '../src/db/connection.js';
import { migrateDatabase } from '../src/db/migrate.js';
import { DEFAULT_ACCOUNT_GROUPS, seedDefaults } from '../src/db/seed.js';
import { withImmediateTx } from '../src/db/tx.js';

let tempDir: string;
let db: Database;
let app: Express;

function percentile95(samples: readonly number[]): number {
  const sorted = [...samples].sort((a, b) => a - b);
  const idx = Math.max(0, Math.ceil(sorted.length * 0.95) - 1);
  return sorted[idx] ?? 0;
}

async function dispatchGet(routePath: string): Promise<{ status: number; byteLength: number }> {
  return await new Promise((resolve, reject) => {
    const req = new IncomingMessage(new Socket());
    req.method = 'GET';
    req.url = routePath;
    req.headers = { host: '127.0.0.1:3000' };

    const res = new ServerResponse(req);
    let byteLength = 0;
    let finished = false;

    const finishResponse = (): void => {
      if (finished) {
        return;
      }
      finished = true;
      res.emit('finish');
      resolve({ status: res.statusCode, byteLength });
    };

    const countChunk = (chunk: unknown): void => {
      if (typeof chunk === 'string') {
        byteLength += Buffer.byteLength(chunk);
      } else if (chunk instanceof Uint8Array) {
        byteLength += chunk.byteLength;
      }
    };

    res.write = ((chunk: unknown, ...args: unknown[]): boolean => {
      countChunk(chunk);
      const cb = args.find((a) => typeof a === 'function') as (() => void) | undefined;
      if (cb !== undefined) {
        cb();
      }
      return true;
    }) as typeof res.write;

    res.end = ((chunk?: unknown, ...args: unknown[]): ServerResponse => {
      if (typeof chunk !== 'function') {
        countChunk(chunk);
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
    req.push(null);

    const listener = app as unknown as RequestListener;
    listener(req, res);
  });
}

async function measureEndpointP95(routePath: string, iterations = 20): Promise<number> {
  for (let i = 0; i < 2; i += 1) {
    const res = await dispatchGet(routePath);
    expect(res.status).toBe(200);
    expect(res.byteLength).toBeGreaterThan(0);
  }

  const samples: number[] = [];
  for (let i = 0; i < iterations; i += 1) {
    const start = performance.now();
    const res = await dispatchGet(routePath);
    expect(res.status).toBe(200);
    samples.push(performance.now() - start);
  }
  return percentile95(samples);
}

beforeAll(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'granary-perf-'));
  const dbPath = path.join(tempDir, 'perf.sqlite');
  db = openDatabase(dbPath);
  migrateDatabase(db);
  seedDefaults(db);

  const bankGroup = DEFAULT_ACCOUNT_GROUPS.find((g) => g.name === 'Bank');
  const cashGroup = DEFAULT_ACCOUNT_GROUPS.find((g) => g.name === 'Cash');
  if (bankGroup === undefined || cashGroup === undefined) {
    throw new Error('Default groups missing');
  }

  const bankId = randomUUID();
  const cashId = randomUUID();
  const now = '2026-12-15T00:00:00.000Z';

  const expenseCategories = [
    '20000000-0000-4000-8000-000000000101',
    '20000000-0000-4000-8000-000000000102',
    '20000000-0000-4000-8000-000000000103',
    '20000000-0000-4000-8000-000000000104',
    '20000000-0000-4000-8000-000000000108',
  ];
  const salaryCategory = '20000000-0000-4000-8000-000000000001';

  withImmediateTx(db, (conn) => {
    const insertAccount = conn.prepare(
      `INSERT INTO accounts (id, group_id, name, currency, initial_balance, is_on_budget, is_hidden, sort_order, note, created_at, updated_at)
       VALUES (?, ?, ?, 'IDR', ?, 1, 0, ?, '', ?, ?)`,
    );
    insertAccount.run(bankId, bankGroup.id, 'Main Bank', 100_000_000, 1, now, now);
    insertAccount.run(cashId, cashGroup.id, 'Wallet', 5_000_000, 2, now, now);

    const insertTx = conn.prepare(
      `INSERT INTO transactions (
        id, parent_tx_id, is_split_parent, type, occurred_at, tx_date,
        account_id, to_account_id, category_id, amount, fee_amount,
        note, description, schedule_id, created_at, updated_at
      ) VALUES (?, NULL, 0, ?, ?, ?, ?, NULL, ?, ?, 0, ?, '', NULL, ?, ?)`,
    );

    const startUtc = Date.UTC(2024, 0, 1);
    const totalDays = 1080;

    for (let i = 0; i < 50_000; i += 1) {
      const dayOffset = i % totalDays;
      const d = new Date(startUtc + dayOffset * 86_400_000);
      const txDate = d.toISOString().slice(0, 10);
      const occurredAt = `${txDate}T10:00:00.000Z`;
      const isIncome = i % 25 === 0;
      const type = isIncome ? 'income' : 'expense';
      const categoryId = isIncome
        ? salaryCategory
        : (expenseCategories[i % expenseCategories.length] ?? salaryCategory);
      const accountId = i % 3 === 0 ? cashId : bankId;
      const amount = isIncome ? 2_500_000 : 25_000 + (i % 10) * 5_000;

      insertTx.run(
        randomUUID(),
        type,
        occurredAt,
        txDate,
        accountId,
        categoryId,
        amount,
        `Tx ${String(i)}`,
        now,
        now,
      );
    }

    conn
      .prepare('INSERT INTO budget_envelopes (month, category_id, assigned, updated_at) VALUES (?, ?, ?, ?)')
      .run('2026-12', '20000000-0000-4000-8000-000000000101', 3_000_000, now);
  });

  app = createApp({
    db,
    logger: pino({ level: 'silent', redact: ['req.headers.authorization', 'req.headers.cookie'] }),
  });
}, 30_000);

afterAll(() => {
  db.close();
  rmSync(tempDir, { recursive: true, force: true });
});

describe('50,000-transaction query latency benchmark', () => {
  it('completes monthly ledger, stats, and budget queries under 50 ms p95', async () => {
    const rowCount = db.prepare('SELECT COUNT(*) AS cnt FROM transactions').get() as { cnt: number };
    expect(rowCount.cnt).toBe(50_000);

    const ledgerP95 = await measureEndpointP95(
      '/api/v1/transactions?from=2026-12-01&to=2026-12-31&limit=50',
    );
    const statsP95 = await measureEndpointP95(
      '/api/v1/stats?mode=monthly&type=expense&anchorDate=2026-12-15',
    );
    const budgetP95 = await measureEndpointP95('/api/v1/budget/2026-12');

    expect(ledgerP95).toBeLessThan(50);
    expect(statsP95).toBeLessThan(50);
    expect(budgetP95).toBeLessThan(50);
  });
});
