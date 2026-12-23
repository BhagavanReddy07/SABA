// "Add to calendar" for reminders — no OAuth needed: a Google Calendar template link, or an .ics
// file any calendar app imports (RFC 5545).

import { recurrenceRule } from './recurrence';
import type { Task } from './types';

const stamp = (ms: number) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');

const localStamp = (ms: number) => stamp(ms - new Date(ms).getTimezoneOffset() * 60_000).slice(0, -1);
const eventStamp = (ms: number, repeating: boolean) => (repeating ? localStamp(ms) : stamp(ms));

export function googleCalendarUrl(task: Pick<Task, 'content' | 'dueAt' | 'recurrence'>): string | null {
  if (!task.dueAt) return null;
  const start = Date.parse(task.dueAt);
  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: task.content,
    dates: `${eventStamp(start, !!task.recurrence)}/${eventStamp(start + 30 * 60_000, !!task.recurrence)}`,
    details: 'Reminder from SABA',
    ...(task.recurrence && {
      recur: `RRULE:${recurrenceRule(task.recurrence)}`,
      ctz: Intl.DateTimeFormat().resolvedOptions().timeZone,
    }),
  });
  return `https://calendar.google.com/calendar/render?${params}`;
}

const escapeIcs = (text: string) => text.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');

export function icsFor(task: Pick<Task, 'id' | 'content' | 'dueAt' | 'recurrence'>, now = Date.now()): string | null {
  if (!task.dueAt) return null;
  const start = Date.parse(task.dueAt);
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//SABA//Reminders//EN',
    'BEGIN:VEVENT',
    `UID:${task.id}@saba`,
    `DTSTAMP:${stamp(now)}`,
    `DTSTART:${eventStamp(start, !!task.recurrence)}`,
    `DTEND:${eventStamp(start + 30 * 60_000, !!task.recurrence)}`,
    ...(task.recurrence ? [`RRULE:${recurrenceRule(task.recurrence)}`] : []),
    `SUMMARY:${escapeIcs(task.content)}`,
    'BEGIN:VALARM',
    'TRIGGER:-PT0M',
    'ACTION:DISPLAY',
    `DESCRIPTION:${escapeIcs(task.content)}`,
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ].join('\r\n');
}

export function downloadIcs(task: Pick<Task, 'id' | 'content' | 'dueAt' | 'recurrence'>): void {
  const ics = icsFor(task);
  if (!ics) return;
  const url = URL.createObjectURL(new Blob([ics], { type: 'text/calendar' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `${task.content.replace(/[^\p{L}\p{M}\p{N}_\s-]/gu, '').trim().slice(0, 40) || 'reminder'}.ics`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
