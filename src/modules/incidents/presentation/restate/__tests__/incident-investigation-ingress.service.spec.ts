import type { ConfigService } from '@nestjs/config';
import * as restate from '@restatedev/restate-sdk';
import { IncidentInvestigationIngressService } from '../incident-investigation-ingress.service';
import { signInvestigationSubmission } from '../investigation-submission-auth';

describe('IncidentInvestigationIngressService', () => {
  const key = 'sre-investigation-hmac-key-at-least-32-chars';
  const config = {
    get: (k: string) =>
      k === 'INCIDENT_INVESTIGATION_SUBMISSION_KEY' ? key : undefined,
  } as unknown as ConfigService;

  it('verifies HMAC submit and dispatches workflowSendClient asynchronously', async () => {
    const runSpy = jest.fn();
    const wfSendSpy = jest.fn().mockReturnValue({ run: runSpy });
    const ctx = {
      run: (_name: string, fn: () => unknown) => Promise.resolve(fn()),
      workflowSendClient: wfSendSpy,
    } as unknown as restate.Context;

    const svc = new IncidentInvestigationIngressService(config);
    const signed = signInvestigationSubmission(
      {
        action: 'submit',
        investigation_id: 'inv-1',
        incident_id: 'inc-1',
        issued_at: Date.now(),
      },
      key,
    );

    await svc.submit(ctx, signed);
    expect(wfSendSpy).toHaveBeenCalledWith(
      { name: 'IncidentInvestigationWorkflow' },
      'inv-1',
    );
    expect(runSpy).toHaveBeenCalledWith({
      investigationId: 'inv-1',
      incidentId: 'inc-1',
    });
  });

  it('rejects invalid signatures with TerminalError 403', async () => {
    const ctx = {
      run: (_name: string, fn: () => unknown) => Promise.resolve(fn()),
    } as unknown as restate.Context;
    const svc = new IncidentInvestigationIngressService(config);

    await expect(
      svc.signalReport(ctx, { payload: 'bad', signature: '0'.repeat(64) }),
    ).rejects.toThrow(restate.TerminalError);
  });
});
