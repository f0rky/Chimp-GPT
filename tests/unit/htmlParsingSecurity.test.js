const assert = require('node:assert/strict');
const { test } = require('node:test');
const { parseHtmlContent } = require('../../src/services/webFetch');
const { sanitizeText } = require('../../src/utils/inputSanitizer');
const { sanitizeMessage, validateMessage } = require('../../src/utils/messageSanitizer');
const { DEFAULT_HTML_BYTES, htmlToPlainText } = require('../../src/utils/htmlText');

test('fragment sanitizers remain synchronous and preserve HTML5 text semantics', () => {
  const broken = 'A &amp; <b>B<i>C</b>D</i><!-- no --> <span title=">">E';
  assert.equal(sanitizeText(broken), 'A & BCD E');
  assert.equal(sanitizeMessage(broken), 'A & BCD E');
  const hidden = '<ScRiPt>script</script><STYLE>css</style><template><b>tpl</template>';
  const input = `${hidden}<noscript><b>fallback</b></noscript>Visible`;
  assert.equal(sanitizeMessage(input), 'Visible');
  assert.equal(sanitizeText(input), 'scriptcsstpl<b>fallback</b>Visible');
  assert.deepEqual(validateMessage(input), {
    valid: false,
    reason: 'Message contains potentially dangerous content',
  });
  assert.equal(htmlToPlainText('  text\r\n &lt;tag&gt; 😀'), '  text\n <tag> 😀');
});

test('malformed pages retain ordered metadata, text limits and HTTP(S)-only links/images', async () => {
  const html = `<!doctype html><title> T &amp; T </title><title>later</title>
    <meta content=" First &amp; best " name="DESCRIPTION"><meta name=description content=later>
    <template><a href="https://example.com/template">Nested template</a></template>
    <a href="https://example.com/?x=1&amp;y=2"><b>Link</a>
    <a href="java&#115;cript:alert(1)">Unsafe</a><a href="/relative">Relative</a>
    <img alt="&amp;" src="http://example.com/ok"><img src="data:image/png;base64,abc">
    <table><tr><td>Cell</table><script>not in page</script>`;
  const result = await parseHtmlContent(html);
  assert.equal(result.title, 'T & T');
  assert.equal(result.description, 'First & best');
  assert.equal(result.text, 'T & T later Link UnsafeRelative Cell');
  assert.equal(result.markdown, `# T & T\n\nFirst & best\n\n${result.text}`);
  assert.deepEqual(result.links, [
    { url: 'https://example.com/template', text: 'Nested template' },
    { url: 'https://example.com/?x=1&y=2', text: 'Link' },
  ]);
  assert.deepEqual(result.images, [{ url: 'http://example.com/ok', alt: '&' }]);
  const large = await parseHtmlContent('x'.repeat(6000));
  assert.equal(large.text, `${'x'.repeat(5000)}...`);
});

test('oversized multibyte fragments fail closed without partial extraction', async () => {
  const atLimit = 'é'.repeat(DEFAULT_HTML_BYTES / 2);
  assert.equal((await parseHtmlContent(atLimit)).text.length, 5003);
  const overLimit = `<a href="https://example.com/">link</a>${atLimit}`;
  assert.deepEqual(await parseHtmlContent(overLimit), {
    text: '',
    title: null,
    description: null,
    markdown: '',
    links: [],
    images: [],
  });
  assert.equal(sanitizeMessage(overLimit), '');
  assert.equal(validateMessage(overLimit).valid, false);
  assert.equal(sanitizeText(overLimit).slice(0, 4), 'link');
  assert.equal((await parseHtmlContent('é', 1)).text, '');
  assert.equal((await parseHtmlContent('é', 2)).text, 'é');
});

test('foreign content, first empty metadata and nested templates preserve extraction', async () => {
  const foreign = await parseHtmlContent(
    '<svg><title>SVG</title><a href=https://example.com/plain ' +
      'xlink:href=https://example.com/xlink><text>vector</text></a></svg>' +
      '<math><mtext>Math &amp; text</mtext></math>'
  );
  assert.equal(foreign.title, 'SVG');
  assert.equal(foreign.text, 'SVGvectorMath & text');
  assert.deepEqual(foreign.links, [{ url: 'https://example.com/xlink', text: 'vector' }]);

  const templates = await parseHtmlContent(
    '<title> </title><title>later</title>' +
      '<meta name=description content=" "><meta name=description content=later>' +
      '<template><template><a href=https://example.com/deep>nested</a>' +
      '<img src=https://example.com/p></template></template><p>Visible</p>'
  );
  assert.equal(templates.title, null);
  assert.equal(templates.description, null);
  assert.equal(templates.text, 'laterVisible');
  assert.deepEqual(templates.links, [{ url: 'https://example.com/deep', text: 'nested' }]);
  assert.deepEqual(templates.images, [{ url: 'https://example.com/p', alt: '' }]);
});

test('iterative text extraction accepts a deeply nested ordinary fragment', async () => {
  const depth = 10000;
  const html = '<div>'.repeat(depth) + 'leaf' + '</div>'.repeat(depth);
  assert.equal(sanitizeMessage(html), 'leaf');
  assert.equal((await parseHtmlContent(html)).text, 'leaf');
});
