import { Injectable } from '@nestjs/common';
import { APP_POOL, withTenantTransaction } from '@erp/db';
import { DomainError, newId } from '@erp/kernel';
import { sessionSchema, type AuthContext } from '@erp/contracts';
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { OidcService } from './oidc.service.js';
import { createRemoteJWKSet, jwtVerify, SignJWT } from 'jose';
import { Inject } from '@nestjs/common';
import type { Pool } from 'pg';

interface AuthContextRow {
  auth_subject: string;
  user_id: string;
  tenant_id: string;
  tenant_name: string;
  base_currency: string;
  timezone: string;
  role: AuthContext['role'];
  email: string;
  display_name: string;
}

@Injectable()
export class AuthService {
  private jwks: ReturnType<typeof createRemoteJWKSet> | undefined;

  constructor(@Inject(APP_POOL) private readonly pool: Pool, private readonly oidc: OidcService) {}

  options() {
    return {
      development: this.mode === 'development',
      password: process.env.AUTH_MODE === 'desktop' || this.mode === 'development' || process.env.ALLOW_PASSWORD_LOGIN === 'true',
      sso: this.oidc.enabled,
    };
  }

  private get mode(): 'development' | 'production' {
    const configured = process.env.AUTH_MODE;
    if (process.env.NODE_ENV === 'production' || configured === 'desktop') return 'production';
    return configured === 'development' ? 'development' : 'production';
  }

  private get issuer(): string {
    return process.env.AUTH_ISSUER ?? 'http://localhost:3000';
  }

  private get audience(): string {
    return process.env.AUTH_AUDIENCE ?? 'erp-api';
  }

  private developmentSecret(): Uint8Array {
    const secret = process.env.DEV_AUTH_SECRET;
    if (!secret || secret.length < 32) {
      throw new Error('DEV_AUTH_SECRET must contain at least 32 characters');
    }
    return new TextEncoder().encode(secret);
  }

  async verifyAccessToken(token: string): Promise<string> {
    try {
      const options = { issuer: this.issuer, audience: this.audience, requiredClaims: ['exp', 'sub'] };
      const { payload } = this.mode === 'development'
        ? await jwtVerify(token, this.developmentSecret(), { ...options, algorithms: ['HS256'] })
        : await jwtVerify(token, this.getJwks(), { ...options, algorithms: ['RS256', 'ES256', 'PS256'] });
      if (!payload.sub) {
        throw new DomainError(401, 'TOKEN_SUBJECT_MISSING', 'Access token has no subject');
      }
      if (this.mode === 'development') return payload.sub;
      if (this.oidc.enabled && this.issuer === process.env.OIDC_ISSUER) return this.oidc.subject(payload.sub);
      if (payload.sub.startsWith('oidc:') || payload.sub.startsWith('local:')) throw new Error('Reserved subject');
      return payload.sub;
    } catch (error) {
      if (error instanceof DomainError) {
        throw error;
      }
      throw new DomainError(401, 'INVALID_ACCESS_TOKEN', 'Access token is invalid or expired');
    }
  }

  private getJwks(): ReturnType<typeof createRemoteJWKSet> {
    if (!this.jwks) {
      const uri = process.env.AUTH_JWKS_URI;
      if (!uri || !process.env.AUTH_ISSUER || !process.env.AUTH_AUDIENCE || new URL(uri).protocol !== 'https:') {
        throw new Error('AUTH_JWKS_URI is required when AUTH_MODE=production');
      }
      this.jwks = createRemoteJWKSet(new URL(uri));
    }
    return this.jwks;
  }

  async resolveContext(authSubject: string, tenantId?: string): Promise<AuthContext> {
    const result = await this.pool.query<AuthContextRow>(
      `SELECT auth_subject, user_id, tenant_id, tenant_name, base_currency,
              timezone, role, email, display_name
        FROM platform.resolve_auth_context($1, $2) WHERE platform.member_enabled(tenant_id,user_id)`,
      [authSubject, tenantId ?? null],
    );
    const row = result.rows[0];
    if (!row) {
      throw new DomainError(403, 'TENANT_ACCESS_DENIED', 'The user has no access to the requested tenant');
    }
    return this.mapContext(row);
  }

  async issueDevelopmentToken(email: string, tenantId?: string) {
    if (this.mode !== 'development' || process.env.NODE_ENV === 'production') {
      throw new DomainError(404, 'NOT_FOUND', 'Route not found');
    }

    const result = await this.pool.query<AuthContextRow>(
      `SELECT auth_subject, user_id, tenant_id, tenant_name, base_currency,
              timezone, role, email, display_name
        FROM platform.resolve_auth_context_by_email($1, $2) WHERE platform.member_enabled(tenant_id,user_id)
          AND auth_subject IN ('dev-admin','dev-accountant','dev-auditor','other-admin')`,
      [email, tenantId ?? null],
    );
    const row = result.rows[0];
    if (!row) {
      throw new DomainError(401, 'DEVELOPMENT_LOGIN_REJECTED', 'No seeded membership matches the email');
    }

    const expiresIn = 3600;
    const accessToken = await new SignJWT({})
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setSubject(row.auth_subject)
      .setIssuer(this.issuer)
      .setAudience(this.audience)
      .setIssuedAt()
      .setExpirationTime(`${expiresIn}s`)
      .sign(this.developmentSecret());

    const context = this.mapContext(row);
    await this.activity(context, 'auth.development');
    return sessionSchema.parse({
      userId: context.userId, displayName: context.displayName, tenantName: context.tenantName, canChangePassword: false,
      accessToken,
      tokenType: 'Bearer',
      expiresIn,
      tenantId: row.tenant_id,
      role: row.role,
    });
  }

