/** Validation of POST /api/alerts/actions bodies (AlertActionRequest). */
import { z } from 'zod';

export const AlertActionSchema = z
  .object({
    buildingId: z.string().trim().min(1).max(100),
    alertId: z.string().trim().min(1).max(300),
    action: z.enum(['acknowledge', 'note', 'resolve', 'reopen']),
    actor: z
      .string()
      .trim()
      .min(1, 'actor is required')
      .max(80)
      // Reserved for the automatic re-raise; the timeline shows it as a system entry.
      .refine((name) => name.toLowerCase() !== 'system', 'actor "system" is reserved'),
    note: z.string().trim().max(2000).optional(),
  })
  .superRefine((value, ctx) => {
    if ((value.action === 'note' || value.action === 'resolve') && !value.note) {
      ctx.addIssue({ code: 'custom', path: ['note'], message: `note is required for "${value.action}"` });
    }
  });
