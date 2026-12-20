import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

/**
 * Phase A HTTP hardening.
 *
 * The API binds to loopback for the desktop deployment, but we still set
 * defensive security headers and throttle requests — especially credential
 * endpoints — so a local malicious page or a runaway client cannot brute-force
 * sign-in or hammer the write path. This is intentionally dependency-free; a
 * production edge deployment should add a full CSP and a distributed limiter.
 */

const SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
};

const AUTH_PATH = /\/auth\/(login|activate|password|reset|dev-token|sso)/;
const WINDOW_MS = 60_000;
const GLOBAL_LIMIT = 600;
const AUTH_LIMIT = 30;

interface Bucket {
  count: number;
  reset: number;
}

export function registerSecurity(app: FastifyInstance): void {
  const buckets = new Map<string, Bucket>();

  // Periodically drop expired buckets so the map cannot grow without bound.
  const sweeper = setInterval(() => {
    const now = Date.now();
    for (const [key, bucket] of buckets) {
      if (bucket.reset <= now) buckets.delete(key);
    }
  }, WINDOW_MS);
  sweeper.unref?.();
  app.addHook('onClose', () => clearInterval(sweeper));

  app.addHook('onRequest', async (request: FastifyRequest, reply: FastifyReply) => {
    for (const [header, value] of Object.entries(SECURITY_HEADERS)) {
      reply.header(header, value);
    }
    // Never cache authenticated API responses.
    if (request.url.startsWith('/api/')) {
      reply.header('Cache-Control', 'no-store');
    }

    const ip = request.ip ?? 'unknown';
    const isAuth = AUTH_PATH.test(request.url);
    const key = `${isAuth ? 'auth' : 'global'}:${ip}`;
    const limit = isAuth ? AUTH_LIMIT : GLOBAL_LIMIT;
    const now = Date.now();
    let bucket = buckets.get(key);
    if (!bucket || bucket.reset <= now) {
      bucket = { count: 0, reset: now + WINDOW_MS };
      buckets.set(key, bucket);
    }
    bucket.count += 1;
    reply.header('X-RateLimit-Limit', String(limit));
    reply.header('X-RateLimit-Remaining', String(Math.max(0, limit - bucket.count)));
    if (bucket.count > limit) {
      reply.header('Retry-After', String(Math.ceil((bucket.reset - now) / 1000)));
      return reply.code(429).send({
        statusCode: 429,
        code: 'RATE_LIMITED',
        message: 'Too many requests. Slow down and retry shortly.',
      });
    }
  });
}