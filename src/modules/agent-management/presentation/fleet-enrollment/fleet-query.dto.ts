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
      status: z.enum(['ACTIVE', 'REVOKED']).optional(),
    })
    .strict(),
) {}
export class BindingListDto extends createZodDto(
  z
    .object({
      ...page,
      cursor: id.optional(),
      installation_id: canonicalUuid.optional(),
      status: z.enum(['active', 'revoked']).optional(),
    })
    .strict(),
) {}
export class BindingParamsDto extends createZodDto(
  z.object({ bindingId: binding }).strict(),
) {}
export class InstallationParamsDto extends createZodDto(
  z.object({ installationId: canonicalUuid }).strict(),
) {}
export class OperationParamsDto extends createZodDto(
  z.object({ operationId: z.string().regex(/^[a-f0-9]{64}$/) }).strict(),
) {}
export class InvitationParamsDto extends createZodDto(
  z.object({ invitationId: id }).strict(),
) {}
