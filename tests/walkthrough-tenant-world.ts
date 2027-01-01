import { DEMO_TENANT_ID } from '@/lib/platform';
import { westlake } from './helpers';
import { world2 } from './walkthrough-helpers';

/** One in-memory world for the two-tenant route test: the building belongs to the demo organisation only. */
export const tenantWorld = world2(westlake, { ownerTenant: DEMO_TENANT_ID });
