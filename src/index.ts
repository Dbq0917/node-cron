import { DateTime } from 'luxon';
import { CronTime } from './time';

export { CronJob } from './job';
export { CronTime } from './time';
export { CronExpression } from './cron/expression';
export { createCronFields, parseCronFields } from './cron/parser';
export type { CronFields } from './cron/parser';
export { CronNextRunCalculator } from './cron/next-run';
export type { CronNextRunPlanner } from './cron/next-run';
export type {
	CustomDateTime,
	CustomZone,
	NextRunStart,
	NextRunTimeZone
} from './cron/types';

export {
	CronCallback,
	CronCommand,
	CronContext,
	CronJobParams,
	CronOnCompleteCallback,
	CronOnCompleteCommand,
	Ranges,
	TimeUnit
} from './types/cron.types';

export const sendAt = (cronTime: string | Date | DateTime): DateTime =>
	new CronTime(cronTime).sendAt();

export const timeout = (cronTime: string | Date | DateTime): number =>
	new CronTime(cronTime).getTimeout();

export const validateCronExpression = CronTime.validateCronExpression;
