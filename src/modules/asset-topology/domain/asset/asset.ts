import { DomainError } from '../shared/domain-error';

/**
 * List of error codes defined within the Asset domain.
 * Used to ensure consistency and prevent magic strings across the codebase.
 */
export const AssetErrorCode = {
  ID_REQUIRED: 'ASSET_ID_REQUIRED',
  NAME_REQUIRED: 'ASSET_NAME_REQUIRED',
  TYPE_REQUIRED: 'ASSET_TYPE_REQUIRED',
  MODEL_TYPE_MISMATCH: 'ASSET_MODEL_TYPE_MISMATCH',
  INVALID_MAINTENANCE_STATE_TRANSITION:
    'ASSET_INVALID_MAINTENANCE_STATE_TRANSITION',
  INVALID_RETIREMENT: 'ASSET_INVALID_RETIREMENT',
  RETIRED_IMMUTABLE: 'ASSET_RETIRED_IMMUTABLE',
} as const;

export type AssetLifecycleState = 'ACTIVE' | 'MAINTENANCE' | 'RETIRED';

export interface UpdateAssetDescriptionProps {
  readonly name?: string;
  readonly model?: AssetModelReference | null;
  readonly serialNumber?: string | null;
}

/**
 * Reference to an Asset Type.
 */
export interface AssetTypeReference {
  readonly id: string;
}

/**
 * Reference to an Asset Model, which belongs to a specific Asset Type.
 */
export interface AssetModelReference {
  readonly id: string;
  readonly assetTypeId: string;
}

/**
 * Properties required to register (initialize) a new Asset.
 */
export interface RegisterAssetProps {
  readonly id: string;
  readonly name: string;
  readonly type: AssetTypeReference;
  readonly model?: AssetModelReference;
  readonly serialNumber?: string;
}

export interface AssetHardwareInfo {
  readonly serialNumber: string | null;
  readonly cpuArch: string | null;
  readonly primaryIp: string | null;
  readonly ipAddresses: readonly string[];
  readonly os: string | null;
  readonly osVersion: string | null;
  readonly vendor: string | null;
  readonly hostname: string | null;
  readonly observedAt: string;
}

export interface AssetDetectedStack {
  readonly stack: string;
  readonly supported: boolean;
  readonly source: string;
  readonly confidence: string;
  readonly name?: string;
  readonly image?: string;
  readonly containerName?: string;
  readonly endpointHint?: string;
  readonly ports?: readonly number[];
}

export interface AssetRecommendedTemplate {
  readonly templateId: string;
  readonly name: string;
  readonly stack: string;
  readonly signal: string;
}

export interface AssetDiscoverySnapshot {
  readonly dockerAccess: string;
  readonly detectedStacks: readonly AssetDetectedStack[];
  readonly recommendedTemplates: readonly AssetRecommendedTemplate[];
  readonly scannedAt: string;
}

export interface RestoreAssetProps {
  readonly id: string;
  readonly name: string;
  readonly assetTypeId: string;
  readonly assetModelId?: string;
  readonly serialNumber?: string;
  readonly lifecycleState: AssetLifecycleState;
  readonly agentId?: string | null;
  readonly hardware?: AssetHardwareInfo | null;
  readonly discovery?: AssetDiscoverySnapshot | null;
}

/**
 * Represents the Asset Domain Entity.
 * Contains all business logic and domain invariants for assets.
 */
export class Asset {
  private constructor(
    public readonly id: string,
    public readonly name: string,
    public readonly assetTypeId: string,
    public readonly assetModelId: string | undefined,
    public readonly serialNumber: string | undefined,
    public readonly lifecycleState: AssetLifecycleState,
    public readonly agentId: string | null = null,
    public readonly hardware: AssetHardwareInfo | null = null,
    public readonly discovery: AssetDiscoverySnapshot | null = null,
  ) {}

  /**
   * Registers a new asset based on the provided properties.
   * Validates input data and throws a DomainError if business rules are violated.
   *
   * @param props The properties used to initialize the asset
   * @returns A new instance of Asset
   * @throws {DomainError} If ID, Name, Asset Type is empty, or if the Model does not match the Asset Type
   */
  static register(props: RegisterAssetProps): Asset {
    const id = props.id.trim();
    const name = props.name.trim();
    const assetTypeId = props.type.id.trim();

    if (!id) {
      throw new DomainError(AssetErrorCode.ID_REQUIRED, 'Asset ID is required');
    }

    if (!name) {
      throw new DomainError(
        AssetErrorCode.NAME_REQUIRED,
        'Asset name is required',
      );
    }

    if (!assetTypeId) {
      throw new DomainError(
        AssetErrorCode.TYPE_REQUIRED,
        'Asset Type is required',
      );
    }

    if (props.model && props.model.assetTypeId !== assetTypeId) {
      throw new DomainError(
        AssetErrorCode.MODEL_TYPE_MISMATCH,
        'Asset Model must belong to the Asset Type',
      );
    }

    const serialNumber = props.serialNumber?.trim() || undefined;

    return new Asset(
      id,
      name,
      assetTypeId,
      props.model?.id,
      serialNumber,
      'ACTIVE',
      null,
    );
  }

