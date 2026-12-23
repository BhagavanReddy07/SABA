import { test } from 'node:test';
import assert from 'node:assert/strict';

import { asRecurrence, nextOccurrence } from './recurrence';

const next = (start: string, rule: Parameters<typeof nextOccurrence>[1], zone: string, after = start) =>
  nextOccurrence(start, rule, zone, Date.parse(after));

test('daily keeps the local time across daylight-saving changes', () => {
  assert.equal(next('2026-03-07T14:00:00.000Z', 'daily', 'America/New_York'), '2026-03-08T13:00:00.000Z');
  assert.equal(next('2026-10-31T13:00:00.000Z', 'daily', 'America/New_York'), '2026-11-01T14:00:00.000Z');
  assert.equal(next('2026-12-23T03:30:00.000Z', 'daily', 'Asia/Kolkata'), '2026-12-24T03:30:00.000Z');
});

test('weekdays skips the weekend in the local calendar', () => {
  assert.equal(next('2026-12-25T03:30:00.000Z', 'weekdays', 'Asia/Kolkata'), '2026-12-28T03:30:00.000Z');
  assert.equal(next('2026-12-24T20:00:00.000Z', 'weekdays', 'Asia/Kolkata'), '2026-12-27T20:00:00.000Z');
});

test('monthly clamps to short months without drifting', () => {
  const start = '2027-01-31T09:00:00.000Z';
  assert.equal(next(start, 'monthly', 'UTC'), '2027-02-28T09:00:00.000Z');
  assert.equal(next(start, 'monthly', 'UTC', '2027-02-28T09:00:00.000Z'), '2027-03-31T09:00:00.000Z');
});

test('yearly handles Feb 29', () => {
  const start = '2028-02-29T09:00:00.000Z';
  assert.equal(next(start, 'yearly', 'UTC'), '2029-02-28T09:00:00.000Z');
  assert.equal(next(start, 'yearly', 'UTC', '2031-06-01T00:00:00.000Z'), '2032-02-29T09:00:00.000Z');
});

test('every two weeks and every three months', () => {
  assert.equal(next('2026-12-23T03:30:00.000Z', 'biweekly', 'Asia/Kolkata'), '2027-01-06T03:30:00.000Z');
  assert.equal(next('2026-01-05T09:00:00.000Z', 'biweekly', 'UTC', '2026-12-23T08:00:00.000Z'), '2027-01-04T09:00:00.000Z');
  assert.equal(next('2026-11-30T09:00:00.000Z', 'quarterly', 'UTC'), '2027-02-28T09:00:00.000Z');
  assert.equal(next('2026-11-30T09:00:00.000Z', 'quarterly', 'UTC', '2027-03-01T00:00:00.000Z'), '2027-05-30T09:00:00.000Z');
});

test('missed periods are skipped rather than replayed', () => {
  assert.equal(next('2026-01-01T09:00:00.000Z', 'daily', 'UTC', '2026-12-23T10:00:00.000Z'), '2026-12-24T09:00:00.000Z');
  assert.equal(next('2020-01-01T09:00:00.000Z', 'weekly', 'UTC', '2026-12-23T08:00:00.000Z'), '2026-12-23T09:00:00.000Z');
  assert.equal(next('2016-01-15T09:00:00.000Z', 'monthly', 'UTC', '2026-12-23T08:00:00.000Z'), '2027-01-15T09:00:00.000Z');
});

test('only known rules are accepted', () => {
  assert.equal(asRecurrence('weekly'), 'weekly');
  assert.equal(asRecurrence('hourly'), null);
  assert.equal(asRecurrence(undefined), null);
});
