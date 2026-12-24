/** Plain-text extraction using the same HTML5 fragment model as Cheerio. */
const { parseFragment } = require('../vendor/html-parser/parse5.min');

const DEFAULT_HTML_BYTES = 500 * 1024;
const NON_CONTENT_ELEMENTS = new Set(['script', 'style', 'template', 'noscript']);

function parseHtmlFragment(html, maxBytes) {
  return Buffer.byteLength(html, 'utf8') <= maxBytes ? parseFragment(html) : null;
}

// Cheerio's adapter exposed template contents as children. Keep that behavior
// without recursively walking untrusted document depth.
function* walkFragment(root, { dropNonContent = false } = {}) {
  const stack = [root];
  while (stack.length) {
    const node = stack.pop();
    if (dropNonContent && NON_CONTENT_ELEMENTS.has(node.tagName)) continue;
    yield node;
    const children = (node.content || node).childNodes;
    if (children) {
      for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]);
    }
  }
}

function fragmentText(root, options) {
  const chunks = [];
  for (const node of walkFragment(root, options)) {
    if (node.nodeName === '#text') chunks.push(node.value);
  }
  return chunks.join('');
}

/** Convert HTML-like input to plain text, not to safe HTML. */
function htmlToPlainText(input, options) {
  const html = String(input ?? '');
  if (Buffer.byteLength(html, 'utf8') > DEFAULT_HTML_BYTES) return '';
  // Skip the parser only for ordinary text that it would return unchanged.
  if (!/[<&\r\0]/.test(html) && html.isWellFormed()) return html;
  return fragmentText(parseFragment(html), options);
}

module.exports = {
  DEFAULT_HTML_BYTES,
  parseHtmlFragment,
  walkFragment,
  fragmentText,
  htmlToPlainText,
};
