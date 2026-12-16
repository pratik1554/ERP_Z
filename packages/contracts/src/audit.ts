import { z } from 'zod';

export const auditEventSchema = z.object({
  id: z.uuid(),
  tenantId: z.uuid(),
  actorId: z.uuid(),
  action: z.string(),
  entityType: z.string(),
  entityId: z.uuid(),
  beforeState: z.unknown().nullable(),
  afterState: z.unknown().nullable(),
  reason: z.string().nullable(),
  correlationId: z.uuid().nullable(),
  requestId: z.uuid().nullable(),
  occurredAt: z.iso.datetime(),
  streamDate: z.iso.date(),
  recordNumber: z.number().int().positive(),
  previousHash: z.string(),
  entryHash: z.string().length(64),
});

export const auditEventQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).optional(),
  action: z.string().trim().min(1).max(100).optional(),
});

export const auditVerificationSchema = z.object({
  valid: z.boolean(),
  checkedEvents: z.number().int().nonnegative(),
  checkedStreams: z.number().int().nonnegative(),
  eventId: z.uuid().optional(),
  reason: z.string().optional(),
});

export const createAuditCheckpointRequestSchema = z.object({
  reason: z.string().trim().min(3).max(500),
});

export const auditCheckpointStreamSchema = z.object({
  streamDate: z.iso.date(),
  recordCount: z.number().int().nonnegative(),
  lastHash: z.string().max(64),
});

export const auditCheckpointSummarySchema = z.object({
  id: z.uuid(),
  checkpointNo: z.number().int().positive(),
  capturedAt: z.iso.datetime(),
  eventCount: z.number().int().nonnegative(),
  streamCount: z.number().int().nonnegative(),
  checkpointHash: z.string().length(64),
  previousCheckpointHash: z.string().max(64),
  signature: z.string().length(64),
  algorithm: z.literal('hmac-sha256'),
  signedBy: z.uuid(),
  reason: z.string().nullable(),
  createdAt: z.iso.datetime(),
});

export const auditCheckpointDetailSchema = auditCheckpointSummarySchema.extend({
  streams: z.array(auditCheckpointStreamSchema),
  canonicalText: z.string(),
});

export const auditCheckpointListQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

export const auditCheckpointParamsSchema = z.object({
  id: z.uuid(),
});

export const auditCheckpointVerificationSchema = z.object({
  valid: z.boolean(),
  checked: z.number().int().nonnegative(),
  signatureValid: z.boolean(),
  reason: z.string().optional(),
  checkpointId: z.uuid().optional(),
});

export const auditIntegritySchema = z.object({
  valid: z.boolean(),
  events: auditVerificationSchema,
  checkpoints: auditCheckpointVerificationSchema,
  archive: z.enum(['unconfigured', 'pending', 'verified', 'failed']),
});

export const evidenceSchema = z.object({
  algorithm: z.literal('Ed25519'), payload: z.string(), signature: z.string(),
});
export const publicKeySchema = z.object({ pem: z.string() });

export type AuditEvent = z.infer<typeof auditEventSchema>;
export type AuditEventQuery = z.infer<typeof auditEventQuerySchema>;
export type AuditVerification = z.infer<typeof auditVerificationSchema>;
export type CreateAuditCheckpointRequest = z.infer<typeof createAuditCheckpointRequestSchema>;
export type AuditCheckpointSummary = z.infer<typeof auditCheckpointSummarySchema>;
export type AuditCheckpointDetail = z.infer<typeof auditCheckpointDetailSchema>;
export type AuditCheckpointListQuery = z.infer<typeof auditCheckpointListQuerySchema>;
export type AuditCheckpointVerification = z.infer<typeof auditCheckpointVerificationSchema>;
export type AuditIntegrity = z.infer<typeof auditIntegritySchema>;
