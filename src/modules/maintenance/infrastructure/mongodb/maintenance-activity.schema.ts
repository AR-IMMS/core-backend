import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';

export const MAINTENANCE_ACTIVITY_MODEL = 'MaintenanceActivityDocument';
export const MAINTENANCE_ACTIVITY_COLLECTION = 'maintenance_activities';

export const MAINTENANCE_IDEMPOTENCY_MODEL = 'MaintenanceIdempotencyDocument';
export const MAINTENANCE_IDEMPOTENCY_COLLECTION = 'maintenance_idempotency';

@Schema({
  collection: MAINTENANCE_ACTIVITY_COLLECTION,
  versionKey: false,
  timestamps: false,
})
export class MaintenanceActivityEntry {
  @Prop({ required: true, type: String, immutable: true })
  activityId!: string;

  @Prop({ required: true, type: Number, immutable: true })
  ticketId!: number;

  @Prop({ required: false, type: String, default: null, immutable: true })
  incidentId!: string | null;

  @Prop({ required: true, type: String })
  title!: string;

  @Prop({ required: false, type: String, default: null })
  description!: string | null;

  @Prop({
    required: true,
    type: String,
    enum: ['PLANNED', 'IN_PROGRESS', 'COMPLETED', 'ABORTED', 'CANCELLED'],
  })
  status!: string;

  @Prop({ required: true, type: [String], default: [] })
  assetIds!: string[];

  @Prop({ required: true, type: Boolean, default: false })
  requiresAssetLock!: boolean;

  @Prop({ required: true, type: [Object], default: [] })
  steps!: Record<string, unknown>[];

  @Prop({ required: true, type: [Object], default: [] })
  qrVerifications!: Record<string, unknown>[];

  @Prop({ required: true, type: [Object], default: [] })
  evidenceRefs!: Record<string, unknown>[];

  @Prop({
    required: false,
    type: String,
    enum: [
      'RESOLVED_CONFIRMED',
      'PARTIAL',
      'UNRESOLVED',
      'INSPECTION_ONLY',
      'NO_ACTION',
    ],
    default: null,
  })
  outcome!: string | null;

  @Prop({ required: false, type: String, default: null })
  outcomeNote!: string | null;

  @Prop({ required: false, type: String, default: null })
  abortReason!: string | null;

  @Prop({ required: false, type: String, default: null })
  cancelReason!: string | null;

  @Prop({ required: false, type: String, default: null })
  assignedTo!: string | null;

  @Prop({ required: false, type: String, default: null, immutable: true })
  scheduleId?: string | null;

  @Prop({ required: false, type: String, default: null, immutable: true })
  occurrenceId?: string | null;

  @Prop({ required: false, type: String, default: null })
  maintenanceWindowId?: string | null;

  @Prop({ required: false, type: Date, default: null })
  scheduledStartAtUtc?: Date | null;

  @Prop({ required: false, type: Date, default: null })
  scheduledEndAtUtc?: Date | null;

  @Prop({ required: false, type: Date, default: null })
  dueAtUtc?: Date | null;

  @Prop({ required: true, type: String, immutable: true })
  createdBy!: string;

  @Prop({ required: false, type: String, default: null })
  startedBy!: string | null;

  @Prop({ required: false, type: String, default: null })
  completedBy!: string | null;

  @Prop({ required: true, type: Date, immutable: true })
  createdAt!: Date;

  @Prop({ required: false, type: Date, default: null })
  startedAt!: Date | null;

  @Prop({ required: false, type: Date, default: null })
  completedAt!: Date | null;

  @Prop({ required: true, type: Date })
  updatedAt!: Date;

  @Prop({ required: true, type: Number, default: 1 })
  auditSequence!: number;
}

export const MaintenanceActivitySchema = SchemaFactory.createForClass(
  MaintenanceActivityEntry,
);

@Schema({
  collection: MAINTENANCE_IDEMPOTENCY_COLLECTION,
  versionKey: false,
  timestamps: false,
})
export class MaintenanceIdempotencyEntry {
  @Prop({ required: true, type: String, immutable: true })
  key!: string;

  @Prop({ required: true, type: String, immutable: true })
  operation!: string;

  @Prop({ required: true, type: String, immutable: true })
  payloadHash!: string;

  @Prop({ required: true, type: Object })
  responsePayload!: Record<string, unknown>;

  @Prop({ required: true, type: Date, immutable: true })
  createdAt!: Date;
}

export const MaintenanceIdempotencySchema = SchemaFactory.createForClass(
  MaintenanceIdempotencyEntry,
);
