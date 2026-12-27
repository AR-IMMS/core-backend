import { Global, Module } from '@nestjs/common';
import { ALERT_SUPPRESSION_WINDOW_EVALUATOR_PORT } from '@modules/monitoring';
import { SCHEDULING_WINDOW_QUERIES_PORT } from '@modules/scheduling';
import { SchedulingModule } from '@modules/scheduling/scheduling.module';

/**
 * Global composition bridge exposing Scheduling's window evaluator under
 * Monitoring's inbound port token without creating a module dependency cycle.
 */
@Global()
@Module({
  imports: [SchedulingModule],
  providers: [
    {
      provide: ALERT_SUPPRESSION_WINDOW_EVALUATOR_PORT,
      useExisting: SCHEDULING_WINDOW_QUERIES_PORT,
    },
  ],
  exports: [ALERT_SUPPRESSION_WINDOW_EVALUATOR_PORT],
})
export class SchedulingMonitoringBridgeModule {}
