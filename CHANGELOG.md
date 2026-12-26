# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.2] - 2026-12-26

### Fixed
- Fixed `More` mobile sub-page sticky header offset (`sticky top-0`) so primary action buttons (`New Bookmark`, `New Category`, `New Schedule`) and section headings are no longer covered.
- Fixed mobile `EntryPanel` nested scroll squeeze and action-bar icon crushing by using a single scroll container with a safe-area sticky footer and native compact toolbar buttons.
- Fixed `RupiahInput` duplicate white focus ring on Android Chrome by placing global `:focus-visible` inside `@layer base` so the inner input's `focus-visible:outline-none` takes effect while keeping the wrapper focus outline.
- Fixed `DataAndSettingsPanel` `SQLite Database Backup` card squeezing text on `360px` viewports, `BookmarksManager` edit modal footer wrapping onto two rows, and `CategoryPicker` chevron/badge overflow on long category names.
- Fixed `ModalSheet` bottom safe-area clearance (`px-4 pt-4 pb-[calc(1.75rem+env(safe-area-inset-bottom))]`) so bottom action buttons in `New Note` and `Edit Bookmark` stay clear of the Android gesture bar.
- Reset scroll position (`main` and `window`) on top-level tab and `More` section transitions, popped active `Accounts` and `More` detail views back to root on active-tab re-tap, suppressed the mobile FAB on `Monthly`/`Total`/`Note` sub-tabs, and increased `DailyView` bottom padding so the FAB clears the last transaction row.
- Added a LIFO browser-history stack (`modalHistory.ts`) with deferred unwind and `replaceState` coalescing so the Android Back gesture closes only the topmost `ModalSheet` without leaving the app or desynchronizing nested auto-advance drawers.
- Removed the duplicate empty-state CTA in `NoteView`, fixed missing middot spacing in `CategoryDrillDown`, unified `SearchDrawer` subcategory separators (`·`), aligned `BudgetScreen` inline-save helper copy with actual controls, and suppressed repeated category titles on note-less mobile `DailyView` rows.

## [0.1.1] - 2026-12-26

### Fixed
- Decoupled physical on-budget cash boundaries from `Transfer-Expense` reporting so disabling `transfer_expense_enabled` preserves accurate `onBudgetCash`, `Ready to Assign`, and `Transfer Fee` parity across `Budget`, `Trans.`, and `Stats`, and prevents off-budget-to-off-budget transfer fees from affecting on-budget cash.
- Seeded FIFO `Age of Money` buckets from positive on-budget opening balances (`initial_balance` / `initial_balance_date`) in chronological order.
- Enforced Transfer-Expense category validation during bulk account reassignment (`POST /api/v1/transactions/bulk`).
- Routed Excel export and SQLite backup downloads in `More -> Settings & Data` through the authenticated API client so expired edge sessions trigger re-authentication instead of saving HTML login pages.
- Replaced blanket `0.01ms` `prefers-reduced-motion` override with targeted motion reduction and expanded mobile tap targets on `RupiahInput` and `AmountKeypad` (`Clear`).

### Changed
- Eliminated redundant full-history SQLite scans in `GET /api/v1/budget/:month`, `AccountsService.getTotalStats()`, and `AccountsService.getAccountLedger()`, pushed category filters into SQL for 8-month `Stats` drill-downs, and added additive indexes (`003_v011_indexes.sql`) on `transactions(schedule_id)` and `notes(is_pinned, note_date)`.

### Security
- Enforced full `Content-Security-Policy` (`script-src 'self'` with static `theme-init.js`), `Permissions-Policy`, `Cache-Control: no-store` on `/api`, and `Sec-Fetch-Site` rejection of `same-site` requests.
- Added single-flight concurrency locks (`429 TOO_MANY_REQUESTS`) for `.xlsx` import workers and `VACUUM INTO` SQLite backups, fail-closed ZIP central-directory uncompressed-size pre-checks (`50 MB` cap), `0700`/`0600` temp/data directory hardening, and startup cleanup of orphaned backup directories.
- Stripped query strings from Pino HTTP request logs, redacted `cf-access-jwt-assertion` headers, validated `PORT` on startup, and disabled credential persistence in GitHub Actions checkout.

## [0.1.0] - 2026-12-19

### Added
- Daily transaction tracking (`Trans.`) with Daily, Calendar, Monthly, Total, and Note views, search, filters, bulk actions, bookmarks, and 14-cadence repeat schedules.
- Transaction entry with a 4x4 keypad, 5x4 calculator, split transactions, and on-budget or off-budget transfers using integer Rupiah (`IDR`) and `Asia/Jakarta` dates.
- Spending and income breakdowns (`Stats`) across Weekly, Monthly, Annually, and custom periods with 8-month category drill-downs.
- Account management (`Accounts`) with Assets and Liabilities Net Worth, grouped ordering, hidden accounts, opening balance dates, 6-month charts, and per-account ledgers.
- Zero-based envelope budgeting (`Budget`) with monthly rollover, `Ready to Assign`, `Move Money`, `Age of Money` (FIFO), `Daily Spend Allowance`, and `Financial Runway` (`avg_3m` and `assigned_burn`).
- Settings and data portability (`More`) with two-level categories, `Transfer-Expense` rules, Dark/Light/System themes, Excel (`.xlsx`) import with dry-run preview and export, and SQLite backup downloads.
- Single-process self-hosted server with REST API (`/api/v1`) and optional `GRANARY_ALLOWED_HOSTS` allowlist.

[Unreleased]: https://github.com/hafidzrafi/granary/compare/v0.1.2...HEAD
[0.1.2]: https://github.com/hafidzrafi/granary/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/hafidzrafi/granary/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/hafidzrafi/granary/releases/tag/v0.1.0
