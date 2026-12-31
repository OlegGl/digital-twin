/** Password hashing: scrypt, a salt per password, constant-time comparison (src/lib/auth/password.ts). */
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SCRYPT,
  MIN_PASSWORD_LENGTH,
  generateTemporaryPassword,
  hashPassword,
  needsRehash,
  passwordProblem,
  verifyPassword,
} from '@/lib/auth/password';
import { hashSessionToken, looksLikeSessionToken, newSessionToken } from '@/lib/auth/tokens';

const FAST = { N: 1 << 10, r: 8, p: 1 };

describe('password hashing', () => {
  it('stores scrypt parameters, a salt and a hash — never the password', async () => {
    const hash = await hashPassword('correct horse battery', FAST);
    const parts = hash.split('$');
    expect(parts).toHaveLength(6);
    expect(parts.slice(0, 4)).toEqual(['scrypt', '1024', '8', '1']);
    expect(Buffer.from(parts[4], 'base64url')).toHaveLength(16);
    expect(Buffer.from(parts[5], 'base64url')).toHaveLength(64);
    expect(hash).not.toContain('correct horse battery');
  });

  it('uses a new salt every time: the same password never hashes the same twice', async () => {
    const [a, b] = await Promise.all([hashPassword('same password 123', FAST), hashPassword('same password 123', FAST)]);
    expect(a).not.toBe(b);
    expect(await verifyPassword('same password 123', a)).toBe(true);
    expect(await verifyPassword('same password 123', b)).toBe(true);
  });

  it('verifies the right password and rejects anything else', async () => {
    const hash = await hashPassword('Tr0ub4dor&3 extra', FAST);
    expect(await verifyPassword('Tr0ub4dor&3 extra', hash)).toBe(true);
    expect(await verifyPassword('Tr0ub4dor&3 extrA', hash)).toBe(false);
    expect(await verifyPassword('', hash)).toBe(false);
    expect(await verifyPassword('Tr0ub4dor&3 extra ', hash)).toBe(false);
  });

  it('a missing or malformed hash never matches (and does not throw)', async () => {
    const malformed = [
      null,
      undefined,
      '',
      'plain-text',
      'scrypt$1024$8$1$abc',
      'bcrypt$1$2$3$4$5',
      // N is not a power of two
      'scrypt$1000$8$1$AAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAA',
      // N asks for an absurd amount of work
      'scrypt$1073741824$8$1$AAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAA',
    ];
    for (const stored of malformed) {
      expect(await verifyPassword('whatever password', stored), String(stored)).toBe(false);
    }
  });

  it('verifies with the parameters stored in the hash, and flags weaker ones for an upgrade', async () => {
    const weak = await hashPassword('upgrade me please', FAST);
    expect(await verifyPassword('upgrade me please', weak)).toBe(true);
    expect(needsRehash(weak)).toBe(true);
    expect(needsRehash(weak, FAST)).toBe(false);
    const strong = await hashPassword('upgrade me please');
    expect(strong.startsWith(`scrypt$${DEFAULT_SCRYPT.N}$`)).toBe(true);
    expect(needsRehash(strong)).toBe(false);
    expect(await verifyPassword('upgrade me please', strong)).toBe(true);
  });

  it('enforces a minimum length', () => {
    expect(passwordProblem('x'.repeat(MIN_PASSWORD_LENGTH - 1))).toMatch(/at least/);
    expect(passwordProblem('x'.repeat(MIN_PASSWORD_LENGTH))).toBeNull();
    expect(passwordProblem('x'.repeat(201))).toMatch(/at most/);
    expect(passwordProblem(undefined)).toBeTruthy();
  });

  it('temporary passwords are long, random and acceptable', () => {
    const made = new Set(Array.from({ length: 50 }, generateTemporaryPassword));
    expect(made.size).toBe(50);
    for (const p of made) {
      expect(p).toMatch(/^[A-Za-z2-9]{4}(-[A-Za-z2-9]{4}){3}$/);
      expect(passwordProblem(p)).toBeNull();
    }
  });
});

describe('session tokens', () => {
  it('are 256 random bits, and only their SHA-256 is what gets stored', () => {
    const a = newSessionToken();
    const b = newSessionToken();
    expect(a).not.toBe(b);
    expect(looksLikeSessionToken(a)).toBe(true);
    expect(hashSessionToken(a)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashSessionToken(a)).not.toContain(a);
    expect(hashSessionToken(a)).toBe(hashSessionToken(a));
    expect(hashSessionToken(a)).not.toBe(hashSessionToken(b));
  });

  it('junk is not looked up', () => {
    for (const junk of ['', 'short', 'a'.repeat(44), `${'a'.repeat(42)}!`, null, undefined, 42]) expect(looksLikeSessionToken(junk)).toBe(false);
  });
});
