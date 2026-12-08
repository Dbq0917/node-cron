import { DateTime, Zone } from 'luxon';

/**
 * luxon zone augmented with the internal fields the next-run algorithm reads
 * to recover a zone specifier from a zoned `DateTime`.
 */
export type CustomZone = Zone & {
	zoneName?: string;
	fixed?: string;
};

export type CustomDateTime = Omit<DateTime, 'zone'> & {
	zone: CustomZone;
};

/**
 * accepted start values for {@link CronNextRunPlanner.getNextDateFrom}.
 */
export type NextRunStart = Date | CustomDateTime;

/**
 * time zone accepted by the next-run algorithm: an IANA name, a fixed-offset
 * specifier, or a Luxon zone instance.
 */
export type NextRunTimeZone = string | CustomZone;
