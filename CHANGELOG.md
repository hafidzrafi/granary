# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.0] - 2026-12-19

### Added
- Daily transaction tracking (`Trans.`) with Daily, Calendar, Monthly, Total, and Note views, search, filters, bulk actions, bookmarks, and 14-cadence repeat schedules.
- Transaction entry with a 4x4 keypad, 5x4 calculator, split transactions, and on-budget or off-budget transfers using integer Rupiah (`IDR`) and `Asia/Jakarta` dates.
- Spending and income breakdowns (`Stats`) across Weekly, Monthly, Annually, and custom periods with 8-month category drill-downs.
- Account management (`Accounts`) with Assets and Liabilities Net Worth, grouped ordering, hidden accounts, opening balance dates, 6-month charts, and per-account ledgers.
- Zero-based envelope budgeting (`Budget`) with monthly rollover, `Ready to Assign`, `Move Money`, `Age of Money` (FIFO), `Daily Spend Allowance`, and `Financial Runway` (`avg_3m` and `assigned_burn`).
- Settings and data portability (`More`) with two-level categories, `Transfer-Expense` rules, Dark/Light/System themes, Excel (`.xlsx`) import with dry-run preview and export, and SQLite backup downloads.
- Single-process self-hosted server with REST API (`/api/v1`) and optional `GRANARY_ALLOWED_HOSTS` allowlist.

[Unreleased]: https://github.com/hafidzrafi/granary/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/hafidzrafi/granary/releases/tag/v0.1.0
