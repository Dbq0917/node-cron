import { DateTime } from 'luxon';

import {
	CronExpression,
	CronNextRunCalculator,
	CronTime,
	parseCronFields
} from '../src';
import type { CronNextRunPlanner } from '../src';
import { CronError } from '../src/errors';

describe('CronExpression', () => {
	it('can be constructed from a single expression string without timezone params', () => {
		const expression = new CronExpression('0 */10 * * * *');

		expect(expression.second).toEqual({ 0: true });
		expect(Object.keys(expression.minute)).toEqual([
			'0',
			'10',
			'20',
			'30',
			'40',
			'50'
		]);
		expect(Object.keys(expression.hour)).toHaveLength(24);
	});

	it('parses the 5-field standard syntax with the default second', () => {
		const short = new CronExpression('8 8 8 8 5');
		const extended = new CronExpression('0 8 8 8 8 5');

		expect(short.toJSON()).toEqual(extended.toJSON());
		expect(short.toString()).toBe('0 8 8 8 8 5');
	});

	it('resolves presets and aliases through the parser', () => {
		expect(new CronExpression('@weekdays').toString()).toBe(
			'0 0 0 * * 1,2,3,4,5'
		);
		expect(new CronExpression('* * * * jan,feb mon,tue').toJSON()).toEqual([
			'*',
			'*',
			'*',
			'*',
			'1,2',
			'1,2'
		]);
	});

	it('renders the canonical field structure via toJSON and toString', () => {
		expect(new CronExpression('0 0 0 1 1 *').toJSON()).toEqual([
			'0',
			'0',
			'0',
			'1',
			'1',
			'*'
		]);
		expect(new CronExpression('@weekends').toString()).toBe('0 0 0 * * 0,6');
	});

	it('decides wall-clock matches with no scheduling context', () => {
		const weekdaysNoon = new CronExpression('0 0 12 * * 1-5');
		const mondayNoon = DateTime.fromObject({
			year: 2025,
			month: 1,
			day: 6,
			hour: 12,
			minute: 0,
			second: 0
		});
		const sundayNoon = DateTime.fromObject({
			year: 2025,
			month: 1,
			day: 5,
			hour: 12,
			minute: 0,
			second: 0
		});

		expect(weekdaysNoon.matches(mondayNoon)).toBe(true);
		expect(weekdaysNoon.matches(sundayNoon)).toBe(false);
		expect(weekdaysNoon.matchesMinute(mondayNoon)).toBe(true);
		expect(weekdaysNoon.matches(mondayNoon.set({ second: 1 }))).toBe(false);
	});

	it('matches day-of-month and day-of-week with the documented OR rule', () => {
		const domOrDow = new CronExpression('0 8 1 * 4');
		// 2019-04-25 is a Thursday and not the 1st -> matches via day of week
		expect(domOrDow.matches(DateTime.fromISO('2019-04-25T08:00:00'))).toBe(
			true
		);
		// 2019-04-01 is the 1st and a Monday -> matches via day of month
		expect(domOrDow.matches(DateTime.fromISO('2019-04-01T08:00:00'))).toBe(
			true
		);
		// 2019-04-02 is neither the 1st nor a Thursday
		expect(domOrDow.matches(DateTime.fromISO('2019-04-02T08:00:00'))).toBe(
			false
		);
	});
});

describe('parseCronFields error parity', () => {
	const invalidExpressions: Array<[string, string]> = [
		['* * * *', 'Too few fields'],
		['* * * * * * *', 'Too many fields'],
		['60 * * * * *', 'Field value (60) is out of range'],
		['* * * * 8', 'Field value (8) is out of range'],
		['* * * * 0*', 'Field (0*) has an invalid wildcard expression'],
		['* * * 1/0 * *', 'Field (dayOfMonth) has a step of zero'],
		['* 2-1 * * * *', 'Field (minute) has an invalid range'],
		['* * * * jar *', 'Unknown alias: jar']
	];

	it.each(invalidExpressions)(
		'keeps the constructor error for %j',
		(expression, message) => {
			expect(() => parseCronFields(expression)).toThrow(CronError);
			expect(() => parseCronFields(expression)).toThrow(message);
			expect(() => new CronTime(expression)).toThrow(CronError);
			expect(() => new CronTime(expression)).toThrow(message);
			expect(() => new CronExpression(expression)).toThrow(message);
		}
	);

	it('rejects non-string sources with the same TypeError as the historical parser', () => {
		expect(() => parseCronFields({} as unknown as string)).toThrow(TypeError);
		expect(() => new CronTime({} as unknown as string)).toThrow(TypeError);
	});
});

