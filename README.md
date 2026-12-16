# Granary

Self-hosted personal finance web application that combines a five-tab daily transaction ledger with zero-based envelope budgeting, backed by Express 5, native Node.js SQLite (`node:sqlite`), and React 19. All monetary values use integer Rupiah (`IDR`) and calendar dates resolve in `Asia/Jakarta` (`WIB`).

## Requirements

- Node.js `>=26.0.0` (built-in `node:sqlite`)
- npm `>=11.0.0`

## Setup

Install workspace dependencies, copy the environment template, and build the API and web client:

```sh
npm install
cp .env.example .env
npm run build
```

## Configuration

| Variable | Default | Description |
|---|---|---|
| `PORT` | `3000` | HTTP server port |
| `HOST` | `127.0.0.1` | HTTP bind address |
| `GRANARY_ALLOWED_HOSTS` | `localhost`, `127.0.0.1`, `[::1]` | Optional comma-separated `Host` allowlist for authenticated reverse proxies/tunnels |
| `GRANARY_DB_PATH` | `./data/granary.sqlite` | SQLite database file path |
| `LOG_LEVEL` | `info` | Pino structured log level |

## Usage

Start the single-process server serving both `/api/v1` and the built React client:

```sh
node api/dist/server.js
```

Verify the running instance:

```sh
curl -s http://127.0.0.1:3000/api/v1/health
```

Expected response:

```json
{"status":"ok","version":"0.1.0","db":true}
```

## Scope

Granary organizes workflows across five tabs:

- **Trans.:** Daily grouped ledger with multi-select bulk actions, Calendar grid with day sheet, Monthly expandable weekly totals, Total category budget progress with Excel export, Note memos, Search, Filter summary, and contextual transaction entry (4x4 keypad, 5x4 calculator, manual split transactions, and on-budget/off-budget transfers).
- **Stats:** Weekly, Monthly, Annually, and custom Period breakdowns with SVG donut charts, ranked categories, and 8-month category/subcategory drill-downs.
- **Accounts:** Asset and Liability Net Worth summary, account groups, ordering, hidden accounts, 6-month Net Worth and deposit/withdrawal charts, and per-account ledgers.
- **Budget:** Zero-based monthly envelopes with rollover, `Ready to Assign`, atomic `Move Money`, `Age of Money` (FIFO), `Daily Spend Allowance`, and `Financial Runway` (`avg_3m` and `assigned_burn`).
- **More:** Two-level categories, `Transfer-Expense` on-budget account rules, 13-cadence repeat schedules, bookmarks, Dark/Light/System themes, Excel import (with dry-run preview) and export, and atomic SQLite `VACUUM INTO` backup downloads.

Intentional non-goals for `v0.1.0`: single-user local-first deployment (no cloud sync or user auth), IDR-only integer amounts (no FX conversion), no automated bank scraping, and no credit card billing cycles or installment plans.

## Development

Run the full verification suite from the repository root:

```sh
npm run typecheck
npm run lint
npm test
npm run build
npm run test:e2e
```

For Vite hot reload during frontend development while running the API server separately:

```sh
npm run dev --workspace=@granary/web
```

## License

GNU AGPL-3.0. See [LICENSE](LICENSE).
