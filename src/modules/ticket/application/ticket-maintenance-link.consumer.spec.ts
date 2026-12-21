import {
  MAINTENANCE_ACTIVITY_CREATED_EVENT_TYPE,
  MAINTENANCE_ACTIVITY_CREATED_EVENT_VERSION,
} from '@modules/maintenance';
import { TicketMaintenanceLinkConsumer } from './ticket-maintenance-link.consumer';
import type { TicketWorkflow } from './ticket-workflow';

describe('TicketMaintenanceLinkConsumer', () => {
  it('invokes TicketWorkflow.linkMaintenanceActivity for maintenance.activity.created v1', async () => {
    const linkMaintenanceActivity = jest.fn().mockResolvedValue({});
    const workflow = { linkMaintenanceActivity } as unknown as TicketWorkflow;
    const consumer = new TicketMaintenanceLinkConsumer(workflow);

    await consumer.handle({
      event_id: 'ev-m1',
      event_type: MAINTENANCE_ACTIVITY_CREATED_EVENT_TYPE,
      event_version: MAINTENANCE_ACTIVITY_CREATED_EVENT_VERSION,
      producer: 'maintenance',
      occurred_at: '2026-12-21T01:00:00Z',
      resource: {
        type: 'maintenance.activity',
        id: 'maint-1',
        sequence: 2,
      },
      payload: {
        activity_id: 'maint-1',
        ticket_id: 77,
        incident_id: 'inc-55',
        actor_id: 'op-1',
      },
      context: {},
    });

    expect(linkMaintenanceActivity).toHaveBeenCalledWith(
      { actor: 'op-1', key: 'maint-link:maint-1:77' },
      77,
      'maint-1',
    );
  });

  it('rethrows transient errors so the outbox relay retries linking', async () => {
    const linkMaintenanceActivity = jest
      .fn()
      .mockRejectedValue(new Error('temporary mongo error'));
    const workflow = { linkMaintenanceActivity } as unknown as TicketWorkflow;
    const consumer = new TicketMaintenanceLinkConsumer(workflow);

    await expect(
      consumer.handle({
        event_id: 'ev-m2',
        event_type: MAINTENANCE_ACTIVITY_CREATED_EVENT_TYPE,
        event_version: MAINTENANCE_ACTIVITY_CREATED_EVENT_VERSION,
        producer: 'maintenance',
        occurred_at: '2026-12-21T01:01:00Z',
        resource: {
          type: 'maintenance.activity',
          id: 'maint-2',
          sequence: 2,
        },
        payload: {
          activity_id: 'maint-2',
          ticket_id: 77,
          incident_id: 'inc-55',
          actor_id: 'op-1',
        },
        context: {},
      }),
    ).rejects.toThrow('temporary mongo error');
  });
});
