import * as restate from '@restatedev/restate-sdk';

import type { RestateDefinitionProvider } from '../restate-definition-provider.interface';

describe('RestateDefinitionProvider', () => {
  it('should support native service definitions', () => {
    const provider: RestateDefinitionProvider = {
      getDefinition: () =>
        restate.service({
          name: 'TestService',
          handlers: {
            execute: (_ctx: restate.Context, input: string) =>
              Promise.resolve(input),
          },
        }),
    };

    expect(provider.getDefinition().name).toBe('TestService');
  });

  it('should support native virtual object definitions', () => {
    const provider: RestateDefinitionProvider = {
      getDefinition: () =>
        restate.object({
          name: 'TestObject',
          handlers: {
            execute: (ctx: restate.ObjectContext) => Promise.resolve(ctx.key),
          },
        }),
    };

    expect(provider.getDefinition().name).toBe('TestObject');
  });

  it('should support native workflow definitions', () => {
    const provider: RestateDefinitionProvider = {
      getDefinition: () =>
        restate.workflow({
          name: 'TestWorkflow',
          handlers: {
            run: (_ctx: restate.WorkflowContext, input: string) =>
              Promise.resolve(input),
          },
        }),
    };

    expect(provider.getDefinition().name).toBe('TestWorkflow');
  });
});
