import { matchesDayOfMonth, type DayOfMonthField } from './day-of-month';
import { matchesDayOfWeek, type DayOfWeekField } from './day-of-week';

export type DayFieldCombination = 'intersection' | 'union';

const MONTH_DAY_NUMBERS = Array.from({ length: 31 }, (_, index) => index + 1);
const WEEKDAY_NUMBERS = [0, 1, 2, 3, 4, 5, 6];

function includesAllNumbers(field: (number | string)[], required: number[]): boolean {
  const present = new Set<number>();
  for (const value of field) {
    if (typeof value === 'number') present.add(value);
  }
  return required.every((value) => present.has(value));
}

/**
 * Selects how the two calendar-day fields combine.
 *
 * Standard cron uses union only when both day fields impose a real restriction.
 * A field expanded from `*` or `?` contains its complete numeric domain and is
 * therefore open-ended; combining it with the other field by intersection is
 * observably identical to using the restricted field alone. Detecting the
 * expanded domain (rather than the original `*` token) also keeps redundant
 * entries such as `*,L` or `0-6,5L` from changing the result.
 */
export function resolveDayFieldCombination(
  dayOfMonth: DayOfMonthField,
  dayOfWeek: DayOfWeekField,
): DayFieldCombination {
  const monthDayIsOpenEnded = includesAllNumbers(dayOfMonth, MONTH_DAY_NUMBERS);
  const weekdayIsOpenEnded = includesAllNumbers(dayOfWeek, WEEKDAY_NUMBERS);
  return monthDayIsOpenEnded || weekdayIsOpenEnded ? 'intersection' : 'union';
}

export function matchesCombinedCalendarDay(
  combination: DayFieldCombination,
  dayOfMonthField: DayOfMonthField,
  year: number,
  month: number,
  day: number,
  dayOfWeekField: DayOfWeekField,
  weekday: number,
): boolean {
  const monthDayMatches = () => matchesDayOfMonth(dayOfMonthField, year, month, day);
  const weekdayMatches = () => matchesDayOfWeek(dayOfWeekField, year, month, day, weekday);

  return combination === 'union'
    ? monthDayMatches() || weekdayMatches()
    : monthDayMatches() && weekdayMatches();
}
