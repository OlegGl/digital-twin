/**
 * Platform plumbing for SERVER code only (route handlers, server components,
 * scripts). Never import this from a client component — use
 * `@/lib/platform` (pure contracts) and `@/lib/platform/client` there.
 */
export * from './index';
export { getSession, requireSession, sessionInfo, readCookie, demoSession, type SessionSource } from './getSession';
export { buildAuditEvent, createAuditRecorder } from './audit';
export { ensurePlatformSchema, createSchemaEnsurer, recordAudit, pgAuditSink } from './db';
export { PLATFORM_DDL, TENANT_COLUMN_TABLES } from './schema';
