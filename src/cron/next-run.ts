import { DateTime } from 'luxon';

import { CronError } from '../errors';
import { CronExpression } from './expression';
import { NextRunStart, NextRunTimeZone } from './types';

/**
 * strategy for advancing a parsed cron expression to the next matching instant.
 *
 * `CronTime` depends on this contract rather than on the concrete calculator,
 * so the next-run/DST segment can be replaced without touching parsing,
 * matching or serialization.
 */
export interface CronNextRunPlanner {
	getNextDateFrom(
		expression: CronExpression,
		start: NextRunStart,
		timeZone?: NextRunTimeZone,
		sourceLabel?: string | DateTime
	): DateTime;
}

/**
 * default next-run calculator.
 *
 * The algorithm walks wall-clock fields in a UTC clone (as if no time zones
 * existed) and only re-attaches the real zone for the Daylight Saving Time
 * correction pass.
 */
export class CronNextRunCalculator implements CronNextRunPlanner {
	/**
	 * get next date matching the specified cron expression.
	 *
	 * Algorithm:
	 * - Start with a start date and a parsed CronExpression.
	 * - Within the loop:
	 *   - If we can't find an execution time within 8 years, throw an exception.
	 *   - Find the next month to run at.
	 *   - Find the next day of the month to run at.
	 *   - Find the next day of the week to run at.
	 *   - Find the next hour to run at.
	 *   - Find the next minute to run at.
	 *   - Find the next second to run at.
	 *   - Check that the chosen time does not equal the current execution.
	 * - Return the selected date object.
	 */
	getNextDateFrom(
		expression: CronExpression,
		start: NextRunStart,
		timeZone?: NextRunTimeZone,
		sourceLabel?: string | DateTime
	): DateTime {
		if (start instanceof Date) {
			start = DateTime.fromJSDate(start);
		}
		if (timeZone) {
			start = start.setZone(timeZone);
		} else {
			timeZone = start.zone.zoneName ?? start.zone.fixed;
		}
		// make a clone in UTC so we can manipulate it as if there were no time zones
		let date = DateTime.fromFormat(
			`${start.year}-${start.month}-${start.day} ${start.hour}:${start.minute}:${start.second}`,
			'yyyy-M-d H:m:s',
			{
				zone: 'UTC'
			}
		);
		const firstDate = date.toMillis();
		if (date.millisecond > 0) {
			date = date.set({ millisecond: 0, second: date.second + 1 });
		}

		if (!date.isValid) {
			throw new CronError('ERROR: You specified an invalid date.');
		}

		/**
		 * maximum match interval is 8 years:
		 * crontab has '* * 29 2 *' and we are on 1 March 2096:
		 * next matching time will be 29 February 2104
		 * source: https://github.com/cronie-crond/cronie/blob/0d669551680f733a4bdd6bab082a0b3d6d7f089c/src/cronnext.c#L401-L403
		 */
		const maxMatch = DateTime.now().plus({ years: 8 });
		// determine next date
		// eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
		while (true) {
			// hard stop if the current date is after the maximum match interval
			if (date > maxMatch) {
				throw new CronError(
					`Something went wrong. No execution date was found in the next 8 years.
							Please provide the following string if you would like to help debug:
							Time Zone: ${timeZone?.toString() ?? '""'} - Cron String: ${
								sourceLabel?.toString() ?? ''
							} - UTC offset: ${date.offset} - current Date: ${DateTime.local().toString()}`
				);
			}

			if (
				!(date.month in expression.month) &&
				Object.keys(expression.month).length !== 12
			) {
				date = date.plus({ month: 1 });
				date = date.set({ day: 1, hour: 0, minute: 0, second: 0 });

				continue;
			}

			if (!expression.matchesDay(date)) {
				date = date.plus({ days: 1 });
				date = date.set({ hour: 0, minute: 0, second: 0 });

				continue;
			}

			if (
				!(date.hour in expression.hour) &&
				Object.keys(expression.hour).length !== 24
			) {
				// only allow the hour to be 24 if a day hasn't passed yet since we started calculating the new time
				// otherwise we'll be changing the day here even though we already determined the correct day

				date = date.plus({ hour: 1 });
				date = date.set({ minute: 0, second: 0 });

				continue;
			}

			if (
				!(date.minute in expression.minute) &&
				Object.keys(expression.minute).length !== 60
			) {
				date = date.plus({ minute: 1 });
				date = date.set({ second: 0 });

				continue;
			}

			// respond to the previous date being checked by advancing a second
			// just like when we advance seconds normally
			if (
				date.toMillis() === firstDate ||
				(!(date.second in expression.second) &&
					Object.keys(expression.second).length !== 60)
			) {
				date = date.plus({ second: 1 });

				continue;
			}

			break;
		}

		// handle cases where time jumps forward due to Daylight Savings

		const expectedHour = date.hour;
		const expectedMinute = date.minute;

		date = DateTime.fromFormat(
			`${date.year}-${date.month}-${date.day} ${date.hour}:${date.minute}:${date.second}`,
			'yyyy-M-d H:m:s',
			{
				zone: timeZone
			}
		);
		// january falls inside daylight saving time in the southern hemisphere,
		// so the offset outside daylight saving time is the smaller of the
		// january and july offsets
		const januaryReferenceDate = DateTime.fromFormat(
			`${date.year}-1-1 0:0:0`,
			'yyyy-M-d H:m:s',
			{ zone: timeZone }
		);
		const julyReferenceDate = DateTime.fromFormat(
			`${date.year}-7-1 0:0:0`,
			'yyyy-M-d H:m:s',
			{ zone: timeZone }
		);
		const nonDSTReferenceDate =
			januaryReferenceDate.offset <= julyReferenceDate.offset
				? januaryReferenceDate
				: julyReferenceDate;

		// if the hour or minute is different from expected and
		// if date we assume to not be under daylight savings has a different offset
		// rewind until just after the offset
		if (
			(expectedHour !== date.hour || expectedMinute !== date.minute) &&
			nonDSTReferenceDate.offset !== date.offset
		) {
			while (date.minus({ minute: 1 }).offset !== nonDSTReferenceDate.offset) {
				date = date.minus({ minute: 1 });
			}
			return date;
		}

		// handle cases where time jumps back due to Daylight Savings (ambiguous times)

		// equal wall-clock fields can also coincide across a forward jump,
		// where no time repeats, so a jump back additionally requires an
		// offset decrease in the preceding hours
		// daylight savings jumps are either 60 or 30 minutes
		const hourTestDate = date.minus({ hour: 1 });
		const twoHourTestDate = date.minus({ hour: 2 });
		// if the previous hour is the same as this hour we are in an ambiguous time
		// jump back to the earlier hour as long as it's not in the past
		if (
			(hourTestDate.hour === date.hour ||
				twoHourTestDate.hour === hourTestDate.hour) &&
			(hourTestDate.offset > date.offset ||
				twoHourTestDate.offset > hourTestDate.offset) &&
			hourTestDate > start
		) {
			date = this._firstMatchBetween(expression, hourTestDate, date) ?? date;
		}
		// similar for half hour jumps
		const halfHourTestDate = date.minus({ minute: 30 });
		if (
			(halfHourTestDate.minute === date.minute ||
				hourTestDate.minute === halfHourTestDate.minute) &&
			(halfHourTestDate.offset > date.offset ||
				hourTestDate.offset > halfHourTestDate.offset) &&
			halfHourTestDate > start
		) {
			date =
				this._firstMatchBetween(expression, halfHourTestDate, date) ?? date;
		}

		return date;
	}

	/**
	 * first date in [from, to) whose wall-clock fields satisfy the cron expression
	 */
	private _firstMatchBetween<T extends DateTime>(
		expression: CronExpression,
		from: T,
		to: DateTime
	) {
		let date = from;
		while (date < to) {
			if (expression.matches(date)) {
				return date;
			}

			// a minute that does not match has no matching second either
			date = expression.matchesMinute(date)
				? date.plus({ second: 1 })
				: date.plus({ minute: 1 }).startOf('minute');
		}

		return null;
	}
}
