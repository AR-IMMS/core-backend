import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';

export const IAM_OIDC_PKCE_STATE_MODEL = 'IamOidcPkceState';
export const IAM_OIDC_PKCE_STATE_COLLECTION = 'iam_oidc_pkce_states';

@Schema({
  collection: IAM_OIDC_PKCE_STATE_COLLECTION,
  versionKey: false,
  timestamps: false,
})
export class IamOidcPkceStateEntry {
  @Prop({ required: true, type: String })
  _id!: string;

  @Prop({ required: true, type: String })
  providerId!: string;

  @Prop({ required: true, type: String })
  codeVerifier!: string;

  @Prop({ required: true, type: String })
  nonce!: string;

  @Prop({ required: true, type: Date })
  expiresAt!: Date;
}

export const IamOidcPkceStateSchema = SchemaFactory.createForClass(
  IamOidcPkceStateEntry,
);

IamOidcPkceStateSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
