import {
	ALIASES,
	CONSTRAINTS,
	PARSE_DEFAULTS,
	PRESETS,
	RE_RANGE,
	RE_WILDCARDS,
	TIME_UNITS,
	TIME_UNITS_LEN
} from '../constants';
import { CronError } from '../errors';
import { Ranges, TimeUnit, TimeUnitField } from '../types/cron.types';

/**
 * the six parsed cron field sets, keyed by {@link TIME_UNITS}.
 *
 * Each record maps every selected value to `true`; day-of-week `7` is merged
 * into `0` (Sunday) so the runtime only works with `0-6`.
 */
export interface CronFields {
	second: TimeUnitField<'second'>;
	minute: TimeUnitField<'minute'>;
	hour: TimeUnitField<'hour'>;
	dayOfMonth: TimeUnitField<'dayOfMonth'>;
	month: TimeUnitField<'month'>;
	dayOfWeek: TimeUnitField<'dayOfWeek'>;
}

export function createCronFields(): CronFields {
	return {
		second: {},
		minute: {},
		hour: {},
		dayOfMonth: {},
		month: {},
		dayOfWeek: {}
	};
}

/**
 * parse a cron syntax string into the six field sets used for matching and
 * next-run calculation.
 *
 * Throws the same {@link CronError} instances/messages as the historical
 * `CronTime` parser so constructor callers observe identical failures.
 */
export function parseCronFields(source: string): CronFields {
	const fields = createCronFields();
	parseSource(source, fields);
	return fields;
}

/**
 * parse the cron syntax into field selection records.
 *
 * Algorithm:
 * - Replace preset
 * - Replace aliases in the source.
 * - Trim string and split for processing.
 * - Loop over split options (second -> day of week):
 *   - Get the value (or default) in the current position.
 *   - Parse the value.
 */
function parseSource(source: string, fields: CronFields): void {
	source = source.toLowerCase();

	if (Object.keys(PRESETS).includes(source)) {
		source = PRESETS[source as keyof typeof PRESETS];
	}

	source = source.replace(/[a-z]{1,3}/gi, (alias: string) => {
		if (Object.keys(ALIASES).includes(alias)) {
			return ALIASES[alias as keyof typeof ALIASES].toString();
		}

		throw new CronError(`Unknown alias: ${alias}`);
	});

	const units = source.trim().split(/\s+/);

	// seconds are optional
	if (units.length < TIME_UNITS_LEN - 1) {
		throw new CronError('Too few fields');
	}

	if (units.length > TIME_UNITS_LEN) {
		throw new CronError('Too many fields');
	}

	const unitsLen = units.length;
	for (const unit of TIME_UNITS) {
		const i = TIME_UNITS.indexOf(unit);
		// if the split source string doesn't contain all digits,
		// assume defaults for first n missing digits.
		// this adds support for 5-digit standard cron syntax
		const cur = units[i - (TIME_UNITS_LEN - unitsLen)] ?? PARSE_DEFAULTS[unit];
		parseField(fields, cur, unit);
	}
}

/**
 * parse an individual field from the cron syntax provided.
 *
 * Algorithm:
 * - Split field by commas and check for wildcards to ensure proper user.
 * - Replace wildcard values with <low>-<high> boundaries.
 * - Split field by commas and then iterate over ranges inside field.
 *   - If range matches pattern then map over matches using replace (to parse the range by the regex pattern)
 *   - Starting with the lower bounds of the range iterate by step up to the upper bounds and toggle the field value flag on.
 */
function parseField(fields: CronFields, value: string, unit: TimeUnit): void {
	const typeObj = fields[unit] as TimeUnitField<typeof unit>;
	let pointer: Ranges[typeof unit];

	const constraints = CONSTRAINTS[unit];
	const low = constraints[0];
	const high = constraints[1];

	const fieldParts = value.split(',');
	fieldParts.forEach(field => {
		const wildcardIndex = field.indexOf('*');
		if (wildcardIndex !== -1 && wildcardIndex !== 0) {
			throw new CronError(
				`Field (${field}) has an invalid wildcard expression`
			);
		}
	});

	// "*" is a shortcut to [low-high] range for the field
	value = value.replace(RE_WILDCARDS, `${low}-${high}`);

	// commas separate information, so split based on those
	const allRanges = value.split(',');

	for (const range of allRanges) {
		const match = [...range.matchAll(RE_RANGE)][0];
		if (match?.[1] !== undefined) {
			const [, mLower, mUpper, mStep] = match;
			let lower = parseInt(mLower, 10);
			let upper = mUpper !== undefined ? parseInt(mUpper, 10) : undefined;

			const wasStepDefined = mStep !== undefined;
			const step = parseInt(mStep ?? '1', 10);
			if (step === 0) {
				throw new CronError(`Field (${unit}) has a step of zero`);
			}

			if (upper !== undefined && lower > upper) {
				throw new CronError(`Field (${unit}) has an invalid range`);
			}

			const isOutOfRange =
				lower < low ||
				(upper !== undefined && upper > high) ||
				(upper === undefined && lower > high);

			if (isOutOfRange) {
				throw new CronError(`Field value (${value}) is out of range`);
			}

			// positive integer higher than constraints[0]
			lower = Math.min(Math.max(low, ~~Math.abs(lower)), high);

			// positive integer lower than constraints[1]
			if (upper !== undefined) {
				upper = Math.min(high, ~~Math.abs(upper));
			} else {
				// if step is provided, the default upper range is the highest value
				upper = wasStepDefined ? high : lower;
			}

			// count from the lower barrier to the upper
			// forcing type cast here since we checked above that
			// we are between constraint bounds
			pointer = lower as typeof pointer;

			do {
				typeObj[pointer] = true; // mutates the field selection records
				pointer += step;
			} while (pointer <= upper);

			// merge day 7 into day 0 (both Sunday), and remove day 7
			// since we work with day-of-week 0-6 under the hood
			if (unit === 'dayOfWeek') {
				if (!typeObj[0] && !!typeObj[7]) typeObj[0] = typeObj[7];
				delete typeObj[7];
			}
		} else {
			throw new CronError(`Field (${unit}) cannot be parsed`);
		}
	}
}
