import { DateTime } from 'luxon';

import { CONSTRAINTS, TIME_UNITS, TIME_UNITS_MAP } from '../constants';
import { TimeUnit } from '../types/cron.types';
import { CronFields, createCronFields, parseCronFields } from './parser';

/**
 * a parsed cron expression: the six field selection records plus the two
 * responsibilities that only depend on those records:
 *
 * - deciding whether a wall-clock {@link DateTime} matches the expression;
 * - rendering the fields back to the canonical cron text (`toJSON`/`toString`).
 *
 * It has no time-zone or scheduling state, so it can be constructed and
 * tested from a single expression string. The next-run advancement algorithm
 * lives in {@link CronNextRunCalculator} and is replaceable independently.
 */
export class CronExpression implements CronFields {
	readonly second: CronFields['second'];
	readonly minute: CronFields['minute'];
	readonly hour: CronFields['hour'];
	readonly dayOfMonth: CronFields['dayOfMonth'];
	readonly month: CronFields['month'];
	readonly dayOfWeek: CronFields['dayOfWeek'];

	constructor(source: string) {
		const fields = parseCronFields(source);
		this.second = fields.second;
		this.minute = fields.minute;
		this.hour = fields.hour;
		this.dayOfMonth = fields.dayOfMonth;
		this.month = fields.month;
		this.dayOfWeek = fields.dayOfWeek;
	}

	/**
	 * parse a cron expression into a reusable value object.
	 */
	static parse(source: string): CronExpression {
		return new CronExpression(source);
	}

	/**
	 * an expression with no selected fields. Used to preserve the historical
	 * behavior of `getNextDateFrom` on one-off `Date`/`DateTime` sources.
	 */
	static empty(): CronExpression {
		return Object.assign(
			Object.create(CronExpression.prototype) as CronExpression,
			createCronFields()
		);
	}

	private _getWeekDay(date: DateTime) {
		return date.weekday === 7 ? 0 : date.weekday;
	}

	/**
	 * day of month and day of week are combined with OR when both are restricted
	 */
	matchesDay(date: DateTime) {
		return !(
			(!(date.day in this.dayOfMonth) &&
				Object.keys(this.dayOfMonth).length !== 31 &&
				!(
					this._getWeekDay(date) in this.dayOfWeek &&
					Object.keys(this.dayOfWeek).length !== 7
				)) ||
			(!(this._getWeekDay(date) in this.dayOfWeek) &&
				Object.keys(this.dayOfWeek).length !== 7 &&
				!(
					date.day in this.dayOfMonth &&
					Object.keys(this.dayOfMonth).length !== 31
				))
		);
	}

	/**
	 * whether the wall-clock fields of a date satisfy the cron expression
	 */
	matches(date: DateTime) {
		return this.matchesMinute(date) && date.second in this.second;
	}

	/**
	 * same as {@link matches}, ignoring seconds
	 */
	matchesMinute(date: DateTime) {
		return (
			date.month in this.month &&
			this.matchesDay(date) &&
			date.hour in this.hour &&
			date.minute in this.minute
		);
	}

	/**
	 * wildcard, or all params in array (for to string)
	 */
	private _wcOrAll(unit: TimeUnit) {
		if (this._hasAll(unit)) {
			return '*';
		}

		const all = [];
		for (const time in this[unit]) {
			all.push(time);
		}

		return all.join(',');
	}

	private _hasAll(unit: TimeUnit) {
		const constraints = CONSTRAINTS[unit];
		const low = constraints[0];
		const high =
			unit === TIME_UNITS_MAP.DAY_OF_WEEK ? constraints[1] - 1 : constraints[1];

		for (let i = low, n = high; i < n; i++) {
			if (!(i in this[unit])) {
				return false;
			}
		}

		return true;
	}

	/**
	 * json representation of the parsed cron syntax.
	 */
	toJSON(): string[] {
		return TIME_UNITS.map(unit => {
			return this._wcOrAll(unit);
		});
	}

	/**
	 * writes out a cron string
	 */
	toString() {
		return this.toJSON().join(' ');
	}
}
