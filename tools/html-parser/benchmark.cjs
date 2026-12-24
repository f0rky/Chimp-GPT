const assert = require('node:assert/strict');
const { resolve } = require('node:path');
const { monitorEventLoopDelay, performance } = require('node:perf_hooks');
const { setTimeout: delay } = require('node:timers/promises');

const page =
  '<section><p>Text &amp; <b>markup</b></p><a href="https://example.com">Link</a>' +
  '<img src="https://example.com/a.png"><script>ignore</script></section>';

const samples = [
  ['plain message', 'utils/messageSanitizer', 'sanitizeMessage', 'Ordinary Discord text 😀', 50000],
  [
    'markup message',
    'utils/messageSanitizer',
    'sanitizeMessage',
    'Hello &amp; <strong>world</strong><!--x--><script>omit</script> 😀',
    20000,
  ],
  [
    'malformed fragment',
    'utils/inputSanitizer',
    'sanitizeText',
    '<p>First <b>bold<i>italic</b> mixed</i><table><tr><td>Cell</table> &amp; end',
    10000,
  ],
  ...[
    [24, 600],
    [480, 60],
    [3200, 10],
  ].map(([count, iterations]) => [
    `web (${count} sections)`,
    'services/webFetch',
    'parseHtmlContent',
    page,
    iterations,
    count,
  ]),
];

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const i = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[i] : (sorted[i - 1] + sorted[i]) / 2;
}

async function measure(fn, input, iterations) {
  const start = performance.now();
  for (let i = 0; i < iterations; i++) await fn(input);
  return (performance.now() - start) / iterations;
}

async function compare(before, after, input, iterations, rounds) {
  assert.deepEqual(await after(input), await before(input));
  await measure(before, input, iterations);
  await measure(after, input, iterations);
  const baseline = [];
  const candidate = [];
  for (let i = 0; i < rounds; i++) {
    if (i % 2) {
      candidate.push(await measure(after, input, iterations));
      baseline.push(await measure(before, input, iterations));
    } else {
      baseline.push(await measure(before, input, iterations));
      candidate.push(await measure(after, input, iterations));
    }
  }
  return { baseline, candidate, beforeMs: median(baseline), afterMs: median(candidate) };
}

async function measureBursts(parse, rounds = 24) {
  const lag = monitorEventLoopDelay({ resolution: 5 });
  const pages = [page.repeat(24), page.repeat(480), page.repeat(480), page.repeat(3200)];
  lag.enable();
  try {
    for (let i = 0; i < rounds; i++) {
      await delay(16);
      await Promise.all(pages.map(input => Promise.resolve().then(() => parse(input))));
    }
    await delay(16);
    return {
      rounds,
      bytesPerPage: pages.map(input => Buffer.byteLength(input)),
      maxRssKiB: process.resourceUsage().maxRSS,
      p99EventLoopMs: lag.percentile(99) / 1e6,
      maxEventLoopMs: lag.max / 1e6,
    };
  } finally {
    lag.disable();
  }
}

async function selftest() {
  assert.equal(median([7, 1, 5]), 5);
  assert.equal(median([8, 1, 4, 2]), 3);
  const fn = input => input.toUpperCase();
  const result = await compare(fn, fn, 'test', 2, 3);
  assert.equal(result.baseline.length, 3);
  assert.equal(result.candidate.length, 3);
  assert.ok(result.beforeMs > 0 && result.afterMs > 0);
  await assert.rejects(compare(fn, String, 'test', 1, 1), { code: 'ERR_ASSERTION' });
  let calls = 0;
  const stress = await measureBursts(input => {
    assert.ok(input.length > 0);
    calls++;
  }, 1);
  assert.equal(calls, 4);
  assert.ok(stress.maxRssKiB > 0 && stress.p99EventLoopMs > 0);
  console.log('SELFTEST PASS: median, paired timing, parity rejection and burst sampling');
}

async function main() {
  const [baseline, candidate, extra] = process.argv.slice(2);
  if (baseline === '--selftest' && !candidate) {
    await selftest();
    return;
  }
  if (baseline === '--bursts' && candidate && !extra) {
    const { parseHtmlContent } = require(resolve(candidate, 'src/services/webFetch'));
    console.log(
      JSON.stringify({ node: process.version, ...(await measureBursts(parseHtmlContent)) })
    );
    return;
  }
  assert.ok(baseline && candidate && !extra, 'usage: benchmark.cjs BASELINE_DIR CANDIDATE_DIR');
  const results = [];
  for (const [name, file, method, fixture, iterations, repeat] of samples) {
    const input = repeat
      ? '<title>Example &amp; notes</title><meta name=description content="Example page">' +
        fixture.repeat(repeat)
      : fixture;
    const before = require(resolve(baseline, 'src', file))[method];
    const after = require(resolve(candidate, 'src', file))[method];
    results.push({
      name,
      bytes: Buffer.byteLength(input),
      iterations,
      ...(await compare(before, after, input, iterations, 7)),
    });
  }
  console.log(JSON.stringify({ node: process.version, results }, null, 2));
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
