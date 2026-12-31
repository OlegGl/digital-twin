/**
 * The maintenance systems the twin knows how to talk to. Pure data — safe in
 * client components (labels, the test-data mark). The connector instances are
 * created in `service.ts` (server).
 *
 * To add a real system: write its connector (see `genericRest.ts`), add an
 * entry here, and return it from `connectorFor` in `service.ts`.
 */
export interface ConnectorInfo {
  /** Stored as `WorkOrder.externalSystem`. */
  system: string;
  label: string;
  enabled: boolean;
  /** True for the built-in stand-in: everything it holds is test data (violet flask). */
  test: boolean;
  description: string;
}

export const CONNECTORS: readonly ConnectorInfo[] = [
  {
    system: 'mock',
    label: 'Demo Maintenance',
    enabled: true,
    test: true,
    description: 'Built-in stand-in for the customer’s maintenance system. Test data only.',
  },
  {
    system: 'generic-rest',
    label: 'Maintenance system (REST)',
    enabled: false,
    test: false,
    description: 'Example connector for a maintenance system with a REST API. Not configured.',
  },
];

/** The system new work orders go to. */
export const DEFAULT_MAINTENANCE_SYSTEM = 'mock';

export function connectorInfo(system: string): ConnectorInfo {
  return CONNECTORS.find((c) => c.system === system) ?? { system, label: system, enabled: false, test: false, description: '' };
}
