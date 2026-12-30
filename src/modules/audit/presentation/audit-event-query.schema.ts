import { z } from 'zod';

const filterText = z.string().trim().min(1).max(256);

const filterFields = {
  occurred_from: z.iso.datetime({ offset: true }).optional(),
  occurred_to: z.iso.datetime({ offset: true }).optional(),
  actor_id: filterText.optional(),
  agent_id: z
    .string()
    .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
    .optional(),
  action: filterText.optional(),
  resource_type: filterText.optional(),
  resource_id: filterText.optional(),
  request_id: filterText.optional(),
};

const refineOccurredRange = ({
  occurred_from,
  occurred_to,
}: {
  occurred_from?: string;
  occurred_to?: string;
}): boolean =>
  !occurred_from ||
  !occurred_to ||
  Date.parse(occurred_from) <= Date.parse(occurred_to);

/** Strict query contract for the Audit event list endpoint. */
export const auditEventListQuerySchema = z
  .object({
    page_size: z.coerce.number().int().min(1).max(100).default(20),
    cursor: z.string().trim().min(1).max(512).optional(),
    ...filterFields,
    export: z.string().trim().min(1).max(64).optional(),
    verify_hash_chain: z.enum(['true', 'false']).optional(),
  })
  .strict()
  .refine(refineOccurredRange, {
    path: ['occurred_to'],
    message: 'Must be after occurred_from',
  });

/** Strict query contract for the streaming Audit event export endpoint. */
export const auditEventExportQuerySchema = z
  .object({
    ...filterFields,
    format: z.enum(['ndjson', 'cef']).default('ndjson'),
    max_records: z.coerce.number().int().min(1).max(50000).default(10000),
  })
  .strict()
  .refine(refineOccurredRange, {
    path: ['occurred_to'],
    message: 'Must be after occurred_from',
  });
