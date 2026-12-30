export const SCHEDULING_STORE = Symbol('SCHEDULING_STORE');
export const SCHEDULING_CLOCK = Symbol('SCHEDULING_CLOCK');
export const SCHEDULING_ID_GENERATOR = Symbol('SCHEDULING_ID_GENERATOR');
export const SCHEDULING_AGENT_DISPATCH_PORT = Symbol(
  'SCHEDULING_AGENT_DISPATCH_PORT',
);
export const SCHEDULING_WORKFLOW_SIGNAL_PORT = Symbol(
  'SCHEDULING_WORKFLOW_SIGNAL_PORT',
);
export const SCHEDULING_DC_TIMEZONE_TOKEN = Symbol(
  'SCHEDULING_DC_TIMEZONE_TOKEN',
);

export interface SchedulingActor {
  readonly type: string;
  readonly id: string;
  readonly permissions?: readonly string[];
  readonly context?: {
    readonly request_id?: string;
    readonly trace_id?: string;
  };
}
