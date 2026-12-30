import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';

export const SCHEDULING_POLICY_MODEL = 'SchedulingPolicyDocument';
export const SCHEDULING_POLICY_COLLECTION = 'scheduling_policies';

export const SCHEDULING_CHANGE_FREEZE_MODEL = 'SchedulingChangeFreezeDocument';
export const SCHEDULING_CHANGE_FREEZE_COLLECTION = 'scheduling_change_freezes';

export const SCHEDULING_WINDOW_MODEL = 'SchedulingMaintenanceWindowDocument';
export const SCHEDULING_WINDOW_COLLECTION = 'scheduling_maintenance_windows';

export const SCHEDULING_PM_SCHEDULE_MODEL = 'SchedulingPmScheduleDocument';
export const SCHEDULING_PM_SCHEDULE_COLLECTION = 'scheduling_pm_schedules';

export const SCHEDULING_PM_OCCURRENCE_MODEL = 'SchedulingPmOccurrenceDocument';
export const SCHEDULING_PM_OCCURRENCE_COLLECTION = 'scheduling_pm_occurrences';

export const SCHEDULING_PROPOSAL_MODEL = 'SchedulingProposalDocument';
export const SCHEDULING_PROPOSAL_COLLECTION = 'scheduling_proposals';

export const SCHEDULING_IDEMPOTENCY_MODEL = 'SchedulingIdempotencyDocument';
export const SCHEDULING_IDEMPOTENCY_COLLECTION = 'scheduling_idempotency';

@Schema({
  collection: SCHEDULING_POLICY_COLLECTION,
  versionKey: false,
  timestamps: false,
})
export class SchedulingPolicyEntry {
  @Prop({ required: true, type: String, immutable: true })
  policyId!: string;

  @Prop({ required: true, type: String })
  timezone!: string;

  @Prop({ required: true, type: [Object], default: [] })
  preferredHours!: Record<string, unknown>[];

  @Prop({ required: true, type: Number, default: 2 })
  maxConcurrentWindowsPerRack!: number;

  @Prop({ required: true, type: Number, default: 1440 })
  defaultLeadTimeMinutes!: number;

  @Prop({
    required: true,
    type: String,
    enum: ['DISABLED', 'SCHEDULED', 'MANUAL_ONLY'],
    default: 'MANUAL_ONLY',
  })
  proactiveScanMode!: string;

  @Prop({ required: false, type: String, default: null })
  proactiveScanCron!: string | null;

  @Prop({ required: false, type: String, default: null })
  updatedBy!: string | null;

  @Prop({ required: true, type: Date })
  updatedAtUtc!: Date;

  @Prop({ required: true, type: Number, default: 1 })
  auditSequence!: number;
}
export const SchedulingPolicySchema = SchemaFactory.createForClass(
  SchedulingPolicyEntry,
);

@Schema({
  collection: SCHEDULING_CHANGE_FREEZE_COLLECTION,
  versionKey: false,
  timestamps: false,
})
export class SchedulingChangeFreezeEntry {
  @Prop({ required: true, type: String, immutable: true })
  freezeId!: string;

  @Prop({ required: true, type: String })
  title!: string;

  @Prop({ required: true, type: String })
  reason!: string;

  @Prop({
    required: true,
    type: String,
    enum: ['SITE', 'ROOM', 'RACK', 'ASSET'],
  })
  scopeType!: string;

  @Prop({ required: true, type: [String], default: [] })
  scopeIds!: string[];

  @Prop({ required: true, type: Date })
  startsAtUtc!: Date;

  @Prop({ required: true, type: Date })
  endsAtUtc!: Date;

  @Prop({ required: true, type: String, enum: ['ACTIVE', 'CANCELLED'] })
  status!: string;

  @Prop({ required: true, type: String, immutable: true })
  createdBy!: string;

  @Prop({ required: false, type: String, default: null })
  cancelledBy!: string | null;

  @Prop({ required: false, type: String, default: null })
  cancelReason!: string | null;

  @Prop({ required: true, type: Date, immutable: true })
  createdAtUtc!: Date;

  @Prop({ required: true, type: Date })
  updatedAtUtc!: Date;

  @Prop({ required: true, type: Number, default: 1 })
  auditSequence!: number;
}
export const SchedulingChangeFreezeSchema = SchemaFactory.createForClass(
  SchedulingChangeFreezeEntry,
);

@Schema({
  collection: SCHEDULING_WINDOW_COLLECTION,
  versionKey: false,
  timestamps: false,
})
export class SchedulingMaintenanceWindowEntry {
  @Prop({ required: true, type: String, immutable: true })
  windowId!: string;

  @Prop({ required: true, type: String })
  title!: string;

  @Prop({ required: true, type: String })
  reason!: string;

