import { TimeMatcher } from './time-matcher';
import validate from '../pattern/validation/pattern-validation';

const UTC = 'Etc/UTC';
const YEAR_START = new Date('2025-12-31T23:59:59Z');
const YEAR_END = new Date('2027-01-01T00:00:00Z');

function collectYear(pattern: string): string[] {
  const matcher = new TimeMatcher(pattern, UTC);
  let cursor = YEAR_START;
  const dates: string[] = [];

  while (cursor.getTime() < YEAR_END.getTime()) {
    const next = matcher.getNextMatch(cursor);
    if (next.getTime() >= YEAR_END.getTime()) break;
    dates.push(next.toISOString().slice(0, 10));
    cursor = next;
  }

  return dates;
}

function utcWeekday(date: string): number {
  return new Date(`${date}T00:00:00Z`).getUTCDay();
}

function monthDayDates(year: number, day: number): string[] {
  return Array.from({ length: 12 }, (_, month) =>
    `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
  );
}

describe('day-of-month and day-of-week combination', () => {
  it('unions the 13th with every Friday across 2026 (61 occurrences)', () => {
    const dates = collectYear('0 0 13 * 5');

    expect(dates).toHaveLength(61);
    expect(new Set(dates).size).toBe(61);
    expect(dates[0]).toBe('2026-01-02');
    expect(dates.at(-1)).toBe('2026-12-25');

    expect(dates.filter((date) => date.endsWith('-13'))).toEqual(monthDayDates(2026, 13));
    expect(dates.filter((date) => utcWeekday(date) === 5)).toHaveLength(52);
    expect(
      dates.filter((date) => date.endsWith('-13') && utcWeekday(date) === 5),
    ).toEqual(['2026-02-13', '2026-03-13', '2026-11-13']);
  });

  it('unions the 1st with every Monday across 2026 (63 occurrences)', () => {
    const dates = collectYear('0 0 1 * 1');

    expect(dates).toHaveLength(63);
    expect(new Set(dates).size).toBe(63);
    expect(dates[0]).toBe('2026-01-01');
    expect(dates.at(-1)).toBe('2026-12-28');

    expect(dates.filter((date) => date.endsWith('-01'))).toEqual(monthDayDates(2026, 1));
    expect(dates.filter((date) => utcWeekday(date) === 1)).toHaveLength(52);
    expect(
      dates.filter((date) => date.endsWith('-01') && utcWeekday(date) === 1),
    ).toEqual(['2026-06-01']);
  });

  it('keeps day-of-month-only schedules unchanged', () => {
    expect(collectYear('0 0 0 13 * *')).toEqual(monthDayDates(2026, 13));
  });

  it('keeps weekday-only schedules unchanged', () => {
    const fridays = collectYear('0 0 0 * * 5');

    expect(fridays).toHaveLength(52);
    expect(fridays[0]).toBe('2026-01-02');
    expect(fridays.at(-1)).toBe('2026-12-25');
    expect(fridays.every((date) => utcWeekday(date) === 5)).toBe(true);
  });

  it('treats question-mark fields as open-ended wildcards', () => {
    const base = new Date('2026-06-01T00:00:00Z');

    expect(new TimeMatcher('0 0 0 13 * ?', UTC).getNextMatch(base).toISOString())
      .toBe(new TimeMatcher('0 0 0 13 * *', UTC).getNextMatch(base).toISOString());
    expect(new TimeMatcher('0 0 0 ? * 1', UTC).getNextMatch(base).toISOString())
      .toBe(new TimeMatcher('0 0 0 * * 1', UTC).getNextMatch(base).toISOString());
  });

  it('does not let redundant full-domain entries switch a single-field schedule to union', () => {
    const mondays = collectYear('0 0 0 *,L * 1');

    expect(mondays).toHaveLength(52);
    expect(mondays.every((date) => utcWeekday(date) === 1)).toBe(true);
  });

  it('treats explicit full numeric ranges as the complete calendar domain', () => {
    const daily = collectYear('0 0 0 1-31 * 0-6');

    expect(daily).toHaveLength(365);
    expect(daily[0]).toBe('2026-01-01');
    expect(daily.at(-1)).toBe('2026-12-31');
  });

  it('rejects a nonexistent Feb 31 combination instead of searching or shifting it', () => {
    expect(() => validate('0 0 31 2 *')).toThrow(
      /31 2 is an impossible day of month for the given month/,
    );

    const start = Date.now();
    expect(() =>
      new TimeMatcher('0 0 31 2 *', UTC).getNextMatch(new Date('2026-01-01T00:00:00Z')),
    ).toThrow('Could not find next matching date within reasonable time range');
    expect(Date.now() - start).toBeLessThan(250);
  });
});
