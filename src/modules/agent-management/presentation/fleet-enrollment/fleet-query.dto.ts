import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
const id = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9._:-]+$/);
const canonicalUuid = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
const binding = id.regex(/^fleet:[A-Za-z0-9._:-]+$/);
const page = {
  limit: z.coerce.number().int().min(1).max(50).default(20),
  node_id: z.uuid().optional(),
};
export class InstallationListDto extends createZodDto(
  z
    .object({
      ...page,
      cursor: canonicalUuid.optional(),
      trust_status: z.enum(['ACTIVE', 'REVOKED']).optional(),
      search: z.string().trim().min(1).max(128).optional(),
      connectivity: z.enum(['ONLINE', 'OFFLINE']).optional(),
      config_state: z
        .enum(['UNASSIGNED', 'PENDING', 'CONVERGED', 'ERROR'])
        .optional(),
      os: z.string().trim().min(1).max(64).optional(),
      env: z.string().trim().min(1).max(64).optional(),
      managed_by: z.enum(['MANUAL', 'POLICY']).optional(),
    })
    .strict(),
) {}
export class InvitationListDto extends createZodDto(
  z
    .object({
      ...page,
      cursor: id.optional(),
      status: z
        .enum(['PENDING', 'REDEEMED', 'CANCELLED', 'EXPIRED'])
        .optional(),
      target_agent_id: canonicalUuid.optional(),
    })
    .strict(),
) {}
export class BindingListDto extends createZodDto(
  z
    .object({
      ...page,
      cursor: id.optional(),
      agent_id: canonicalUuid.optional(),
      association_status: z.enum(['ACTIVE', 'REVOKED']).optional(),
    })
    .strict(),
) {}
export class BindingParamsDto extends createZodDto(
  z.object({ associationId: binding }).strict(),
) {}
export class InstallationParamsDto extends createZodDto(
  z.object({ agentId: canonicalUuid }).strict(),
) {}
export class OperationParamsDto extends createZodDto(
  z
    .object({
      operationId: z
        .string()
        .regex(
          /^(?:[a-f0-9]{64}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/,
        ),
    })
    .strict(),
) {}
export class InvitationParamsDto extends createZodDto(
  z.object({ invitationId: id }).strict(),
) {}
