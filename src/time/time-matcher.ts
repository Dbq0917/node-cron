
import convertExpression from '../pattern/conversion/index';
import weekDayNamesConversion from '../pattern/conversion/week-day-names-conversion';
import { LocalizedTime } from './localized-time';
import { MatcherWalker } from './matcher-walker';
import {
  matchesCombinedCalendarDay,
  resolveDayFieldCombination,
  type DayFieldCombination,
} from './day-combination';

function matchValue(allowedValues: number[], value: number){
  return allowedValues.indexOf(value) !== -1;
}

export class TimeMatcher{
    timezone?: string;
    pattern: string;
    expressions: any[];
    readonly dayCombination: DayFieldCombination;

    constructor(pattern:string, timezone?:string){
        this.timezone = timezone;
        this.pattern = pattern 
        this.expressions = convertExpression(pattern);
        this.dayCombination = resolveDayFieldCombination(this.expressions[3], this.expressions[5]);
    }

    match(date: Date){
        const localizedTime = new LocalizedTime(date, this.timezone)
        const parts = localizedTime.getParts();
        const runOnSecond = matchValue(this.expressions[0], parts.second);
        const runOnMinute = matchValue(this.expressions[1], parts.minute);
        const runOnHour = matchValue(this.expressions[2], parts.hour);
        const runOnMonth = matchValue(this.expressions[4], parts.month);
        const weekday = parseInt(weekDayNamesConversion(parts.weekday));
        const runOnDay = matchesCombinedCalendarDay(
            this.dayCombination,
            this.expressions[3],
            parts.year,
            parts.month,
            parts.day,
            this.expressions[5],
            weekday,
        );

        return runOnSecond && runOnMinute && runOnHour && runOnDay && runOnMonth;
    }

    getNextMatch(date: Date){
      const walker = new MatcherWalker(this, date, this.timezone);
      const next = walker.matchNext();
      return next.toDate();
    }
}