  /** Reconstitutes a persisted Asset without applying a lifecycle transition. */
  static restore(props: RestoreAssetProps): Asset {
    const asset = Asset.register({
      id: props.id,
      name: props.name,
      type: { id: props.assetTypeId },
      model: props.assetModelId
        ? { id: props.assetModelId, assetTypeId: props.assetTypeId }
        : undefined,
      serialNumber: props.serialNumber,
    });
    return new Asset(
      asset.id,
      asset.name,
      asset.assetTypeId,
      asset.assetModelId,
      asset.serialNumber,
      props.lifecycleState,
      props.agentId ?? null,
      props.hardware ?? null,
      props.discovery ?? null,
    );
  }

  /**
   * Renames the current asset.
   *
   * @param name The new name of the asset
   * @returns A new Asset instance with the updated name (Immutability)
   * @throws {DomainError} If the new name is empty
   */
  rename(name: string): Asset {
    this.assertNotRetired();
    const normalizedName = name.trim();

    if (!normalizedName) {
      throw new DomainError(
        AssetErrorCode.NAME_REQUIRED,
        'Asset name is required',
      );
    }

    return new Asset(
      this.id,
      normalizedName,
      this.assetTypeId,
      this.assetModelId,
      this.serialNumber,
      this.lifecycleState,
      this.agentId,
      this.hardware,
      this.discovery,
    );
  }

  /** Updates descriptive fields while preserving canonical identity and Type. */
  updateDescription(props: UpdateAssetDescriptionProps): Asset {
    this.assertNotRetired();
    const name = props.name === undefined ? this.name : props.name.trim();
    if (!name) {
      throw new DomainError(
        AssetErrorCode.NAME_REQUIRED,
        'Asset name is required',
      );
    }
    if (props.model && props.model.assetTypeId !== this.assetTypeId) {
      throw new DomainError(
        AssetErrorCode.MODEL_TYPE_MISMATCH,
        'Asset Model must belong to the Asset Type',
      );
    }

    const assetModelId = Object.hasOwn(props, 'model')
      ? props.model?.id
      : this.assetModelId;
    const serialNumber = Object.hasOwn(props, 'serialNumber')
      ? props.serialNumber?.trim() || undefined
      : this.serialNumber;

    return new Asset(
      this.id,
      name,
      this.assetTypeId,
      assetModelId,
      serialNumber,
      this.lifecycleState,
      this.agentId,
      this.hardware,
      this.discovery,
    );
  }

  /** Changes only the maintenance portion of the lifecycle state. */
  changeMaintenanceState(target: 'ACTIVE' | 'MAINTENANCE'): Asset {
    if (this.lifecycleState === 'RETIRED') {
      throw new DomainError(
        AssetErrorCode.INVALID_MAINTENANCE_STATE_TRANSITION,
        'Retired Assets cannot change maintenance state',
      );
    }
    if (this.lifecycleState === target) return this;

    return new Asset(
      this.id,
      this.name,
      this.assetTypeId,
      this.assetModelId,
      this.serialNumber,
      target,
      this.agentId,
      this.hardware,
      this.discovery,
    );
  }

  /** Retires an unmaintained Asset without changing its identity or history. */
  retire(): Asset {
    if (this.lifecycleState === 'RETIRED') return this;
    if (this.lifecycleState !== 'ACTIVE') {
      throw new DomainError(
        AssetErrorCode.INVALID_RETIREMENT,
        'Only ACTIVE Assets can be retired',
      );
    }

    return new Asset(
      this.id,
      this.name,
      this.assetTypeId,
      this.assetModelId,
      this.serialNumber,
      'RETIRED',
      this.agentId,
      this.hardware,
      this.discovery,
    );
  }

  /** Restores a retired Asset while preserving its identity and references. */
  unretire(): Asset {
    if (this.lifecycleState === 'ACTIVE') return this;
    if (this.lifecycleState !== 'RETIRED') {
      throw new DomainError(
        AssetErrorCode.INVALID_RETIREMENT,
        'Only RETIRED Assets can be restored',
      );
    }

    return new Asset(
      this.id,
      this.name,
      this.assetTypeId,
      this.assetModelId,
      this.serialNumber,
      'ACTIVE',
      this.agentId,
      this.hardware,
      this.discovery,
    );
  }

  private assertNotRetired(): void {
    if (this.lifecycleState === 'RETIRED') {
      throw new DomainError(
        AssetErrorCode.RETIRED_IMMUTABLE,
        'Retired Assets cannot be modified',
      );
    }
  }
}
