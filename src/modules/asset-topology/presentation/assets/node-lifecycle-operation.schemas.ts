import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

export const nodeLifecycleOperationListQuerySchema = z.strictObject({
  limit: z.coerce.number().int().optional(),
});

export class NodeLifecycleOperationListQueryDto extends createZodDto(
  nodeLifecycleOperationListQuerySchema,
) {}