  @Prop({
    required: true,
    type: String,
    enum: ['SITE', 'ROOM', 'RACK', 'ASSET'],
  })
  scopeType!: string;

  @Prop({ required: true, type: [String], default: [] })
  scopeIds!: string[];

  @Prop({ required: true, type: [String], default: [] })
  resolvedAssetRefs!: string[];

  @Prop({ required: true, type: Date })
  startsAtUtc!: Date;

  @Prop({ required: true, type: Date })
  endsAtUtc!: Date;

  @Prop({
    required: true,
    type: String,
    enum: ['SCHEDULED', 'ACTIVE', 'COMPLETED', 'CANCELLED'],
  })
  status!: string;

  @Prop({
    required: true,
    type: String,
    enum: ['MANUAL', 'PM_SCHEDULE', 'PROPOSAL'],
  })
  source!: string;

  @Prop({ required: false, type: String, default: null })
  sourceRefId!: string | null;

  @Prop({ required: false, type: Number, default: null })
  ticketId!: number | null;

  @Prop({ required: false, type: String, default: null })
  incidentId!: string | null;

  @Prop({
    required: true,
    type: String,
    enum: ['CLEAR', 'SOFT_WARNING_ACKNOWLEDGED', 'HARD_BLOCK_OVERRIDDEN'],
  })
  guardrailDecision!: string;

  @Prop({ required: false, type: String, default: null })
  overrideReason!: string | null;

  @Prop({ required: true, type: Number, default: 0 })
  suppressedAlertCount!: number;

  @Prop({ required: true, type: Number, default: 0 })
  reconciledAlertCount!: number;

  @Prop({ required: false, type: Date, default: null })
  reconciledAtUtc!: Date | null;

  @Prop({ required: true, type: String, immutable: true })
  createdBy!: string;

  @Prop({ required: true, type: Date, immutable: true })
  createdAtUtc!: Date;

  @Prop({ required: true, type: Date })
  updatedAtUtc!: Date;

  @Prop({ required: true, type: Number, default: 1 })
  auditSequence!: number;
}
export const SchedulingMaintenanceWindowSchema = SchemaFactory.createForClass(
  SchedulingMaintenanceWindowEntry,
);

@Schema({
  collection: SCHEDULING_PM_SCHEDULE_COLLECTION,
  versionKey: false,
  timestamps: false,
})
export class SchedulingPmScheduleEntry {
  @Prop({ required: true, type: String, immutable: true })
  scheduleId!: string;

  @Prop({ required: true, type: String })
  title!: string;

  @Prop({ required: false, type: String, default: null })
  description!: string | null;

  @Prop({
    required: true,
    type: String,
    enum: ['SITE', 'ROOM', 'RACK', 'ASSET'],
  })
  scopeType!: string;

  @Prop({ required: true, type: [String], default: [] })
  scopeIds!: string[];

  @Prop({ required: true, type: String })
  rrule!: string;

  @Prop({ required: true, type: Number })
  leadTimeMinutes!: number;

  @Prop({ required: true, type: Number })
  durationMinutes!: number;

  @Prop({
    required: true,
    type: String,
    enum: ['SKIP_IF_PREVIOUS_OPEN', 'ALLOW'],
  })
  overlapPolicy!: string;

  @Prop({ required: true, type: String, enum: ['NONE', 'AUTO_CREATE'] })
  windowPolicy!: string;

  @Prop({ required: true, type: String, enum: ['NONE', 'LOCK_ON_START'] })
  assetLockPolicy!: string;

  @Prop({ required: true, type: [Object], default: [] })
  checklistTemplate!: Record<string, unknown>[];

  @Prop({ required: true, type: String })
  defaultBusinessOwnerUserId!: string;

  @Prop({ required: true, type: String })
  defaultAssigneeUserId!: string;

  @Prop({ required: false, type: String, default: null })
  assigneeRole!: string | null;

  @Prop({ required: true, type: Number })
  priorityId!: number;

  @Prop({
    required: true,
    type: String,
    enum: ['ACTIVE', 'PAUSED', 'ARCHIVED'],
  })
  status!: string;

  @Prop({ required: false, type: Date, default: null })
  nextRunAtUtc!: Date | null;

  @Prop({ required: true, type: String, immutable: true })
  createdBy!: string;

  @Prop({ required: true, type: Date, immutable: true })
  createdAtUtc!: Date;

  @Prop({ required: true, type: Date })
  updatedAtUtc!: Date;

  @Prop({ required: true, type: Number, default: 1 })
  auditSequence!: number;
}
export const SchedulingPmScheduleSchema = SchemaFactory.createForClass(
  SchedulingPmScheduleEntry,
);

@Schema({
  collection: SCHEDULING_PM_OCCURRENCE_COLLECTION,
  versionKey: false,
  timestamps: false,
})
export class SchedulingPmOccurrenceEntry {
  @Prop({ required: true, type: String, immutable: true })
  occurrenceId!: string;

