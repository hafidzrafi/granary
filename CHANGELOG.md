# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- Monorepo workspace (`shared`, `api`, `web`) targeting Node.js `>=26.0.0`, TypeScript `6.0.3` strict mode, ESLint `10.17.0` flat config, Vitest `5.1.2`, and Playwright `1.65.0`.
- Shared integer Rupiah (`IDR`) parsing/formatting, `Asia/Jakarta` calendar and 14 repeat cadence date utilities, and Zod 4 API contracts (`@granary/shared`).
- Native `node:sqlite` (WAL + `BEGIN IMMEDIATE`) schema, migrations, default account groups, categories (including protected system `Transfer Fee`), and baseline settings.
- Express 5 REST API (`/api/v1`) covering accounts, categories, transactions (single, manual split, and on-budget/off-budget transfers), bulk actions, stats and 8-month category drill-downs, filter summaries, zero-based YNAB budget envelopes, atomic `moveMoney`, FIFO `Age of Money`, `Daily Spend Allowance`, `Financial Runway` (`avg_3m` and `assigned_burn`), repeat schedules, bookmarks, notes, settings, `.xlsx` import/export, and atomic `VACUUM INTO` SQLite backup downloads.
- Responsive 5-tab React 19 + Tailwind CSS 4 web client (`Trans.`, `Stats`, `Accounts`, `Budget`, `More`) with Dark and Light themes, contextual entry drawers (4x4 keypad, 5x4 calculator, 2-pane category picker, account grid, manual split parity guard), inline SVG analytics charts, zero-based budget workspace, and cross-tab transaction edit sheet.
- Unit, API integration, 50,000-transaction query latency benchmark, and desktop/mobile Playwright end-to-end test suites.
- GitHub Actions CI workflow running typecheck, lint, test, and build gates.
