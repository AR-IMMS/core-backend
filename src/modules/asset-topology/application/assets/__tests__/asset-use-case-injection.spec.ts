import { Test } from '@nestjs/testing';
import { OUTBOX_WRITER_PORT, UNIT_OF_WORK_PORT } from '@platform/events';
import {
  AGENT_BINDING_COMMANDS_PORT,
  AGENT_BINDING_QUERIES_PORT,
} from '@modules/agent-management/contracts';
import { RegisterAssetUseCase } from '../asset-registration.use-case';
import { UpdateAssetUseCase } from '../asset-update.use-case';
import { ASSET_CATALOG_STORE, ASSET_STORE } from '../asset-store.token';
import { ASSET_CLOCK, ASSET_ID_GENERATOR } from '../asset-runtime.token';
import { QR_MAPPING_STORE } from '../../qr/qr-mapping-store.token';
import { PurgeAssetUseCase } from '../purge-asset.use-case';
import { RetireAssetUseCase } from '../retire-asset.use-case';
import { UnretireAssetUseCase } from '../unretire-asset.use-case';
import { ChangeAssetMaintenanceStateUseCase } from '../asset-maintenance-state.use-case';
import { ASSET_PLACEMENT_STORE } from '../../placements/asset-placement-store.token';

describe('Asset write use case dependency injection', () => {
  it('resolves both write use cases from their declared port providers', async () => {
    const moduleRef = await Test.createTestingModule({
      providers: [
        RegisterAssetUseCase,
        UpdateAssetUseCase,
        { provide: ASSET_STORE, useValue: {} },
        { provide: ASSET_CATALOG_STORE, useValue: {} },
        { provide: UNIT_OF_WORK_PORT, useValue: {} },
        { provide: OUTBOX_WRITER_PORT, useValue: {} },
        { provide: ASSET_CLOCK, useValue: () => new Date() },
        { provide: ASSET_ID_GENERATOR, useValue: () => 'id' },
        { provide: QR_MAPPING_STORE, useValue: {} },
      ],
    }).compile();

    expect(moduleRef.get(RegisterAssetUseCase)).toBeInstanceOf(
      RegisterAssetUseCase,
    );
    expect(moduleRef.get(UpdateAssetUseCase)).toBeInstanceOf(
      UpdateAssetUseCase,
    );
    await moduleRef.close();
  });

  it('resolves purge, retire, unretire, and maintenance use cases with local tx providers', async () => {
    const moduleRef = await Test.createTestingModule({
      providers: [
        PurgeAssetUseCase,
        RetireAssetUseCase,
        UnretireAssetUseCase,
        ChangeAssetMaintenanceStateUseCase,
        { provide: ASSET_STORE, useValue: {} },
        { provide: ASSET_PLACEMENT_STORE, useValue: {} },
        { provide: AGENT_BINDING_COMMANDS_PORT, useValue: {} },
        { provide: AGENT_BINDING_QUERIES_PORT, useValue: {} },
        { provide: QR_MAPPING_STORE, useValue: {} },
        { provide: UNIT_OF_WORK_PORT, useValue: {} },
        { provide: OUTBOX_WRITER_PORT, useValue: {} },
        { provide: ASSET_CLOCK, useValue: () => new Date() },
        { provide: ASSET_ID_GENERATOR, useValue: () => 'id' },
      ],
    }).compile();

    expect(moduleRef.get(PurgeAssetUseCase)).toBeInstanceOf(PurgeAssetUseCase);
    expect(moduleRef.get(RetireAssetUseCase)).toBeInstanceOf(
      RetireAssetUseCase,
    );
    expect(moduleRef.get(UnretireAssetUseCase)).toBeInstanceOf(
      UnretireAssetUseCase,
    );
    expect(moduleRef.get(ChangeAssetMaintenanceStateUseCase)).toBeInstanceOf(
      ChangeAssetMaintenanceStateUseCase,
    );
    await moduleRef.close();
  });
});