  @Prop({ required: true, type: String, immutable: true })
  scheduleId!: string;

  @Prop({ required: true, type: String, immutable: true })
  occurrenceKey!: string;

  @Prop({ required: true, type: Date })
  scheduledStartAtUtc!: Date;

  @Prop({ required: true, type: Date })
  scheduledEndAtUtc!: Date;

  @Prop({ required: true, type: Date })
  dueAtUtc!: Date;

  @Prop({
    required: true,
    type: String,
    enum: [
      'SCHEDULED',
      'MATERIALIZED',
      'BLOCKED_CONFLICT',
      'SKIPPED_OVERLAP',
      'OVERDUE',
      'COMPLETED',
    ],
  })
  status!: string;

  @Prop({ required: false, type: Number, default: null })
  ticketId!: number | null;

  @Prop({ required: false, type: String, default: null })
  activityId!: string | null;

  @Prop({ required: false, type: String, default: null })
  windowId!: string | null;

  @Prop({ required: false, type: String, default: null })
  proposalId!: string | null;

  @Prop({ required: true, type: [Object], default: [] })
  conflictFindings!: Record<string, unknown>[];

  @Prop({ required: true, type: Date })
  updatedAtUtc!: Date;

  @Prop({ required: true, type: Number, default: 1 })
  auditSequence!: number;
}
export const SchedulingPmOccurrenceSchema = SchemaFactory.createForClass(
  SchedulingPmOccurrenceEntry,
);

@Schema({
  collection: SCHEDULING_PROPOSAL_COLLECTION,
  versionKey: false,
  timestamps: false,
})
export class SchedulingProposalEntry {
  @Prop({ required: true, type: String, immutable: true })
  proposalId!: string;

  @Prop({
    required: true,
    type: String,
    enum: ['ON_DEMAND', 'PROACTIVE_SCAN', 'PM_CONFLICT'],
  })
  triggerSource!: string;

  @Prop({ required: true, type: String, enum: ['ROUTINE', 'URGENT'] })
  urgency!: string;

  @Prop({
    required: true,
    type: String,
    enum: [
      'GENERATING',
      'PROPOSED',
      'ABSTAINED',
      'APPROVED',
      'REJECTED',
      'EXPIRED',
      'FAILED',
    ],
  })
  status!: string;

  @Prop({
    required: true,
    type: String,
    enum: ['LLM_RAG', 'DETERMINISTIC_FALLBACK', 'ABSTAINED'],
  })
  synthesisMode!: string;

  @Prop({
    required: false,
    type: String,
    enum: ['LLM_NOT_CONFIGURED', 'LLM_UNAVAILABLE', 'LLM_INVALID_OUTPUT', null],
    default: null,
  })
  fallbackReasonCode!: string | null;

  @Prop({ required: true, type: [String], default: [] })
  targetAssetRefs!: string[];

  @Prop({ required: false, type: String, default: null })
  incidentId!: string | null;

  @Prop({ required: false, type: Number, default: null })
  ticketId!: number | null;

  @Prop({ required: false, type: String, default: null })
  pmOccurrenceId!: string | null;

  @Prop({ required: true, type: [Object], default: [] })
  candidateSlots!: Record<string, unknown>[];

  @Prop({ required: false, type: Number, default: null })
  selectedSlotIndex!: number | null;

  @Prop({ required: false, type: String, default: null })
  rationale!: string | null;

  @Prop({ required: true, type: [Object], default: [] })
  checklistDraft!: Record<string, unknown>[];

  @Prop({ required: true, type: [Object], default: [] })
  citations!: Record<string, unknown>[];

  @Prop({ required: false, type: String, default: null })
  abstainReason!: string | null;

  @Prop({ required: false, type: String, default: null })
  approvedWindowId!: string | null;

  @Prop({ required: false, type: String, default: null })
  approvedBy!: string | null;

  @Prop({ required: false, type: String, default: null })
  rejectedReason!: string | null;

  @Prop({ required: false, type: Date, default: null })
  expiresAtUtc!: Date | null;

  @Prop({ required: true, type: Date, immutable: true })
  createdAtUtc!: Date;

  @Prop({ required: true, type: Date })
  updatedAtUtc!: Date;

  @Prop({ required: true, type: Number, default: 1 })
  auditSequence!: number;
}
export const SchedulingProposalSchema = SchemaFactory.createForClass(
  SchedulingProposalEntry,
);

@Schema({
  collection: SCHEDULING_IDEMPOTENCY_COLLECTION,
  versionKey: false,
  timestamps: false,
})
export class SchedulingIdempotencyEntry {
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
export const SchedulingIdempotencySchema = SchemaFactory.createForClass(
  SchedulingIdempotencyEntry,
);
