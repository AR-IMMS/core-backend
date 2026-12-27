import { SchedulingValidationError } from './scheduling.errors';

export type RruleFrequency = 'DAILY' | 'WEEKLY' | 'MONTHLY';

export interface ParsedRrule {
  readonly freq: RruleFrequency;
  readonly interval: number;
  readonly byDay: readonly number[]; // 0=SU..6=SA
  readonly byMonthDay: readonly number[]; // 1..28 or -1
  readonly byHour: number | null; // 0..23
  readonly byMinute: number | null; // 0..59
  readonly count: number | null;
  readonly untilUtc: Date | null;
}

const DAY_CODE_TO_INDEX: Readonly<Record<string, number>> = {
  SU: 0,
  MO: 1,
  TU: 2,
  WE: 3,
  TH: 4,
  FR: 5,
  SA: 6,
};

const SUPPORTED_KEYS = new Set([
  'FREQ',
  'INTERVAL',
  'BYDAY',
  'BYMONTHDAY',
  'BYHOUR',
  'BYMINUTE',
  'COUNT',
  'UNTIL',
]);

/**
 * Resolves fixed UTC offset in minutes for the Single-DC timezone.
 * Supports `Asia/Ho_Chi_Minh` (+420), `UTC` (0), or `UTC+HH:MM` / `UTC-HH:MM`.
 */
export function resolveDcTimezoneOffsetMinutes(timezone: string): number {
  const normalized = timezone.trim();
  if (normalized === 'Asia/Ho_Chi_Minh' || normalized === 'Asia/Saigon') {
    return 7 * 60;
  }
  if (normalized === 'UTC' || normalized === 'Etc/UTC') {
    return 0;
  }
  const match = /^UTC([+-])(\d{2}):(\d{2})$/.exec(normalized);
  if (match) {
    const sign = match[1] === '+' ? 1 : -1;
    return sign * (Number(match[2]) * 60 + Number(match[3]));
  }
  throw new SchedulingValidationError(
    `Unsupported SCHEDULING_DC_TIMEZONE "${timezone}"`,
  );
}

/**
 * Strict RFC 5545 subset parser for Data Center PM schedules.
 * Rejects unsupported clauses with `SchedulingValidationError` (Rule #7).
 */
