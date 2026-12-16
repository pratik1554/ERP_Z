import { Inject, Injectable } from '@nestjs/common';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { APP_POOL, withTenantTransaction } from '@erp/db';
import {
  auditCheckpointDetailSchema,
  auditCheckpointSummarySchema,
  auditEventSchema,
  auditIntegritySchema,
  auditVerificationSchema,
  type AuditCheckpointListQuery,
  type AuditEventQuery,
  type AuthContext,
  type CreateAuditCheckpointRequest,
} from '@erp/contracts';
import { DomainError, mapDatabaseError, newId } from '@erp/kernel';
import type { Pool } from 'pg';

@Injectable()
export class AuditService {
  constructor(@Inject(APP_POOL) private readonly pool: Pool) {}

  async listRecent(tenantId: string, query: AuditEventQuery = {}) {
    return withTenantTransaction(this.pool, tenantId, async (client) => {
      const result = await client.query(
        `SELECT id, tenant_id, actor_id, action, entity_type, entity_id,
                before_state, after_state, reason, correlation_id, request_id,
                occurred_at, stream_date, record_number, previous_hash, entry_hash
         FROM audit.audit_events
         WHERE ($2::text IS NULL OR left(action, length($2)) = $2)
         ORDER BY occurred_at DESC, id
         LIMIT $1`,
        [query.limit ?? 50, query.action ?? null],
      );
      return result.rows.map((row) => auditEventSchema.parse({
        id: row.id,
        tenantId: row.tenant_id,
        actorId: row.actor_id,
        action: row.action,
        entityType: row.entity_type,
        entityId: row.entity_id,
        beforeState: row.before_state,
        afterState: row.after_state,
        reason: row.reason,
        correlationId: row.correlation_id,
        requestId: row.request_id,
        occurredAt: toIsoTimestamp(row.occurred_at),
        streamDate: toIsoDate(row.stream_date),
        recordNumber: Number(row.record_number),
        previousHash: row.previous_hash,
        entryHash: row.entry_hash,
      }));
    });
  }

  async verify(tenantId: string) {
    return withTenantTransaction(this.pool, tenantId, async (client) => {
      const result = await client.query('SELECT audit.verify_tenant($1) AS result', [tenantId]);
      return auditVerificationSchema.parse(result.rows[0]?.result);
    });
  }

  async createCheckpoint(
    auth: AuthContext,
    input: CreateAuditCheckpointRequest,
    correlationId: string,
  ) {
    return withTenantTransaction(this.pool, auth.tenantId, async (client) => {
      const prepared = await client.query<{ canonical_text: string }>(
        'SELECT audit.prepare_checkpoint($1) AS canonical_text',
        [auth.tenantId],
      );
      const canonicalText = prepared.rows[0]?.canonical_text;
      if (typeof canonicalText !== 'string') {
        throw new DomainError(500, 'CHECKPOINT_PREPARATION_FAILED', 'The audit checkpoint could not be prepared');
      }

      let previousCheckpointHash: string;
      try {
        const document = JSON.parse(canonicalText) as { previousCheckpointHash?: unknown };
        if (typeof document.previousCheckpointHash !== 'string') {
          throw new Error('previousCheckpointHash is missing');
        }
        previousCheckpointHash = document.previousCheckpointHash;
      } catch {
        throw new DomainError(500, 'CHECKPOINT_PREPARATION_FAILED', 'The audit checkpoint document is malformed');
      }

      const material = canonicalText + previousCheckpointHash;
      const checkpointHash = sha256Hex(material);
      const signature = this.sign(material);

      const result = await client.query(
        `SELECT audit.create_checkpoint(
          $1, $2, $3, $4, $5, $6, $7, $8, $9, $10
        ) AS checkpoint`,
        [
          newId(),
          auth.tenantId,
          auth.userId,
          canonicalText,
          checkpointHash,
          signature,
          input.reason,
          correlationId,
          newId(),
          newId(),
        ],
      );
      return auditCheckpointDetailSchema.parse(result.rows[0]?.checkpoint);
    }).catch(mapDatabaseError);
  }

  async listCheckpoints(tenantId: string, query: AuditCheckpointListQuery = {}) {
    return withTenantTransaction(this.pool, tenantId, async (client) => {
      const result = await client.query(
        `SELECT id, checkpoint_no, captured_at, event_count, stream_count,
                checkpoint_hash, previous_checkpoint_hash, signature, algorithm,
                signed_by, reason, created_at
         FROM audit.checkpoints
         ORDER BY checkpoint_no DESC
         LIMIT $1`,
        [query.limit ?? 20],
      );
      return result.rows.map(mapCheckpointSummary);
    });
  }

  async getCheckpoint(tenantId: string, checkpointId: string) {
    return withTenantTransaction(this.pool, tenantId, async (client) => {
      const result = await client.query(
        `SELECT id, checkpoint_no, captured_at, event_count, stream_count,
                checkpoint_hash, previous_checkpoint_hash, signature, algorithm,
                signed_by, reason, created_at, streams, canonical_text
         FROM audit.checkpoints
         WHERE id = $1`,
        [checkpointId],
      );
      const row = result.rows[0];
      return row ? mapCheckpointDetail(row) : null;
    });
  }

