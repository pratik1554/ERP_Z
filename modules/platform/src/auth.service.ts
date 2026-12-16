import { Injectable } from '@nestjs/common';
import { APP_POOL } from '@erp/db';
import { DomainError } from '@erp/kernel';
import { devTokenResponseSchema, type AuthContext } from '@erp/contracts';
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

  constructor(@Inject(APP_POOL) private readonly pool: Pool) {}

  private get mode(): 'development' | 'production' {
    const configured = process.env.AUTH_MODE;
    if (configured === 'development' || configured === 'production') {
      return configured;
    }
    return process.env.NODE_ENV === 'production' ? 'production' : 'development';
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
      const options = { issuer: this.issuer, audience: this.audience };
      const { payload } = this.mode === 'development'
        ? await jwtVerify(token, this.developmentSecret(), options)
        : await jwtVerify(token, this.getJwks(), options);
      if (!payload.sub) {
        throw new DomainError(401, 'TOKEN_SUBJECT_MISSING', 'Access token has no subject');
      }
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
      if (!uri) {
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
       FROM platform.resolve_auth_context($1, $2)`,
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
       FROM platform.resolve_auth_context_by_email($1, $2)`,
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

    return devTokenResponseSchema.parse({
      accessToken,
      tokenType: 'Bearer',
      expiresIn,
      tenantId: row.tenant_id,
      role: row.role,
    });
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