export function parseRrule(rawRrule: string): ParsedRrule {
  const trimmed = rawRrule.trim().replace(/^RRULE:/i, '');
  if (!trimmed) {
    throw new SchedulingValidationError('rrule must not be empty');
  }

  const parts = trimmed.split(';').filter((p) => p.length > 0);
  const kv = new Map<string, string>();
  for (const part of parts) {
    const eqIndex = part.indexOf('=');
    if (eqIndex <= 0 || eqIndex === part.length - 1) {
      throw new SchedulingValidationError(`Malformed RRULE clause "${part}"`);
    }
    const key = part.slice(0, eqIndex).trim().toUpperCase();
    const val = part.slice(eqIndex + 1).trim();
    if (!SUPPORTED_KEYS.has(key)) {
      throw new SchedulingValidationError(
        `Unsupported RRULE clause "${key}". Supported: FREQ, INTERVAL, BYDAY, BYMONTHDAY, BYHOUR, BYMINUTE, COUNT, UNTIL`,
      );
    }
    if (kv.has(key)) {
      throw new SchedulingValidationError(`Duplicate RRULE clause "${key}"`);
    }
    kv.set(key, val);
  }

  const freqRaw = kv.get('FREQ')?.toUpperCase();
  if (freqRaw !== 'DAILY' && freqRaw !== 'WEEKLY' && freqRaw !== 'MONTHLY') {
    throw new SchedulingValidationError(
      'RRULE FREQ must be one of DAILY, WEEKLY, MONTHLY',
    );
  }

  let interval = 1;
  const intervalRaw = kv.get('INTERVAL');
  if (intervalRaw !== undefined) {
    if (!/^\d+$/.test(intervalRaw)) {
      throw new SchedulingValidationError('RRULE INTERVAL must be an integer');
    }
    interval = Number(intervalRaw);
    if (interval < 1 || interval > 365) {
      throw new SchedulingValidationError(
        'RRULE INTERVAL must be between 1 and 365',
      );
    }
  }

  const byDay: number[] = [];
  const byDayRaw = kv.get('BYDAY');
  if (byDayRaw !== undefined) {
    for (const token of byDayRaw.split(',')) {
      const code = token.trim().toUpperCase();
      const idx = DAY_CODE_TO_INDEX[code];
      if (idx === undefined) {
        throw new SchedulingValidationError(
          `Unsupported RRULE BYDAY value "${token}"`,
        );
      }
      if (!byDay.includes(idx)) {
        byDay.push(idx);
      }
    }
    byDay.sort((a, b) => a - b);
  }

  const byMonthDay: number[] = [];
  const byMonthDayRaw = kv.get('BYMONTHDAY');
  if (byMonthDayRaw !== undefined) {
    for (const token of byMonthDayRaw.split(',')) {
      if (!/^-?\d+$/.test(token.trim())) {
        throw new SchedulingValidationError(
          `Invalid RRULE BYMONTHDAY value "${token}"`,
        );
      }
      const day = Number(token.trim());
      if (day !== -1 && (day < 1 || day > 28)) {
        throw new SchedulingValidationError(
          'RRULE BYMONTHDAY must be 1..28 or -1 (last day of month)',
        );
      }
      if (!byMonthDay.includes(day)) {
        byMonthDay.push(day);
      }
    }
    byMonthDay.sort((a, b) => a - b);
  }

  let byHour: number | null = null;
  const byHourRaw = kv.get('BYHOUR');
  if (byHourRaw !== undefined) {
    if (!/^\d+$/.test(byHourRaw)) {
      throw new SchedulingValidationError('RRULE BYHOUR must be 0..23');
    }
    byHour = Number(byHourRaw);
    if (byHour < 0 || byHour > 23) {
      throw new SchedulingValidationError('RRULE BYHOUR must be 0..23');
    }
  }

  let byMinute: number | null = null;
  const byMinuteRaw = kv.get('BYMINUTE');
  if (byMinuteRaw !== undefined) {
    if (!/^\d+$/.test(byMinuteRaw)) {
      throw new SchedulingValidationError('RRULE BYMINUTE must be 0..59');
    }
    byMinute = Number(byMinuteRaw);
    if (byMinute < 0 || byMinute > 59) {
      throw new SchedulingValidationError('RRULE BYMINUTE must be 0..59');
    }
  }

  let count: number | null = null;
  const countRaw = kv.get('COUNT');
  if (countRaw !== undefined) {
    if (!/^\d+$/.test(countRaw) || Number(countRaw) < 1) {
      throw new SchedulingValidationError(
        'RRULE COUNT must be a positive integer',
      );
    }
    count = Number(countRaw);
  }

  let untilUtc: Date | null = null;
  const untilRaw = kv.get('UNTIL');
  if (untilRaw !== undefined) {
    untilUtc = parseRruleUntil(untilRaw);
  }

  return {
    freq: freqRaw,
    interval,
    byDay,
    byMonthDay,
    byHour,
    byMinute,
    count,
    untilUtc,
  };
}

function parseRruleUntil(raw: string): Date {
  const compact = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/i.exec(
    raw.trim(),
  );
  if (compact) {
    return new Date(
      `${compact[1]}-${compact[2]}-${compact[3]}T${compact[4]}:${compact[5]}:${compact[6]}.000Z`,
    );
  }
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) {
    throw new SchedulingValidationError(`Invalid RRULE UNTIL value "${raw}"`);
  }
  return parsed;
}

/**
 * Computes the next UTC occurrence strictly after `afterUtc` in `dcTimezone`.
 * Returns `null` if `UNTIL` has passed.
 */
