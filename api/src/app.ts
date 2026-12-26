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
  readonly allowedHosts?: readonly string[] | RegExp;
}

const DEFAULT_ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;

function isHostAllowed(
  host: string | undefined,
  allowedHosts: readonly string[] | RegExp,
): boolean {
  if (host === undefined || host.length === 0) {
    return false;
  }
  if (allowedHosts instanceof RegExp) {
    return allowedHosts.test(host);
  }
  const lower = host.toLowerCase();
  return allowedHosts.some((entry) => entry.toLowerCase() === lower);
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

function isPayloadTooLargeError(err: unknown): boolean {
  if (!(err instanceof Error)) {
    return false;
  }
  const candidate = err as unknown as Record<string, unknown>;
  return (
    candidate['type'] === 'entity.too.large' ||
    candidate['status'] === 413 ||
    candidate['statusCode'] === 413
  );
}

export function createDefaultLogger(): Logger {
  return pino({
    level: process.env['LOG_LEVEL'] ?? 'info',
    redact: [
      'req.headers.authorization',
      'req.headers.cookie',
      'req.headers["cf-access-jwt-assertion"]',
    ],
  });
}

/**
 * Creates the Express 5 application wiring all /api/v1 routes, structured Pino request logging,
 * centralized Zod/domain error handling, and optional built SPA static fallback.
 */
export function createApp(options: CreateAppOptions): Express {
  const { db, webDistDir } = options;
  const logger = options.logger ?? createDefaultLogger();
  const allowedHosts = options.allowedHosts ?? DEFAULT_ALLOWED_HOSTS;
  const app = express();

  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
    );
    next();
  });

  app.use((req, res, next) => {
    const startNs = process.hrtime.bigint();
    res.on('finish', () => {
      const durationMs = Number(process.hrtime.bigint() - startNs) / 1_000_000;
      logger.info(
        {
          method: req.method,
          path: req.originalUrl.split('?')[0] ?? req.path,
          statusCode: res.statusCode,
          durationMs: Math.round(durationMs * 100) / 100,
        },
        'http_request',
      );
    });
    next();
  });

  app.use((req, res, next) => {
    if (!isHostAllowed(req.headers.host, allowedHosts)) {
      res.status(403).json({
        error: {
          code: 'FORBIDDEN_HOST',
          message: 'Forbidden Host header',
        },
      });
      return;
    }
    next();
  });

  app.use('/api', (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    const rawSecFetchSite = req.headers['sec-fetch-site'];
    const secFetchSite =
      typeof rawSecFetchSite === 'string' ? rawSecFetchSite.trim().toLowerCase() : undefined;
    if (
      secFetchSite !== undefined &&
      secFetchSite !== 'same-origin' &&
      secFetchSite !== 'none'
    ) {
      res.status(403).json({
        error: {
          code: 'FORBIDDEN_ORIGIN',
          message: 'Cross-site API requests are not allowed',
        },
      });
      return;
    }

    const rawOrigin = req.headers.origin;
    if (typeof rawOrigin === 'string' && rawOrigin.length > 0) {
      const host = (req.headers.host ?? '').toLowerCase();
      const normalizedOrigin = rawOrigin.toLowerCase();
      if (normalizedOrigin !== `http://${host}` && normalizedOrigin !== `https://${host}`) {
        res.status(403).json({
          error: {
            code: 'FORBIDDEN_ORIGIN',
            message: 'Cross-origin API requests are not allowed',
          },
        });
        return;
      }
    }

    next();
  });

  app.use(/^(?!\/api\/v1\/import\/excel\/?$).*/, express.json({ limit: '1mb' }));
  app.post('/api/v1/import/excel', express.json({ limit: '15mb' }));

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

    if (isPayloadTooLargeError(err)) {
      res.status(413).json({
        error: {
          code: 'PAYLOAD_TOO_LARGE',
          message: 'Request body exceeds maximum allowed size',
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
