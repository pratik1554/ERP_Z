import { constants, generateKeyPairSync, sign, verify } from 'node:crypto';
import { KMSClient, SignCommand, VerifyCommand } from '@aws-sdk/client-kms';
import { S3Client, ListObjectVersionsCommand, PutObjectCommand, GetObjectCommand } from '@aws-sdk/client-s3';
import { afterEach, expect, it, vi } from 'vitest';
import { Archive } from '../src/archive.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it('publishes once, re-verifies the immutable version and detects rollback, signature and retention failures', async () => {
  vi.stubEnv('AUDIT_KMS_KEY_ARN','arn:aws:kms:us-east-1:123456789012:key/test');
  vi.stubEnv('AUDIT_WORM_BUCKET','test');
  const pair = generateKeyPairSync('rsa',{ modulusLength:2048 });
  const padding = constants.RSA_PKCS1_PSS_PADDING;
  let body = '';
  let expires = new Date(0);
  let writes = 0;
  const key = 'erp-audit/v1/tenant/1.json';
  vi.spyOn(KMSClient.prototype,'send').mockImplementation(async (command: unknown) => {
    if (command instanceof SignCommand) {
      return { Signature: sign('sha256',command.input.Message!,{key:pair.privateKey,padding}) };
    }
    if (command instanceof VerifyCommand) {
      return { SignatureValid: verify('sha256',command.input.Message!,{key:pair.publicKey,padding},command.input.Signature!) };
    }
    throw new Error('Unexpected KMS operation');
  });
  vi.spyOn(S3Client.prototype,'send').mockImplementation(async (command: unknown) => {
    if (command instanceof ListObjectVersionsCommand) {
      return { Versions: body ? [{ Key:key,VersionId:'v1' }] : [] };
    }
    if (command instanceof PutObjectCommand) {
      expect(command.input).toMatchObject({ Key:key, IfNoneMatch:'*', ObjectLockMode:'COMPLIANCE' });
      writes++;
      expires = command.input.ObjectLockRetainUntilDate!;
      body = String(command.input.Body);
      return { VersionId:'v1' };
    }
    if (command instanceof GetObjectCommand) {
      expect(command.input.VersionId).toBe('v1');
      return { Body:{ transformToString:async () => body },ObjectLockMode:'COMPLIANCE',ObjectLockRetainUntilDate:expires };
    }
    throw new Error('Unexpected storage operation');
  });
  const archive = new Archive();
  const heads = [{ checkpoint_no:'1',checkpoint_hash:'a'.repeat(64) }];
  expect(await archive.check('tenant',heads)).toBe('pending');
  expect(await archive.check('tenant',heads,true)).toBe('verified');
  expect(await archive.check('tenant',heads,true)).toBe('verified');
  expect(writes).toBe(1);
  await expect(archive.check('tenant',[])).rejects.toThrow('rollback');
  body = JSON.stringify({ ...JSON.parse(body),signature:Buffer.alloc(256).toString('base64') });
  await expect(archive.check('tenant',heads)).rejects.toThrow('signature');
  expires = new Date(0);
  await expect(archive.check('tenant',heads)).rejects.toThrow('retention');
});
