import { BinaryReader, BinaryWriter } from '@bufbuild/protobuf/wire';
import {
  type CallOptions,
  type ChannelCredentials,
  Client,
  type ClientOptions,
  type ClientUnaryCall,
  makeGenericClientConstructor,
  type Metadata,
  type ServiceError,
} from '@grpc/grpc-js';
import { Timestamp } from '@/generated/google/protobuf/timestamp';

export type GetInventorySummaryProtoRequest = Record<string, never>;

export interface TrustStatusCountsProto {
  active: string;
  revoked: string;
  unknown: string;
}

export interface ConfigStateCountsProto {
  effective: string;
  inProgress: string;
  failed: string;
  driftOrConflict: string;
  unassigned: string;
}

export interface GetInventorySummaryProtoResponse {
  generatedAt?: Date | undefined;
  totalAgents: string;
  activeNodes: string;
  onlineActiveAgents: string;
  offlineActiveAgents: string;
  unknownConnectivityActiveAgents: string;
  staleAgents24h: string;
  recentlyEnrolled24h: string;
  byStatus?: TrustStatusCountsProto | undefined;
  byConfigState?: ConfigStateCountsProto | undefined;
}

export const GetInventorySummaryRequestCodec = {
  encode(
    _message: GetInventorySummaryProtoRequest,
    writer: BinaryWriter = new BinaryWriter(),
  ): BinaryWriter {
    return writer;
  },
  decode(
    input: BinaryReader | Uint8Array,
    length?: number,
  ): GetInventorySummaryProtoRequest {
    const reader =
      input instanceof BinaryReader ? input : new BinaryReader(input);
    const end = length === undefined ? reader.len : reader.pos + length;
    while (reader.pos < end) {
      const tag = reader.uint32();
      if ((tag & 7) === 4 || tag === 0) break;
      reader.skip(tag & 7);
    }
    return {};
  },
};

export const TrustStatusCountsCodec = {
  encode(
    message: TrustStatusCountsProto,
    writer: BinaryWriter = new BinaryWriter(),
  ): BinaryWriter {
    if (message.active !== '0') writer.uint32(8).uint64(message.active);
    if (message.revoked !== '0') writer.uint32(16).uint64(message.revoked);
    if (message.unknown !== '0') writer.uint32(24).uint64(message.unknown);
    return writer;
  },
  decode(
    input: BinaryReader | Uint8Array,
    length?: number,
  ): TrustStatusCountsProto {
    const reader =
      input instanceof BinaryReader ? input : new BinaryReader(input);
    const end = length === undefined ? reader.len : reader.pos + length;
    const msg: TrustStatusCountsProto = {
      active: '0',
      revoked: '0',
      unknown: '0',
    };
    while (reader.pos < end) {
      const tag = reader.uint32();
      switch (tag >>> 3) {
        case 1:
          if (tag !== 8) break;
          msg.active = reader.uint64().toString();
          continue;
        case 2:
          if (tag !== 16) break;
          msg.revoked = reader.uint64().toString();
          continue;
        case 3:
          if (tag !== 24) break;
          msg.unknown = reader.uint64().toString();
          continue;
      }
      if ((tag & 7) === 4 || tag === 0) break;
      reader.skip(tag & 7);
    }
    return msg;
  },
};

export const ConfigStateCountsCodec = {
  encode(
    message: ConfigStateCountsProto,
    writer: BinaryWriter = new BinaryWriter(),
  ): BinaryWriter {
    if (message.effective !== '0') writer.uint32(8).uint64(message.effective);
    if (message.inProgress !== '0')
      writer.uint32(16).uint64(message.inProgress);
    if (message.failed !== '0') writer.uint32(24).uint64(message.failed);
    if (message.driftOrConflict !== '0') {
      writer.uint32(32).uint64(message.driftOrConflict);
    }
    if (message.unassigned !== '0')
      writer.uint32(40).uint64(message.unassigned);
    return writer;
  },
  decode(
    input: BinaryReader | Uint8Array,
    length?: number,
  ): ConfigStateCountsProto {
    const reader =
      input instanceof BinaryReader ? input : new BinaryReader(input);
    const end = length === undefined ? reader.len : reader.pos + length;
    const msg: ConfigStateCountsProto = {
      effective: '0',
      inProgress: '0',
      failed: '0',
      driftOrConflict: '0',
      unassigned: '0',
    };
    while (reader.pos < end) {
      const tag = reader.uint32();
      switch (tag >>> 3) {
        case 1:
          if (tag !== 8) break;
          msg.effective = reader.uint64().toString();
          continue;
        case 2:
          if (tag !== 16) break;
          msg.inProgress = reader.uint64().toString();
          continue;
        case 3:
          if (tag !== 24) break;
          msg.failed = reader.uint64().toString();
          continue;
        case 4:
          if (tag !== 32) break;
          msg.driftOrConflict = reader.uint64().toString();
          continue;
        case 5:
          if (tag !== 40) break;
          msg.unassigned = reader.uint64().toString();
          continue;
      }
      if ((tag & 7) === 4 || tag === 0) break;
      reader.skip(tag & 7);
    }
    return msg;
  },
};

