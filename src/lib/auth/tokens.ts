/** Session tokens: opaque random values. Only their SHA-256 is ever stored. SERVER ONLY. */
import { createHash, randomBytes } from 'node:crypto';

/** A new session token (256 random bits, URL-safe). */
export const newSessionToken = (): string => randomBytes(32).toString('base64url');

/** What is stored in `sessions.token_hash`. The token is high-entropy, so a plain fast hash is enough. */
export const hashSessionToken = (token: string): string => createHash('sha256').update(token).digest('hex');

/** Shape check before a token is looked up, so junk never reaches the database. */
export const looksLikeSessionToken = (token: unknown): token is string =>
  typeof token === 'string' && /^[A-Za-z0-9_-]{43}$/.test(token);
