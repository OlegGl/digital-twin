/**
 * Integration secrets. SERVER ONLY (node:crypto).
 *
 * Two kinds, both kept in `integrations.secret_ref` and never returned by an API:
 *
 *  - INBOUND TOKEN — a token we generate and the outside system presents to
 *    us (the LoRaWAN network server, the edge gateway). It is shown once, when
 *    created or rotated; only a salted SHA-256 digest is stored
 *    (`hash:v1:<salt>:<digest>`). The token is 256 random bits, so a fast
 *    digest is enough — there is nothing to brute-force.
 *
 *  - OUTBOUND CREDENTIAL — a key we present to an outside system (a utility's
 *    API). Either a reference to an environment variable (`env:NAME`), or the
 *    value encrypted with AES-256-GCM under the key in the environment
 *    variable `INTEGRATIONS_SECRET_KEY` (`enc:v1:<iv>:<tag>:<ciphertext>`).
 *    Without that key a credential is refused rather than stored in the clear.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export const TOKEN_PREFIX = 'dti_';
export const SECRET_KEY_ENV = 'INTEGRATIONS_SECRET_KEY';

export function generateInboundToken(): string {
  return TOKEN_PREFIX + randomBytes(32).toString('base64url');
}

function digest(salt: string, token: string): Buffer {
  return createHash('sha256').update(salt).update(':').update(token).digest();
}

/** The value stored in `secret_ref` for an inbound token. */
export function hashInboundToken(token: string, salt: string = randomBytes(16).toString('hex')): string {
  return `hash:v1:${salt}:${digest(salt, token).toString('hex')}`;
}

/** Whether `token` is the one `secretRef` was made from. Constant-time; false for anything malformed. */
export function verifyInboundToken(token: string | null | undefined, secretRef: string | null | undefined): boolean {
  const parts = (secretRef ?? '').split(':');
  const valid = parts.length === 4 && parts[0] === 'hash' && parts[1] === 'v1' && /^[0-9a-f]{64}$/.test(parts[3]);
  // Compare against a throwaway digest when there is nothing to compare with, so the time taken says nothing.
  const expected = valid ? Buffer.from(parts[3], 'hex') : digest('none', 'none');
  const actual = digest(valid ? parts[2] : 'none', typeof token === 'string' ? token : '');
  const equal = timingSafeEqual(expected, actual);
  return valid && typeof token === 'string' && token.length > 0 && equal;
}

export class SecretStoreError extends Error {
  readonly status = 400;
  readonly code = 'secret-not-storable';
  constructor(message: string) {
    super(message);
    this.name = 'SecretStoreError';
  }
}

function encryptionKey(env: Record<string, string | undefined>): Buffer | null {
  const raw = env[SECRET_KEY_ENV];
  if (!raw || raw.length < 16) return null;
  // Any sufficiently long string works as the key: it is stretched to 32 bytes.
  return createHash('sha256').update(raw).digest();
}

export function canEncryptSecrets(env: Record<string, string | undefined> = process.env): boolean {
  return encryptionKey(env) !== null;
}

/**
 * The value stored in `secret_ref` for an outbound credential: `env:NAME`
 * is kept as a reference; anything else is encrypted. Throws
 * `SecretStoreError` when there is no encryption key.
 */
export function sealOutboundSecret(value: string, env: Record<string, string | undefined> = process.env): string {
  const trimmed = value.trim();
  if (/^env:[A-Z][A-Z0-9_]*$/.test(trimmed)) return trimmed;
  const key = encryptionKey(env);
  if (!key) {
    throw new SecretStoreError(
      `This server cannot store a credential (no ${SECRET_KEY_ENV}). Enter a reference to an environment variable instead, e.g. env:UTILITY_API_KEY.`,
    );
  }
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([cipher.update(trimmed, 'utf8'), cipher.final()]);
  return `enc:v1:${iv.toString('base64url')}:${cipher.getAuthTag().toString('base64url')}:${body.toString('base64url')}`;
}

/** The credential behind a `secret_ref`, for a connector about to call out; null when it cannot be resolved. */
export function openOutboundSecret(secretRef: string | null | undefined, env: Record<string, string | undefined> = process.env): string | null {
  if (!secretRef) return null;
  if (secretRef.startsWith('env:')) return env[secretRef.slice(4)] ?? null;
  const parts = secretRef.split(':');
  if (parts.length !== 5 || parts[0] !== 'enc' || parts[1] !== 'v1') return null;
  const key = encryptionKey(env);
  if (!key) return null;
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(parts[2], 'base64url'));
    decipher.setAuthTag(Buffer.from(parts[3], 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(parts[4], 'base64url')), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

/** The token a machine presented: `Authorization: Bearer …` or `X-Ingest-Token: …`. Never read from the URL. */
export function presentedToken(headers: Headers): string | null {
  const auth = headers.get('authorization');
  if (auth) {
    const m = /^Bearer\s+(\S+)\s*$/i.exec(auth);
    if (m) return m[1];
  }
  const header = headers.get('x-ingest-token');
  return header && header.trim() ? header.trim() : null;
}
