import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';

export const ASSET_TOPOLOGY_WORKLOAD_MODEL = 'AssetTopologyWorkload';
export const ASSET_TOPOLOGY_WORKLOAD_COLLECTION = 'asset_topology_workloads';

export const ASSET_TOPOLOGY_GRAPH_RELATION_MODEL = 'AssetTopologyGraphRelation';
export const ASSET_TOPOLOGY_GRAPH_RELATION_COLLECTION =
  'asset_topology_relations';

@Schema({
  collection: ASSET_TOPOLOGY_WORKLOAD_COLLECTION,
  versionKey: false,
  timestamps: false,
})
export class AssetWorkloadEntry {
  @Prop({ required: true, type: String, immutable: true })
  id!: string;

  @Prop({ required: true, type: String })
  name!: string;

  @Prop({ required: true, type: String })
  serviceName!: string;

  @Prop({ required: false, type: String })
  containerName?: string;

  @Prop({ required: true, type: String })
  hostAssetId!: string;

  @Prop({
    required: true,
    type: String,
    enum: ['ACTIVE', 'DEGRADED', 'INACTIVE', 'UNKNOWN'],
    default: 'ACTIVE',
  })
  status!: 'ACTIVE' | 'DEGRADED' | 'INACTIVE' | 'UNKNOWN';

  @Prop({ required: false, type: Object })
  labels?: Record<string, string>;

  @Prop({ required: true, type: Number, default: 1 })
  auditSequence!: number;
}

export const AssetWorkloadSchema =
  SchemaFactory.createForClass(AssetWorkloadEntry);

@Schema({
  collection: ASSET_TOPOLOGY_GRAPH_RELATION_COLLECTION,
  versionKey: false,
  timestamps: false,
})
export class AssetGraphRelationEntry {
  @Prop({ required: true, type: String, immutable: true })
  id!: string;

  @Prop({ required: true, type: String, immutable: true })
  srcRef!: string;

  @Prop({ required: true, type: String, immutable: true })
  dstRef!: string;

  @Prop({
    required: true,
    type: String,
    enum: ['depends_on', 'powered_by', 'cooled_by'],
    immutable: true,
  })
  kind!: 'depends_on' | 'powered_by' | 'cooled_by';

  @Prop({ required: true, type: Number, default: 1 })
  weight!: number;

  @Prop({ required: false, type: String, immutable: true })
  idempotencyKey?: string;

  @Prop({ required: true, type: Date, immutable: true })
  createdAt!: Date;

  @Prop({ required: true, type: Number, default: 1 })
  auditSequence!: number;
}

export const AssetGraphRelationSchema = SchemaFactory.createForClass(
  AssetGraphRelationEntry,
);
