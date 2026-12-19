# Granary

Self-hosted personal finance app combining daily transaction tracking with zero-based envelope budgeting. Built with Express 5, native Node.js SQLite (`node:sqlite`), and React 19; amounts are stored as integer Rupiah (`IDR`) and dates use `Asia/Jakarta` (`WIB`).

## Requirements

- Node.js `>=26.0.0` (built-in `node:sqlite`)
- npm `>=11.0.0`

## Setup

```sh
git clone https://github.com/hafidzrafi/granary.git
cd granary
npm install
cp .env.example .env
npm run build
```

## Configuration

| Variable | Default | Description |
|---|---|---|
| `PORT` | `3000` | HTTP server port |
| `HOST` | `127.0.0.1` | HTTP bind address |
| `GRANARY_ALLOWED_HOSTS` | `localhost`, `127.0.0.1`, `[::1]` | Comma-separated `Host` allowlist for deployments behind a reverse proxy or tunnel |
| `GRANARY_DB_PATH` | `./data/granary.sqlite` | SQLite database file path |
| `LOG_LEVEL` | `info` | Pino log level |

## Usage

Start the server serving both `/api/v1` and the built web client (reads `.env` if present):

```sh
node --env-file-if-exists=.env api/dist/server.js
```

Check health:

```sh
curl -s http://127.0.0.1:3000/api/v1/health
```

Expected response:

```json
{"status":"ok","version":"0.1.0","db":true}
```

## Scope

- **Trans.:** Daily grouped ledger, bulk actions, Calendar grid with day sheet, Monthly weekly totals, monthly budget progress with Excel export, notes, search, filter summary, and entry drawers (4x4 keypad, 5x4 calculator, split transactions, and on-budget/off-budget transfers).
- **Stats:** Weekly, Monthly, Annually, and custom Period breakdowns with donut charts and 8-month category drill-downs.
- **Accounts:** Assets and Liabilities Net Worth summary, grouped ordering, hidden accounts, opening balance dates, 6-month charts, and per-account ledgers.
- **Budget:** Zero-based monthly envelopes with rollover, `Ready to Assign`, `Move Money`, `Age of Money` (FIFO), `Daily Spend Allowance`, and `Financial Runway` (`avg_3m` and `assigned_burn`).
- **More:** Two-level categories, `Transfer-Expense` on-budget account rules, 14-cadence repeat schedules, bookmarks, Dark/Light/System themes, Excel (`.xlsx`) import with dry-run preview and export, and SQLite backup downloads (`VACUUM INTO`).

## Known Limitations

- Single-user only, with no built-in authentication or cloud sync; put it behind an authenticated reverse proxy or tunnel before exposing it beyond localhost.
- `IDR`-only integer amounts (no FX conversion).
- No bank scraping, credit card billing cycles, or installment plans.

## Development

```sh
npm run typecheck
npm run lint
npm test
npm run build
npm run test:e2e
```

CI runs `npx vitest run --exclude api/tests/perf.test.ts` before `npx vitest run api/tests/perf.test.ts` so the 50,000-transaction latency benchmark runs without parallel worker contention.

For frontend hot reload against a separately running API server:

```sh
npm run dev --workspace=@granary/web
```

## License

GNU AGPL-3.0. See [LICENSE](LICENSE).