export function computeNextOccurrenceUtc(input: {
  readonly rrule: ParsedRrule;
  readonly afterUtc: Date;
  readonly anchorUtc: Date;
  readonly dcTimezone: string;
}): Date | null {
  const offsetMs = resolveDcTimezoneOffsetMinutes(input.dcTimezone) * 60_000;
  const anchorLocal = new Date(input.anchorUtc.getTime() + offsetMs);
  const afterLocalMs = input.afterUtc.getTime() + offsetMs;

  const targetHour = input.rrule.byHour ?? anchorLocal.getUTCHours();
  const targetMinute = input.rrule.byMinute ?? anchorLocal.getUTCMinutes();

  const startLocalDay = new Date(
    Date.UTC(
      anchorLocal.getUTCFullYear(),
      anchorLocal.getUTCMonth(),
      anchorLocal.getUTCDate(),
      0,
      0,
      0,
      0,
    ),
  );
  const afterLocalDay = new Date(
    Date.UTC(
      new Date(afterLocalMs).getUTCFullYear(),
      new Date(afterLocalMs).getUTCMonth(),
      new Date(afterLocalMs).getUTCDate(),
      0,
      0,
      0,
      0,
    ),
  );

  // Start scanning from the later of anchor day and after day (minus 1 day margin)
  const scanStartMs = Math.max(
    startLocalDay.getTime(),
    afterLocalDay.getTime() - 86_400_000,
  );

  for (let dayOffset = 0; dayOffset <= 366 * 5; dayOffset += 1) {
    const candidateDay = new Date(scanStartMs + dayOffset * 86_400_000);
    if (!matchesDay(input.rrule, startLocalDay, candidateDay)) {
      continue;
    }

    const candidateLocalMs = Date.UTC(
      candidateDay.getUTCFullYear(),
      candidateDay.getUTCMonth(),
      candidateDay.getUTCDate(),
      targetHour,
      targetMinute,
      0,
      0,
    );

    if (candidateLocalMs <= afterLocalMs) {
      continue;
    }

    const candidateUtc = new Date(candidateLocalMs - offsetMs);
    if (
      input.rrule.untilUtc &&
      candidateUtc.getTime() > input.rrule.untilUtc.getTime()
    ) {
      return null;
    }
    return candidateUtc;
  }

  return null;
}

function matchesDay(
  rule: ParsedRrule,
  anchorDay: Date,
  candidateDay: Date,
): boolean {
  const daysSinceAnchor = Math.round(
    (candidateDay.getTime() - anchorDay.getTime()) / 86_400_000,
  );
  if (daysSinceAnchor < 0) {
    return false;
  }

  if (rule.freq === 'DAILY') {
    if (daysSinceAnchor % rule.interval !== 0) {
      return false;
    }
    if (
      rule.byDay.length > 0 &&
      !rule.byDay.includes(candidateDay.getUTCDay())
    ) {
      return false;
    }
    return true;
  }

  if (rule.freq === 'WEEKLY') {
    const anchorWeekStart =
      anchorDay.getTime() - anchorDay.getUTCDay() * 86_400_000;
    const candWeekStart =
      candidateDay.getTime() - candidateDay.getUTCDay() * 86_400_000;
    const weeksDiff = Math.round(
      (candWeekStart - anchorWeekStart) / (7 * 86_400_000),
    );
    if (weeksDiff < 0 || weeksDiff % rule.interval !== 0) {
      return false;
    }
    const allowedDays =
      rule.byDay.length > 0 ? rule.byDay : [anchorDay.getUTCDay()];
    return allowedDays.includes(candidateDay.getUTCDay());
  }

  // MONTHLY
  const monthsDiff =
    (candidateDay.getUTCFullYear() - anchorDay.getUTCFullYear()) * 12 +
    (candidateDay.getUTCMonth() - anchorDay.getUTCMonth());
  if (monthsDiff < 0 || monthsDiff % rule.interval !== 0) {
    return false;
  }

  const lastDayOfMonth = new Date(
    Date.UTC(candidateDay.getUTCFullYear(), candidateDay.getUTCMonth() + 1, 0),
  ).getUTCDate();

  const allowedMonthDays =
    rule.byMonthDay.length > 0
      ? rule.byMonthDay.map((d) => (d === -1 ? lastDayOfMonth : d))
      : [Math.min(anchorDay.getUTCDate(), lastDayOfMonth)];

  return allowedMonthDays.includes(candidateDay.getUTCDate());
}
