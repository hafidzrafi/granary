import { existsSync } from 'node:fs';
import type { Server } from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { APP_VERSION } from '@granary/shared';
import { createApp, createDefaultLogger } from './app.js';
import { openDatabase } from './db/connection.js';
import { migrateDatabase } from './db/migrate.js';
import { seedDefaults } from './db/seed.js';

export const logger = createDefaultLogger();

export function getApiMetadata(): { name: string; version: string } {
  return { name: 'granary-api', version: APP_VERSION };
}

export interface ServerHandle {
  readonly server: Server;
  readonly close: () => Promise<void>;
}

/**
 * Opens SQLite, applies migrations and default seeds, and starts the Express 5 HTTP server.
 */
export function startServer(): ServerHandle {
  const dbPath = process.env['GRANARY_DB_PATH'] ?? './data/granary.sqlite';
  const port = Number(process.env['PORT'] ?? '3000');
  const host = process.env['HOST'] ?? '127.0.0.1';

  const db = openDatabase(dbPath);
  migrateDatabase(db);
  seedDefaults(db);

  const candidateWebDist = path.resolve(import.meta.dirname, '../../web/dist');
  const webDistDir = existsSync(candidateWebDist) ? candidateWebDist : undefined;

  const app = createApp({ db, logger, webDistDir });
  const server = app.listen(port, host, () => {
    logger.info({ host, port, dbPath, version: APP_VERSION }, 'granary_api_started');
  });

  const close = async (): Promise<void> => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => {
        if (err !== undefined) {
          reject(err);
        } else {
          resolve();
        }
      });
    });
    db.close();
  };

  return { server, close };
}

const entryArg = process.argv[1];
if (entryArg !== undefined && import.meta.url === pathToFileURL(entryArg).href) {
  const handle = startServer();
  const shutdown = (): void => {
    void handle.close().finally(() => {
      process.exit(0);
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
