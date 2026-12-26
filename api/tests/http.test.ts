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
import { parseAllowedHosts } from '../src/server.js';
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
  options: {
    headers?: Record<string, string>;
    body?: Buffer;
    omitHost?: boolean;
    targetApp?: Express;
  } = {},
): Promise<{ status: number; headers: Record<string, string | number | string[] | undefined>; body: Buffer }> {
  return await new Promise((resolve, reject) => {
    const socket = new Socket();
    const req = new IncomingMessage(socket);
    req.method = method;
    req.url = routePath;
    const headers: Record<string, string> = {
      ...(options.omitHost === true ? {} : { host: '127.0.0.1:3000' }),
      ...(options.headers ?? {}),
    };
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
      resolve({ status: res.statusCode, headers: res.getHeaders(), body: Buffer.concat(chunks) });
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

    const listener = (options.targetApp ?? app) as unknown as RequestListener;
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

  it('enforces localhost Host allowlist, Origin/Sec-Fetch-Site checks, security headers, malformed JSON, and body size limits', async () => {
    // Valid loopback hosts & baseline security headers
    for (const validHost of ['127.0.0.1:3000', 'localhost:5173', '[::1]:3000']) {
      const ok = await dispatchRaw('GET', '/api/v1/health', {
        headers: {
          host: validHost,
          origin: `http://${validHost}`,
          'sec-fetch-site': 'same-origin',
        },
      });
      expect(ok.status).toBe(200);
      expect(ok.headers['x-content-type-options']).toBe('nosniff');
      expect(ok.headers['x-frame-options']).toBe('DENY');
      expect(ok.headers['referrer-policy']).toBe('no-referrer');
      expect(ok.headers['cross-origin-resource-policy']).toBe('same-origin');
      expect(String(ok.headers['content-security-policy'])).toContain("frame-ancestors 'none'");
      expect(ok.headers['x-powered-by']).toBeUndefined();
    }

    // DNS rebinding Host rejected with 403 FORBIDDEN_HOST
    const badHost = await dispatchRaw('GET', '/api/v1/health', {
      headers: { host: 'evil.attacker.example:3000' },
    });
    expect(badHost.status).toBe(403);
    expect((JSON.parse(badHost.body.toString('utf8')) as { error: { code: string } }).error.code).toBe(
      'FORBIDDEN_HOST',
    );
    expect(badHost.headers['x-content-type-options']).toBe('nosniff');

    // Missing Host rejected with 403 FORBIDDEN_HOST
    const missingHost = await dispatchRaw('GET', '/api/v1/health', { omitHost: true });
    expect(missingHost.status).toBe(403);
    expect(
      (JSON.parse(missingHost.body.toString('utf8')) as { error: { code: string } }).error.code,
    ).toBe('FORBIDDEN_HOST');

    // Configurable allowedHosts option
    const customApp = createApp({
      db,
      logger: pino({ level: 'silent' }),
      allowedHosts: ['granary.local:8080'],
    });
    const customAllowed = await dispatchRaw('GET', '/api/v1/health', {
      headers: { host: 'granary.local:8080' },
      targetApp: customApp,
    });
    expect(customAllowed.status).toBe(200);
    const customDenied = await dispatchRaw('GET', '/api/v1/health', {
      headers: { host: '127.0.0.1:3000' },
      targetApp: customApp,
    });
    expect(customDenied.status).toBe(403);

    // Cross-site Sec-Fetch-Site rejected with 403 FORBIDDEN_ORIGIN
    const crossSite = await dispatchRaw('GET', '/api/v1/health', {
      headers: { host: '127.0.0.1:3000', 'sec-fetch-site': 'cross-site' },
    });
    expect(crossSite.status).toBe(403);
    expect(
      (JSON.parse(crossSite.body.toString('utf8')) as { error: { code: string } }).error.code,
    ).toBe('FORBIDDEN_ORIGIN');

    // Mismatched Origin rejected with 403 FORBIDDEN_ORIGIN
    const badOrigin = await dispatchRaw('POST', '/api/v1/notes', {
      headers: {
        host: '127.0.0.1:3000',
        origin: 'https://evil.example',
        'content-type': 'application/json',
      },
      body: Buffer.from('{}', 'utf8'),
    });
    expect(badOrigin.status).toBe(403);
    expect(
      (JSON.parse(badOrigin.body.toString('utf8')) as { error: { code: string } }).error.code,
    ).toBe('FORBIDDEN_ORIGIN');

    // Malformed JSON -> 400 INVALID_JSON
    const malformed = await dispatchRaw('POST', '/api/v1/notes', {
      headers: { 'content-type': 'application/json' },
      body: Buffer.from('{"broken": ', 'utf8'),
    });
    expect(malformed.status).toBe(400);
    expect(
      (JSON.parse(malformed.body.toString('utf8')) as { error: { code: string } }).error.code,
    ).toBe('INVALID_JSON');

    // Global JSON limit (> 1MB) -> 413 PAYLOAD_TOO_LARGE
    const oversizedJson = Buffer.from(JSON.stringify({ body: 'x'.repeat(1_200_000) }), 'utf8');
    const tooBig = await dispatchRaw('POST', '/api/v1/notes', {
      headers: { 'content-type': 'application/json' },
      body: oversizedJson,
    });
    expect(tooBig.status).toBe(413);
    expect(
      (JSON.parse(tooBig.body.toString('utf8')) as { error: { code: string } }).error.code,
    ).toBe('PAYLOAD_TOO_LARGE');

    // Scoped /api/v1/import/excel allows > 1MB JSON payload (and enforces ZIP magic bytes)
    const largeImportJson = Buffer.from(
      JSON.stringify({
        workbookBase64: Buffer.alloc(1_500_000, 0x41).toString('base64'),
        dryRun: true,
      }),
      'utf8',
    );
    const largeImportRes = await dispatchRaw('POST', '/api/v1/import/excel', {
      headers: { 'content-type': 'application/json' },
      body: largeImportJson,
    });
    expect(largeImportRes.status).toBe(400);
    expect(
      (JSON.parse(largeImportRes.body.toString('utf8')) as { error: { code: string } }).error.code,
    ).toBe('INVALID_EXCEL_FILE');

    // Base64-decoded workbook exceeding 10MB rejected with 413 PAYLOAD_TOO_LARGE
    const over10MbBase64 = Buffer.from(
      JSON.stringify({
        workbookBase64: Buffer.alloc(10 * 1024 * 1024 + 64, 0x50).toString('base64'),
        dryRun: true,
      }),
      'utf8',
    );
    const over10MbRes = await dispatchRaw('POST', '/api/v1/import/excel', {
      headers: { 'content-type': 'application/json' },
      body: over10MbBase64,
    });
    expect(over10MbRes.status).toBe(413);
    expect(
      (JSON.parse(over10MbRes.body.toString('utf8')) as { error: { code: string } }).error.code,
    ).toBe('PAYLOAD_TOO_LARGE');
  });

  it('enforces rollback on invalid moveMoney and PATCH split-sum, and returns 409 ACCOUNT_IN_USE / CATEGORY_IN_USE', async () => {
    const bankRes = await apiJson('POST', '/api/v1/accounts', {
      groupId: groupByName('Bank'),
      name: 'BCA Lock',
      initialBalance: 1_000_000,
    });
    const bankId = (bankRes.data as { id: string }).id;

    const customCatRes = await apiJson('POST', '/api/v1/categories', {
      type: 'expense',
      name: 'Hobby',
      icon: 'star',
    });
    expect(customCatRes.status).toBe(201);
    const customCatId = (customCatRes.data as { id: string }).id;

    const splitRes = await apiJson('POST', '/api/v1/transactions', {
      type: 'expense',
      txDate: '2026-12-10',
      accountId: bankId,
      amount: 150_000,
      note: 'Original Split',
      splits: [
        { categoryId: FOOD_ID, amount: 100_000, note: 'Line A' },
        { categoryId: customCatId, amount: 50_000, note: 'Line B' },
      ],
    });
    expect(splitRes.status).toBe(201);
    const splitId = (splitRes.data as { id: string }).id;

    // Invalid PATCH split-sum rolls back leaving parent and both children intact
    const badPatch = await apiJson('PATCH', `/api/v1/transactions/${splitId}`, {
      amount: 200_000,
      note: 'Should Rollback',
      splits: [
        { categoryId: FOOD_ID, amount: 100_000, note: 'New A' },
        { categoryId: customCatId, amount: 60_000, note: 'New B' },
      ],
    });
    expect(badPatch.status).toBe(400);

    const afterPatch = await apiJson('GET', `/api/v1/transactions/${splitId}`);
    expect(afterPatch.status).toBe(200);
    const intact = afterPatch.data as {
      amount: number;
      note: string;
      splits: Array<{ categoryId: string; amount: number; note: string }>;
    };
    expect(intact.amount).toBe(150_000);
    expect(intact.note).toBe('Original Split');
    expect(intact.splits.map((s) => [s.categoryId, s.amount, s.note])).toEqual([
      [FOOD_ID, 100_000, 'Line A'],
      [customCatId, 50_000, 'Line B'],
    ]);

    // Changing type on existing split parent without matching splits -> 400
    const badTypePatch = await apiJson('PATCH', `/api/v1/transactions/${splitId}`, {
      type: 'income',
    });
    expect(badTypePatch.status).toBe(400);
    expect((badTypePatch.data as { error: { code: string } }).error.code).toBe(
      'INVALID_SPLIT_TYPE_CHANGE',
    );

    // Invalid moveMoney rolls back cleanly
    await apiJson('PUT', `/api/v1/budget/2026-12/envelopes/${FOOD_ID}`, {
      assigned: 300_000,
    });
    const badMove = await apiJson('POST', '/api/v1/budget/2026-12/move', {
      fromCategoryId: FOOD_ID,
      toCategoryId: SHOPPING_ID,
      amount: 500_000,
    });
    expect(badMove.status).toBe(400);
    expect((badMove.data as { error: { code: string } }).error.code).toBe(
      'INSUFFICIENT_ENVELOPE_FUNDS',
    );
    const budgetAfter = await apiJson('GET', '/api/v1/budget/2026-12');
    const envelopes = (budgetAfter.data as { envelopes: Array<{ categoryId: string; assigned: number }> }).envelopes;
    expect(envelopes.find((e) => e.categoryId === FOOD_ID)?.assigned).toBe(300_000);
    expect(envelopes.find((e) => e.categoryId === SHOPPING_ID)?.assigned).toBe(0);

    // 409 ACCOUNT_IN_USE and CATEGORY_IN_USE
    const delAcc = await apiJson('DELETE', `/api/v1/accounts/${bankId}`);
    expect(delAcc.status).toBe(409);
    expect((delAcc.data as { error: { code: string } }).error.code).toBe('ACCOUNT_IN_USE');

    const delCat = await apiJson('DELETE', `/api/v1/categories/${customCatId}`);
    expect(delCat.status).toBe(409);
    expect((delCat.data as { error: { code: string } }).error.code).toBe('CATEGORY_IN_USE');
  });

  it('parses GRANARY_ALLOWED_HOSTS and enforces custom host allowlists with same-origin HTTPS', async () => {
    expect(parseAllowedHosts(undefined)).toBeUndefined();
    expect(parseAllowedHosts('   ,  ')).toBeUndefined();
    const parsed = parseAllowedHosts(' granary.hafidzrafi.dev , 127.0.0.1:3000 , ');
    expect(parsed).toEqual(['granary.hafidzrafi.dev', '127.0.0.1:3000']);

    const customApp = createApp({
      db,
      logger: pino({ level: 'silent' }),
      ...(parsed !== undefined ? { allowedHosts: parsed } : {}),
    });

    const allowedRes = await dispatchRaw('GET', '/api/v1/health', {
      targetApp: customApp,
      headers: {
        host: 'granary.hafidzrafi.dev',
        origin: 'https://granary.hafidzrafi.dev',
        'sec-fetch-site': 'same-origin',
      },
    });
    expect(allowedRes.status).toBe(200);

    const spoofedRes = await dispatchRaw('GET', '/api/v1/health', {
      targetApp: customApp,
      headers: { host: 'evil.example.com' },
    });
    expect(spoofedRes.status).toBe(403);
  });

  it('v0.1.0 stabilization regressions: partial note/bookmark PATCH, twice_a_month schedule, initialBalanceDate, and account group reorder', async () => {
    // 1. Account with explicit initialBalanceDate + group reorder
    const bankRes = await apiJson('POST', '/api/v1/accounts', {
      groupId: groupByName('Bank'),
      name: 'Dec Opening Bank',
      initialBalance: 4_000_000,
      initialBalanceDate: '2026-12-01',
    });
    expect(bankRes.status).toBe(201);
    const bank = bankRes.data as { id: string; initialBalanceDate: string | null };
    expect(bank.initialBalanceDate).toBe('2026-12-01');

    // Before opening date: accounts list, get, totalStats, ledger, and budget all exclude opening cash
    const novAccounts = await apiJson('GET', '/api/v1/accounts?asOfDate=2026-11-30');
    expect(novAccounts.status).toBe(200);
    expect((novAccounts.data as { summary: { total: number } }).summary.total).toBe(0);

    const novSingle = await apiJson('GET', `/api/v1/accounts/${bank.id}?asOfDate=2026-11-30`);
    expect(novSingle.status).toBe(200);
    expect((novSingle.data as { balance: number }).balance).toBe(0);

    const stats = await apiJson('GET', '/api/v1/accounts/stats?months=2&asOfMonth=2026-12');
    expect(stats.status).toBe(200);
    const statsPoints = stats.data as Array<{ month: string; balance: number }>;
    expect(statsPoints[0]).toMatchObject({ month: '2026-11', balance: 0 });
    expect(statsPoints[1]).toMatchObject({ month: '2026-12', balance: 4_000_000 });

    const novLedger = await apiJson(
      'GET',
      `/api/v1/accounts/${bank.id}/ledger?view=daily&anchor=2026-11`,
    );
    expect(novLedger.status).toBe(200);
    expect((novLedger.data as { summary: { balance: number } }).summary.balance).toBe(0);

    const novBudget = await apiJson('GET', '/api/v1/budget/2026-11');
    expect(novBudget.status).toBe(200);
    expect(novBudget.data).toMatchObject({ onBudgetCash: 0, readyToAssign: 0 });

    const decBudget = await apiJson('GET', '/api/v1/budget/2026-12');
    expect(decBudget.status).toBe(200);
    expect(decBudget.data).toMatchObject({ onBudgetCash: 4_000_000, readyToAssign: 4_000_000 });

    // 2. PATCH /api/v1/accounts/groups/reorder (registered before /:id)
    const groupsBefore = await apiJson('GET', '/api/v1/accounts/groups');
    expect(groupsBefore.status).toBe(200);
    const groupIds = (groupsBefore.data as Array<{ id: string }>).map((g) => g.id);
    const reversedGroupIds = [...groupIds].reverse();

    const reorderGroupsRes = await apiJson('PATCH', '/api/v1/accounts/groups/reorder', {
      orderedIds: reversedGroupIds,
    });
    expect(reorderGroupsRes.status).toBe(200);
    expect(reorderGroupsRes.data).toEqual({ ok: true });

    const groupsAfter = await apiJson('GET', '/api/v1/accounts/groups');
    expect((groupsAfter.data as Array<{ id: string }>).map((g) => g.id)).toEqual(reversedGroupIds);

    // 3. Partial PATCH /api/v1/notes/:id { isPinned: true } preserves title/body/color
    const createNoteRes = await apiJson('POST', '/api/v1/notes', {
      noteDate: '2026-12-10',
      title: 'Payday checklist',
      body: 'Transfer rent and savings',
      color: 'amber',
      isPinned: false,
    });
    expect(createNoteRes.status).toBe(201);
    const noteId = (createNoteRes.data as { id: string }).id;

    const pinNoteRes = await apiJson('PATCH', `/api/v1/notes/${noteId}`, { isPinned: true });
    expect(pinNoteRes.status).toBe(200);
    expect(pinNoteRes.data).toMatchObject({
      id: noteId,
      noteDate: '2026-12-10',
      title: 'Payday checklist',
      body: 'Transfer rent and savings',
      color: 'amber',
      isPinned: true,
    });

    // 4. Partial PATCH /api/v1/bookmarks/:id { name } preserves amount/note/description
    const createBmRes = await apiJson('POST', '/api/v1/bookmarks', {
      name: 'Morning Kopi',
      type: 'expense',
      accountId: bank.id,
      categoryId: FOOD_ID,
      amount: 28_000,
      note: 'Oat latte',
      description: 'Corner cafe',
    });
    expect(createBmRes.status).toBe(201);
    const bmId = (createBmRes.data as { id: string }).id;

    const patchBmRes = await apiJson('PATCH', `/api/v1/bookmarks/${bmId}`, {
      name: 'Iced Kopi',
    });
    expect(patchBmRes.status).toBe(200);
    expect(patchBmRes.data).toMatchObject({
      id: bmId,
      name: 'Iced Kopi',
      amount: 28_000,
      feeAmount: 0,
      note: 'Oat latte',
      description: 'Corner cafe',
    });

    // 5. twice_a_month schedule creation & run-due
    const schedRes = await apiJson('POST', '/api/v1/schedules', {
      type: 'income',
      cadence: 'twice_a_month',
      nextRunDate: '2026-12-01',
      accountId: bank.id,
      categoryId: SALARY_ID,
      amount: 2_000_000,
      note: 'Semi-monthly paycheck',
    });
    expect(schedRes.status).toBe(201);
    const schedId = (schedRes.data as { id: string }).id;

    const runDueRes = await apiJson('POST', '/api/v1/schedules/run-due', {
      upToDate: '2027-01-05',
    });
    expect(runDueRes.status).toBe(200);
    expect((runDueRes.data as { generatedCount: number }).generatedCount).toBe(3);

    const schedAfter = await apiJson('GET', `/api/v1/schedules/${schedId}`);
    expect(schedAfter.status).toBe(200);
    expect((schedAfter.data as { nextRunDate: string }).nextRunDate).toBe('2027-01-16');
  });

  it('enforces full CSP, Permissions-Policy, and rejects Sec-Fetch-Site: same-site on /api', async () => {
    const res = await dispatchRaw('GET', '/api/v1/health');
    expect(res.status).toBe(200);
    const csp = String(res.headers['content-security-policy'] ?? '');
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(String(res.headers['permissions-policy'] ?? '')).toContain('camera=()');

    const sameSite = await dispatchRaw('GET', '/api/v1/health', {
      headers: { 'sec-fetch-site': 'same-site' },
    });
    expect(sameSite.status).toBe(403);
    expect(JSON.parse(sameSite.body.toString('utf8'))).toMatchObject({
      error: { code: 'FORBIDDEN_ORIGIN' },
    });

    const sameOrigin = await dispatchRaw('GET', '/api/v1/health', {
      headers: { 'sec-fetch-site': 'same-origin' },
    });
    expect(sameOrigin.status).toBe(200);
    expect(sameOrigin.headers['cache-control']).toBe('no-store');

    // Verify Pino request logger strips query string (?q=secret) and default redaction covers CF Access JWT
    const capturedLogs: string[] = [];
    const capturingLogger = pino(
      { level: 'info' },
      {
        write(chunk: string) {
          capturedLogs.push(chunk);
        },
      },
    );
    const loggedApp = createApp({ db, logger: capturingLogger });
    const loggedRes = await dispatchRaw('GET', '/api/v1/transactions?q=secret-salary', {
      targetApp: loggedApp,
    });
    expect(loggedRes.status).toBe(200);
    const httpLogLine = capturedLogs.find((line) => line.includes('http_request'));
    expect(httpLogLine).toBeDefined();
    expect(httpLogLine).not.toContain('secret-salary');
    expect(JSON.parse(httpLogLine ?? '{}')).toMatchObject({
      method: 'GET',
      path: '/api/v1/transactions',
      statusCode: 200,
    });
  });

  it('covers route-level wiring for categories, calendar, monthly, bulk, stats drill-down, targets, transfer-expense, reorder, and deletes', async () => {
    const bankRes = await apiJson('POST', '/api/v1/accounts', {
      groupId: groupByName('Bank'),
      name: 'Route Bank',
      initialBalance: 1_000_000,
    });
    const bankId = (bankRes.data as { id: string }).id;
    const cashRes = await apiJson('POST', '/api/v1/accounts', {
      groupId: groupByName('Cash'),
      name: 'Route Cash',
      initialBalance: 200_000,
    });
    const cashId = (cashRes.data as { id: string }).id;

    // Accounts reorder
    expect(
      (await apiJson('PATCH', '/api/v1/accounts/reorder', { orderedIds: [cashId, bankId] })).status,
    ).toBe(200);

    // Categories CRUD + 204 delete
    const catCreate = await apiJson('POST', '/api/v1/categories', {
      type: 'expense',
      name: 'TempCat',
      icon: 'tag',
    });
    expect(catCreate.status).toBe(201);
    const catId = (catCreate.data as { id: string }).id;
    expect((await apiJson('GET', '/api/v1/categories')).status).toBe(200);
    expect((await apiJson('GET', `/api/v1/categories/${catId}`)).status).toBe(200);
    expect((await apiJson('PATCH', `/api/v1/categories/${catId}`, { name: 'TempCat2' })).status).toBe(
      200,
    );
    expect((await dispatchRaw('DELETE', `/api/v1/categories/${catId}`)).status).toBe(204);

    // Transactions calendar, monthly, bulk, delete
    const txRes = await apiJson('POST', '/api/v1/transactions', {
      type: 'expense',
      txDate: '2026-12-12',
      accountId: bankId,
      categoryId: FOOD_ID,
      amount: 55_000,
      note: 'Nasi Padang',
    });
    const txId = (txRes.data as { id: string }).id;
    expect((await apiJson('GET', '/api/v1/transactions/calendar?month=2026-12')).status).toBe(200);
    expect((await apiJson('GET', '/api/v1/transactions/monthly?year=2026')).status).toBe(200);
    expect(
      (
        await apiJson('POST', '/api/v1/transactions/bulk', {
          action: 'update_note',
          ids: [txId],
          note: 'Updated Padang',
        })
      ).status,
    ).toBe(200);
    expect(
      (await apiJson('GET', `/api/v1/stats/category/${FOOD_ID}?anchorMonth=2026-12`)).status,
    ).toBe(200);
    expect((await dispatchRaw('DELETE', `/api/v1/transactions/${txId}`)).status).toBe(204);

    // Budget targets CRUD
    expect((await apiJson('GET', '/api/v1/budget/targets')).status).toBe(200);
    expect(
      (
        await apiJson('PUT', `/api/v1/budget/targets/${FOOD_ID}`, {
          monthKey: 'DEFAULT',
          targetAmount: 1_500_000,
        })
      ).status,
    ).toBe(200);
    expect((await apiJson('GET', `/api/v1/budget/targets/${FOOD_ID}`)).status).toBe(200);
    expect((await dispatchRaw('DELETE', `/api/v1/budget/targets/${FOOD_ID}/DEFAULT`)).status).toBe(
      204,
    );

    // Settings transfer-expense
    expect((await apiJson('GET', '/api/v1/settings/transfer-expense')).status).toBe(200);
    expect(
      (await apiJson('PUT', `/api/v1/settings/transfer-expense/${cashId}`, { isOnBudget: false }))
        .status,
    ).toBe(200);

    // Bookmarks reorder + delete, Schedules patch + delete, Notes delete
    const bm = await apiJson('POST', '/api/v1/bookmarks', {
      name: 'BM1',
      type: 'expense',
      accountId: bankId,
      categoryId: FOOD_ID,
      amount: 20_000,
    });
    const bmId = (bm.data as { id: string }).id;
    expect(
      (await apiJson('PATCH', '/api/v1/bookmarks/reorder', { orderedIds: [bmId] })).status,
    ).toBe(200);
    expect((await dispatchRaw('DELETE', `/api/v1/bookmarks/${bmId}`)).status).toBe(204);

    const sc = await apiJson('POST', '/api/v1/schedules', {
      type: 'expense',
      cadence: 'every_month',
      nextRunDate: '2026-12-28',
      accountId: bankId,
      categoryId: FOOD_ID,
      amount: 50_000,
    });
    const scId = (sc.data as { id: string }).id;
    expect((await apiJson('PATCH', `/api/v1/schedules/${scId}`, { isActive: false })).status).toBe(
      200,
    );
    expect((await dispatchRaw('DELETE', `/api/v1/schedules/${scId}`)).status).toBe(204);

    const nt = await apiJson('POST', '/api/v1/notes', {
      noteDate: '2026-12-26',
      title: 'Temp',
      body: 'Delete me',
    });
    const ntId = (nt.data as { id: string }).id;
    expect((await dispatchRaw('DELETE', `/api/v1/notes/${ntId}`)).status).toBe(204);
  });
});
