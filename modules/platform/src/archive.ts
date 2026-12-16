import { KMSClient, SignCommand, VerifyCommand } from '@aws-sdk/client-kms';
import { GetObjectCommand, ListObjectVersionsCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { createHash } from 'node:crypto';
import { DomainError } from '@erp/kernel';

export interface Head { checkpoint_no: string; checkpoint_hash: string }

// One immutable, externally signed commitment per tenant and sequence number.
// A second object version, delete marker or truncated database is an integrity error.
export class Archive {
  private readonly kms = new KMSClient({ maxAttempts: 2 });
  private readonly store = new S3Client({ maxAttempts: 2 });
  private readonly key = process.env.AUDIT_KMS_KEY_ARN;
  private readonly bucket = process.env.AUDIT_WORM_BUCKET;
  private readonly days = Number(process.env.AUDIT_RETENTION_DAYS ?? 2557);

  get configured() { return Boolean(this.key || this.bucket); }

  async check(tenant: string, heads: Head[], publish = false) {
    if (!this.configured && !publish) return 'unconfigured' as const;
    if (!this.bucket || !this.key || !this.key.includes(':key/') || !Number.isInteger(this.days) || this.days < 1) {
      throw new DomainError(503, 'ARCHIVE_CONFIGURATION', 'Configure an asymmetric KMS key ARN and S3 Object Lock bucket');
    }
    const prefix = `erp-audit/v1/${tenant}/`;
    const versions = new Map<string, string>();
    let KeyMarker: string | undefined;
    let VersionIdMarker: string | undefined;
    do {
      const page = await this.store.send(new ListObjectVersionsCommand({
        Bucket: this.bucket, Prefix: prefix, KeyMarker, VersionIdMarker,
      }));
      if (page.DeleteMarkers?.length) throw new Error('Archive deletion detected');
      for (const entry of page.Versions ?? []) {
        if (!entry.Key || !entry.VersionId || versions.has(entry.Key)) throw new Error('Archive conflict');
        versions.set(entry.Key, entry.VersionId);
      }
      KeyMarker = page.NextKeyMarker;
      VersionIdMarker = page.NextVersionIdMarker;
    } while (KeyMarker);

    const objects = heads.map((head) => `${prefix}${head.checkpoint_no}.json`);
    const expected = new Set(objects);
    for (const existing of versions.keys()) if (!expected.has(existing)) throw new Error('Database rollback detected');
    let pending = heads.length === 0;
    for (const [i, head] of heads.entries()) {
      const Key = objects[i]!;
      const statement = JSON.stringify({ tenant, sequence: String(head.checkpoint_no), hash: head.checkpoint_hash });
      const signing = {
        KeyId: this.key, SigningAlgorithm: 'RSASSA_PSS_SHA_256' as const, Message: Buffer.from(statement),
      };
      let VersionId = versions.get(Key);
      if (!VersionId) {
        if (!publish) { pending = true; continue; }
        const signed = await this.kms.send(new SignCommand(signing));
        if (!signed.Signature) throw new Error('Missing KMS signature');
        const Body = JSON.stringify({ statement, signature: Buffer.from(signed.Signature).toString('base64') });
        const result = await this.store.send(new PutObjectCommand({
          Bucket: this.bucket, Key, Body, IfNoneMatch: '*', ContentType: 'application/json',
          ChecksumSHA256: createHash('sha256').update(Body).digest('base64'),
          ObjectLockMode: 'COMPLIANCE', ObjectLockRetainUntilDate: new Date(Date.now() + this.days * 86400000),
        }));
        VersionId = result.VersionId;
        if (!VersionId) throw new Error('Unversioned archive');
      }
      const original = await this.store.send(new GetObjectCommand({ Bucket: this.bucket, Key, VersionId }));
      const body = JSON.parse(await original.Body!.transformToString());
      if (body.statement !== statement || original.ObjectLockMode !== 'COMPLIANCE'
        || !original.ObjectLockRetainUntilDate || original.ObjectLockRetainUntilDate.getTime() <= Date.now()) {
        throw new Error('Archive commitment or retention mismatch');
      }
      const verified = await this.kms.send(new VerifyCommand({ ...signing, Signature: Buffer.from(body.signature,'base64') }));
      if (!verified.SignatureValid) throw new Error('Incorrect KMS signature');
    }
    return pending ? 'pending' as const : 'verified' as const;
  }
}