describe('CronNextRunCalculator', () => {
	it('computes the next run directly from a CronExpression', () => {
		const calculator = new CronNextRunCalculator();
		const expression = new CronExpression('0 */10 * * * *');

		const next = calculator.getNextDateFrom(
			expression,
			new Date('2018-08-10T02:19:59.999Z'),
			'UTC'
		);

		expect(next.toISO()).toBe('2018-08-10T02:20:00.000Z');
	});

	it('handles the Europe/Paris spring-forward jump without CronTime or a job', () => {
		const calculator = new CronNextRunCalculator();
		const expression = new CronExpression('20 4 * * *');
		const start = DateTime.fromISO('2025-03-30T01:59', {
			zone: 'Europe/Paris'
		});

		const next = calculator.getNextDateFrom(expression, start, 'Europe/Paris');

		expect(next.toString()).toEqual(
			DateTime.fromISO('2025-03-30T04:20', {
				zone: 'Europe/Paris'
			}).toString()
		);
	});

	it('advances a chained every-15-minute schedule in UTC', () => {
		const calculator = new CronNextRunCalculator();
		const expression = new CronExpression('*/15 * * * *');
		let current: DateTime = DateTime.fromMillis(Date.UTC(2016, 6, 3, 0, 0));

		for (let i = 0; i < 5; i++) {
			current = calculator.getNextDateFrom(expression, current, 'UTC');
			expect(current.valueOf()).toBe(
				DateTime.fromMillis(
					Date.UTC(2016, 6, 3, 0, 0) + (i + 1) * 15 * 60000
				).valueOf()
			);
		}
	});

	it('throws the historical invalid-date error for an invalid start date', () => {
		const calculator = new CronNextRunCalculator();
		expect(() =>
			calculator.getNextDateFrom(
				new CronExpression('0 0 * * * *'),
				new Date('My invalid date string')
			)
		).toThrow('ERROR: You specified an invalid date.');
	});
});

describe('CronTime facade composition', () => {
	const expressions = [
		'* * * * * *',
		'0 */10 * * * *',
		'0 0 9 * * *',
		'0 8 1 * 4',
		'@yearly',
		'*/30 * * * *'
	];

	it.each(expressions)(
		'keeps CronTime.toJSON/toString identical to CronExpression for %j',
		expression => {
			const cronTime = new CronTime(expression);
			const standalone = new CronExpression(expression);

			expect(cronTime.toJSON()).toEqual(standalone.toJSON());
			expect(cronTime.toString()).toBe(standalone.toString());
		}
	);

	it('allows replacing the next-run planner while keeping parsing and text output', () => {
		const fixedNext = DateTime.utc(2030, 0, 1, 0, 0);
		const planner: CronNextRunPlanner = {
			getNextDateFrom: jest.fn(() => fixedNext)
		};
		const cronTime = new CronTime(
			'0 */10 * * * *',
			undefined,
			undefined,
			planner
		);
		const start = DateTime.utc(2025, 5, 15, 12, 0);

		const result = cronTime.getNextDateFrom(start, 'UTC');

		expect(result).toBe(fixedNext);
		expect(planner.getNextDateFrom).toHaveBeenCalledTimes(1);
		const call = (planner.getNextDateFrom as jest.Mock).mock.calls[0] as [
			CronExpression,
			DateTime,
			string,
			string
		];
		expect(call[0]).toBeInstanceOf(CronExpression);
		expect(call[1]).toBe(start);
		expect(call[2]).toBe('UTC');
		expect(call[3]).toBe('0 */10 * * * *');
		expect(cronTime.toString()).toBe('0 0,10,20,30,40,50 * * * *');
		expect(cronTime.toJSON()).toEqual([
			'0',
			'0,10,20,30,40,50',
			'*',
			'*',
			'*',
			'*'
		]);
	});

	it('uses the default calculator when no planner is injected', () => {
		const cronTime = new CronTime('*/1 * * * *', null, null);
		const next = cronTime.getNextDateFrom(
			DateTime.fromMillis(Date.UTC(2025, 0, 1, 0, 0)),
			'UTC'
		);
		expect(next.toISO()).toBe('2025-01-01T00:01:00.000Z');
	});
});
