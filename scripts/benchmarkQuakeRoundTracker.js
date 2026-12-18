'use strict';

const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const { performance } = require('node:perf_hooks');

const servers = 12;
const seed = 0x51a7e;
function workload(count) {
  let random = seed;
  return Array.from({ length: count }, (_, index) => {
    random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
    const server = index % servers;
    const poll = Math.floor(index / servers);
    const round = 1 + (poll % 24);
    return {
      address: `server-${server}:27960`,
      matchGuid: `match-${server}-${Math.floor(poll / 24)}`,
      round,
      state: round === 24 ? 'finished' : 'live',
      stale: random % 41 === 0,
      quality: { a2sOnly: random % 19 === 0 },
      fetchedAt: index * 5000 + (index >= 5200 ? 8 * 86400000 : 0),
    };
  });
}

function replay(createRoundTracker, calls = []) {
  let time = 0;
  const tracker = createRoundTracker({ now: () => time });
  const client = {
    async listMatches(address) {
      calls.push(['list', address]);
      return [];
    },
    async getMatch(id) {
      calls.push(['detail', id]);
      return {
        match_guid: id,
        rounds: Array.from({ length: 4 }, (_, i) => ({
          round: i + 1,
          team_won: (i + Number(id.split('-').at(-1))) % 2 ? 2 : 1,
        })),
      };
    },
  };
  function observe(snapshot) {
    time = snapshot.fetchedAt;
    return tracker.observe(snapshot, client);
  }
  return { observe, tracker };
}

async function elapsed(build, snapshots) {
  const { observe } = replay(build);
  global.gc?.();
  const start = performance.now();
  for (const snapshot of snapshots) await observe(snapshot);
  return performance.now() - start;
}

async function verify(baseline, candidate, snapshots) {
  const oldCalls = [],
    newCalls = [];
  const old = replay(baseline, oldCalls);
  const next = replay(candidate, newCalls);
  let capHits = 0;
  for (const [i, snapshot] of snapshots.entries()) {
    assert.deepEqual(await next.observe(snapshot), await old.observe(snapshot), `snapshot ${i}`);
    assert.equal(next.tracker._results.size, old.tracker._results.size, `history size at ${i}`);
    if (next.tracker._results.size === 2048) capHits++;
  }
  assert.deepEqual(newCalls, oldCalls, 'archive calls and order');
  assert.deepEqual(next.tracker._results, old.tracker._results, 'final stored results');
  assert.deepEqual(next.tracker._servers, old.tracker._servers, 'final server state');
  return {
    outputDifferences: 0,
    archiveLists: oldCalls.filter(c => c[0] === 'list').length,
    archiveDetails: oldCalls.filter(c => c[0] === 'detail').length,
    capHits,
  };
}

const median = values => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const load = root =>
  require(path.resolve(root, 'src/services/quakeRoundTracker.js')).createRoundTracker;

async function main() {
  const [, , baseline, candidate] = process.argv;
  if (baseline === '--selftest') {
    const local = load(path.join(__dirname, '..'));
    const snapshots = workload(96);
    assert.equal(new Set(snapshots.map(s => s.address)).size, servers);
    assert.deepEqual(snapshots, workload(96));
    assert.equal(median([9, 1, 5]), 5);
    const result = await verify(local, local, snapshots);
    assert.ok(result.archiveLists > 0 && result.archiveDetails > 0);
    console.log('Self-test passed');
    return;
  }
  assert.ok(
    baseline && candidate,
    'Usage: node --expose-gc scripts/benchmarkQuakeRoundTracker.js BASELINE_ROOT CANDIDATE_ROOT'
  );
  const builds = [load(baseline), load(candidate)];
  const snapshots = workload(6500);
  for (const build of builds) await elapsed(build, snapshots);
  const pairs = [];
  for (let i = 0; i < 7; i++) {
    const first = i % 2;
    const pair = [];
    pair[first] = await elapsed(builds[first], snapshots);
    pair[1 - first] = await elapsed(builds[1 - first], snapshots);
    pairs.push(pair);
  }
  const mainMs = median(pairs.map(pair => pair[0]));
  const candidateMs = median(pairs.map(pair => pair[1]));
  const savedMs = mainMs - candidateMs;
  console.log(
    JSON.stringify(
      {
        node: process.version,
        cpu: os.cpus()[0].model,
        snapshots: snapshots.length,
        servers,
        seed,
        pairs,
        mainMs,
        candidateMs,
        savedMs,
        percentLess: (savedMs / mainMs) * 100,
        ...(await verify(...builds, snapshots)),
      },
      null,
      2
    )
  );
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
