import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';

export const INCIDENT_MODEL = 'IncidentDocument';
export const INCIDENT_COLLECTION = 'incidents';

export const INCIDENT_TICKET_DRAFT_MODEL = 'IncidentTicketDraftDocument';
export const INCIDENT_TICKET_DRAFT_COLLECTION = 'incident_ticket_drafts';

export const INCIDENT_EVENT_MODEL = 'IncidentEventDocument';
export const INCIDENT_EVENT_COLLECTION = 'incident_events';

export const INCIDENT_EVENT_COUNTER_MODEL = 'IncidentEventCounterDocument';
export const INCIDENT_EVENT_COUNTER_COLLECTION = 'incident_counters';

export const INCIDENT_IDEMPOTENCY_MODEL = 'IncidentIdempotencyDocument';
export const INCIDENT_IDEMPOTENCY_COLLECTION = 'incident_idempotency';

@Schema({
  collection: INCIDENT_COLLECTION,
  versionKey: false,
  timestamps: false,
})
export class IncidentEntry {
  @Prop({ required: true, type: String, immutable: true })
  incidentId!: string;

  @Prop({ required: true, type: String })
  title!: string;

  @Prop({
    required: true,
    type: String,
    enum: [
      'CANDIDATE',
      'DISMISSED',
      'OPEN',
      'INVESTIGATING',
      'REMEDIATING',
      'VERIFYING',
      'RESOLVED',
      'CLOSED',
    ],
  })
  status!: string;

  @Prop({
    required: true,
    type: String,
    enum: ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'],
  })
  severity!: string;

  @Prop({ required: false, type: Number, default: 2 })
  severityRank?: number;

  @Prop({
    required: true,
    type: String,
    enum: ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'],
  })
  derivedSeverity!: string;

  @Prop({ required: true, type: Boolean, default: false })
  severityOverridden!: boolean;

  @Prop({ required: false, type: String, default: null })
  siteId!: string | null;

  @Prop({ required: false, type: String, default: null })
  roomId!: string | null;

  @Prop({ required: false, type: String, default: null })
  rackId?: string | null;

  @Prop({ required: false, type: String, default: null })
  rootAssetRef!: string | null;

  @Prop({ required: true, type: [String], default: [] })
  assetRefs!: string[];

  @Prop({ required: true, type: [String], default: [] })
  targetKeys!: string[];

  @Prop({ required: true, type: [Object], default: [] })
  alerts!: Record<string, unknown>[];

  @Prop({ required: true, type: [Object], default: [] })
  investigations!: Record<string, unknown>[];

  @Prop({ required: true, type: [Object], default: [] })
  investigationRuns!: Record<string, unknown>[];

  @Prop({ required: true, type: [String], default: [] })
  maintenanceActivityIds!: string[];

  @Prop({ required: false, type: Number, default: null })
  ticketId!: number | null;

  @Prop({ required: true, type: Boolean, default: false })
  recoveryObserved!: boolean;

  @Prop({ required: false, type: String, default: null })
  dismissReason!: string | null;

  @Prop({ required: false, type: String, default: null })
  resolutionSummary!: string | null;

  @Prop({ required: false, type: String, default: null })
  closureNote!: string | null;

  @Prop({ required: true, type: Date })
  openedAt!: Date;

  @Prop({ required: true, type: Date })
  lastAlertAt!: Date;

  @Prop({ required: true, type: Date })
  updatedAt!: Date;

  @Prop({ required: true, type: Number, default: 1 })
  auditSequence!: number;
}

export const IncidentSchema = SchemaFactory.createForClass(IncidentEntry);

@Schema({
  collection: INCIDENT_TICKET_DRAFT_COLLECTION,
  versionKey: false,
  timestamps: false,
})
export class IncidentTicketDraftEntry {
  @Prop({ required: true, type: String, immutable: true })
  draftId!: string;

  @Prop({ required: true, type: String, immutable: true })
  revision!: string;

  @Prop({ required: true, type: String, immutable: true })
  incidentId!: string;

  @Prop({ required: true, type: String })
  title!: string;

  @Prop({ required: true, type: String })
  description!: string;

  @Prop({ required: true, type: [String], default: [] })
  assetIds!: string[];

  @Prop({ required: true, type: Date, immutable: true })
  createdAt!: Date;
}

export const IncidentTicketDraftSchema = SchemaFactory.createForClass(
  IncidentTicketDraftEntry,
);

@Schema({
  collection: INCIDENT_EVENT_COLLECTION,
  versionKey: false,
  timestamps: false,
})
export class IncidentEventEntry {
  @Prop({ required: true, type: Number, immutable: true })
  seq!: number;

  @Prop({ required: true, type: String, immutable: true })
  eventId!: string;

  @Prop({ required: true, type: String, immutable: true })
  type!: string;

  @Prop({ required: true, type: String, immutable: true })
  incidentId!: string;

  @Prop({ required: true, type: Date, immutable: true })
  occurredAt!: Date;

  @Prop({ required: true, type: Object })
  payload!: Record<string, unknown>;
}

export const IncidentEventSchema =
  SchemaFactory.createForClass(IncidentEventEntry);

@Schema({
  collection: INCIDENT_EVENT_COUNTER_COLLECTION,
  versionKey: false,
  timestamps: false,
})
export class IncidentEventCounterEntry {
  @Prop({ required: true, type: String })
  _id!: string;

  @Prop({ required: true, type: Number, default: 0 })
  seq!: number;
}

export const IncidentEventCounterSchema = SchemaFactory.createForClass(
  IncidentEventCounterEntry,
);

@Schema({
  collection: INCIDENT_IDEMPOTENCY_COLLECTION,
  versionKey: false,
  timestamps: false,
})
export class IncidentIdempotencyEntry {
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

export const IncidentIdempotencySchema = SchemaFactory.createForClass(
  IncidentIdempotencyEntry,
);
