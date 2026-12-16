# ADR-003: Hard Audit Control

## Context

The ERP requires attributable, complete, tamper-evident evidence for financial and security-sensitive actions. Application logs alone are insufficient.

## Decision

Audit writes are atomic with the business transaction. Audit storage is append-only to application roles. Events are hash-chained in per-tenant, per-day streams. A checkpoint captures each stream head, chains to the previous checkpoint and is signed with HMAC-SHA256. External KMS/S3 anchoring is a separate post-commit operation with independently displayed status.

## Implemented checkpoint layer

- The database builds the canonical checkpoint document and locks the tenant and audit streams while preparing it.
- The API computes `SHA-256(canonicalText + previousCheckpointHash)` and `HMAC-SHA256(secret, canonicalText + previousCheckpointHash)`.
- The database re-validates the document, sequence, previous hash, stream snapshot, and hash before inserting.
- Checkpoint rows reject UPDATE and DELETE through permissions and a trigger.
- Integrity verification recomputes the event chain in SQL, the checkpoint hash chain in SQL, and the HMAC signatures in the API.

The HMAC and domain-separated Ed25519 export keys are application-held. Pin the export public key outside the application. With external storage configured, each commitment is separately signed using an asymmetric AWS KMS key and stored under S3 COMPLIANCE retention. Verification compares the version list, signatures, commitments, and retention against local history. A failed upload leaves a locally committed checkpoint; retry with **Sync archive**. See [operations](../identity-audit.md).

## Consequences

- A failed audit append aborts the business transaction.
- A database owner with application secrets can forge local history. An external commitment protects the covered prefix; uncheckpointed events are outside that commitment.
- Authentication events exclude credentials and token material.
- Verification failures are security incidents.

## Reversal

The trust anchor can move between KMS/WORM providers because checkpoints contain portable records, hashes, signatures, and schema versions. The evidentiary audit log is not replaced by Pino or OpenTelemetry.
