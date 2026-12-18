'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  createRoundTracker,
  RETENTION_MS,
  RECONCILE_MS,
} = require('../../src/services/quakeRoundTracker');
const { snapshot } = require('../helpers/slipgateFixtures');
test('round jumps are provisional, deduplicated; archive team_won overrides nullable cumulative score', async () => {
  let time = 0,
    lists = 0,
    details = 0,
    published = false;
  const tracker = createRoundTracker({ now: () => time });
  const client = {
    listMatches: async () => {
      lists++;
      return [{ match_guid: 'guid-1' }];
    },
    getMatch: async () => {
      details++;
      if (!published) throw Object.assign(new Error('Delayed publication'), { status: 404 });
      return {
        match_guid: 'guid-1',
        rated: false,
        aborted: true,
        rounds: [
          { team_won: 2, red_score: null, blue_score: null },
          { team_won: 1, red_score: null, blue_score: null },
        ],
      };
    },
  };
  let s = await tracker.observe(snapshot(), client);
  assert.equal(s.results.length, 1);
  assert.equal(s.results[0].authoritative, false);
  assert.match(s.archiveStatus, /pending/);
  s = await tracker.observe({ ...snapshot(), round: 5 }, client);
  assert.deepEqual(
    s.results.map(r => r.round),
    [2, 5]
  );
  assert.equal(lists, 1);
  assert.equal(details, 1);
  published = true;
  time += RECONCILE_MS;
  s = await tracker.observe({ ...snapshot(), state: 'finished', round: 5 }, client);
  const round = s.results.find(r => r.round === 2);
  assert.equal(round.authoritative, true);
  assert.equal(round.winner, 'Red');
  assert.equal(round.redScore, null);
  assert.equal(round.rated, false);
  assert.equal(round.aborted, true);
  assert.equal(s.results.find(r => r.round === 1).winner, 'Blue');
  await tracker.observe({ ...snapshot(), state: 'finished', round: 5 }, client);
  assert.equal(lists, 2);
  assert.equal(details, 2);
  time += RETENTION_MS;
  assert.equal(tracker.retained(snapshot().address).length, 0);
});
test('GUID change reconciles old GUID; missing GUID, A2S and outage never fabricate winners', async () => {
  let time = 0,
    lists = 0;
  const ids = [];
  const tracker = createRoundTracker({ now: () => time });
  const client = {
    listMatches: async () => {
      lists++;
      return [];
    },
    getMatch: async id => {
      ids.push(id);
      return { match_guid: id, rounds: [{ team_won: null, red_score: 10, blue_score: 2 }] };
    },
  };
  await tracker.observe(snapshot(), client);
  time += RECONCILE_MS;
  const s = await tracker.observe({ ...snapshot(), matchGuid: 'guid-2' }, client);
  assert.deepEqual(ids, ['guid-1', 'guid-2', 'guid-1']);
  assert.equal(s.results.length, 4);
  assert.deepEqual(
    s.results.map(r => [r.guid, r.round, r.authoritative, r.winner]),
    [
      ['guid-1', 2, false, null],
      ['guid-1', 1, true, null],
      ['guid-2', 2, false, null],
      ['guid-2', 1, true, null],
    ]
  );
  const noGuid = await tracker.observe({ ...snapshot(), matchGuid: null }, client);
  assert.match(noGuid.archiveStatus, /No live GUID/);
  assert.deepEqual(noGuid.results, s.results);
  time += RECONCILE_MS + 1;
  const a2s = await tracker.observe({ ...snapshot(), quality: { a2sOnly: true } }, client);
  assert.match(a2s.archiveStatus, /paused/);
  assert.deepEqual(a2s.results, s.results);
  assert.equal(lists, 2);
  assert.deepEqual(ids, ['guid-1', 'guid-2', 'guid-1']);
  const outage = await tracker.observe(snapshot(), {
    listMatches: async () => {
      lists++;
      throw Error('offline');
    },
  });
  assert.match(outage.archiveStatus, /unavailable/);
  assert.deepEqual(outage.results, s.results);
  assert.equal(lists, 3);
});

test('a retained match expires while an archive detail is in flight', async () => {
  let time = 0;
  const tracker = createRoundTracker({ now: () => time });
  const calls = [];
  const client = {
    async listMatches(address) {
      calls.push(['list', address]);
      return [];
    },
    async getMatch(id) {
      calls.push(['detail', id]);
      await Promise.resolve();
      if (id === 'guid-2') time += 1;
      return { match_guid: id, rounds: [{ round: 2, team_won: id === 'guid-1' ? 1 : 2 }] };
    },
  };
  const first = await tracker.observe(snapshot(), client);
  assert.deepEqual(
    first.results.map(r => [r.guid, r.winner]),
    [['guid-1', 'Red']]
  );
  time = RETENTION_MS - 1;
  assert.deepEqual(tracker.retained(snapshot().address), first.results);
  const next = await tracker.observe({ ...snapshot(), matchGuid: 'guid-2' }, client);
  assert.deepEqual(
    next.results.map(r => [r.guid, r.winner]),
    [['guid-2', 'Blue']]
  );
  assert.deepEqual(calls, [
    ['list', snapshot().address],
    ['detail', 'guid-1'],
    ['list', snapshot().address],
    ['detail', 'guid-2'],
    ['detail', 'guid-1'],
  ]);
});

test('the global history evicts the oldest result at 2,048 entries', async () => {
  const tracker = createRoundTracker({ now: () => 0 });
  let lists = 0;
  let details = 0;
  const client = {
    async listMatches() {
      lists++;
      return [];
    },
    async getMatch(id) {
      details++;
      return { match_guid: id, rounds: [] };
    },
  };
  let last;
  for (let round = 1; round <= 2049; round++) {
    // Two servers keep the global cap distinct from the per-server output limit.
    const address = round <= 2 ? 'first:27960' : 'second:27960';
    last = await tracker.observe({ ...snapshot(), address, round }, client);
  }
  assert.equal(tracker._results.size, 2048);
  assert.deepEqual(
    tracker.retained('first:27960').map(r => [r.guid, r.round]),
    [['guid-1', 2]]
  );
  assert.deepEqual(
    last.results.map(r => [r.guid, r.round, r.winner]),
    Array.from({ length: 64 }, (_, index) => ['guid-1', 1986 + index, null])
  );
  assert.equal(lists, 2);
  assert.equal(details, 2);
});

test('each retained history prune reads the clock once across results and servers', async () => {
  let reads = 0;
  const tracker = createRoundTracker({
    now: () => {
      reads++;
      return 0;
    },
  });
  const client = { listMatches: async () => [], getMatch: async () => ({ rounds: [] }) };
  await tracker.observe(snapshot(), client);
  await tracker.observe({ ...snapshot(), round: 3 }, client);
  reads = 0;
  assert.deepEqual(
    tracker.retained(snapshot().address).map(r => r.round),
    [2, 3]
  );
  assert.equal(reads, 1);
});
