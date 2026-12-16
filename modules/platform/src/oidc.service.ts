import { Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import * as oidc from 'openid-client';
import { DomainError } from '@erp/kernel';

interface Challenge {
  nonce: string;
  verifier: string;
  binding: string;
  expires: number;
}

@Injectable()
export class OidcService {
  private config?: oidc.Configuration;
  private readonly challenges = new Map<string, Challenge>();

  get enabled() {
    return Boolean(process.env.OIDC_ISSUER && process.env.OIDC_CLIENT_ID && process.env.OIDC_REDIRECT_URI);
  }

  subject(sub: string) {
    if (!this.enabled) throw new DomainError(503, 'SSO_DISABLED', 'SSO is not configured');
    return 'oidc:' + createHash('sha256').update(JSON.stringify([process.env.OIDC_ISSUER, sub])).digest('hex');
  }

  private async configuration() {
    if (this.config) return this.config;
    if (!this.enabled) throw new DomainError(503, 'SSO_DISABLED', 'SSO is not configured');
    const issuer = new URL(process.env.OIDC_ISSUER!);
    const redirect = new URL(process.env.OIDC_REDIRECT_URI!);
    const test = process.env.NODE_ENV === 'test' && issuer.hostname === '127.0.0.1';
    if (redirect.search || redirect.hash || redirect.pathname !== '/'
      || (redirect.protocol !== 'https:' && !(redirect.protocol === 'http:' && redirect.hostname === '127.0.0.1'))) {
      throw new DomainError(503, 'SSO_REDIRECT_INVALID', 'Register the workspace root as the sign-in redirect');
    }
    const secret = process.env.OIDC_CLIENT_SECRET;
    this.config = await oidc.discovery(issuer, process.env.OIDC_CLIENT_ID!, secret,
      secret ? oidc.ClientSecretPost(secret) : oidc.None(), {
        execute: [oidc.enableNonRepudiationChecks, ...(test ? [oidc.allowInsecureRequests] : [])],
        timeout: 10,
      }).catch(() => { throw new DomainError(503, 'SSO_UNAVAILABLE', 'Unable to reach the identity provider'); });
    return this.config;
  }

  async start() {
    const config = await this.configuration();
    for (const [key, item] of this.challenges) if (item.expires <= Date.now()) this.challenges.delete(key);
    if (this.challenges.size >= 1000) throw new DomainError(429, 'SSO_BUSY', 'Try signing in later');
    const state = oidc.randomState();
    const nonce = oidc.randomNonce();
    const verifier = oidc.randomPKCECodeVerifier();
    const binding = oidc.randomState();
    const url = oidc.buildAuthorizationUrl(config, {
      redirect_uri: process.env.OIDC_REDIRECT_URI!, response_type: 'code', scope: 'openid',
      state, nonce, code_challenge_method: 'S256', code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
    });
    this.challenges.set(state, { nonce, binding, verifier, expires: Date.now() + 300_000 });
    return { url: url.href, state, binding };
  }

  async exchange(input: { state: string; binding: string; code: string; iss?: string | undefined }) {
    const item = this.challenges.get(input.state);
    const invalid = new DomainError(401, 'SSO_INVALID', 'Single sign-on failed or expired. Please try again.');
    if (!item || item.binding !== input.binding || item.expires <= Date.now()) throw invalid;
    this.challenges.delete(input.state);
    const callback = new URL(process.env.OIDC_REDIRECT_URI!);
    callback.searchParams.set('state', input.state);
    callback.searchParams.set('code', input.code);
    if (input.iss) callback.searchParams.set('iss', input.iss);
    const result = await oidc.authorizationCodeGrant(await this.configuration(), callback, {
      pkceCodeVerifier: item.verifier, expectedNonce: item.nonce, expectedState: input.state, idTokenExpected: true,
    }).catch(() => { throw invalid; });
    const claims = result.claims();
    if (!claims?.sub || claims.iss !== process.env.OIDC_ISSUER) throw invalid;
    return this.subject(claims.sub);
  }
}
