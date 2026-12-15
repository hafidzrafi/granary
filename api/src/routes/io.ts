import type { Database } from 'node:sqlite';
import { jakartaDateSchema } from '@granary/shared';
import express, { Router, type Request } from 'express';
import { z } from 'zod';
import { BackupService } from '../services/backup.js';
import { ExcelService } from '../services/excel.js';
import { DomainError, parseWithSchema } from '../services/settings.js';

type TypedReq = Request<Record<string, string>, unknown, unknown>;

const exportQuerySchema = z.object({
  from: jakartaDateSchema.optional(),
  to: jakartaDateSchema.optional(),
});

const importJsonBodySchema = z.object({
  workbookBase64: z.string().min(1, { error: 'workbookBase64 is required' }),
  dryRun: z.boolean().default(true),
});

export function createIoRouter(db: Database): Router {
  const router = Router();
  const excelService = new ExcelService(db);
  const backupService = new BackupService(db);

  router.get('/export/excel', async (req: TypedReq, res) => {
    const query = parseWithSchema(exportQuerySchema, req.query);
    const buffer = await excelService.exportWorkbookBuffer(query);
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader('Content-Disposition', 'attachment; filename="granary-ledger.xlsx"');
    res.send(buffer);
  });

  router.post(
    '/import/excel',
    express.raw({
      type: [
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'application/octet-stream',
      ],
      limit: '10mb',
    }),
    async (req: TypedReq, res) => {
      if (Buffer.isBuffer(req.body)) {
        const dryRun = req.query['dryRun'] !== 'false';
        const result = await excelService.importWorkbook(req.body, { dryRun });
        res.json(result);
        return;
      }

      if (typeof req.body === 'object' && req.body !== null) {
        const input = parseWithSchema(importJsonBodySchema, req.body);
        const buffer = Buffer.from(input.workbookBase64, 'base64');
        const result = await excelService.importWorkbook(buffer, { dryRun: input.dryRun });
        res.json(result);
        return;
      }

      throw new DomainError(
        'INVALID_EXCEL_PAYLOAD',
        'Expected .xlsx binary body or JSON { workbookBase64, dryRun }',
        400,
      );
    },
  );

  router.get('/backup/sqlite', (_req, res) => {
    const handle = backupService.createSnapshotStream();
    res.setHeader('Content-Type', 'application/vnd.sqlite3');
    res.setHeader('Content-Disposition', `attachment; filename="${handle.filename}"`);
    res.setHeader('Content-Length', String(handle.sizeBytes));

    res.once('finish', handle.cleanup);
    res.once('close', handle.cleanup);
    handle.stream.on('error', () => {
      handle.cleanup();
      if (!res.headersSent) {
        res.status(500).json({
          error: { code: 'BACKUP_STREAM_ERROR', message: 'Failed to stream SQLite backup' },
        });
      } else {
        res.end();
      }
    });

    handle.stream.pipe(res);
  });

  return router;
}
