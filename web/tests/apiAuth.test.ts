import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, SESSION_EXPIRED_EVENT, api } from '../src/lib/api';

describe('api Cloudflare Access session-expiry & IO blob downloads', () => {
  const originalFetch = globalThis.fetch;
  const hadWindow = Object.hasOwn(globalThis, 'window');
  const originalWindow = (globalThis as Record<string, unknown>)['window'];

  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (hadWindow) {
      (globalThis as Record<string, unknown>)['window'] = originalWindow;
    } else {
      Reflect.deleteProperty(globalThis, 'window');
    }
    vi.restoreAllMocks();
  });

  it('throws SESSION_EXPIRED and dispatches granary:session-expired on 401, 302, and opaqueredirect', async () => {
    const dispatched: string[] = [];
    (globalThis as Record<string, unknown>)['window'] = {
      dispatchEvent: (event: Event) => {
        dispatched.push(event.type);
        return true;
      },
    };

    const cases: Array<Partial<Response>> = [
      { type: 'opaqueredirect', status: 0, ok: false, headers: new Headers() },
      { type: 'basic', status: 401, ok: false, headers: new Headers() },
      { type: 'basic', status: 302, ok: false, headers: new Headers() },
    ];

    for (const mockResp of cases) {
      globalThis.fetch = vi.fn().mockResolvedValue(mockResp);
      await expect(api.io.backupSqlite()).rejects.toThrow(ApiError);
      await expect(api.io.exportExcel()).rejects.toMatchObject({
        code: 'SESSION_EXPIRED',
        status: 401,
      });
    }

    expect(dispatched.filter((t) => t === SESSION_EXPIRED_EVENT).length).toBe(6);
  });

  it('downloads SQLite backup blob and parses Content-Disposition filename', async () => {
    const fakeBlob = new Blob(['SQLite format 3'], { type: 'application/vnd.sqlite3' });
    globalThis.fetch = vi.fn().mockResolvedValue({
      type: 'basic',
      status: 200,
      ok: true,
      headers: new Headers({
        'content-disposition': 'attachment; filename="granary-backup-2026-12-26.sqlite"',
      }),
      blob: () => Promise.resolve(fakeBlob),
    });

    const result = await api.io.backupSqlite();
    expect(result.filename).toBe('granary-backup-2026-12-26.sqlite');
    expect(result.blob.size).toBe(fakeBlob.size);
  });
});
