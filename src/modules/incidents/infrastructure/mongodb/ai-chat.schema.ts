import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';

export const AI_CHAT_SESSION_MODEL = 'AiChatSessionDocument';
export const AI_CHAT_SESSION_COLLECTION = 'ai_chat_sessions';

export const AI_CHAT_RUN_MODEL = 'AiChatRunDocument';
export const AI_CHAT_RUN_COLLECTION = 'ai_chat_runs';

@Schema({
  collection: AI_CHAT_SESSION_COLLECTION,
  versionKey: false,
  timestamps: false,
})
export class AiChatSessionEntry {
  @Prop({ required: true, type: String, immutable: true })
  sessionId!: string;

  @Prop({ required: true, type: String, immutable: true })
  ownerId!: string;

  @Prop({ required: true, type: String })
  title!: string;

  @Prop({ required: false, type: String, default: null })
  lastRunId!: string | null;

  @Prop({ required: true, type: Number, default: 0 })
  nextEventSeq!: number;

  @Prop({ required: true, type: Date, immutable: true })
  createdAt!: Date;

  @Prop({ required: true, type: Date })
  updatedAt!: Date;
}

export const AiChatSessionSchema =
  SchemaFactory.createForClass(AiChatSessionEntry);
AiChatSessionSchema.index(
  { sessionId: 1 },
  { unique: true, name: 'uq_ai_chat_session_id' },
);
AiChatSessionSchema.index(
  { ownerId: 1, updatedAt: -1 },
  { name: 'idx_ai_chat_session_owner_updated' },
);

@Schema({
  collection: AI_CHAT_RUN_COLLECTION,
  versionKey: false,
  timestamps: false,
})
export class AiChatRunEntry {
  @Prop({ required: true, type: String, immutable: true })
  runId!: string;

  @Prop({ required: true, type: String, immutable: true })
  sessionId!: string;

  @Prop({ required: true, type: String, immutable: true })
  ownerId!: string;

  @Prop({
    required: true,
    type: String,
    enum: ['QUEUED', 'RUNNING', 'COMPLETED', 'FAILED'],
  })
  status!: string;

  @Prop({ required: true, type: String })
  message!: string;

  @Prop({ required: false, type: String, default: null })
  answer!: string | null;

  @Prop({ required: false, type: String, default: null })
  detectedIntent!: string | null;

  @Prop({ required: false, type: Object, default: null })
  responsePayload!: Record<string, unknown> | null;

  @Prop({ required: false, type: String, default: null })
  error!: string | null;

  @Prop({ required: true, type: [Object], default: [] })
  events!: Record<string, unknown>[];

  @Prop({ required: true, type: Date, immutable: true })
  createdAt!: Date;

  @Prop({ required: true, type: Date })
  updatedAt!: Date;
}

export const AiChatRunSchema = SchemaFactory.createForClass(AiChatRunEntry);
AiChatRunSchema.index(
  { runId: 1 },
  { unique: true, name: 'uq_ai_chat_run_id' },
);
AiChatRunSchema.index(
  { sessionId: 1, createdAt: 1 },
  { name: 'idx_ai_chat_run_session_created' },
);
AiChatRunSchema.index(
  { ownerId: 1, createdAt: -1 },
  { name: 'idx_ai_chat_run_owner_created' },
);
