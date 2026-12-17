import express from 'express';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { errorHandler } from '../src/api/middleware/errorHandler';
import { createApiRouter } from '../src/api/router';
import { SESSION_COOKIE_NAME, SessionService } from '../src/auth/session';
import { firebaseRealReadinessHandler } from '../src/operations/firebaseRealReadinessRoute';

vi.mock('../src/operations/firebaseRealReadinessRoute', () => ({
  firebaseRealReadinessHandler: vi.fn(async (_req, res) => { res.sendStatus(200); }),
}));

it('requires authentication and tenant selection before calling Firebase readiness', async () => {
  const secret = randomUUID();
  vi.stubEnv('SESSION_SECRET', secret);
  vi.stubEnv('SESSION_SECRET_FILE', undefined);
  const app = express();
  app.use('/api', createApiRouter());
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const { port } = server.address() as AddressInfo;
    const url = `http://127.0.0.1:${port}/api/operations/firebase-readiness`;
    const unauthenticated = await fetch(url);
    expect(unauthenticated.status).toBe(401);
    expect(await unauthenticated.json()).toMatchObject({ error: { code: 'SESSION_REQUIRED' } });

    const token = new SessionService(secret).create({ authUserId: 'synthetic-user' });
    const withoutTenant = await fetch(url, { headers: { cookie: `${SESSION_COOKIE_NAME}=${token}` } });
    expect(withoutTenant.status).toBe(400);
    expect(await withoutTenant.json()).toMatchObject({ error: { code: 'TENANT_ID_REQUIRED' } });
    expect(firebaseRealReadinessHandler).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllEnvs();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
