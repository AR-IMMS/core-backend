import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

export const submitAiChatSchema = z.strictObject({
  session_id: z.string().trim().min(1).max(128).optional(),
  message: z.string().trim().min(1).max(4000),
  context_hints: z.record(z.string(), z.unknown()).optional(),
});

export const aiChatSessionParamsSchema = z.strictObject({
  session_id: z.string().trim().min(1).max(128),
});

export const aiChatRunParamsSchema = z.strictObject({
  run_id: z.string().trim().min(1).max(128),
});

export const ingestAiChatEventSchema = z.strictObject({
  event: z.string().trim().min(1).max(64),
  summary: z.string().max(1000).default(''),
  payload: z.record(z.string(), z.unknown()).default({}),
  timestamp: z.string().trim().min(1).max(64),
});

export class SubmitAiChatDto extends createZodDto(submitAiChatSchema) {}
export class AiChatSessionParamsDto extends createZodDto(
  aiChatSessionParamsSchema,
) {}
export class AiChatRunParamsDto extends createZodDto(aiChatRunParamsSchema) {}
export class IngestAiChatEventDto extends createZodDto(
  ingestAiChatEventSchema,
) {}
