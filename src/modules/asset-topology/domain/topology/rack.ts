import { DomainError } from '../shared/domain-error';
import { RackUnitPosition } from '../placement/rack-unit-position';

/** Stable error codes for Rack identity and capacity rules. */
export const RackErrorCode = {
  ID_REQUIRED: 'RACK_ID_REQUIRED',
  NAME_REQUIRED: 'RACK_NAME_REQUIRED',
  INVALID_CAPACITY: 'INVALID_RACK_CAPACITY',
  POSITION_EXCEEDS_CAPACITY: 'RACK_U_POSITION_EXCEEDS_CAPACITY',
} as const;

export interface CreateRackProps {
  readonly id: string;
  readonly name: string;
  readonly uCapacity: number;
  readonly status?: RackStatus;
}

export type RackStatus = 'ACTIVE' | 'RETIRED';

export interface UpdateRackProps {
  readonly name?: string;
  readonly uCapacity?: number;
}

/** Rack identity, lifecycle, required name, and declared U capacity. */
export class Rack {
  private constructor(
    public readonly id: string,
    public readonly name: string,
    public readonly uCapacity: number,
    public readonly status: RackStatus,
  ) {}

  static create(props: CreateRackProps): Rack {
    const id = props.id.trim();
    if (!id) {
      throw new DomainError(RackErrorCode.ID_REQUIRED, 'Rack ID is required');
    }

    const name = typeof props.name === 'string' ? props.name.trim() : '';
    if (!name) {
      throw new DomainError(
        RackErrorCode.NAME_REQUIRED,
        'Rack name is required',
      );
    }

    if (!Number.isInteger(props.uCapacity) || props.uCapacity <= 0) {
      throw new DomainError(
        RackErrorCode.INVALID_CAPACITY,
        'Rack U capacity must be a positive integer',
      );
    }

    return new Rack(id, name, props.uCapacity, props.status ?? 'ACTIVE');
  }

  update(props: UpdateRackProps): Rack {
    this.assertActive();
    return Rack.create({
      id: this.id,
      name: props.name ?? this.name,
      uCapacity: props.uCapacity ?? this.uCapacity,
      status: this.status,
    });
  }

  retire(): Rack {
    if (this.status === 'RETIRED') return this;
    return new Rack(this.id, this.name, this.uCapacity, 'RETIRED');
  }

  unretire(): Rack {
    if (this.status === 'ACTIVE') return this;
    return new Rack(this.id, this.name, this.uCapacity, 'ACTIVE');
  }

  assertActive(): void {
    if (this.status === 'RETIRED') {
      throw new DomainError('RACK_RETIRED', 'Retired Rack cannot be changed');
    }
  }

  /** @throws {DomainError} If the position is above this Rack's capacity. */
  validateUPosition(position: RackUnitPosition): void {
    if (this.status === 'RETIRED') {
      throw new DomainError('RACK_RETIRED', 'Retired Rack cannot hold Assets');
    }
    if (position.value > this.uCapacity) {
      throw new DomainError(
        RackErrorCode.POSITION_EXCEEDS_CAPACITY,
        `Rack U position must not exceed capacity ${this.uCapacity}`,
      );
    }
  }
}
