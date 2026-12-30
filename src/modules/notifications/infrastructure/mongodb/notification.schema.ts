import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import type { RoleCode } from '@modules/iam';
import type {
  NotificationChannelType,
  NotificationDeliveryStatus,
  NotificationSeverity,
} from '../../domain/notification-channel';

export const NOTIFICATION_CHANNEL_MODEL = 'NotificationChannel';
export const NOTIFICATION_CHANNEL_COLLECTION = 'notification_channels';

export const NOTIFICATION_DELIVERY_MODEL = 'NotificationDelivery';
export const NOTIFICATION_DELIVERY_COLLECTION = 'notification_deliveries';

@Schema({
  collection: NOTIFICATION_CHANNEL_COLLECTION,
  versionKey: false,
  timestamps: false,
})
export class NotificationChannelEntry {
  @Prop({ required: true, type: String, immutable: true })
  channelId!: string;

  @Prop({ required: true, type: String })
  name!: string;

  @Prop({ required: true, type: String, enum: ['email', 'telegram'] })
  type!: NotificationChannelType;

  @Prop({ required: true, type: Boolean, default: true })
  enabled!: boolean;

  @Prop({ required: true, type: Object })
  recipients!: {
    emails: string[];
    telegramChatIds: string[];
    roleTargets: RoleCode[];
  };

  @Prop({ required: true, type: Object })
  routing!: {
    eventTypes: string[];
    minSeverity: NotificationSeverity;
    siteIds: string[];
  };

  @Prop({ required: true, type: Number, default: 900 })
  cooldownSeconds!: number;

  @Prop({ required: true, type: String })
  createdBy!: string;

  @Prop({ required: true, type: Date })
  createdAt!: Date;

  @Prop({ required: true, type: Date })
  updatedAt!: Date;
}

export const NotificationChannelSchema = SchemaFactory.createForClass(
  NotificationChannelEntry,
);
NotificationChannelSchema.index({ channelId: 1 }, { unique: true });
NotificationChannelSchema.index({ enabled: 1, type: 1 });

@Schema({
  collection: NOTIFICATION_DELIVERY_COLLECTION,
  versionKey: false,
  timestamps: false,
})
export class NotificationDeliveryEntry {
  @Prop({ required: true, type: String, immutable: true })
  deliveryId!: string;

  @Prop({ required: false, type: String, default: null })
  dedupKey!: string | null;

  @Prop({ required: true, type: String })
  channelId!: string;

  @Prop({ required: true, type: String, enum: ['email', 'telegram'] })
  channelType!: NotificationChannelType;

  @Prop({ required: true, type: String })
  eventType!: string;

  @Prop({ required: false, type: String, default: null })
  incidentId!: string | null;

  @Prop({
    required: true,
    type: String,
    enum: ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'],
  })
  severity!: NotificationSeverity;

  @Prop({
    required: true,
    type: String,
    enum: ['SENT', 'FAILED', 'SKIPPED_COOLDOWN', 'SKIPPED_UNCONFIGURED'],
  })
  status!: NotificationDeliveryStatus;

  @Prop({ required: false, type: String, default: null })
  errorCode!: string | null;

  @Prop({ required: false, type: String, default: null })
  providerMessageId!: string | null;

  @Prop({ required: true, type: Date })
  sentAt!: Date;

  @Prop({ required: true, type: Date })
  expiresAt!: Date;
}

export const NotificationDeliverySchema = SchemaFactory.createForClass(
  NotificationDeliveryEntry,
);
NotificationDeliverySchema.index({ deliveryId: 1 }, { unique: true });
NotificationDeliverySchema.index(
  { dedupKey: 1 },
  {
    unique: true,
    partialFilterExpression: { dedupKey: { $type: 'string' } },
  },
);
NotificationDeliverySchema.index({ sentAt: -1 });
NotificationDeliverySchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
