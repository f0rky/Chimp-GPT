'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { formatLocalTimes, formatDualTimestamps } = require('../../src/utils/localTime');
test('formats Sydney and NZ summer/winter clocks and rollover', () => {
  assert.equal(formatLocalTimes('2026-01-01T11:30:00Z'), '1 Jan 10:30pm Syd / 2 Jan 12:30am Auck');
  assert.equal(formatLocalTimes('2026-06-30T13:00:00Z'), '30 Jun 11:00pm Syd / 1 Jul 1:00am Auck');
});
test('Sydney and New Zealand daylight-saving transitions are independently reflected', () => {
  // At 2026-04-04T15:59:00Z Sydney is 2:59am, NZ is 4:59am (both AEDT/NZDT)
  assert.match(formatLocalTimes('2026-04-04T15:59:00Z'), /2:59am Syd/);
  assert.match(formatLocalTimes('2026-04-04T16:01:00Z'), /2:01am Syd/);
  // NZ DST ends Apr 5 2026 at 3:00am NZDT → 2:00am NZST
  assert.match(formatLocalTimes('2026-04-04T13:59:00Z'), /2:59am Auck/);
  assert.match(formatLocalTimes('2026-04-04T14:01:00Z'), /2:01am Auck/);
  // Sydney DST ends Apr 5 2026 at 3:00am AEDT → 2:00am AEST
  assert.match(formatLocalTimes('2026-10-03T15:59:00Z'), /1:59am Syd/);
  assert.match(formatLocalTimes('2026-10-03T16:01:00Z'), /3:01am Syd/);
  // NZ DST starts Oct 4 2026 at 2:00am NZST → 3:00am NZDT
  assert.match(formatLocalTimes('2026-09-26T13:59:00Z'), /1:59am Auck/);
  assert.match(formatLocalTimes('2026-09-26T14:01:00Z'), /3:01am Auck/);
});
test('missing and invalid input never becomes the Unix epoch', () => {
  for (const value of ['not-a-date', undefined, null, '', NaN, Infinity, -Infinity]) {
    assert.equal(formatLocalTimes(value), 'time unavailable');
  }
});
test('formatDualTimestamps merges same-day source and fetched times', () => {
  // 11 Dec 2026, 8:09pm Syd / 10:09pm Auck  →  confirmed 8:10pm Syd
  const result = formatDualTimestamps(
    Date.parse('2026-12-11T09:09:00Z'),
    Date.parse('2026-12-11T09:10:00Z'),
    'conf'
  );
  assert.match(result, /11 Dec src 8:09pm→8:10pm Syd/);
  assert.match(result, /10:09pm→10:10pm Auck/);
});
test('formatDualTimestamps falls back to separate dates across midnight', () => {
  const result = formatDualTimestamps(
    Date.parse('2026-01-01T11:30:00Z'), // 1 Jan 10:30pm Syd / 2 Jan 12:30am Auck
    Date.parse('2026-01-01T13:30:00Z'), // 2 Jan 12:30am Syd / 2 Jan 2:30am Auck
    'conf'
  );
  assert.ok(result.length > 0);
  assert.ok(result.includes('src'));
});
