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
const FOOD_CATEGORY_ID = '20000000-0000-4000-8000-000000000101';
const TRANSPORT_CATEGORY_ID = '20000000-0000-4000-8000-000000000102';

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

async function openEntrySurface(page: Page, isMobile: boolean): Promise<Locator> {
  if (isMobile) {
    await page.getByRole('button', { name: 'New transaction' }).click();
    const dialog = page.getByRole('dialog', { name: 'New Entry' });
    await expect(dialog).toBeVisible();
    // P1-7: fresh mobile New Entry auto-opens the Entry Amount keypad
    const keypadDialog = page.getByRole('dialog', { name: 'Entry Amount' });
    await expect(keypadDialog).toBeVisible();
    return dialog;
  }
  const aside = page.locator('aside[aria-label="Transaction entry"]');
  await expect(aside).toBeVisible();
  return aside;
}

async function dismissMobileAmountKeypadIfOpen(page: Page): Promise<void> {
  const keypadDialog = page.getByRole('dialog', { name: 'Entry Amount' });
  if (await keypadDialog.isVisible()) {
    await keypadDialog.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(keypadDialog).toBeHidden();
  }
}

async function setEntryAmount(page: Page, entryRoot: Locator, isMobile: boolean, digits: string): Promise<void> {
  if (isMobile) {
    const keypadDialog = page.getByRole('dialog', { name: 'Entry Amount' });
    if (!(await keypadDialog.isVisible())) {
      await entryRoot.getByRole('button', { name: /Amount/i }).click();
      await expect(keypadDialog).toBeVisible();
    }
    await enterAmountOnKeypad(keypadDialog, digits);
    await keypadDialog.getByRole('button', { name: 'Apply', exact: true }).click();
    await expect(keypadDialog).toBeHidden();
  } else {
    await enterAmountOnKeypad(entryRoot, digits);
  }
}

async function pickCategory(page: Page, categoryName: string, dialogTitle: 'Income Category' | 'Expense Category'): Promise<void> {
  const dialog = page.getByRole('dialog', { name: dialogTitle });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('listbox', { name: 'Parent categories' }).getByRole('option', { name: categoryName }).click();
  await expect(dialog).toBeHidden();
}

