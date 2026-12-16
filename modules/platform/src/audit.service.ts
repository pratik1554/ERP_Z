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
import type { Pool, PoolClient } from 'pg';
import { Archive, type Head } from './archive.js';
import { evidenceSigner } from './evidence.js';

@Injectable()
export class AuditService {
  private readonly archive = new Archive();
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
    const created = await withTenantTransaction(this.pool, auth.tenantId, async (client) => {
      const id = newId();
      const prepared = await client.query<{ canonical_text: string }>(
        `SELECT (audit.prepare_checkpoint($1)::jsonb ||
          jsonb_build_object('signedBy',$2::uuid,'reason',$3::text,'id',$4::uuid))::text AS canonical_text`,
        [auth.tenantId, auth.userId, input.reason, id],
      );
      await this.assertValid(client, auth.tenantId);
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
          id,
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
    if (this.archive.configured) {
      try {
        await this.synchronize(auth);
      } catch {
        // The local checkpoint is already committed. Never report an ambiguous posting
        // failure; the integrity endpoint independently exposes a pending/failed archive.
        console.error('External audit archive sync failed for checkpoint', created.id);
      }
    }
    return created;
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
    const local = await withTenantTransaction(this.pool, tenantId, (client) =>
      this.inspect(client, tenantId), 'repeatable read');
    const archive = await this.archive.check(tenantId, local.heads).catch(() => 'failed' as const);
    return auditIntegritySchema.parse({ ...local, archive, valid: local.valid && archive !== 'failed' && archive !== 'pending' });
  }

  async synchronize(auth: AuthContext) {
    const heads = await withTenantTransaction(this.pool, auth.tenantId, (client) =>
      this.assertValid(client, auth.tenantId), 'repeatable read');
    if (!heads.length) throw new DomainError(409,'NO_CHECKPOINT','Create a checkpoint first');
    await this.archive.check(auth.tenantId, heads, true).catch(() => {
      throw new DomainError(503,'ARCHIVE_FAILED','Check KMS, bucket retention and object versions before retrying');
    });
    await withTenantTransaction(this.pool, auth.tenantId, (client) => client.query(
      `SELECT platform.activity($1,$2,'audit.anchor.published',id,$3,NULL)
       FROM audit.checkpoints WHERE checkpoint_no=$4`, [auth.tenantId, auth.userId, newId(), heads.length],
    ));
  }

  publicKey() { return { pem: evidenceSigner(this.signingSecret()).pem }; }

  async exportCheckpoint(auth: AuthContext, id: string) {
    return withTenantTransaction(this.pool, auth.tenantId, async (client) => {
      const { rows } = await client.query('SELECT checkpoint_no FROM audit.checkpoints WHERE id=$1', [id]);
      if (!rows[0]) throw new DomainError(404,'CHECKPOINT_NOT_FOUND','Checkpoint not found');
      await this.assertValid(client, auth.tenantId);
      const checkpoints = await client.query(
        `SELECT canonical_text AS canonical,checkpoint_hash AS hash FROM audit.checkpoints
         WHERE checkpoint_no<=$1 ORDER BY checkpoint_no`, [rows[0].checkpoint_no]);
      const events = await client.query(
        `SELECT e.stream_date::text AS stream,e.entry_hash AS hash,
          jsonb_build_array(e.id,e.tenant_id,e.actor_id,e.action,e.entity_type,e.entity_id,
            e.before_state,e.after_state,e.reason,e.correlation_id,e.request_id,e.occurred_at,e.record_number)::text AS canonical
         FROM audit.checkpoints c CROSS JOIN LATERAL jsonb_array_elements(c.streams) s
         JOIN audit.audit_events e ON e.stream_date=(s->>'streamDate')::date
           AND e.record_number<=(s->>'recordCount')::bigint
         WHERE c.id=$1 AND e.tenant_id=c.tenant_id ORDER BY e.stream_date,e.record_number`, [id]);
      const evidence = evidenceSigner(this.signingSecret()).sign({
        format: 'erp-audit-v1', tenantId: auth.tenantId, checkpoints: checkpoints.rows, events: events.rows,
      });
      await client.query(`SELECT platform.activity($1,$2,'audit.evidence.export',$3,$4,NULL)`,
        [auth.tenantId,auth.userId,id,newId()]);
      return evidence;
    }, 'repeatable read');
  }

  private async assertValid(client: PoolClient, tenantId: string) {
    const result = await this.inspect(client, tenantId);
    if (!result.valid) throw new DomainError(409,'AUDIT_INTEGRITY_FAILED','Resolve the integrity failure before signing or exporting');
    return result.heads;
  }

  private async inspect(client: PoolClient, tenantId: string) {
      const chainResult = await client.query(
        `SELECT audit.verify_tenant($1) AS result, count(*)::text AS total,
          count(*) FILTER (WHERE action='audit.checkpoint.created') AS issued FROM audit.audit_events`, [tenantId]);
      const chain = auditVerificationSchema.parse(chainResult.rows[0]?.result);
      if (chain.valid && chain.checkedEvents !== Number(chainResult.rows[0]?.total)) {
        chain.valid = false;
        chain.reason = 'UNTRACKED_EVENTS';
      }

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
      if (checkpointVerification.valid && checkpointVerification.checked !== Number(chainResult.rows[0]?.issued)) {
        checkpointVerification.valid = false;
        checkpointVerification.reason = 'CHECKPOINT_COUNT_MISMATCH';
      }

      const checkpoints = await client.query(
        `SELECT canonical_text, checkpoint_no, checkpoint_hash, previous_checkpoint_hash, signature,
           CASE WHEN canonical_text::jsonb ? 'signedBy' THEN
             (canonical_text::jsonb->>'signedBy'=signed_by::text AND canonical_text::jsonb->>'id'=id::text
              AND canonical_text::jsonb->>'reason' IS NOT DISTINCT FROM reason
              AND (canonical_text::jsonb->>'capturedAt')::timestamptz=captured_at) ELSE true END AS identity_valid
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
          if (!row.identity_valid) {
            signatureValid = false;
            signatureReason = 'CHECKPOINT_METADATA_MISMATCH';
            break;
          }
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

      return {
        valid: chain.valid && signature.valid,
        events: chain,
        checkpoints: signature,
        heads: checkpoints.rows as Head[],
      };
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
