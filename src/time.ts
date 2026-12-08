import { DateTime } from 'luxon';

import { CronExpression } from './cron/expression';
import { CronNextRunCalculator, CronNextRunPlanner } from './cron/next-run';
import { CustomDateTime, CustomZone } from './cron/types';
import { assertExclusiveTimeZoneAndUtcOffset, CronError } from './errors';
import { CronJobParams } from './types/cron.types';

/**
 * public facade for a scheduled time.
 *
 * Historical `CronTime` combined four concerns in one 600-line class; they are
 * now split into replaceable pieces:
 *
 * - parsing and field validation: `parseCronFields` / `CronExpression`;
 * - wall-clock matching and canonical text rendering: `CronExpression`;
 * - advancing to the next run (including DST transitions):
 *   `CronNextRunCalculator` behind the `CronNextRunPlanner` contract.
 *
 * This class keeps the original constructor signature, thrown errors and
 * serialized field structure unchanged. The next-run strategy can be swapped
 * through the optional fourth constructor argument without touching the
 * parsing or serialization code.
 */
export class CronTime {
	source: string | DateTime;
	timeZone?: string;
	utcOffset?: number;
	realDate = false;

	private readonly expression: CronExpression;
	private readonly planner: CronNextRunPlanner;

	constructor(
		source: CronJobParams['cronTime'],
		timeZone?: CronJobParams['timeZone'],
		utcOffset?: CronJobParams['utcOffset'],
		planner?: CronNextRunPlanner
	) {
		// runtime check for JS users
		assertExclusiveTimeZoneAndUtcOffset(timeZone, utcOffset);

		if (timeZone) {
			const dt = DateTime.fromObject({}, { zone: timeZone });
			if (!dt.isValid) {
				throw new CronError('Invalid timezone.');
			}

			this.timeZone = timeZone;
		}

		if (utcOffset != null) {
			this.utcOffset = utcOffset;
		}

		if (timeZone == null && utcOffset == null) {
			const systemTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
			this.timeZone = systemTimezone;
		}

		this.planner = planner ?? new CronNextRunCalculator();

		if (source instanceof Date || source instanceof DateTime) {
			this.source =
				source instanceof Date ? DateTime.fromJSDate(source) : source;
			this.realDate = true;
			// one-off Date/DateTime sources carry no parsed fields; an empty
			// expression preserves the historical getNextDateFrom behaviour
			this.expression = CronExpression.empty();
		} else {
			this.source = source;
			this.expression = CronExpression.parse(source);
		}
	}

	static validateCronExpression(cronExpression: string): {
		valid: boolean;
		error?: CronError;
	} {
		try {
			new CronTime(cronExpression);
			return {
				valid: true
			};
		} catch (error: any) {
			return {
				valid: false,
				error
			};
		}
	}

	/**
	 * calculate the "next" scheduled time
	 */
	sendAt(): DateTime;
	sendAt(i: number): DateTime[];
	sendAt(i?: number): DateTime | DateTime[] {
		let date =
			this.realDate && this.source instanceof DateTime
				? this.source
				: DateTime.utc();

		if (this.timeZone) {
			date = date.setZone(this.timeZone);
		}

		if (this.utcOffset !== undefined) {
			const sign = this.utcOffset < 0 ? '-' : '+';

			const offsetHours = Math.trunc(this.utcOffset / 60);
			const offsetHoursStr = String(Math.abs(offsetHours)).padStart(2, '0');

			const offsetMins = Math.abs(this.utcOffset - offsetHours * 60);
			const offsetMinsStr = String(offsetMins).padStart(2, '0');

			const utcZone = `UTC${sign}${offsetHoursStr}:${offsetMinsStr}`;

			date = date.setZone(utcZone);

			if (!date.isValid) {
				throw new CronError('ERROR: You specified an invalid UTC offset.');
			}
		}

		if (this.realDate) {
			if (DateTime.local() > date) {
				throw new CronError('WARNING: Date in past. Will never be fired.');
			}

			return date;
		}

		if (i === undefined || isNaN(i) || i < 0) {
			const nextDate = this.getNextDateFrom(date);
			// just get the next scheduled time
			return nextDate;
		} else {
			// return the next schedule times
			const dates: DateTime[] = [];
			for (; i > 0; i--) {
				date = this.getNextDateFrom(date);
				dates.push(date);
			}

			return dates;
		}
	}

	/**
	 * get the number of milliseconds in the future at which to fire our callbacks.
	 *
	 * Can return a negative value when `sendAt` took too long to execute.
	 * This is then handled in `CronJob` to execute the job immediately or skip
	 * this execution based on the `threshold` option.
	 *
	 * We could instead call DateTime.local before `sendAt` to get the current time, but
	 * then the calculated timeout would be offset by the time it takes to execute `sendAt`.
	 *
	 * As such it is better to handle negative timeouts by executing the job immediately.
	 */
	getTimeout() {
		return this.sendAt().toMillis() - DateTime.local().toMillis();
	}

	/**
	 * writes out a cron string
	 */
	toString() {
		return this.expression.toString();
	}

	/**
	 * json representation of the parsed cron syntax.
	 */
	toJSON() {
		return this.expression.toJSON();
	}

	/**
	 * get next date matching the specified cron time.
	 *
	 * Delegates to the configured {@link CronNextRunPlanner}; the default
	 * implementation is {@link CronNextRunCalculator}.
	 */
	getNextDateFrom(
		start: Date | CustomDateTime,
		timeZone?: string | CustomZone
	): DateTime {
		return this.planner.getNextDateFrom(
			this.expression,
			start,
			timeZone,
			this.source
		);
	}
}
