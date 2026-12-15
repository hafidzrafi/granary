# Granary

Self-hosted personal finance web application combining daily ledger tracking with zero-based budgeting, powered by Express, SQLite (`node:sqlite`), and React.

## Requirements

- Node.js `>=26.0.0`
- npm `>=11.0.0`

## Setup

Install workspace dependencies and copy the example environment file:

```sh
npm install
cp .env.example .env
```

## Configuration

| Variable | Default | Description |
|---|---|---|
| `PORT` | `3000` | HTTP server port |
| `HOST` | `127.0.0.1` | HTTP bind address |
| `GRANARY_DB_PATH` | `./data/granary.sqlite` | SQLite database file path |
| `LOG_LEVEL` | `info` | Pino structured log level |

## Development

Run the workspace verification commands from the repository root:

```sh
npm run typecheck
npm run lint
npm test
npm run build
```
