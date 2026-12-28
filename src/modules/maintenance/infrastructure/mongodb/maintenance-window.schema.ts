import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import type { MaintenanceWindowScopeType } from '../../contracts/maintenance-window-queries.port';

export const MAINTENANCE_WINDOW_MODEL = 'MaintenanceWindow';
export const MAINTENANCE_WINDOW_COLLECTION = 'maintenance_windows';

@Schema({
  collection: MAINTENANCE_WINDOW_COLLECTION,
  versionKey: false,
  timestamps: false,
})
export class MaintenanceWindowEntry {
  @Prop({ required: true, type: String, immutable: true })
  windowId!: string;

  @Prop({ required: true, type: String })
  title!: string;

  @Prop({ required: false, type: String, default: null })
  reason!: string | null;

  @Prop({
    required: true,
    type: String,
    enum: ['SITE', 'ROOM', 'RACK', 'ASSET'],
  })
  scopeType!: MaintenanceWindowScopeType;

  @Prop({ required: true, type: String })
  scopeId!: string;

  @Prop({ required: true, type: Date })
  startsAt!: Date;

  @Prop({ required: true, type: Date })
  endsAt!: Date;

  @Prop({ required: false, type: Date, default: null })
  cancelledAt!: Date | null;

  @Prop({ required: false, type: String, default: null })
  cancelledBy!: string | null;

  @Prop({ required: false, type: String, default: null })
  cancelReason!: string | null;

  @Prop({ required: true, type: String })
  createdBy!: string;

  @Prop({ required: true, type: Date })
  createdAt!: Date;

  @Prop({ required: true, type: Date })
  updatedAt!: Date;
}

export const MaintenanceWindowSchema = SchemaFactory.createForClass(
  MaintenanceWindowEntry,
);
MaintenanceWindowSchema.index({ windowId: 1 }, { unique: true });
MaintenanceWindowSchema.index({ cancelledAt: 1, startsAt: 1, endsAt: 1 });
MaintenanceWindowSchema.index({ scopeType: 1, scopeId: 1, endsAt: 1 });
