import { z } from 'zod';

export const tenantRoleSchema = z.enum(['tenant_admin', 'accountant', 'auditor']);
export type TenantRole = z.infer<typeof tenantRoleSchema>;

export interface AuthContext {
  authSubject: string;
  userId: string;
  tenantId: string;
  tenantName: string;
  baseCurrency: string;
  timezone: string;
  role: TenantRole;
  email: string;
  displayName: string;
}

export const devTokenRequestSchema = z.object({
  email: z.email(),
  tenantId: z.uuid().optional(),
});

export const devTokenResponseSchema = z.object({
  accessToken: z.string().min(1),
  tokenType: z.literal('Bearer'),
  expiresIn: z.number().int().positive(),
  tenantId: z.uuid(),
  role: tenantRoleSchema,
});

export type DevTokenRequest = z.infer<typeof devTokenRequestSchema>;
