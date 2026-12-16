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

export const loginOptionsSchema = z.object({
  development: z.boolean(), password: z.boolean(), sso: z.boolean(),
});
export const sessionSchema = devTokenResponseSchema.extend({
  userId: z.uuid(), displayName: z.string(), tenantName: z.string(), canChangePassword: z.boolean(),
});
export const passwordSchema = z.string().min(12).max(256);
export const loginSchema = z.object({
  email: z.email().max(254),
  password: z.string().min(1).max(256),
});
export const activateSchema = loginSchema.extend({
  password: passwordSchema, code: z.string().trim().min(16).max(128),
});
export const changePasswordSchema = z.object({
  current: z.string().min(1).max(256), password: passwordSchema,
});
export const oidcStartSchema = z.object({ url: z.url(), state: z.string(), binding: z.string() });
export const oidcCallbackSchema = z.object({
  state: z.string().max(256), binding: z.string().max(256), code: z.string().min(1).max(8192),
  iss: z.string().max(2048).optional(),
});
export const memberSchema = z.object({
  id: z.uuid(), name: z.string(), email: z.email(), role: tenantRoleSchema, enabled: z.boolean(),
  method: z.enum(['password', 'pending', 'sso']),
});
export const memberIdSchema = z.object({ id: z.uuid() });
export const memberReasonSchema = z.object({ reason: z.string().trim().min(3).max(300) });
export const createMemberSchema = memberReasonSchema.extend({
  name: z.string().trim().min(1).max(100), email: z.email().max(254),
  role: tenantRoleSchema, ssoSubject: z.string().trim().min(1).max(255).optional(),
});
export const editMemberSchema = memberReasonSchema.extend({ role: tenantRoleSchema, enabled: z.boolean() });
export const memberResultSchema = z.object({ id: z.uuid(), activationCode: z.string().nullable() });
export type Member = z.infer<typeof memberSchema>;
export type Session = z.infer<typeof sessionSchema>;
export type CreateMember = z.infer<typeof createMemberSchema>;
export type EditMember = z.infer<typeof editMemberSchema>;
