import { test } from 'node:test';
import assert from 'node:assert/strict';
import { downloadIcs, googleCalendarUrl, icsFor } from './calendar';

const task = { id: 't1', content: 'Call mom, then; dinner', dueAt: '2026-10-13T12:30:00.000Z', recurrence: null };

test('google calendar template link carries a 30-minute UTC slot', () => {
  const url = new URL(googleCalendarUrl(task)!);
  assert.equal(url.searchParams.get('dates'), '20261013T123000Z/20261013T130000Z');
  assert.equal(url.searchParams.get('text'), task.content);
  assert.equal(googleCalendarUrl({ ...task, dueAt: null }), null);
});

test('repeating reminders export their rule', () => {
  const weekdays = { ...task, recurrence: 'weekdays' as const };
  const rule = 'RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR';
  assert.equal(new URL(googleCalendarUrl(weekdays)!).searchParams.get('recur'), rule);
  assert.ok(icsFor(weekdays)!.includes(`${rule}\r\n`));
  assert.ok(!icsFor(task)!.includes('RRULE'));
});

test('ics escapes RFC 5545 specials and uses CRLF', () => {
  const ics = icsFor(task, Date.parse('2026-10-12T00:00:00Z'))!;
  assert.ok(ics.includes('SUMMARY:Call mom\\, then\\; dinner\r\n'));
  assert.ok(ics.includes('DTSTART:20261013T123000Z\r\n'));
  assert.ok(ics.startsWith('BEGIN:VCALENDAR\r\n'));
});

test('repeating reminders keep the local weekday and wall-clock time', () => {
  const previous = process.env.TZ;
  process.env.TZ = 'America/New_York';
  try {
    const late = { ...task, dueAt: '2026-12-22T01:00:00.000Z', recurrence: 'weekdays' as const };
    const url = new URL(googleCalendarUrl(late)!);
    assert.equal(url.searchParams.get('dates'), '20261221T200000/20261221T203000');
    assert.equal(url.searchParams.get('ctz'), 'America/New_York');
    const ics = icsFor(late)!;
    assert.ok(ics.includes('DTSTART:20261221T200000\r\n'));
    assert.ok(ics.includes('DTEND:20261221T203000\r\n'));
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});

test('the .ics file name keeps non-English reminder text', (t) => {
  const link = { href: '', download: '', click: () => {} };
  const globals = globalThis as { document?: unknown };
  globals.document = { createElement: () => link };
  t.mock.method(URL, 'createObjectURL', () => 'blob:x');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  downloadIcs({ ...task, content: 'माँ को फ़ोन करें!' });
  delete globals.document;
  assert.equal(link.download, 'माँ को फ़ोन करें.ics');
});
