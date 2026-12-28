import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';

export const IAM_AUTH_RATE_LIMIT_MODEL = 'IamAuthRateLimit';
export const IAM_AUTH_RATE_LIMIT_COLLECTION = 'iam_auth_rate_limits';

@Schema({
  collection: IAM_AUTH_RATE_LIMIT_COLLECTION,
  versionKey: false,
  timestamps: false,
})
export class IamAuthRateLimitEntry {
  @Prop({ required: true, type: String })
  _id!: string;

  @Prop({ required: true, type: Number })
  count!: number;

  @Prop({ required: true, type: Date })
  expiresAt!: Date;
}

export const IamAuthRateLimitSchema = SchemaFactory.createForClass(
  IamAuthRateLimitEntry,
);

IamAuthRateLimitSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
