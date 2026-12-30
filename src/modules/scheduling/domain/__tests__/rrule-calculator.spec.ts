import {
  computeNextOccurrenceUtc,
  parseRrule,
  resolveDcTimezoneOffsetMinutes,
} from '../rrule-calculator';
import { SchedulingValidationError } from '../scheduling.errors';

describe('rrule-calculator', () => {
  it('resolves fixed DC timezone offset for Asia/Ho_Chi_Minh (+420m)', () => {
    expect(resolveDcTimezoneOffsetMinutes('Asia/Ho_Chi_Minh')).toBe(420);
    expect(resolveDcTimezoneOffsetMinutes('UTC')).toBe(0);
    expect(() => resolveDcTimezoneOffsetMinutes('America/New_York')).toThrow(
      SchedulingValidationError,
    );
  });

  it('rejects unsupported RRULE clauses (Strict Producer)', () => {
    expect(() => parseRrule('FREQ=SECONDLY;INTERVAL=10')).toThrow(
      SchedulingValidationError,
    );
    expect(() => parseRrule('FREQ=MONTHLY;BYSETPOS=1;BYDAY=MO')).toThrow(
      SchedulingValidationError,
    );
    expect(() => parseRrule('FREQ=MONTHLY;BYMONTHDAY=31')).toThrow(
      SchedulingValidationError,
    );
  });

  it('computes WEEKLY RRULE in Asia/Ho_Chi_Minh and converts to UTC', () => {
    const rule = parseRrule('FREQ=WEEKLY;BYDAY=SU;BYHOUR=2;BYMINUTE=30');
    // 2026-12-27 is Sunday; 02:30 ICT (UTC+7) = 2026-12-26T19:30:00Z
    const anchorUtc = new Date('2026-12-25T00:00:00.000Z');
    const afterUtc = new Date('2026-12-25T10:00:00.000Z');

    const next = computeNextOccurrenceUtc({
      rrule: rule,
      afterUtc,
      anchorUtc,
      dcTimezone: 'Asia/Ho_Chi_Minh',
    });

    expect(next?.toISOString()).toBe('2026-12-26T19:30:00.000Z');
  });

  it('supports MONTHLY BYMONTHDAY=-1 (last day of month)', () => {
    const rule = parseRrule('FREQ=MONTHLY;BYMONTHDAY=-1;BYHOUR=3;BYMINUTE=0');
    const anchorUtc = new Date('2026-12-01T00:00:00.000Z');
    const afterUtc = new Date('2026-12-15T00:00:00.000Z');

    const next = computeNextOccurrenceUtc({
      rrule: rule,
      afterUtc,
      anchorUtc,
      dcTimezone: 'Asia/Ho_Chi_Minh',
    });

    // Dec 31 03:00 ICT = Dec 30 20:00 UTC
    expect(next?.toISOString()).toBe('2026-12-30T20:00:00.000Z');
  });
});
