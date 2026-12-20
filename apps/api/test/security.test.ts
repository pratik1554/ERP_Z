import { describe, expect, it } from 'vitest';
import Fastify from 'fastify';
import { registerSecurity } from '../src/security.js';

async function build() {
  const app = Fastify();
  app.get('/api/v1/ping', async () => ({ ok: true }));
  app.post('/api/v1/auth/login', async () => ({ ok: true }));
  registerSecurity(app);
  await app.ready();
  return app;
}

describe('HTTP hardening', () => {
  it('sets defensive security headers and no-store on API responses', async () => {
    const app = await build();
    const res = await app.inject({ method: 'GET', url: '/api/v1/ping' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('DENY');
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    expect(res.headers['cache-control']).toBe('no-store');
    await app.close();
  });

  it('throttles credential endpoints after the auth limit', async () => {
    const app = await build();
    let last;
    for (let i = 0; i < 31; i += 1) {
      last = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: {} });
    }
    expect(last!.statusCode).toBe(429);
    expect(last!.headers['retry-after']).toBeDefined();
    expect(last!.json().code).toBe('RATE_LIMITED');
    // The global bucket is independent of the auth bucket.
    const ping = await app.inject({ method: 'GET', url: '/api/v1/ping' });
    expect(ping.statusCode).toBe(200);
    await app.close();
  });
});