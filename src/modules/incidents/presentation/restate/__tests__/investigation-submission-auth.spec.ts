import {
  signInvestigationSubmission,
  verifyInvestigationSubmission,
} from '../investigation-submission-auth';

describe('investigation-submission-auth', () => {
  const key = 'sre-investigation-hmac-key-at-least-32-chars';

  it('signs and verifies valid envelopes within skew window', () => {
    const now = 1_765_536_000_000;
    const signed = signInvestigationSubmission(
      {
        action: 'submit',
        investigation_id: 'inv-123',
        incident_id: 'inc-456',
        issued_at: now,
      },
      key,
    );

    const verified = verifyInvestigationSubmission(
      signed,
      key,
      'submit',
      now + 30_000,
    );
    expect(verified).toEqual({
      action: 'submit',
      investigation_id: 'inv-123',
      incident_id: 'inc-456',
      issued_at: now,
    });
  });

  it('rejects tampered signature, wrong action, and expired timestamps', () => {
    const now = 1_765_536_000_000;
    const signed = signInvestigationSubmission(
      {
        action: 'submit',
        investigation_id: 'inv-123',
        incident_id: 'inc-456',
        issued_at: now,
      },
      key,
    );

    expect(
      verifyInvestigationSubmission(
        {
          payload: signed.payload,
          signature: signed.signature.replace(/^./, (c) =>
            c === '0' ? '1' : '0',
          ),
        },
        key,
        'submit',
        now,
      ),
    ).toBeNull();

    expect(
      verifyInvestigationSubmission(signed, key, 'signalReport', now),
    ).toBeNull();

    expect(
      verifyInvestigationSubmission(signed, key, 'submit', now + 305_000),
    ).toBeNull();
  });
});
