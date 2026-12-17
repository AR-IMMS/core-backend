import { FleetInvalidRequestError } from '../ports/fleet/fleet-errors';
import type {
  ComponentRefView,
  FleetConfigurationPort,
} from '../ports/fleet/fleet-configuration.port';
import type {
  AgentRuntimeView,
  CheckCompatibilityResult,
  FleetRuntimePort,
} from '../ports/fleet/fleet-runtime.port';
import type { FleetActorContext } from '../ports/fleet/fleet.types';

export class FleetRuntimeService {
  constructor(
    private readonly runtimePort: FleetRuntimePort,
    private readonly configPort: FleetConfigurationPort,
  ) {}

  getAgentRuntime(
    agentId: string,
    actor: FleetActorContext,
  ): Promise<AgentRuntimeView> {
    return this.runtimePort.getAgentRuntime(agentId, actor);
  }

  async checkCompatibility(
    input: {
      readonly agentId: string;
      readonly revisionId?: string;
      readonly requiredComponents?: readonly ComponentRefView[];
    },
    actor: FleetActorContext,
  ): Promise<CheckCompatibilityResult> {
    let required = input.requiredComponents;
    let requiredEnvVars: readonly string[] | undefined;
    if (input.revisionId) {
      const revision = await this.configPort.getRevision(
        input.revisionId,
        actor,
      );
      required = revision.required_components;
      requiredEnvVars = revision.referenced_env_vars;
    }
    if (!required) {
      throw new FleetInvalidRequestError(
        'INVALID_ARGUMENT',
        'Either revision_id or required_components is required',
      );
    }
    return this.runtimePort.checkCompatibility(
      input.agentId,
      required,
      actor,
      requiredEnvVars,
    );
  }
}
