import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dateMath } from './lookup';

test('date math refuses calendar dates that do not exist', () => {
  for (const date of ['2026-02-30', '2026-02-29', '2026-04-31', '2026-13-01']) {
    assert.equal(dateMath(date), 'Dates must be YYYY-MM-DD.', date);
    assert.equal(dateMath('2026-01-01', date), 'Dates must be YYYY-MM-DD.', date);
  }
  assert.match(dateMath('2028-02-29'), /^2028-02-29 is a Tuesday\./);
  assert.match(dateMath('2026-12-23', '2026-12-25'), /is 2 days/);
});
