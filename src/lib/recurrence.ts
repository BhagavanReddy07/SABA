import type { Recurrence } from './types';

export const RECURRENCES: readonly Recurrence[] = ['daily', 'weekdays', 'weekly', 'biweekly', 'monthly', 'quarterly', 'yearly'];

const LABELS: Record<Recurrence, string> = {
  daily: 'Every day',
  weekdays: 'Every weekday',
  weekly: 'Every week',
  biweekly: 'Every 2 weeks',
  monthly: 'Every month',
  quarterly: 'Every 3 months',
  yearly: 'Every year',
};

const RRULES: Record<Recurrence, string> = {
  daily: 'FREQ=DAILY',
  weekdays: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR',
  weekly: 'FREQ=WEEKLY',
  biweekly: 'FREQ=WEEKLY;INTERVAL=2',
  monthly: 'FREQ=MONTHLY',
  quarterly: 'FREQ=MONTHLY;INTERVAL=3',
  yearly: 'FREQ=YEARLY',
};

const DAYS: Partial<Record<Recurrence, number>> = { weekly: 7, biweekly: 14 };
const MONTHS: Partial<Record<Recurrence, number>> = { monthly: 1, quarterly: 3, yearly: 12 };
const DAY = 86_400_000;

export const recurrenceLabel = (recurrence: Recurrence): string => LABELS[recurrence];
export const recurrenceRule = (recurrence: Recurrence): string => RRULES[recurrence];

export function asRecurrence(value: unknown): Recurrence | null {
  return RECURRENCES.find((r) => r === value) ?? null;
}

function wallClock(instant: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  }).formatToParts(instant);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
}

export function instantAt(wall: number, timeZone: string): number {
  const guess = wall - (wallClock(wall, timeZone) - wall);
  return guess - (wallClock(guess, timeZone) - wall);
}

function addMonths(wall: number, months: number): number {
  const d = new Date(wall);
  const lastDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + months + 1, 0)).getUTCDate();
  return Date.UTC(
    d.getUTCFullYear(),
    d.getUTCMonth() + months,
    Math.min(d.getUTCDate(), lastDay),
    d.getUTCHours(),
    d.getUTCMinutes(),
    d.getUTCSeconds()
  );
}

export function nextOccurrence(start: string, recurrence: Recurrence, timeZone: string, after: number): string {
  const wall = wallClock(Date.parse(start), timeZone);
  const elapsed = Math.max(after - Date.parse(start), 0);
  const days = DAYS[recurrence] ?? 1;
  const months = MONTHS[recurrence];
  const period = months ? months * 31 * DAY : days * DAY;

  for (let step = Math.max(Math.floor(elapsed / period) - 1, 1); ; step++) {
    const candidate = months ? addMonths(wall, step * months) : wall + step * days * DAY;
    if (recurrence === 'weekdays' && [0, 6].includes(new Date(candidate).getUTCDay())) continue;
    const instant = instantAt(candidate, timeZone);
    if (instant > after) return new Date(instant).toISOString();
  }
}
