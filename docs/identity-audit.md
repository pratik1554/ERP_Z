# Identity and audit operations

## Desktop owner recovery

For a lost password on the sole active local administrator account
`dev-admin@example.test`, run `node packages/testing/dist/recover-admin.js --issue`
from the built project on the Windows desktop with ERP running. The signed-in
Windows user must own the private local installation key and ERP folder.
This relies on the Windows session and file permissions. Lock the PC when away.
The command verifies the local database directory and the original account IDs.
It rejects shared installations and tenants with another enabled administrator.

Open the printed local file privately. Use **Activate account or reset password**
with the email, one-time code and a new password within 30 minutes. Remove the
file after use. Issuing another code replaces the previous one. Issuance leaves
the current password, login throttling and sessions intact. Completing activation
changes the password and invalidates prior sessions. The audit event
`auth.desktop_recovery` identifies the target account as for desktop bootstrap,
and records the Windows owner's SID and expiration separately. No HTTP endpoint
issues owner recovery codes.

## Desktop accounts

Open `http://127.0.0.1:5173/` → **Activate account or reset password**.
The initial Acme administrator is `dev-admin@example.test`. The second tenant has
`other-admin@example.test`. Each one-time code is in its own `activate-<email>.txt`
under `%LOCALAPPDATA%\ERP-Financial-Control`. Keep the folder private. Delete each
file after activation. If unused for 24 hours, stop and restart the desktop app to
refresh an expired bootstrap code. The launcher never overrides a set password.

Admins use **Users & permissions** to provision a unique email, assign an existing
role, disable/re-enable access, and issue a single-use, 24-hour reset code. Share
the code privately. Users can change their own password from the header. Passwords
are 12–256 characters, scrypt hashed using per-password salts. Five failed attempts
lock password authentication for 15 minutes. Sessions are random bearer credentials
stored as SHA-256 digests on the server, kept in browser memory for up to an hour.
Sign out revokes the current session. Password changes, resets, disabling and role
edits invalidate the member's sessions. Sign out of the IdP separately on shared devices.

| Role | Finance | Audit | Administration |
| --- | --- | --- | --- |
| Accountant | Read, post, reverse | None | None |
| Auditor | Read | Read, verify, export | None |
| Tenant administrator | Read, post, reverse, manage periods | Read, verify, export, checkpoint, archive | Manage other members |

An administrator cannot modify their own membership or issue their own reset code.
Enroll a second administrator for recovery. Identity changes, recognized login
attempts, permission denials, logout, directory and selected sensitive reads, and
evidence exports generate tenant audit events. Unknown identities have no trusted
tenant to attribute; use IdP and perimeter logs for pre-authentication failures.

## Connect an OpenID provider

For desktop deployment place the following values in
`%LOCALAPPDATA%\ERP-Financial-Control\.env`, then run `pnpm.cmd local:stop` and
`pnpm.cmd local:start`. The app reads this file at startup. Keep it outside Git.

1. Register a web client in Keycloak or another OpenID Connect provider supporting
   discovery, Authorization Code, PKCE S256, `openid`, and signed ID tokens.
   Register **exactly** `http://127.0.0.1:5173/` as the desktop redirect, including
   the trailing slash. Use HTTPS for a hosted workspace.
2. Set `OIDC_ISSUER` to the HTTPS issuer including the realm path, `OIDC_CLIENT_ID`
   to the client ID, and `OIDC_REDIRECT_URI` to that redirect. Set `OIDC_CLIENT_SECRET`
   for `client_secret_post` or omit it for a public PKCE client.
3. In **Add user**, choose SSO and enter the exact client-specific `sub` from the
   provider. Use a new unique email. The mapping is bound to issuer and subject;
   email or provider role claims alone never grant ERP access.
4. Sign out and choose **Sign in with SSO**. The five-minute, single-use challenge
   is bound to the originating browser tab. An API restart invalidates pending
   challenges. Multi-instance deployments need sticky routing or shared challenge storage.

Desktop password access remains available for recovery. Hosted `AUTH_MODE=production`
disables password access unless `ALLOW_PASSWORD_LOGIN=true`. Configure trusted admin
memberships before switching to SSO-only. Independent bearer JWT verification requires
an HTTPS `AUTH_JWKS_URI`, issuer and API audience. The development token endpoint is
only for an explicitly enabled, isolated development environment.

## Evidence and external archive

Create a checkpoint in **Audit**, then choose **Export** on its row. An auditor
can also export. Pin **Download verification key** separately via a trusted channel
before accepting an export. Run from the built repository:

```powershell
pnpm.cmd audit:verify "C:\Evidence\evidence.json" "C:\Trusted\erp-evidence.pem"
```

The command verifies the Ed25519 signature, exact event bytes, tenant, record
numbers, stream prefixes, checkpoint hashes and coverage. Compare the printed
tenant, sequence and head with your separately retained checkpoint. Evidence
contains financial records; handle it as sensitive data. It includes events through
the selected checkpoint. Creation of that checkpoint and subsequent activity appear
in the next snapshot. The in-memory export is intended for bounded datasets.

For external verification configure `AWS_REGION`, `AUDIT_KMS_KEY_ARN` (RSA
SIGN_VERIFY key, not an alias), `AUDIT_WORM_BUCKET` (dedicated versioned bucket
with Object Lock), and `AUDIT_RETENTION_DAYS` (default 2557). Use the AWS SDK
credential chain and restrict access to `kms:Sign`, `kms:Verify`,
`s3:ListBucketVersions`, `s3:GetObjectVersion`, `s3:GetObjectRetention`,
`s3:PutObject` and `s3:PutObjectRetention` on the designated resources. Separate
bucket/key administration from the ERP. COMPLIANCE retention cannot be shortened.

After local commit the app signs each missing `(tenant, sequence, hash)` commitment
with KMS RSA-PSS/SHA-256, writes it conditionally under `erp-audit/v1/`, reads
the exact version and verifies its signature and retention. **Re-verify** compares
all versions to the database. **Sync archive** retries missing commitments. Investigate
failed verification, duplicate versions, deletion markers or expired retention before
retrying. An unconfigured archive provides local verification only. Keep the local
checkpoint key stable and protected with the database backups.
