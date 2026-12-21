import { unsignedMoneySchema } from './money.js';
import { z } from 'zod';

const nullStr = (max: number) => z.string().trim().max(max).nullable();
const optNullStr = (max: number) => z.string().trim().max(max).nullable().optional();

/** Profile/localization fields as returned on master records (always present, nullable). */
export const profileEntityFields = {
  taxId: nullStr(20),
  phone: nullStr(30),
  addressLine1: nullStr(200),
  addressLine2: nullStr(200),
  city: nullStr(100),
  state: nullStr(100),
  postalCode: nullStr(20),
  country: z.string().trim().length(2).nullable(),
};

/** Profile fields on update requests (optional; null clears the value). */
export const profileUpdateFields = {
  taxId: optNullStr(20),
  phone: optNullStr(30),
  addressLine1: optNullStr(200),
  addressLine2: optNullStr(200),
  city: optNullStr(100),
  state: optNullStr(100),
  postalCode: optNullStr(20),
  country: z.string().trim().length(2).nullable().optional(),
};

/** Optimistic-concurrency token required by every master maintenance request. */
export const expectedVersionField = {
  expectedVersion: z.number().int().min(1),
};

export const tenantProfileSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  approvalThreshold: unsignedMoneySchema.nullable(),
  baseCurrency: z.string().length(3),
  timezone: z.string(),
  legalName: nullStr(200),
  email: z.email().nullable(),
  ...profileEntityFields,
  version: z.number().int(),
  updatedAt: z.iso.datetime(),
});

export const updateTenantProfileRequestSchema = z.object({
  ...expectedVersionField,
  approvalThreshold: unsignedMoneySchema.nullable().optional(),
  name: z.string().trim().min(1).max(160).optional(),
  legalName: optNullStr(200),
  email: z.email().max(254).nullable().optional(),
  ...profileUpdateFields,
});

export const tenantParamsSchema = z.object({});

/** Path params for a single master record. */
export const entityParamsSchema = z.object({ id: z.uuid() });

export type TenantProfile = z.infer<typeof tenantProfileSchema>;
export type UpdateTenantProfileRequest = z.infer<typeof updateTenantProfileRequestSchema>;