  async authenticate(token: string, tenant?: string) {
    if (!token.startsWith('erp_')) return this.resolveContext(await this.verifyAccessToken(token), tenant);
    const { rows } = await this.pool.query<AuthContextRow>(
      `SELECT ctx.* FROM platform.session_context($1) s
       CROSS JOIN LATERAL platform.resolve_auth_context(s.subject,s.tenant) ctx`, [digest(token)]);
    if (!rows[0]) throw new DomainError(401, 'SESSION_EXPIRED', 'Sign in again to continue');
    if (tenant && tenant !== rows[0].tenant_id) throw new DomainError(403, 'TENANT_ACCESS_DENIED', 'Wrong tenant');
    return this.mapContext(rows[0]);
  }

  async activity(auth: AuthContext, action: string, token?: string, correlationId = newId()) {
    await withTenantTransaction(this.pool, auth.tenantId, (client) => client.query(
      'SELECT platform.activity($1,$2,$3,$2,$4,$5)',
      [auth.tenantId, auth.userId, action, correlationId, token ? digest(token) : null],
    ));
  }

  async passwordLogin(email: string, password: string, code?: string) {
    if (!this.options().password) throw new DomainError(403, 'PASSWORD_DISABLED', 'Use single sign-on');
    const { rows } = await this.pool.query<AuthContextRow>(
      `SELECT * FROM platform.resolve_auth_context_by_email($1,NULL)
       WHERE platform.member_enabled(tenant_id,user_id) AND NOT starts_with(auth_subject,'oidc:')`, [email],
    );
    if (!rows[0]) {
      await hashPassword(password);
      throw invalidLogin();
    }
    return this.beginSession(this.mapContext(rows[0]), code ? 'activate' : 'password', code ?? password, code ? password : undefined);
  }

  async beginSession(auth: AuthContext, method: 'sso' | 'password' | 'activate' | 'change',
    proof = '', replacement?: string) {
    const session = await withTenantTransaction(this.pool, auth.tenantId, async (client) => {
      const { rows } = await client.query('SELECT * FROM platform.login_record($1,$2)', [auth.tenantId, auth.userId]);
      const record = rows[0];
      if (!record || (method !== 'sso' && record.locked)) return null;
      const valid = method === 'sso' || (method === 'activate'
        ? record.setup_hash && timingSafeEqual(Buffer.from(record.setup_hash), Buffer.from(digest(proof)))
        : await matches(proof, record.password_hash));
      const token = 'erp_' + randomBytes(32).toString('base64url');
      await client.query('SELECT platform.finish_login($1,$2,$3,$4,$5,$6)', [
        auth.tenantId, auth.userId, method, valid ? digest(token) : null,
        valid && replacement ? await hashPassword(replacement) : null, newId(),
      ]);
      if (!valid) return null;
      return sessionSchema.parse({
        accessToken: token, tokenType: 'Bearer', expiresIn: 3600, userId: auth.userId, tenantId: auth.tenantId,
        displayName: auth.displayName, tenantName: auth.tenantName, role: record.role, canChangePassword: method !== 'sso',
      });
    });
    if (!session) throw invalidLogin();
    return session;
  }

  private mapContext(row: AuthContextRow): AuthContext {
    return {
      authSubject: row.auth_subject,
      userId: row.user_id,
      tenantId: row.tenant_id,
      tenantName: row.tenant_name,
      baseCurrency: row.base_currency,
      timezone: row.timezone,
      role: row.role,
      email: row.email,
      displayName: row.display_name,
    };
  }
}

export function digest(value: string) {
  return createHash('sha256').update(value).digest('hex');
}

function invalidLogin() {
  return new DomainError(401, 'LOGIN_REJECTED', 'Invalid credentials, expired code or locked account. After five failures wait 15 minutes.');
}

async function hashPassword(password: string, salt = randomBytes(16).toString('hex')) {
  const key = await new Promise<Buffer>((resolve, reject) =>
    scrypt(password, salt, 32, { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 },
      (error, result) => error ? reject(error) : resolve(result)));
  return `${salt}:${key.toString('hex')}`;
}

async function matches(password: string, stored: string | null) {
  const actual = await hashPassword(password, stored?.split(':')[0]);
  return !!stored && actual.length === stored.length && timingSafeEqual(Buffer.from(actual), Buffer.from(stored));
}
