import { existsSync } from 'node:fs';
import path from 'node:path';
import type { Database } from 'node:sqlite';
import { APP_VERSION, formatValidationError } from '@granary/shared';
import express, {
  type Express,
  type NextFunction,
  type Request,
  type Response,
} from 'express';
import { pino, type Logger } from 'pino';
import { ZodError } from 'zod';
import { createAccountsRouter } from './routes/accounts.js';
import { createBookmarksRouter } from './routes/bookmarks.js';
import { createBudgetRouter } from './routes/budget.js';
import { createCategoriesRouter } from './routes/categories.js';
import { createIoRouter } from './routes/io.js';
import { createNotesRouter } from './routes/notes.js';
import { createSchedulesRouter } from './routes/schedules.js';
import { createSettingsRouter } from './routes/settings.js';
import { createStatsRouter } from './routes/stats.js';
import { createTransactionsRouter } from './routes/transactions.js';

export interface CreateAppOptions {
  readonly db: Database;
  readonly logger?: Logger;
  readonly webDistDir?: string;
}

interface DomainLikeError {
  readonly code: string;
  readonly statusCode: number;
  readonly details?: unknown;
}

function isDomainLikeError(err: unknown): err is Error & DomainLikeError {
  if (!(err instanceof Error)) {
    return false;
  }
  const candidate = err as unknown as Record<string, unknown>;
  return (
    typeof candidate['code'] === 'string' &&
    typeof candidate['statusCode'] === 'number' &&
    Number.isInteger(candidate['statusCode'])
  );
}

function isJsonSyntaxError(err: unknown): boolean {
  if (!(err instanceof SyntaxError)) {
    return false;
  }
  const candidate = err as unknown as Record<string, unknown>;
  return candidate['status'] === 400;
}

export function createDefaultLogger(): Logger {
  return pino({
    level: process.env['LOG_LEVEL'] ?? 'info',
    redact: ['req.headers.authorization', 'req.headers.cookie'],
  });
}

/**
 * Creates the Express 5 application wiring all /api/v1 routes, structured Pino request logging,
 * centralized Zod/domain error handling, and optional built SPA static fallback.
 */
export function createApp(options: CreateAppOptions): Express {
  const { db, webDistDir } = options;
  const logger = options.logger ?? createDefaultLogger();
  const app = express();

  app.disable('x-powered-by');
  app.use((req, res, next) => {
    const startNs = process.hrtime.bigint();
    res.on('finish', () => {
      const durationMs = Number(process.hrtime.bigint() - startNs) / 1_000_000;
      logger.info(
        {
          method: req.method,
          path: req.originalUrl,
          statusCode: res.statusCode,
          durationMs: Math.round(durationMs * 100) / 100,
        },
        'http_request',
      );
    });
    next();
  });

  app.use(express.json({ limit: '16mb' }));

  app.get('/api/v1/health', (_req, res) => {
    const probe = db.prepare('SELECT 1 AS ok').get() as { ok: number } | undefined;
    res.json({
      status: 'ok',
      version: APP_VERSION,
      db: probe?.ok === 1,
    });
  });

  app.use('/api/v1/accounts', createAccountsRouter(db));
  app.use('/api/v1/categories', createCategoriesRouter(db));
  app.use('/api/v1/transactions', createTransactionsRouter(db));
  app.use('/api/v1/budget', createBudgetRouter(db));
  app.use('/api/v1/schedules', createSchedulesRouter(db));
  app.use('/api/v1/bookmarks', createBookmarksRouter(db));
  app.use('/api/v1/notes', createNotesRouter(db));
  app.use('/api/v1/settings', createSettingsRouter(db));
  app.use('/api/v1', createStatsRouter(db));
  app.use('/api/v1', createIoRouter(db));

  app.all('/api/{*splat}', (_req, res) => {
    res.status(404).json({
      error: {
        code: 'NOT_FOUND',
        message: 'API route not found',
      },
    });
  });

  if (webDistDir !== undefined && existsSync(webDistDir)) {
    const indexPath = path.join(webDistDir, 'index.html');
    app.use(express.static(webDistDir));
    if (existsSync(indexPath)) {
      app.get('/{*splat}', (_req, res) => {
        res.sendFile(indexPath);
      });
    }
  }

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof ZodError) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: formatValidationError(err),
          details: err.issues,
        },
      });
      return;
    }

    if (isDomainLikeError(err)) {
      res.status(err.statusCode).json({
        error: {
          code: err.code,
          message: err.message,
          ...(err.details !== undefined ? { details: err.details } : {}),
        },
      });
      return;
    }

    if (isJsonSyntaxError(err)) {
      res.status(400).json({
        error: {
          code: 'INVALID_JSON',
          message: 'Malformed JSON request body',
        },
      });
      return;
    }

    logger.error({ err }, 'unhandled_api_error');
    res.status(500).json({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Internal server error',
      },
    });
  });

  return app;
}
