import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { startServer, type ServerHandle } from '../../api/dist/server.js';

const BANK_GROUP_ID = '10000000-0000-4000-8000-000000000002';
const SAVINGS_GROUP_ID = '10000000-0000-4000-8000-000000000004';
const LOANS_GROUP_ID = '10000000-0000-4000-8000-000000000010';
const SALARY_CATEGORY_ID = '20000000-0000-4000-8000-000000000001';
const FOOD_CATEGORY_ID = '20000000-0000-4000-8000-000000000101';

let handle: ServerHandle | null = null;
let baseUrl = '';
let tempDbPath = '';

function cleanupTempDb(filePath: string): void {
  for (const suffix of ['', '-wal', '-shm']) {
    rmSync(`${filePath}${suffix}`, { force: true });
  }
}

async function navigateToTab(page: Page, tabLabel: 'Trans.' | 'Stats' | 'Accounts' | 'Budget' | 'More'): Promise<void> {
  const nav = page.locator('nav[aria-label="Primary"]').filter({ visible: true }).first();
  await nav.getByRole('link', { name: tabLabel, exact: true }).click();
}

async function enterAmountOnKeypad(container: Locator, digits: string): Promise<void> {
  const clearBtn = container.getByRole('button', { name: 'Clear amount' });
  if (await clearBtn.isVisible()) {
    await clearBtn.click();
  }
  let idx = 0;
  while (idx < digits.length) {
    if (digits.slice(idx, idx + 3) === '000') {
      await container.getByRole('button', { name: '000', exact: true }).click();
      idx += 3;
    } else {
      const ch = digits[idx];
      if (ch !== undefined) {
        await container.getByRole('button', { name: ch, exact: true }).click();
      }
      idx += 1;
    }
  }
}

async function assertZeroHorizontalOverflow(page: Page, maxWidth: number): Promise<void> {
  const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(scrollWidth).toBeLessThanOrEqual(maxWidth);
}

async function assertTablistFitsWithoutScroll(tablist: Locator, maxViewportWidth: number): Promise<void> {
  await expect(tablist).toBeVisible();
  const metrics = await tablist.evaluate((el) => ({
    scrollWidth: el.scrollWidth,
    clientWidth: el.clientWidth,
  }));
  expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth + 1);

  const tabs = tablist.getByRole('tab');
  const count = await tabs.count();
  expect(count).toBeGreaterThan(0);
  for (let i = 0; i < count; i += 1) {
    const tab = tabs.nth(i);
    const box = await tab.boundingBox();
    expect(box).not.toBeNull();
    if (box !== null) {
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(maxViewportWidth + 1);
    }
    const labelMetrics = await tab.evaluate((el) => ({
      text: el.textContent?.trim() ?? '',
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
    }));
    expect(
      labelMetrics.scrollWidth,
      `Tab "${labelMetrics.text}" label truncated (scrollWidth=${String(labelMetrics.scrollWidth)} > clientWidth=${String(labelMetrics.clientWidth)})`,
    ).toBeLessThanOrEqual(labelMetrics.clientWidth + 1);
  }
}

async function assertKpiSummaryNotClipped(section: Locator, maxViewportWidth: number): Promise<void> {
  await expect(section).toBeVisible();
  const summaryCheck = await section.evaluate((sec, maxWidth) => {
    const cards = Array.from(sec.children) as HTMLElement[];
    return cards.map((card) => {
      const cardRect = card.getBoundingClientRect();
      const amountEl = card.querySelector('.font-mono') as HTMLElement | null;
      const amountRect = amountEl?.getBoundingClientRect() ?? null;
      return {
        text: amountEl?.textContent?.trim() ?? '',
        cardRight: Math.round(cardRect.right),
        cardClippedViewport: cardRect.right > maxWidth + 1,
        amountScrollWidth: amountEl?.scrollWidth ?? 0,
        amountClientWidth: amountEl?.clientWidth ?? 0,
        amountClippedCard: amountEl !== null && amountEl.scrollWidth > amountEl.clientWidth + 1,
        amountOverflowsCardRect: amountRect !== null && amountRect.right > cardRect.right + 1,
      };
    });
  }, maxViewportWidth);

  expect(summaryCheck.length).toBe(3);
  for (const card of summaryCheck) {
    expect(card.cardClippedViewport, `Card "${card.text}" overflows viewport (${String(card.cardRight)}px)`).toBe(false);
    expect(
      card.amountClippedCard,
      `KPI "${card.text}" clipped inside StatCard (scrollWidth=${String(card.amountScrollWidth)} > clientWidth=${String(card.amountClientWidth)})`,
    ).toBe(false);
    expect(card.amountOverflowsCardRect, `KPI "${card.text}" spills past card border`).toBe(false);
  }
}

