import { existsSync } from 'node:fs';
import type { Server } from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { APP_VERSION } from '@granary/shared';
import { createApp, createDefaultLogger } from './app.js';
import { openDatabase } from './db/connection.js';
import { migrateDatabase } from './db/migrate.js';
import { seedDefaults } from './db/seed.js';
import { cleanupStaleBackupDirs } from './services/backup.js';

export const logger = createDefaultLogger();

export function getApiMetadata(): { name: string; version: string } {
  return { name: 'granary-api', version: APP_VERSION };
}

export interface ServerHandle {
  readonly server: Server;
  readonly close: () => Promise<void>;
}

/**
 * Parses a comma-separated GRANARY_ALLOWED_HOSTS env value into a trimmed allowlist.
 * Returns undefined when unset or empty so createApp keeps its localhost-only default.
 */
export function parseAllowedHosts(raw: string | undefined): readonly string[] | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const hosts = raw
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  return hosts.length > 0 ? hosts : undefined;
}

/**
 * Opens SQLite, applies migrations and default seeds, and starts the Express 5 HTTP server.
 */
export function startServer(): ServerHandle {
  const dbPath = process.env['GRANARY_DB_PATH'] ?? './data/granary.sqlite';
  const rawPort = process.env['PORT'] ?? '3000';
  const port = Number(rawPort);
  if (rawPort.trim() === '' || !Number.isInteger(port) || port < 0 || port > 65_535) {
    throw new Error(`Invalid PORT environment variable: ${rawPort}`);
  }
  const host = process.env['HOST'] ?? '127.0.0.1';
  const allowedHosts = parseAllowedHosts(process.env['GRANARY_ALLOWED_HOSTS']);

  cleanupStaleBackupDirs();
  const db = openDatabase(dbPath);
  migrateDatabase(db);
  seedDefaults(db);

  const candidateWebDist = path.resolve(import.meta.dirname, '../../web/dist');
  const webDistDir = existsSync(candidateWebDist) ? candidateWebDist : undefined;

  const app = createApp({
    db,
    logger,
    ...(webDistDir !== undefined ? { webDistDir } : {}),
    ...(allowedHosts !== undefined ? { allowedHosts } : {}),
  });
  const server = app.listen(port, host, () => {
    logger.info(
      { host, port, dbPath, version: APP_VERSION, customAllowedHosts: allowedHosts !== undefined },
      'granary_api_started',
    );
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
  let shuttingDown = false;
  const shutdown = (): void => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    void handle.close().finally(() => {
      process.exit(0);
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
