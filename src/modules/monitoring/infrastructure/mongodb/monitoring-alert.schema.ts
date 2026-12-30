import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';

export const MONITORING_ALERT_MODEL = 'MonitoringNormalizedAlert';
export const MONITORING_ALERT_COLLECTION = 'monitoring_alerts';

export const MONITORING_WEBHOOK_IDEMPOTENCY_MODEL =
  'MonitoringWebhookIdempotency';
export const MONITORING_WEBHOOK_IDEMPOTENCY_COLLECTION =
  'monitoring_webhook_idempotency';

@Schema({
  collection: MONITORING_ALERT_COLLECTION,
  versionKey: false,
  timestamps: false,
})
export class MonitoringAlertEntry {
  @Prop({ required: true, type: String, immutable: true })
  alertId!: string;

  @Prop({
    required: false,
    type: String,
    enum: ['grafana', 'anomaly_detector', 'external'],
    default: 'grafana',
  })
  source?: 'grafana' | 'anomaly_detector' | 'external';

  @Prop({ required: true, type: String, immutable: true })
  fingerprint!: string;

  @Prop({ required: true, type: String })
  ruleUid!: string;

  @Prop({
    required: true,
    type: String,
    enum: ['metric', 'log', 'trace', 'availability', 'anomaly'],
  })
  signalClass!: 'metric' | 'log' | 'trace' | 'availability' | 'anomaly';

  @Prop({ required: false, type: String, default: null })
  assetRef!: string | null;

  @Prop({ required: true, type: String, enum: ['LINKED', 'UNRESOLVED'] })
  linkStatus!: 'LINKED' | 'UNRESOLVED';

  @Prop({ required: false, type: Boolean, default: false })
  suppressed?: boolean;

  @Prop({ required: false, type: String, default: null })
  suppressionReason?: string | null;

  @Prop({ required: false, type: String, default: null })
  maintenanceWindowId?: string | null;

  @Prop({ required: false, type: String, default: null })
  incidentId!: string | null;

  @Prop({
    required: false,
    type: String,
    enum: ['NONE', 'ASSET_MAINTENANCE', 'SCHEDULED_WINDOW'],
    default: 'NONE',
  })
  suppressionState?: 'NONE' | 'ASSET_MAINTENANCE' | 'SCHEDULED_WINDOW';

  @Prop({ required: false, type: String, default: null })
  suppressedByWindowId?: string | null;

  @Prop({ required: false, type: String, default: null })
  siteId?: string | null;

  @Prop({ required: false, type: String, default: null })
  roomId?: string | null;

  @Prop({ required: false, type: String, default: null })
  rackId?: string | null;

  @Prop({
    required: true,
    type: String,
    enum: ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'],
  })
  severity!: 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';

  @Prop({ required: false, type: Number, default: 2 })
  severityRank?: number;

  @Prop({ required: true, type: String, enum: ['firing', 'resolved'] })
  status!: 'firing' | 'resolved';

  @Prop({ required: true, type: Date })
  startsAt!: Date;

  @Prop({ required: false, type: Date, default: null })
  endsAt!: Date | null;

  @Prop({ required: true, type: Date })
  lastSeenAt!: Date;

  @Prop({ required: true, type: Number, default: 1 })
  occurrenceCount!: number;

  @Prop({ required: true, type: Object, default: {} })
  labels!: Record<string, string>;

  @Prop({ required: true, type: Number, default: 1 })
  auditSequence!: number;
}

export const MonitoringAlertSchema =
  SchemaFactory.createForClass(MonitoringAlertEntry);

@Schema({
  collection: MONITORING_WEBHOOK_IDEMPOTENCY_COLLECTION,
  versionKey: false,
  timestamps: false,
})
export class MonitoringWebhookIdempotencyEntry {
  @Prop({ required: true, type: String, immutable: true })
  key!: string;

  @Prop({ required: true, type: String, immutable: true })
  payloadHash!: string;

  @Prop({ required: true, type: Object })
  result!: {
    readonly received: number;
    readonly deduplicated: number;
    readonly linked: number;
    readonly unresolved: number;
    readonly suppressed?: number;
    readonly ignored?: number;
    readonly affected_incident_ids: readonly string[];
  };

  @Prop({ required: true, type: Date, immutable: true })
  createdAt!: Date;
}

export const MonitoringWebhookIdempotencySchema = SchemaFactory.createForClass(
  MonitoringWebhookIdempotencyEntry,
);

MonitoringWebhookIdempotencySchema.index(
  { createdAt: 1 },
  {
    expireAfterSeconds: 86_400,
    name: 'ttl_monitoring_webhook_idempotency_created_at',
  },
);
