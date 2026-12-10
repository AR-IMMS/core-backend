import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

export const nodeLifecycleOperationListQuerySchema = z.strictObject({
  limit: z.coerce.number().int().optional(),
  cursor: z.string().trim().min(1).max(512).optional(),
  stage: z
    .enum([
      'GATE_CLOSE_PENDING',
      'PENDING_CASCADE',
      'RECONCILE_HOLD',
      'CORE_CHANGE_PENDING',
      'COMMIT_PENDING_GATE_FINALIZE',
      'ABORT_PENDING_GATE_RESTORE',
    ])
    .optional(),
  node_id: z.string().trim().min(1).max(128).optional(),
});

export class NodeLifecycleOperationListQueryDto extends createZodDto(
  nodeLifecycleOperationListQuerySchema,
) {}
