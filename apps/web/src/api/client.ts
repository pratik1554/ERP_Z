import createClient from 'openapi-fetch';
import type { paths } from './schema.d.ts';

export const api = createClient<paths>({ baseUrl: '/api/v1' });

let accessToken: string | undefined;

api.use({
  onRequest({ request }) {
    if (accessToken) {
      request.headers.set('Authorization', `Bearer ${accessToken}`);
    }
    return request;
  },
  onResponse({ request, response }) {
    if (response.status === 401 && accessToken && request.headers.get('Authorization') === `Bearer ${accessToken}`
      && !request.url.endsWith('/auth/password')) {
      window.dispatchEvent(new Event('erp:session-ended'));
    }
    return response;
  },
});

export function setAccessToken(token: string | undefined): void {
  accessToken = token;
}

export function errorMessage(error: unknown): string {
  if (typeof error === 'object' && error !== null) {
    if ('detail' in error && typeof error.detail === 'string') {
      return error.detail;
    }
    if ('message' in error && typeof error.message === 'string') {
      return error.message;
    }
  }
  return 'The request failed';
}
