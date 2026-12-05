import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import type { EncryptedSetupToken } from '../../application/ports/user-setup-token-store.port';

export const IAM_USER_SETUP_TOKEN_MODEL = 'IamUserSetupToken';
export const IAM_USER_SETUP_TOKEN_COLLECTION = 'iam_user_setup_tokens';

@Schema({ collection: IAM_USER_SETUP_TOKEN_COLLECTION, versionKey: false })
export class IamUserSetupTokenEntry {
  @Prop({ required: true, type: String })
  setupRequestId!: string;

  @Prop({ required: true, type: String })
  userId!: string;

  @Prop({ required: true, type: String })
  email!: string;

  @Prop({ required: true, type: String })
  username!: string;

  @Prop({ required: true, type: String, select: false })
  tokenHash!: string;

  @Prop({ type: Object, select: false, default: null })
  encryptedToken!: EncryptedSetupToken | null;

  @Prop({ required: true, type: Date })
  expiresAt!: Date;

  @Prop({ required: true, type: Date })
  createdAt!: Date;

  @Prop({ type: Date, default: null })
  consumedAt!: Date | null;

  @Prop({ type: Date, default: null })
  revokedAt!: Date | null;

  @Prop({ type: Date, default: null })
  deliveredAt!: Date | null;
}

export const IamUserSetupTokenSchema = SchemaFactory.createForClass(
  IamUserSetupTokenEntry,
);
IamUserSetupTokenSchema.index(
  { setupRequestId: 1 },
  { unique: true, name: 'uq_iam_user_setup_request_id' },
);
IamUserSetupTokenSchema.index(
  { tokenHash: 1 },
  { unique: true, name: 'uq_iam_user_setup_token_hash' },
);
IamUserSetupTokenSchema.index(
  { userId: 1, consumedAt: 1, revokedAt: 1 },
  { name: 'ix_iam_user_setup_token_pending' },
);
IamUserSetupTokenSchema.index(
  { userId: 1 },
  {
    unique: true,
    name: 'uq_iam_user_setup_token_active_user',
    partialFilterExpression: { consumedAt: null, revokedAt: null },
  },
);
IamUserSetupTokenSchema.index(
  { expiresAt: 1 },
  { expireAfterSeconds: 0, name: 'ttl_iam_user_setup_token_expiry' },
);