test.describe('Granary v0.1.0 Mobile-First Stabilization Regressions', () => {
  test.beforeAll(async () => {
    tempDbPath = path.join(os.tmpdir(), `granary-stab-${randomUUID()}.sqlite`);
    process.env['GRANARY_DB_PATH'] = tempDbPath;
    process.env['PORT'] = '0';
    process.env['HOST'] = '127.0.0.1';
    process.env['LOG_LEVEL'] = 'silent';

    handle = startServer();
    await new Promise<void>((resolve) => {
      if (handle?.server.listening) {
        resolve();
      } else {
        handle?.server.once('listening', () => {
          resolve();
        });
      }
    });

    const address = handle.server.address() as AddressInfo | null;
    if (address === null) {
      throw new Error('Failed to bind ephemeral E2E port');
    }
    baseUrl = `http://127.0.0.1:${String(address.port)}`;

    const postJson = async (urlPath: string, body: Record<string, unknown>): Promise<Record<string, unknown>> => {
      const res = await fetch(`${baseUrl}${urlPath}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const text = await res.text();
        throw new Error(`POST ${urlPath} failed (${String(res.status)}): ${text}`);
      }
      return (await res.json()) as Record<string, unknown>;
    };

    // Seed two accounts in Bank Accounts group + one in Savings + one in Loans for grouped reorder tests
    const primaryBank = await postJson('/api/v1/accounts', {
      groupId: BANK_GROUP_ID,
      name: 'BCA Main',
      initialBalance: 6_000_000,
      isOnBudget: true,
    });
    await postJson('/api/v1/accounts', {
      groupId: BANK_GROUP_ID,
      name: 'Mandiri Ops',
      initialBalance: 3_593_440,
      isOnBudget: true,
    });
    await postJson('/api/v1/accounts', {
      groupId: SAVINGS_GROUP_ID,
      name: 'Emergency Vault',
      initialBalance: 9_593_440,
      isOnBudget: false,
    });
    await postJson('/api/v1/accounts', {
      groupId: LOANS_GROUP_ID,
      name: 'Installment Plan',
      initialBalance: -2_450_000,
      isOnBudget: false,
    });

    const primaryAccountId = String(primaryBank['id']);
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(new Date());

    // Seed multi-million IDR transactions so Calendar & Monthly KPI strips show multi-million amounts
    await postJson('/api/v1/transactions', {
      type: 'income',
      occurredAt: new Date(`${today}T09:00:00+07:00`).toISOString(),
      txDate: today,
      accountId: primaryAccountId,
      categoryId: SALARY_CATEGORY_ID,
      amount: 9_593_440,
      note: 'Seed Multi-Million Income',
    });
    await postJson('/api/v1/transactions', {
      type: 'expense',
      occurredAt: new Date(`${today}T13:30:00+07:00`).toISOString(),
      txDate: today,
      accountId: primaryAccountId,
      categoryId: FOOD_CATEGORY_ID,
      amount: 6_000_000,
      note: 'Seed Multi-Million Expense',
    });
  });

  test.afterAll(async () => {
    if (handle !== null) {
      await handle.close();
      handle = null;
    }
    if (tempDbPath !== '') {
      cleanupTempDb(tempDbPath);
    }
  });

  test('360x800 layout: zero horizontal overflow, zero tablist scroll, zero KPI clipping, single Move Money button', async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name !== 'mobile', 'Mobile 360x800 viewport regression');

    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto(baseUrl, { waitUntil: 'networkidle' });

    // 1. Trans. sub-tab tablist fits 360px with zero horizontal scroll
    await assertZeroHorizontalOverflow(page, 360);
    await assertTablistFitsWithoutScroll(page.getByRole('tablist', { name: 'Transactions views' }), 360);

    // 2. Calendar KPI strip with multi-million IDR balances has zero clipping
    await page.getByRole('tab', { name: 'Calendar', exact: true }).click();
    const calendarSummary = page.locator('section[aria-label="Calendar monthly summary"]');
    await expect(calendarSummary.getByText('Rp 9.593.440')).toBeVisible();
    await assertZeroHorizontalOverflow(page, 360);
    await assertKpiSummaryNotClipped(calendarSummary, 360);

    // 3. Monthly KPI strip with multi-million IDR balances has zero clipping and no duplicate year switcher
    await page.getByRole('tab', { name: 'Monthly', exact: true }).click();
    const currentYear = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(new Date()).slice(0, 4);
    const monthlySummary = page.locator(`section[aria-label="Annual summary for ${currentYear}"]`);
    await expect(monthlySummary.getByText('Rp 9.593.440')).toBeVisible();
    await assertZeroHorizontalOverflow(page, 360);
    await assertKpiSummaryNotClipped(monthlySummary, 360);
    await expect(page.getByRole('button', { name: /Previous year/i })).toHaveCount(1);

    // 4. Total & Note sub-tabs fit 360px with zero overflow
    await page.getByRole('tab', { name: 'Total', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Compared Expenses', exact: true })).toBeVisible();
    await assertZeroHorizontalOverflow(page, 360);

    await page.getByRole('tab', { name: 'Note', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Notes', exact: true })).toBeVisible();
    await assertZeroHorizontalOverflow(page, 360);

    // 5. Stats period tablist fits 360px with zero horizontal scroll
    await navigateToTab(page, 'Stats');
    await expect(page.getByRole('img', { name: /Expenses breakdown totaling/i })).toBeVisible();
    await assertZeroHorizontalOverflow(page, 360);
    await assertTablistFitsWithoutScroll(page.getByRole('tablist', { name: 'Stats period mode' }), 360);

    // 6. Accounts & More fit 360px
    await navigateToTab(page, 'Accounts');
    await expect(page.getByRole('heading', { name: 'Accounts', exact: true })).toBeVisible();
    await assertZeroHorizontalOverflow(page, 360);

    await navigateToTab(page, 'More');
    await expect(page.getByRole('heading', { name: 'More', exact: true })).toBeVisible();
    await assertZeroHorizontalOverflow(page, 360);

    // 7. Budget fits 360px and renders exactly ONE Move Money button
    await navigateToTab(page, 'Budget');
    await expect(page.getByRole('heading', { name: 'Ready to Assign', exact: true })).toBeVisible();
    await assertZeroHorizontalOverflow(page, 360);
    await expect(page.getByRole('button', { name: 'Move Money', exact: true })).toHaveCount(1);
  });

  test('P0-1: Pin and Unpin note from Trans. -> Note preserves title and body after reload', async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name !== 'mobile', 'Mobile 360x800 viewport regression');

    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto(baseUrl, { waitUntil: 'networkidle' });

    await page.getByRole('tab', { name: 'Note', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Notes', exact: true })).toBeVisible();

    const noteTitle = 'Rent & Utilities Reminder';
    const noteBody = 'Transfer Rp 2.500.000 before the 25th and save receipt.';

    await page.getByRole('button', { name: 'New Note', exact: true }).click();
    const noteDialog = page.getByRole('dialog', { name: 'New Note' });
    await expect(noteDialog).toBeVisible();
    await noteDialog.getByLabel('Title').fill(noteTitle);
    await noteDialog.getByLabel('Memo').fill(noteBody);
    await noteDialog.getByRole('group', { name: 'Ribbon color picker' }).getByRole('button', { name: 'Butter', exact: true }).click();
    await noteDialog.getByRole('button', { name: 'Create Note', exact: true }).click();
    await expect(noteDialog).toBeHidden();

    await expect(page.getByText(noteTitle)).toBeVisible();
    await expect(page.getByText(noteBody)).toBeVisible();
    await expect(page.getByText('Butter', { exact: true })).toBeVisible();

    // Pin from list view (partial PATCH { isPinned: true })
    await page.getByRole('button', { name: 'Pin note', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Unpin note', exact: true })).toBeVisible();

    // Reload and verify title, body, color badge, and pinned state persisted intact
    await page.reload({ waitUntil: 'networkidle' });
    await page.getByRole('tab', { name: 'Note', exact: true }).click();
    await expect(page.getByText(noteTitle)).toBeVisible();
    await expect(page.getByText(noteBody)).toBeVisible();
    await expect(page.getByText('Butter', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Unpin note', exact: true })).toBeVisible();

    // Unpin from list view (partial PATCH { isPinned: false })
    await page.getByRole('button', { name: 'Unpin note', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Pin note', exact: true })).toBeVisible();

    // Reload and verify title, body, color badge, and unpinned state persisted intact
    await page.reload({ waitUntil: 'networkidle' });
    await page.getByRole('tab', { name: 'Note', exact: true }).click();
    await expect(page.getByText(noteTitle)).toBeVisible();
    await expect(page.getByText(noteBody)).toBeVisible();
    await expect(page.getByText('Butter', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Pin note', exact: true })).toBeVisible();
  });

  test('P0-2: Accounts -> Modify Account Orders renders drag handles + grouped order and persists after reload', async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name !== 'mobile', 'Mobile 360x800 viewport regression');

    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto(`${baseUrl}/accounts`, { waitUntil: 'networkidle' });
    await expect(page.getByRole('heading', { name: 'Accounts', exact: true })).toBeVisible();

    // Open Modify Account Orders modal
    await page.getByRole('button', { name: 'Account actions', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Modify Orders', exact: true }).click();

    const modal = page.getByRole('dialog', { name: 'Modify Account Orders' });
    await expect(modal).toBeVisible();

    // Assert grouped sections and GripVertical drag handles for groups and accounts
    await expect(modal.locator('section[aria-label="Assets groups"]')).toBeVisible();
    await expect(modal.locator('section[aria-label="Liabilities groups"]')).toBeVisible();

    const bcaHandle = modal.getByRole('button', { name: 'Drag to reorder BCA Main', exact: true });
    const mandiriHandle = modal.getByRole('button', { name: 'Drag to reorder Mandiri Ops', exact: true });
    const bankGroupHandle = modal.getByRole('button', { name: 'Drag to reorder Bank group', exact: true });
    const savingsGroupHandle = modal.getByRole('button', { name: 'Drag to reorder Savings group', exact: true });
    await expect(bcaHandle).toBeVisible();
    await expect(mandiriHandle).toBeVisible();
    await expect(bankGroupHandle).toBeVisible();
    await expect(savingsGroupHandle).toBeVisible();
    await expect(bcaHandle.locator('svg')).toBeVisible();

    // Reorder accounts within Bank using real Pointer Events drag on the GripVertical handle
    const mandiriBox = await mandiriHandle.boundingBox();
    const bcaBox = await bcaHandle.boundingBox();
    expect(mandiriBox).not.toBeNull();
    expect(bcaBox).not.toBeNull();
    if (mandiriBox !== null && bcaBox !== null) {
      await page.mouse.move(mandiriBox.x + mandiriBox.width / 2, mandiriBox.y + mandiriBox.height / 2);
      await page.mouse.down();
      await page.mouse.move(bcaBox.x + bcaBox.width / 2, bcaBox.y + bcaBox.height / 2, { steps: 10 });
      await page.mouse.up();
    }

    // Reorder asset groups using real Pointer Events drag on the Savings group handle
    const savingsGroupBox = await savingsGroupHandle.boundingBox();
    const bankGroupBox = await bankGroupHandle.boundingBox();
    expect(savingsGroupBox).not.toBeNull();
    expect(bankGroupBox).not.toBeNull();
    if (savingsGroupBox !== null && bankGroupBox !== null) {
      await page.mouse.move(
        savingsGroupBox.x + savingsGroupBox.width / 2,
        savingsGroupBox.y + savingsGroupBox.height / 2,
      );
      await page.mouse.down();
      await page.mouse.move(
        bankGroupBox.x + bankGroupBox.width / 2,
        bankGroupBox.y + bankGroupBox.height / 2,
        { steps: 10 },
      );
      await page.mouse.up();
    }

    await modal.getByRole('button', { name: 'Save Order', exact: true }).click();
    await expect(modal).toBeHidden();

    // Reload page and confirm both group order and intra-group account order persisted
    await page.reload({ waitUntil: 'networkidle' });
    const assetsSection = page.locator('section[aria-label="Assets"]');
    await expect(assetsSection).toBeVisible();

    const groupHeadings = (await assetsSection.locator('h3').allTextContents()).map((s) => s.trim());
    expect(groupHeadings).toEqual(['Savings', 'Bank']);

    const accountNames = await assetsSection
      .locator('ul li button')
      .evaluateAll((buttons) =>
        buttons.map((btn) => btn.querySelector('span.truncate')?.textContent?.trim() ?? ''),
      );
    expect(accountNames).toEqual(['Emergency Vault', 'Mandiri Ops', 'BCA Main']);
  });

  test('P1-7: New Entry on 360x800 opens full-screen, auto-opens Amount keypad, and saves cleanly via Continue and Save Entry', async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name !== 'mobile', 'Mobile 360x800 viewport regression');

    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto(baseUrl, { waitUntil: 'networkidle' });

    await page.getByRole('button', { name: 'New transaction', exact: true }).click();

    const entryDialog = page.getByRole('dialog', { name: 'New Entry' });
    await expect(entryDialog).toBeVisible();

    // Full-screen presentation on 360x800
    const entryBox = await entryDialog.boundingBox();
    expect(entryBox).not.toBeNull();
    if (entryBox !== null) {
      expect(entryBox.width).toBeGreaterThanOrEqual(359);
      expect(entryBox.height).toBeGreaterThanOrEqual(799);
    }

    // Auto-opens Entry Amount keypad immediately
    const keypadDialog = page.getByRole('dialog', { name: 'Entry Amount' });
    await expect(keypadDialog).toBeVisible();
    await enterAmountOnKeypad(keypadDialog, '45000');
    await keypadDialog.getByRole('button', { name: 'Apply', exact: true }).click();
    await expect(keypadDialog).toBeHidden();

    // Auto-advances to Expense Category -> Select Account
    const categoryDialog = page.getByRole('dialog', { name: 'Expense Category' });
    await expect(categoryDialog).toBeVisible();
    await categoryDialog.getByRole('listbox', { name: 'Parent categories' }).getByRole('option', { name: 'Food' }).click();
    await expect(categoryDialog).toBeHidden();

    const accountDialog = page.getByRole('dialog', { name: 'Select Account' });
    await expect(accountDialog).toBeVisible();
    await accountDialog.getByRole('button', { name: /BCA Main/i }).click();
    await expect(accountDialog).toBeHidden();

    // Save first entry via Continue -> stays open and re-opens Amount keypad for next entry
    await entryDialog.getByPlaceholder('Merchant or memo').fill('Stab Coffee Continue');
    await entryDialog.getByRole('button', { name: 'Continue', exact: true }).click();

    await expect(entryDialog).toBeVisible();
    await expect(keypadDialog).toBeVisible();

    // Complete second entry and finish via Save Entry -> closes full-screen sheet
    await enterAmountOnKeypad(keypadDialog, '75000');
    await keypadDialog.getByRole('button', { name: 'Apply', exact: true }).click();
    await expect(keypadDialog).toBeHidden();

    await expect(categoryDialog).toBeVisible();
    await categoryDialog.getByRole('listbox', { name: 'Parent categories' }).getByRole('option', { name: 'Food' }).click();
    await expect(categoryDialog).toBeHidden();

    await expect(accountDialog).toBeVisible();
    await accountDialog.getByRole('button', { name: /BCA Main/i }).click();
    await expect(accountDialog).toBeHidden();

    await entryDialog.getByPlaceholder('Merchant or memo').fill('Stab Dinner Save');
    await entryDialog.getByRole('button', { name: 'Save Entry', exact: true }).click();
    await expect(entryDialog).toBeHidden();

    // Both entries appear in Daily list
    await expect(page.getByText('Stab Coffee Continue')).toBeVisible();
    await expect(page.getByText('Stab Dinner Save')).toBeVisible();
  });
});
