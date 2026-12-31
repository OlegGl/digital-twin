/**
 * Platform contracts — the shared layer every feature team builds on.
 *
 * This entry point is PURE: types, zod schemas and helpers with no database
 * and no framework imports, so it is safe in client components, server code,
 * scripts and tests alike. Server-side plumbing (`getSession`, `recordAudit`,
 * `ensurePlatformSchema`) is in `@/lib/platform/server`; the React hook is in
 * `@/lib/platform/client`. See docs/PLATFORM.md.
 */
export * from './roles';
export * from './origin';
export * from './tenant';
export * from './session';
export * from './freshness';
export * from './money';
export * from './incidents';
export * from './workOrders';
export * from './integrations';
export { AuditEventSchema, type AuditEvent, type NewAuditEvent, type AuditSink, type AuditRecorder } from './audit';
