import { BadRequestException } from '@nestjs/common';
import { createZodDto } from 'nestjs-zod';
import { z, ZodError } from 'zod';

const ASSET_REF_REGEX = /^(site|room|rack|asset|workload):[A-Za-z0-9._:-]+$/;

export const assetRefSchema = z
  .string()
  .trim()
  .min(3)
  .max(256)
  .regex(ASSET_REF_REGEX, 'Invalid AssetRef format');

export const getAssetGraphQuerySchema = z.strictObject({
  site_id: z.string().trim().min(1).max(128).optional(),
});

export const blastRadiusParamsSchema = z.strictObject({
  asset_ref: assetRefSchema,
});

export const blastRadiusQuerySchema = z.strictObject({
  depth: z.coerce.number().int().min(1).max(6).default(2),
});

export const createGraphRelationSchema = z.strictObject({
  src_asset_ref: assetRefSchema,
  dst_asset_ref: assetRefSchema,
  kind: z.enum(['depends_on', 'powered_by', 'cooled_by']),
  weight: z.number().min(0.01).max(100).default(1.0),
});

export const deleteGraphRelationParamsSchema = z.strictObject({
  relation_id: z.string().trim().min(1).max(128),
});

export class GetAssetGraphQueryDto extends createZodDto(
  getAssetGraphQuerySchema,
) {}
export class BlastRadiusParamsDto extends createZodDto(
  blastRadiusParamsSchema,
) {}
export class BlastRadiusQueryDto extends createZodDto(blastRadiusQuerySchema) {}
export class CreateGraphRelationRequestDto extends createZodDto(
  createGraphRelationSchema,
) {}
export class DeleteGraphRelationParamsDto extends createZodDto(
  deleteGraphRelationParamsSchema,
) {}

export function parseGraphRequest<TSchema extends z.ZodType>(
  schema: TSchema,
  value: unknown,
  message: string,
): z.output<TSchema> {
  try {
    return schema.parse(value);
  } catch (error) {
    if (error instanceof ZodError) {
      throw new BadRequestException({ message });
    }
    throw error;
  }
}
