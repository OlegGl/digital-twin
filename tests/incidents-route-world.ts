import { westlake } from './helpers';
import { world } from './incidents-helpers';

/** One in-memory world shared by the mocked service modules of the route tests. */
export const routeWorld = world(westlake);
