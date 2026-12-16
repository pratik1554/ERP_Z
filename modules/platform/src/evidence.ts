import { createHash, createHmac, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { evidenceSchema } from '@erp/contracts';

interface Bundle {
  format: 'erp-audit-v1';
  tenantId: string;
  checkpoints: { canonical: string; hash: string }[];
  events: { stream: string; canonical: string; hash: string }[];
}

export function evidenceSigner(secret: string) {
  const seed = createHmac('sha256', secret).update('erp:audit:evidence:v1').digest();
  const key = createPrivateKey({
    format: 'der', type: 'pkcs8',
    key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed]),
  });
  return {
    pem: createPublicKey(key).export({ format: 'pem', type: 'spki' }).toString(),
    sign(bundle: Bundle) {
      validateBundle(bundle);
      const payload = JSON.stringify(bundle);
      return { algorithm: 'Ed25519' as const, payload, signature: sign(null, Buffer.from(payload), key).toString('base64') };
    },
  };
}

function validateBundle(bundle: Bundle) {
  const hash = (text: string) => createHash('sha256').update(text).digest('hex');
  if (bundle.format !== 'erp-audit-v1' || !bundle.checkpoints.length) throw new Error('Missing checkpoint');
  const streams = new Map<string, string[]>();
  for (const event of bundle.events) {
    const chain = streams.get(event.stream) ?? [];
    const fields = JSON.parse(event.canonical);
    if (fields[1] !== bundle.tenantId || fields[12] !== chain.length + 1
      || hash(event.canonical + (chain.at(-1) ?? '')) !== event.hash) throw new Error('Event mismatch');
    chain.push(event.hash);
    streams.set(event.stream, chain);
  }
  let previous = '';
  for (const [index, checkpoint] of bundle.checkpoints.entries()) {
    const doc = JSON.parse(checkpoint.canonical);
    if (doc.tenantId !== bundle.tenantId || doc.checkpointNo !== index + 1 || doc.previousCheckpointHash !== previous
      || hash(checkpoint.canonical + previous) !== checkpoint.hash) throw new Error('Checkpoint mismatch');
    let count = 0;
    const seen = new Set<string>();
    for (const stream of doc.streams) {
      if (seen.has(stream.streamDate) || stream.recordCount < 1
        || streams.get(stream.streamDate)?.[stream.recordCount - 1] !== stream.lastHash) throw new Error('Stream mismatch');
      seen.add(stream.streamDate);
      count += stream.recordCount;
    }
    if (seen.size !== doc.streamCount || count !== doc.eventCount ||
      (index === bundle.checkpoints.length - 1 && count !== bundle.events.length)) throw new Error('Coverage mismatch');
    previous = checkpoint.hash;
  }
  return { tenant: bundle.tenantId, events: bundle.events.length, checkpoints: bundle.checkpoints.length, head: previous };
}

export function verifyEvidence(input: unknown, trustedPem: string) {
  const { payload, signature } = evidenceSchema.parse(input);
  const key = createPublicKey(trustedPem);
  if (key.asymmetricKeyType !== 'ed25519' || !verify(null, Buffer.from(payload), key, Buffer.from(signature, 'base64'))) {
    throw new Error('Invalid evidence signature');
  }
  return validateBundle(JSON.parse(payload));
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [, , file, key] = process.argv;
  if (!file || !key) throw new Error('Expected evidence.json and a trusted public-key.pem');
  console.log('Verified', verifyEvidence(JSON.parse(readFileSync(file,'utf8')), readFileSync(key,'utf8')));
}