  async getIntegrity(tenantId: string) {
    return withTenantTransaction(this.pool, tenantId, async (client) => {
      const chainResult = await client.query('SELECT audit.verify_tenant($1) AS result', [tenantId]);
      const chain = auditVerificationSchema.parse(chainResult.rows[0]?.result);

      const checkpointResult = await client.query(
        'SELECT audit.verify_checkpoints($1) AS result',
        [tenantId],
      );
      const rawCheckpointVerification = checkpointResult.rows[0]?.result as
        | Record<string, unknown>
        | undefined;
      if (
        !rawCheckpointVerification
        || typeof rawCheckpointVerification.valid !== 'boolean'
        || typeof rawCheckpointVerification.checked !== 'number'
      ) {
        throw new Error('Invalid checkpoint verification result');
      }
      const checkpointVerification = {
        valid: rawCheckpointVerification.valid,
        checked: rawCheckpointVerification.checked,
        ...(typeof rawCheckpointVerification.reason === 'string'
          ? { reason: rawCheckpointVerification.reason }
          : {}),
        ...(typeof rawCheckpointVerification.checkpointId === 'string'
          ? { checkpointId: rawCheckpointVerification.checkpointId }
          : {}),
      };

      const checkpoints = await client.query(
        `SELECT canonical_text, checkpoint_hash, previous_checkpoint_hash, signature
         FROM audit.checkpoints
         ORDER BY checkpoint_no`,
      );

      let signatureValid = true;
      let signatureReason: string | undefined;
      let signingSecret: string | undefined;
      try {
        signingSecret = this.signingSecret();
      } catch {
        signatureValid = false;
        signatureReason = 'CHECKPOINT_SIGNING_KEY_UNAVAILABLE';
      }

      if (signatureValid && signingSecret) {
        let previousHash = '';
        for (const row of checkpoints.rows) {
          if (row.previous_checkpoint_hash !== previousHash) {
            signatureValid = false;
            signatureReason = 'CHECKPOINT_PREVIOUS_HASH_MISMATCH';
            break;
          }
          const material = row.canonical_text + previousHash;
          if (sha256Hex(material) !== row.checkpoint_hash) {
            signatureValid = false;
            signatureReason = 'CHECKPOINT_HASH_MISMATCH';
            break;
          }
          if (!signatureMatches(this.signWith(signingSecret, material), row.signature)) {
            signatureValid = false;
            signatureReason = 'CHECKPOINT_SIGNATURE_MISMATCH';
            break;
          }
          previousHash = row.checkpoint_hash;
        }
      }

      const signature = {
        valid: checkpointVerification.valid && signatureValid,
        checked: checkpointVerification.checked,
        signatureValid,
        ...(checkpointVerification.reason
          ? { reason: checkpointVerification.reason }
          : signatureReason
            ? { reason: signatureReason }
            : {}),
        ...(checkpointVerification.checkpointId
          ? { checkpointId: checkpointVerification.checkpointId }
          : {}),
      };

      return auditIntegritySchema.parse({
        valid: chain.valid && signature.valid,
        events: chain,
        checkpoints: signature,
      });
    });
  }

  private signingSecret(): string {
    const secret = process.env.AUDIT_CHECKPOINT_SECRET;
    if (!secret || secret.length < 32) {
      throw new Error('AUDIT_CHECKPOINT_SECRET must contain at least 32 characters');
    }
    return secret;
  }

  private sign(material: string): string {
    let secret: string;
    try {
      secret = this.signingSecret();
    } catch {
      throw new DomainError(
        503,
        'CHECKPOINT_SIGNING_UNAVAILABLE',
        'Audit checkpoint signing is not configured',
      );
    }
    return this.signWith(secret, material);
  }

  private signWith(secret: string, material: string): string {
    return createHmac('sha256', secret).update(material, 'utf8').digest('hex');
  }
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function signatureMatches(expected: string, actual: string): boolean {
  if (!/^[0-9a-f]{64}$/.test(expected) || !/^[0-9a-f]{64}$/.test(actual)) {
    return false;
  }
  return timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(actual, 'hex'));
}

function mapCheckpointSummary(row: Record<string, unknown>) {
  return auditCheckpointSummarySchema.parse({
    id: row.id,
    checkpointNo: Number(row.checkpoint_no),
    capturedAt: toIsoTimestamp(row.captured_at),
    eventCount: Number(row.event_count),
    streamCount: Number(row.stream_count),
    checkpointHash: row.checkpoint_hash,
    previousCheckpointHash: row.previous_checkpoint_hash,
    signature: row.signature,
    algorithm: row.algorithm,
    signedBy: row.signed_by,
    reason: row.reason,
    createdAt: toIsoTimestamp(row.created_at),
  });
}

function mapCheckpointDetail(row: Record<string, unknown>) {
  return auditCheckpointDetailSchema.parse({
    ...mapCheckpointSummary(row),
    streams: row.streams,
    canonicalText: row.canonical_text,
  });
}

function toIsoDate(value: unknown): string {
  if (value instanceof Date) {
    return value.toISOString().slice(0, 10);
  }
  return String(value);
}

function toIsoTimestamp(value: unknown): string {
  if (value instanceof Date) {
    return value.toISOString();
  }
  return new Date(String(value)).toISOString();
}
