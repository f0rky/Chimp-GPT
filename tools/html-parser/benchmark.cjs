const assert = require('node:assert/strict');
const { resolve } = require('node:path');
const { performance } = require('node:perf_hooks');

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
  ...[24, 480, 3200].map(count => [
    `web (${count} sections)`,
    'services/webFetch',
    'parseHtmlContent',
    '<section><p>Text &amp; <b>markup</b></p><a href="https://example.com">Link</a>' +
      '<img src="https://example.com/a.png"><script>ignore</script></section>',
    count === 24 ? 1600 : count === 480 ? 120 : 15,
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

async function selftest() {
  assert.equal(median([7, 1, 5]), 5);
  assert.equal(median([8, 1, 4, 2]), 3);
  const fn = input => input.toUpperCase();
  const result = await compare(fn, fn, 'test', 2, 3);
  assert.equal(result.baseline.length, 3);
  assert.equal(result.candidate.length, 3);
  assert.ok(result.beforeMs > 0 && result.afterMs > 0);
  await assert.rejects(compare(fn, String, 'test', 1, 1), { code: 'ERR_ASSERTION' });
  console.log('SELFTEST PASS: median, paired timing and parity rejection');
}

async function main() {
  const [baseline, candidate, extra] = process.argv.slice(2);
  if (baseline === '--selftest' && !candidate) {
    await selftest();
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
