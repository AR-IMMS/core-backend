import { assetTypeCodeFromId, assetTypeIdFromCode } from '../asset-type-code';

describe('Asset Type API mapping', () => {
  it('maps public AssetTypeCode enums to stable internal catalog IDs', () => {
    expect(assetTypeIdFromCode('NODE')).toBe('type-node');
    expect(assetTypeCodeFromId('type-node')).toBe('NODE');
    expect(assetTypeIdFromCode('PDU')).toBe('type-pdu');
    expect(assetTypeCodeFromId('type-pdu')).toBe('PDU');
    expect(assetTypeIdFromCode('COOLING')).toBe('type-cooling');
    expect(assetTypeCodeFromId('type-cooling')).toBe('COOLING');
  });

  it('rejects internal Type IDs that have no public enum mapping', () => {
    expect(() => assetTypeCodeFromId('type-unknown')).toThrow(
      'Asset Type ID "type-unknown" has no public API mapping.',
    );
  });
});