export const GetInventorySummaryResponseCodec = {
  encode(
    message: GetInventorySummaryProtoResponse,
    writer: BinaryWriter = new BinaryWriter(),
  ): BinaryWriter {
    if (message.generatedAt !== undefined) {
      Timestamp.encode(
        toTimestamp(message.generatedAt),
        writer.uint32(10).fork(),
      ).join();
    }
    if (message.totalAgents !== '0') {
      writer.uint32(16).uint64(message.totalAgents);
    }
    if (message.activeNodes !== '0') {
      writer.uint32(24).uint64(message.activeNodes);
    }
    if (message.onlineActiveAgents !== '0') {
      writer.uint32(32).uint64(message.onlineActiveAgents);
    }
    if (message.offlineActiveAgents !== '0') {
      writer.uint32(40).uint64(message.offlineActiveAgents);
    }
    if (message.unknownConnectivityActiveAgents !== '0') {
      writer.uint32(48).uint64(message.unknownConnectivityActiveAgents);
    }
    if (message.staleAgents24h !== '0') {
      writer.uint32(56).uint64(message.staleAgents24h);
    }
    if (message.recentlyEnrolled24h !== '0') {
      writer.uint32(64).uint64(message.recentlyEnrolled24h);
    }
    if (message.byStatus !== undefined) {
      TrustStatusCountsCodec.encode(
        message.byStatus,
        writer.uint32(74).fork(),
      ).join();
    }
    if (message.byConfigState !== undefined) {
      ConfigStateCountsCodec.encode(
        message.byConfigState,
        writer.uint32(82).fork(),
      ).join();
    }
    return writer;
  },
  decode(
    input: BinaryReader | Uint8Array,
    length?: number,
  ): GetInventorySummaryProtoResponse {
    const reader =
      input instanceof BinaryReader ? input : new BinaryReader(input);
    const end = length === undefined ? reader.len : reader.pos + length;
    const msg: GetInventorySummaryProtoResponse = {
      generatedAt: undefined,
      totalAgents: '0',
      activeNodes: '0',
      onlineActiveAgents: '0',
      offlineActiveAgents: '0',
      unknownConnectivityActiveAgents: '0',
      staleAgents24h: '0',
      recentlyEnrolled24h: '0',
      byStatus: undefined,
      byConfigState: undefined,
    };
    while (reader.pos < end) {
      const tag = reader.uint32();
      switch (tag >>> 3) {
        case 1:
          if (tag !== 10) break;
          msg.generatedAt = fromTimestamp(
            Timestamp.decode(reader, reader.uint32()),
          );
          continue;
        case 2:
          if (tag !== 16) break;
          msg.totalAgents = reader.uint64().toString();
          continue;
        case 3:
          if (tag !== 24) break;
          msg.activeNodes = reader.uint64().toString();
          continue;
        case 4:
          if (tag !== 32) break;
          msg.onlineActiveAgents = reader.uint64().toString();
          continue;
        case 5:
          if (tag !== 40) break;
          msg.offlineActiveAgents = reader.uint64().toString();
          continue;
        case 6:
          if (tag !== 48) break;
          msg.unknownConnectivityActiveAgents = reader.uint64().toString();
          continue;
        case 7:
          if (tag !== 56) break;
          msg.staleAgents24h = reader.uint64().toString();
          continue;
        case 8:
          if (tag !== 64) break;
          msg.recentlyEnrolled24h = reader.uint64().toString();
          continue;
        case 9:
          if (tag !== 74) break;
          msg.byStatus = TrustStatusCountsCodec.decode(reader, reader.uint32());
          continue;
        case 10:
          if (tag !== 82) break;
          msg.byConfigState = ConfigStateCountsCodec.decode(
            reader,
            reader.uint32(),
          );
          continue;
      }
      if ((tag & 7) === 4 || tag === 0) break;
      reader.skip(tag & 7);
    }
    return msg;
  },
};

export const FleetInventorySummaryGrpcDefinition = {
  getInventorySummary: {
    path: '/arimms.fleet.v1.FleetService/GetInventorySummary',
    requestStream: false,
    responseStream: false,
    requestSerialize: (value: GetInventorySummaryProtoRequest): Buffer =>
      Buffer.from(GetInventorySummaryRequestCodec.encode(value).finish()),
    requestDeserialize: (value: Buffer): GetInventorySummaryProtoRequest =>
      GetInventorySummaryRequestCodec.decode(value),
    responseSerialize: (value: GetInventorySummaryProtoResponse): Buffer =>
      Buffer.from(GetInventorySummaryResponseCodec.encode(value).finish()),
    responseDeserialize: (value: Buffer): GetInventorySummaryProtoResponse =>
      GetInventorySummaryResponseCodec.decode(value),
  },
} as const;

export interface FleetInventorySummaryGrpcStub extends Client {
  getInventorySummary(
    request: GetInventorySummaryProtoRequest,
    metadata: Metadata,
    options: Partial<CallOptions>,
    callback: (
      error: ServiceError | null,
      response: GetInventorySummaryProtoResponse,
    ) => void,
  ): ClientUnaryCall;
}

export const FleetInventorySummaryGrpcClient = makeGenericClientConstructor(
  FleetInventorySummaryGrpcDefinition,
  'arimms.fleet.v1.FleetService',
) as unknown as {
  new (
    address: string,
    credentials: ChannelCredentials,
    options?: Partial<ClientOptions>,
  ): FleetInventorySummaryGrpcStub;
};

function toTimestamp(date: Date): Timestamp {
  const seconds = Math.trunc(date.getTime() / 1_000).toString();
  const nanos = (date.getTime() % 1_000) * 1_000_000;
  return { seconds, nanos };
}

function fromTimestamp(t: Timestamp): Date {
  let millis = Number(t.seconds || '0') * 1_000;
  millis += (t.nanos || 0) / 1_000_000;
  return new Date(millis);
}
