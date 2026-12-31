import { fail, ok } from '@/lib/incidents/http';
import { workOrders } from '@/lib/maintenance/service';

// POST /api/workorders/webhook/[system] — a maintenance system reporting a change to a work order.
// NOT session-authenticated: the system's connector verifies the request (a shared
// secret or signature in a header) in `parseWebhook`. 401 when it does not verify.
export async function POST(request: Request, { params }: { params: Promise<{ system: string }> }) {
  try {
    const { system } = await params;
    const result = await workOrders.webhook(system, request);
    return ok(result.body, result.status);
  } catch (err) {
    return fail('POST /api/workorders/webhook', err);
  }
}
