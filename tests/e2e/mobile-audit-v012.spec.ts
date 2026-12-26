import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { jakartaMonth } from '@granary/shared';
import { expect, test, type Page } from '@playwright/test';
import { startServer, type ServerHandle } from '../../api/dist/server.js';

const BANK_GROUP_ID = '10000000-0000-4000-8000-000000000002';
const FOOD_CATEGORY_ID = '20000000-0000-4000-8000-000000000101';

let handle: ServerHandle | null = null;
let baseUrl = '';
let tempDir = '';
const savedEnv: Record<string, string | undefined> = {};
const ENV_KEYS = ['GRANARY_DB_PATH', 'PORT', 'HOST', 'LOG_LEVEL', 'GRANARY_ALLOWED_HOSTS'] as const;

async function navigateToTab(
  page: Page,
  tabLabel: 'Trans.' | 'Stats' | 'Accounts' | 'Budget' | 'More',
): Promise<void> {
  const nav = page.locator('nav[aria-label="Primary"]').filter({ visible: true }).first();
  await nav.getByRole('link', { name: tabLabel, exact: true }).click();
}

test.describe('Granary v0.1.2 Real-Device Mobile UI Audit Regressions (360x802)', () => {
  test.use({ viewport: { width: 360, height: 802 } });

  test.beforeAll(async () => {
    for (const key of ENV_KEYS) {
      savedEnv[key] = process.env[key];
    }
    tempDir = mkdtempSync(path.join(os.tmpdir(), 'granary-v012-'));
    const tempDbPath = path.join(tempDir, 'granary.sqlite');
    process.env['GRANARY_DB_PATH'] = tempDbPath;
    process.env['PORT'] = '0';
    process.env['HOST'] = '127.0.0.1';
    process.env['LOG_LEVEL'] = 'silent';
    delete process.env['GRANARY_ALLOWED_HOSTS'];

    const currentMonth = jakartaMonth();
    const firstOfMonth = `${currentMonth}-01`;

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

    const addr = handle.server.address() as AddressInfo | null;
    if (addr === null) {
      throw new Error('Failed to bind ephemeral E2E port');
    }
    baseUrl = `http://127.0.0.1:${String(addr.port)}`;

    const accRes = await fetch(`${baseUrl}/api/v1/accounts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'BCA',
        groupId: BANK_GROUP_ID,
        initialBalance: 1_000_000,
        initialBalanceDate: firstOfMonth,
      }),
    });
    expect(accRes.ok).toBe(true);
    const acc = (await accRes.json()) as { id: string };

    const walletRes = await fetch(`${baseUrl}/api/v1/accounts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Wallet',
        groupId: BANK_GROUP_ID,
        initialBalance: 300_000,
        initialBalanceDate: firstOfMonth,
      }),
    });
    expect(walletRes.ok).toBe(true);

    const bmRes = await fetch(`${baseUrl}/api/v1/bookmarks`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Coffee Run',
        type: 'expense',
        accountId: acc.id,
        categoryId: FOOD_CATEGORY_ID,
        amount: 25_000,
        note: 'Iced latte',
      }),
    });
    expect(bmRes.ok).toBe(true);

    const longParentRes = await fetch(`${baseUrl}/api/v1/categories`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Education & Campus Supplies',
        type: 'expense',
      }),
    });
    expect(longParentRes.ok).toBe(true);
    const longParent = (await longParentRes.json()) as { id: string };

    const longChildRes = await fetch(`${baseUrl}/api/v1/categories`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Textbooks',
        type: 'expense',
        parentId: longParent.id,
      }),
    });
    expect(longChildRes.ok).toBe(true);

    for (let i = 1; i <= 15; i += 1) {
      const day = String(Math.min(26, i + 1)).padStart(2, '0');
      const txRes = await fetch(`${baseUrl}/api/v1/transactions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          type: 'expense',
          txDate: `${currentMonth}-${day}`,
          occurredAt: new Date(`${currentMonth}-${day}T12:00:00+07:00`).toISOString(),
          accountId: acc.id,
          categoryId: FOOD_CATEGORY_ID,
          amount: 15_000 + i * 1_000,
          note: `Meal #${String(i)}`,
        }),
      });
      expect(txRes.ok).toBe(true);
    }
  });

  test.afterAll(async () => {
    try {
      if (handle !== null) {
        await handle.close();
      }
    } finally {
      if (tempDir !== '') {
        rmSync(tempDir, { recursive: true, force: true });
      }
      for (const key of ENV_KEYS) {
        const prev = savedEnv[key];
        if (prev === undefined) {
          Reflect.deleteProperty(process.env, key);
        } else {
          process.env[key] = prev;
        }
      }
    }
  });

  test('More sub-pages do not cover primary action buttons with sticky header', async ({ page }) => {
    await page.goto(baseUrl);
    await navigateToTab(page, 'More');

    const checks: readonly { readonly section: string; readonly button: string }[] = [
      { section: 'Bookmarks', button: 'New Bookmark' },
      { section: 'Categories', button: 'New Category' },
      { section: 'Repeat Schedules', button: 'New Schedule' },
    ];

    for (const check of checks) {
      await page.getByRole('button', { name: new RegExp(check.section) }).click();
      const backBtn = page.getByRole('button', { name: 'More', exact: true });
      await expect(backBtn).toBeVisible();
      const stickyBar = backBtn.locator('..');
      const actionBtn = page.getByRole('button', { name: check.button });
      await expect(actionBtn).toBeVisible();

      const stickyBox = await stickyBar.boundingBox();
      const actionBox = await actionBtn.boundingBox();
      expect(stickyBox).not.toBeNull();
      expect(actionBox).not.toBeNull();
      if (stickyBox !== null && actionBox !== null) {
        expect(
          actionBox.y,
          `${check.button} (y=${String(actionBox.y)}) is covered by More sticky header (bottom=${String(stickyBox.y + stickyBox.height)})`,
        ).toBeGreaterThanOrEqual(stickyBox.y + stickyBox.height - 1);
      }

      await backBtn.click();
    }
  });

  test('SQLite Database Backup card stacks cleanly on 360px without crushing text', async ({ page }) => {
    await page.goto(baseUrl);
    await navigateToTab(page, 'More');
    await page.getByRole('button', { name: /Settings & Data/ }).click();

    const heading = page.getByRole('heading', { name: 'SQLite Database Backup' });
    const description = page.getByText(/Downloads a consistent, self-contained SQLite snapshot/);
    await expect(heading).toBeVisible();
    await heading.scrollIntoViewIfNeeded();

    const [headingBox, descBox] = await Promise.all([heading.boundingBox(), description.boundingBox()]);
    expect(headingBox).not.toBeNull();
    expect(descBox).not.toBeNull();
    if (headingBox !== null && descBox !== null) {
      expect(
        descBox.width,
        `SQLite Database Backup description width (${String(descBox.width)}px) is crushed`,
      ).toBeGreaterThanOrEqual(240);
      expect(
        headingBox.height,
        `SQLite Database Backup heading wrapped onto multiple lines (${String(headingBox.height)}px)`,
      ).toBeLessThanOrEqual(32);
    }

    const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(scrollWidth).toBeLessThanOrEqual(360);
  });

  test('Edit Bookmark modal action footer fits on one row at 360px', async ({ page }) => {
    await page.goto(baseUrl);
    await navigateToTab(page, 'More');
    await page.getByRole('button', { name: /Bookmarks/ }).click();

    const editBtn = page.getByRole('button', { name: 'Edit Coffee Run' });
    await expect(editBtn).toBeVisible();
    await editBtn.click();

    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();

    const deleteBtn = dialog.getByRole('button', { name: 'Delete' });
    const cancelBtn = dialog.getByRole('button', { name: 'Cancel' });
    const saveBtn = dialog.getByRole('button', { name: /Save/ });

    const [delBox, canBox, savBox] = await Promise.all([
      deleteBtn.boundingBox(),
      cancelBtn.boundingBox(),
      saveBtn.boundingBox(),
    ]);
    expect(delBox).not.toBeNull();
    expect(canBox).not.toBeNull();
    expect(savBox).not.toBeNull();
    if (delBox !== null && canBox !== null && savBox !== null) {
      expect(
        Math.abs(delBox.y - savBox.y),
        `Edit Bookmark Delete (y=${String(delBox.y)}) and Save (y=${String(savBox.y)}) wrapped onto 2 rows`,
      ).toBeLessThanOrEqual(4);
      expect(Math.abs(canBox.y - savBox.y)).toBeLessThanOrEqual(4);
    }
  });

  test('Switching top-level tabs resets scroll position to top', async ({ page }) => {
    await page.goto(baseUrl);
    await expect(page.getByText('Meal #15')).toBeVisible();

    await page.evaluate(() => {
      window.scrollTo(0, 600);
    });
    const scrolledY = await page.evaluate(() => window.scrollY);
    expect(scrolledY).toBeGreaterThan(200);

    await navigateToTab(page, 'Budget');
    await expect(page.getByText('Ready to Assign')).toBeVisible();

    const afterPos = await page.evaluate(() => ({
      windowY: window.scrollY,
      mainTop: document.querySelector('main')?.scrollTop ?? 0,
    }));
    expect(afterPos.windowY).toBe(0);
    expect(afterPos.mainTop).toBe(0);
  });

  test('Tapping active Accounts tab from Total Stats returns to Accounts root list', async ({ page }) => {
    await page.goto(baseUrl);
    await navigateToTab(page, 'Accounts');

    const totalBtn = page.getByRole('button', { name: /Total Stats/i });
    await expect(totalBtn).toBeVisible();
    await totalBtn.click();
    await expect(page.getByRole('button', { name: 'Back to accounts' })).toBeVisible();

    await navigateToTab(page, 'Accounts');
    await expect(page.getByRole('button', { name: /Total Stats/i })).toBeVisible();
  });

  test('FAB is suppressed on Monthly, Total, and Note sub-tabs and clears Daily bottom row', async ({
    page,
  }) => {
    await page.goto(baseUrl);
    const fab = page.getByRole('button', { name: 'New transaction' });
    await expect(fab).toBeVisible();

    const tablist = page.getByRole('tablist', { name: 'Transactions views' });
    await tablist.getByRole('tab', { name: 'Monthly' }).click();
    await expect(fab).toBeHidden();

    await tablist.getByRole('tab', { name: 'Total' }).click();
    await expect(fab).toBeHidden();

    await tablist.getByRole('tab', { name: 'Note' }).click();
    await expect(fab).toBeHidden();

    await tablist.getByRole('tab', { name: 'Daily' }).click();
    await expect(fab).toBeVisible();

    await page.evaluate(() => {
      window.scrollTo(0, document.documentElement.scrollHeight);
    });
    const lastRow = page.getByText('Meal #1', { exact: true }).locator('xpath=ancestor::li[1]');
    const [lastBox, fabBox] = await Promise.all([lastRow.boundingBox(), fab.boundingBox()]);
    expect(lastBox).not.toBeNull();
    expect(fabBox).not.toBeNull();
    if (lastBox !== null && fabBox !== null) {
      expect(
        lastBox.y + lastBox.height,
        `Last Daily row (bottom=${String(lastBox.y + lastBox.height)}) overlaps FAB (top=${String(fabBox.y)})`,
      ).toBeLessThanOrEqual(fabBox.y);
    }
  });

  test('New Note modal keeps Create Note button clear of viewport bottom and closes on browser back', async ({
    page,
  }) => {
    await page.goto(baseUrl);
    const tablist = page.getByRole('tablist', { name: 'Transactions views' });
    await tablist.getByRole('tab', { name: 'Note' }).click();

    await page.getByRole('button', { name: 'New Note', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await dialog.evaluate((el) => Promise.all(el.getAnimations().map((anim) => anim.finished)));

    const createBtn = dialog.getByRole('button', { name: 'Create Note' });
    await dialog.locator('> div').evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    const btnBox = await createBtn.boundingBox();
    expect(btnBox).not.toBeNull();
    if (btnBox !== null) {
      expect(
        btnBox.y + btnBox.height,
        `Create Note button bottom (${String(btnBox.y + btnBox.height)}) is too close to viewport bottom`,
      ).toBeLessThanOrEqual(802 - 16);
    }

    await page.goBack();
    await expect(dialog).toBeHidden();
    expect(new URL(page.url()).pathname).toBe('/');
  });

  test('EntryPanel sheet keeps Amount separate from fields and preserves Bookmark icon width', async ({
    page,
  }) => {
    await page.goto(baseUrl);
    await page.getByText('Meal #15').first().click();

    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();

    const bookmarkBtn = dialog.getByRole('toolbar', { name: 'Entry actions' }).getByRole('button', {
      name: 'Bookmark',
    });
    const bookmarkSvgBox = await bookmarkBtn.locator('svg').boundingBox();
    expect(bookmarkSvgBox).not.toBeNull();
    if (bookmarkSvgBox !== null) {
      expect(
        bookmarkSvgBox.width,
        `Bookmark toolbar icon crushed to ${String(bookmarkSvgBox.width)}px`,
      ).toBeGreaterThanOrEqual(12);
    }

    const amountBtn = dialog.getByRole('button', { name: /Amount/ });
    const categoryBtn = dialog.getByRole('button', { name: /Category/ });
    const [amountBox, catBox] = await Promise.all([amountBtn.boundingBox(), categoryBtn.boundingBox()]);
    expect(amountBox).not.toBeNull();
    expect(catBox).not.toBeNull();
    if (amountBox !== null && catBox !== null) {
      expect(amountBox.y + amountBox.height).toBeLessThanOrEqual(catBox.y + 1);
    }

    await dialog.getByRole('tab', { name: 'Transfer' }).click();
    const fromBtn = dialog.getByRole('button', { name: /From/ });
    const [amountBox2, fromBox] = await Promise.all([amountBtn.boundingBox(), fromBtn.boundingBox()]);
    expect(amountBox2).not.toBeNull();
    expect(fromBox).not.toBeNull();
    if (amountBox2 !== null && fromBox !== null) {
      expect(amountBox2.y + amountBox2.height).toBeLessThanOrEqual(fromBox.y + 1);
    }
  });

  test('RupiahInput suppresses duplicate inner input focus outline', async ({ page }) => {
    await page.goto(baseUrl);
    await navigateToTab(page, 'Budget');

    const input = page.locator('input[inputmode="numeric"]').filter({ visible: true }).first();
    await expect(input).toBeVisible();
    await input.focus();

    const styles = await input.evaluate((el) => {
      const inner = getComputedStyle(el);
      const wrapper = el.parentElement ? getComputedStyle(el.parentElement) : null;
      return {
        innerOutlineStyle: inner.outlineStyle,
        wrapperOutlineStyle: wrapper?.outlineStyle ?? 'none',
      };
    });
    expect(styles.innerOutlineStyle).toBe('none');
    expect(styles.wrapperOutlineStyle).not.toBe('none');
  });

  test('CategoryPicker chevron stays inside button bounds on long category names', async ({ page }) => {
    await page.goto(baseUrl);
    await page.getByRole('button', { name: 'New transaction' }).click();

    const keypadDialog = page.getByRole('dialog', { name: 'Entry Amount' });
    await expect(keypadDialog).toBeVisible();
    await keypadDialog.getByRole('button', { name: 'Close' }).click();

    const entryDialog = page.getByRole('dialog', { name: 'New Entry' });
    await entryDialog.getByRole('button', { name: /Category/ }).click();

    const picker = page.getByRole('dialog', { name: 'Expense Category' });
    await expect(picker).toBeVisible();

    const longOption = picker.getByRole('option', { name: 'Education & Campus Supplies' });
    await longOption.scrollIntoViewIfNeeded();
    const [optBox, chevronBox] = await Promise.all([
      longOption.boundingBox(),
      longOption.locator('svg').boundingBox(),
    ]);
    expect(optBox).not.toBeNull();
    expect(chevronBox).not.toBeNull();
    if (optBox !== null && chevronBox !== null) {
      expect(
        chevronBox.x + chevronBox.width,
        `Chevron right (${String(chevronBox.x + chevronBox.width)}) overflows option button right (${String(optBox.x + optBox.width)})`,
      ).toBeLessThanOrEqual(optBox.x + optBox.width + 1);
    }
  });

  test('Note empty state renders a single primary create CTA', async ({ page }) => {
    await page.goto(baseUrl);
    const tablist = page.getByRole('tablist', { name: 'Transactions views' });
    await tablist.getByRole('tab', { name: 'Note' }).click();

    await expect(page.getByRole('button', { name: 'New Note', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: /Add First Note/ })).toBeHidden();
  });

  test('CategoryDrillDown spaces separator before account name', async ({ page }) => {
    await page.goto(baseUrl);
    await navigateToTab(page, 'Stats');

    const foodRow = page.getByRole('button', { name: /Food/ }).first();
    await expect(foodRow).toBeVisible();
    await foodRow.click();

    await expect(page.getByText('Meal #15').first()).toBeVisible();
    const firstRowMeta = page.getByText('Meal #15').first().locator('xpath=ancestor::button[1]');
    const dot = firstRowMeta.locator('span[aria-hidden="true"]', { hasText: '·' }).first();
    const acct = firstRowMeta.locator('span', { hasText: /^BCA$/ }).first();
    const [dotBox, acctBox] = await Promise.all([dot.boundingBox(), acct.boundingBox()]);
    expect(dotBox).not.toBeNull();
    expect(acctBox).not.toBeNull();
    if (dotBox !== null && acctBox !== null) {
      expect(acctBox.x).toBeGreaterThanOrEqual(dotBox.x + dotBox.width + 2);
    }
  });

  test('SearchDrawer uses middot separator and Budget uses accurate save copy', async ({ page }) => {
    await page.goto(baseUrl);
    await page.getByRole('button', { name: 'Search transactions' }).click();

    const searchDialog = page.getByRole('dialog');
    await expect(searchDialog).toBeVisible();
    await searchDialog.getByRole('button', { name: /Advanced Filters/ }).click();

    const categoryOptions = await searchDialog.getByLabel('Category').locator('option').allTextContents();
    expect(categoryOptions.some((opt) => opt.includes(' · '))).toBe(true);
    expect(categoryOptions.some((opt) => opt.includes(' > '))).toBe(false);

    await searchDialog.getByRole('button', { name: 'Close' }).click();
    await navigateToTab(page, 'Budget');
    await expect(page.getByText(/tap Check or press Enter to save/i)).toBeVisible();
  });

  test('Nested EntryPanel auto-advance sheets unwind cleanly on browser back', async ({ page }) => {
    await page.goto(baseUrl);
    await page.getByRole('button', { name: 'New transaction' }).click();

    const keypadDialog = page.getByRole('dialog', { name: 'Entry Amount' });
    await expect(keypadDialog).toBeVisible();
    await keypadDialog.getByRole('button', { name: '5', exact: true }).click();
    await keypadDialog.getByRole('button', { name: '000', exact: true }).click();
    await keypadDialog.getByRole('button', { name: 'Apply', exact: true }).click();

    // Auto-advanced from AmountKeypadSheet -> CategoryPicker (coalesced via replaceState)
    const categoryDialog = page.getByRole('dialog', { name: 'Expense Category' });
    await expect(categoryDialog).toBeVisible();

    // First Back closes only CategoryPicker, leaving New Entry open
    await page.goBack();
    await expect(categoryDialog).toBeHidden();
    const entryDialog = page.getByRole('dialog', { name: 'New Entry' });
    await expect(entryDialog).toBeVisible();

    // Second Back closes New Entry and stays on /
    await page.goBack();
    await expect(entryDialog).toBeHidden();
    expect(new URL(page.url()).pathname).toBe('/');
  });
});
