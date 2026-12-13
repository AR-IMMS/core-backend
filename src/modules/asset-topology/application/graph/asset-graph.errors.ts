export class AssetGraphValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AssetGraphValidationError';
  }
}

export class AssetGraphNodeNotFoundError extends Error {
  constructor(ref: string) {
    super(`Asset Graph node "${ref}" was not found`);
    this.name = 'AssetGraphNodeNotFoundError';
  }
}

export class AssetGraphRelationConflictError extends Error {
  constructor(srcRef: string, dstRef: string, kind: string) {
    super(`Graph relation "${srcRef}" -[${kind}]-> "${dstRef}" already exists`);
    this.name = 'AssetGraphRelationConflictError';
  }
}

export class AssetGraphRelationNotFoundError extends Error {
  constructor(id: string) {
    super(`Asset Graph relation "${id}" was not found`);
    this.name = 'AssetGraphRelationNotFoundError';
  }
}
