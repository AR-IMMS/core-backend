export const ASSET_TOPOLOGY_QR_RESOLVER_PORT = Symbol(
  'ASSET_TOPOLOGY_QR_RESOLVER_PORT',
);

export interface AssetTopologyQrResolverPort {
  resolve(value: string): Promise<{
    readonly target_type: 'asset' | 'rack';
    readonly target_id: string;
  } | null>;
}