test.describe('Granary v0.1.0 E2E journeys', () => {
  test.beforeAll(async () => {
    tempDbPath = path.join(os.tmpdir(), `granary-e2e-${randomUUID()}.sqlite`);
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

    const createAccount = async (body: Record<string, unknown>): Promise<void> => {
      const res = await fetch(`${baseUrl}/api/v1/accounts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        throw new Error(`Seed account failed: ${String(res.status)}`);
      }
    };

    await createAccount({
      groupId: BANK_GROUP_ID,
      name: 'Main Bank',
      initialBalance: 5_000_000,
      isOnBudget: true,
    });
    await createAccount({
      groupId: SAVINGS_GROUP_ID,
      name: 'Emergency Vault',
      initialBalance: 10_000_000,
      isOnBudget: false,
    });
    await createAccount({
      groupId: LOANS_GROUP_ID,
      name: 'Home Loan',
      initialBalance: -2_000_000,
      isOnBudget: false,
    });

    const targetRes = await fetch(`${baseUrl}/api/v1/budget/targets/${FOOD_CATEGORY_ID}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ monthKey: 'DEFAULT', targetAmount: 750_000 }),
    });
    if (!targetRes.ok) {
      throw new Error(`Seed target failed: ${String(targetRes.status)}`);
    }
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

  test('covers full 5-tab ledger, split, off-budget transfer, stats, accounts, budget, and settings flow', async ({
    page,
    request,
  }, testInfo) => {
    const isMobile = testInfo.project.name === 'mobile';
    await page.goto(baseUrl, { waitUntil: 'networkidle' });

    // Mobile polish check: all 5 Trans. sub-tabs fit within the 390px viewport without clipping Note
    if (isMobile) {
      const noteTab = page.getByRole('tab', { name: 'Note', exact: true });
      await expect(noteTab).toBeVisible();
      const noteBox = await noteTab.boundingBox();
      expect(noteBox).not.toBeNull();
      if (noteBox !== null) {
        expect(noteBox.x + noteBox.width).toBeLessThanOrEqual(390);
      }
    }

    // 1. Create Income transaction via UI
    {
      const entry = await openEntrySurface(page, isMobile);
      if (isMobile) {
        await dismissMobileAmountKeypadIfOpen(page);
      }
      await entry.getByRole('tab', { name: 'Income', exact: true }).click();
      await setEntryAmount(page, entry, isMobile, '3000000');
      if (isMobile) {
        // Mobile auto-advances Amount -> Income Category -> Select Account
        await pickCategory(page, 'Salary', 'Income Category');
        const accountDialog = page.getByRole('dialog', { name: 'Select Account' });
        await expect(accountDialog).toBeVisible();
        await accountDialog.getByRole('button', { name: /Main Bank/i }).click();
        await expect(accountDialog).toBeHidden();
      } else {
        await entry.getByRole('button', { name: /Category/i }).click();
        await pickCategory(page, 'Salary', 'Income Category');
      }
      await entry.getByPlaceholder('Merchant or memo').fill('E2E Monthly Salary');
      await entry.getByRole('button', { name: 'Save Entry', exact: true }).click();
      await expect(page.getByText('E2E Monthly Salary')).toBeVisible();
    }

    // 2. Create Expense transaction via UI
    {
      const entry = await openEntrySurface(page, isMobile);
      if (!isMobile) {
        await entry.getByRole('tab', { name: 'Expenses', exact: true }).click();
      }
      await setEntryAmount(page, entry, isMobile, '150000');
      if (isMobile) {
        await pickCategory(page, 'Food', 'Expense Category');
        const accountDialog = page.getByRole('dialog', { name: 'Select Account' });
        await expect(accountDialog).toBeVisible();
        await accountDialog.getByRole('button', { name: /Main Bank/i }).click();
        await expect(accountDialog).toBeHidden();
      } else {
        await entry.getByRole('button', { name: /Category/i }).click();
        await pickCategory(page, 'Food', 'Expense Category');
      }
      await entry.getByPlaceholder('Merchant or memo').fill('E2E Warung Lunch');
      await entry.getByRole('button', { name: 'Save Entry', exact: true }).click();
      await expect(page.getByText('E2E Warung Lunch')).toBeVisible();
    }

    // 3. Create Manual Split transaction (verifying Remaining: Rp 0 parity guard)
    {
      const entry = await openEntrySurface(page, isMobile);
      if (!isMobile) {
        await entry.getByRole('tab', { name: 'Expenses', exact: true }).click();
      }
      await setEntryAmount(page, entry, isMobile, '200000');
      if (isMobile) {
        // Dismiss auto-advanced Expense Category picker so we can switch to Split mode
        const catDialog = page.getByRole('dialog', { name: 'Expense Category' });
        await expect(catDialog).toBeVisible();
        await catDialog.getByRole('button', { name: 'Close', exact: true }).click();
        await expect(catDialog).toBeHidden();
      }
      await entry.getByRole('button', { name: '+ Split', exact: true }).click();

      const splitDialog = page.getByRole('dialog', { name: 'Split Expense' });
      await expect(splitDialog).toBeVisible();
      await expect(splitDialog.getByText(/Remaining:\s*Rp 0/)).toBeVisible();

      // Assign categories to both split lines and verify Remaining != Rp 0 disables Apply Splits
      const selectCatButtons = splitDialog.getByRole('button', { name: /Category/i });
      await selectCatButtons.nth(0).click();
      await pickCategory(page, 'Food', 'Expense Category');
      await selectCatButtons.nth(1).click();
      await pickCategory(page, 'Household', 'Expense Category');

      const splitAmountButtons = splitDialog.getByRole('button', { name: /Amount/i });
      await splitAmountButtons.nth(0).click();
      const splitKeypad = page.getByRole('dialog', { name: 'Split Line Amount' });
      await expect(splitKeypad).toBeVisible();
      await enterAmountOnKeypad(splitKeypad, '120000');
      await splitKeypad.getByRole('button', { name: 'Apply', exact: true }).click();
      await expect(splitKeypad).toBeHidden();
      await expect(splitDialog.getByRole('button', { name: 'Apply Splits', exact: true })).toBeDisabled();

      await splitAmountButtons.nth(1).click();
      await expect(splitKeypad).toBeVisible();
      await enterAmountOnKeypad(splitKeypad, '80000');
      await splitKeypad.getByRole('button', { name: 'Apply', exact: true }).click();
      await expect(splitKeypad).toBeHidden();
      await expect(splitDialog.getByText(/Remaining:\s*Rp 0/)).toBeVisible();
      await expect(splitDialog.getByRole('button', { name: 'Apply Splits', exact: true })).toBeEnabled();
      await splitDialog.getByRole('button', { name: 'Apply Splits', exact: true }).click();
      await expect(splitDialog).toBeHidden();

      // Verify changing parent amount away from split total disables Save Entry until parity is restored
      await setEntryAmount(page, entry, isMobile, '250000');
      await expect(entry.getByRole('button', { name: 'Save Entry', exact: true })).toBeDisabled();
      await setEntryAmount(page, entry, isMobile, '200000');
      await expect(entry.getByRole('button', { name: 'Save Entry', exact: true })).toBeEnabled();

      await entry.getByPlaceholder('Merchant or memo').fill('E2E Supermarket Split');
      await entry.getByRole('button', { name: 'Save Entry', exact: true }).click();
      await expect(page.getByText('E2E Supermarket Split')).toBeVisible();
    }

    // 4. Create Off-Budget Transfer (Main Bank -> Emergency Vault) requiring expense category
    {
      const entry = await openEntrySurface(page, isMobile);
      if (isMobile) {
        await dismissMobileAmountKeypadIfOpen(page);
      }
      await entry.getByRole('tab', { name: 'Transfer', exact: true }).click();
      await setEntryAmount(page, entry, isMobile, '500000');
      if (isMobile) {
        // Mobile auto-advances Transfer Amount -> Transfer Accounts picker
        const transferAccountsDialog = page.getByRole('dialog', { name: 'Transfer Accounts' });
        await expect(transferAccountsDialog).toBeVisible();
        await transferAccountsDialog.getByRole('button', { name: 'Done', exact: true }).click();
        await expect(transferAccountsDialog).toBeHidden();
      }
      await expect(entry.getByRole('button', { name: /From\s+Main Bank/i })).toBeVisible();
      await expect(entry.getByRole('button', { name: /To\s+Emergency Vault/i })).toBeVisible();
      await entry.getByRole('button', { name: /Expense Category/i }).click();
      await pickCategory(page, 'Other Expense', 'Expense Category');
      await entry.getByPlaceholder('Merchant or memo').fill('E2E Vault Move');
      await entry.getByRole('button', { name: 'Save Entry', exact: true }).click();
      await expect(page.getByText('E2E Vault Move')).toBeVisible();
    }

    // 5. Verify remaining Trans. sub-tabs (Calendar, Monthly, Total, Note)
    for (const subTab of ['Calendar', 'Monthly', 'Total', 'Note'] as const) {
      await page.getByRole('tab', { name: subTab, exact: true }).click();
      await expect(page.getByRole('tab', { name: subTab, exact: true })).toHaveAttribute('aria-selected', 'true');
    }
    await page.getByRole('tab', { name: 'Daily', exact: true }).click();
    await expect(page.getByText('E2E Warung Lunch')).toBeVisible();

    // Verify tapping an entry inline on desktop Trans. then switching tabs does not open a stale Edit modal
    if (!isMobile) {
      await page.getByRole('button', { name: /E2E Warung Lunch/i }).click();
      await expect(
        page.locator('aside[aria-label="Transaction entry"]').getByRole('heading', { name: 'Edit Entry' }),
      ).toBeVisible();
    }

    // 6. Verify Stats + Category Drill-Down + cross-tab Edit Entry sheet
    await navigateToTab(page, 'Stats');
    await expect(page.getByRole('dialog', { name: 'Edit Entry' })).toBeHidden();
    await expect(page.getByRole('img', { name: /Expenses breakdown totaling/i })).toBeVisible();
    await page.getByRole('button', { name: /Food/i }).first().click();
    await expect(page.getByRole('img', { name: /8-month/i })).toBeVisible();
    await expect(page.getByText('E2E Warung Lunch')).toBeVisible();
    await page.getByRole('button', { name: /E2E Warung Lunch/i }).click();
    const editSheet = page.getByRole('dialog', { name: 'Edit Entry' });
    await expect(editSheet).toBeVisible();
    await editSheet.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(editSheet).toBeHidden();

    // 7. Verify Accounts Net Worth + Total Stats + Account Detail
    await navigateToTab(page, 'Accounts');
    await expect(page.getByRole('heading', { name: 'Accounts', exact: true })).toBeVisible();
    await expect(page.getByText('Main Bank').first()).toBeVisible();
    await expect(page.getByText('Emergency Vault').first()).toBeVisible();
    await expect(page.getByText('Home Loan').first()).toBeVisible();

    await page.getByRole('button', { name: 'Total Stats', exact: true }).click();
    await expect(page.getByRole('img', { name: /Net Worth/i })).toBeVisible();
    if (isMobile) {
      await page.getByRole('button', { name: 'Back to accounts', exact: true }).click();
    }
    await page.getByRole('button', { name: /Main Bank/i }).first().click();
    await expect(page.getByRole('tab', { name: 'Daily', exact: true })).toBeVisible();
    await expect(page.getByText('E2E Monthly Salary')).toBeVisible();

    // 8. Verify Budget (Ready to Assign, inline Assigned, Apply Target, Move Money, Runway toggle)
    await navigateToTab(page, 'Budget');
    await expect(page.getByRole('heading', { name: 'Ready to Assign', exact: true })).toBeVisible();
    const metricsRegion = page.getByRole('region', { name: 'Financial health metrics' });
    await expect(metricsRegion.getByText('Age of Money')).toBeVisible();
    await expect(metricsRegion.getByText('Daily Spend Allowance')).toBeVisible();
    await expect(metricsRegion.getByText('Financial Runway')).toBeVisible();

    // Inline edit Assigned for Transport (visible input depending on viewport)
    const transportInput = page
      .locator('input[aria-label="Assigned amount for Transport"]')
      .filter({ visible: true })
      .first();
    await transportInput.fill('300000');
    await transportInput.press('Enter');
    await expect(transportInput).toHaveValue('300.000');

    // One-tap Apply Target on Food (configured at Rp 750.000)
    const applyTargetBtn = page
      .getByRole('button', { name: 'Apply Target', exact: true })
      .filter({ visible: true })
      .first();
    await applyTargetBtn.click();
    const foodInput = page
      .locator('input[aria-label="Assigned amount for Food"]')
      .filter({ visible: true })
      .first();
    await expect(foodInput).toHaveValue('750.000');

    // Move Money modal: move Rp 50.000 from Food to Transport
    await page.locator('header').getByRole('button', { name: 'Move Money', exact: true }).click();
    const moveDialog = page.getByRole('dialog', { name: 'Move Money' });
    await expect(moveDialog).toBeVisible();
    await moveDialog.getByLabel('From').selectOption(FOOD_CATEGORY_ID);
    await moveDialog.getByLabel('To').selectOption(TRANSPORT_CATEGORY_ID);
    await moveDialog.getByLabel('Amount (IDR)').fill('50000');
    await expect(moveDialog.getByRole('region', { name: 'Before and after balance preview' })).toBeVisible();
    await moveDialog.getByRole('button', { name: 'Move Money', exact: true }).click();
    await expect(moveDialog).toBeHidden();
    await expect(foodInput).toHaveValue('700.000');
    await expect(transportInput).toHaveValue('350.000');

    // Financial Runway burn mode toggle
    const assignedBurnRadio = page.getByRole('radio', { name: 'Assigned Burn', exact: true });
    await assignedBurnRadio.click();
    await expect(assignedBurnRadio).toHaveAttribute('aria-checked', 'true');
    const avg3mRadio = page.getByRole('radio', { name: '3-Month Avg', exact: true });
    await avg3mRadio.click();
    await expect(avg3mRadio).toHaveAttribute('aria-checked', 'true');

    // 9. Verify More (Schedules + Theme Dark/Light toggle + SQLite Backup 200 OK)
    await navigateToTab(page, 'More');
    await page.getByRole('button', { name: /Repeat Schedules/i }).click();
    await expect(page.getByRole('button', { name: /Run Due Now/i })).toBeVisible();
    if (isMobile) {
      await page.getByRole('button', { name: 'More', exact: true }).click();
    }

    await page.getByRole('button', { name: /Settings & Data/i }).click();
    await expect(page.getByRole('heading', { name: 'Theme', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Light', exact: true }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await page.getByRole('button', { name: 'Dark', exact: true }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

    // Verify SQLite backup download endpoint returns 200 OK with valid SQLite magic header
    const backupRes = await request.get(`${baseUrl}/api/v1/backup/sqlite`);
    expect(backupRes.status()).toBe(200);
    const backupBytes = await backupRes.body();
    expect(backupBytes.subarray(0, 15).toString('utf8')).toBe('SQLite format 3');
  });
});
