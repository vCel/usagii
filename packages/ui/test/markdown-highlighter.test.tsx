// biome-ignore-all lint/suspicious/noTemplateCurlyInString: literal ${} sequences are JS template-literal code samples under test
import { afterEach, expect, test } from 'bun:test';
import { cleanup, render } from '@solidjs/testing-library';
import { MarkdownReplyBody } from '../src/components/chat/timeline/MarkdownReplyBody';
import {
  getMarkdownHighlightStats,
  getMarkdownStreamingProbeRuns,
  renderSafeMarkdown,
  resetMarkdownHighlightCacheForTests,
  sanitizeExternalHref,
} from '../src/lib/markdown';

afterEach(() => {
  cleanup();
});

function codeLineElements(html: string): Element[] {
  const root = document.createElement('div');
  root.innerHTML = html;
  return Array.from(root.querySelectorAll('.ura-code-lc'));
}

function renderLines(lines: readonly string[], options?: { streaming: boolean }): Element[] {
  return codeLineElements(renderSafeMarkdown(lines.join('\n'), options));
}

test('C-like block comments carry across lines and resume code after the close', () => {
  const lines = renderLines([
    '```ts',
    'const a = 1; /* start',
    'middle const fake = 2;',
    'end */ const b = 2;',
    '```',
  ]);
  expect(lines).toHaveLength(3);
  expect(lines[0]?.innerHTML).toContain('<span class="ura-tok-comment">/* start</span>');
  expect(lines[1]?.innerHTML).toBe('<span class="ura-tok-comment">middle const fake = 2;</span>');
  expect(lines[2]?.innerHTML).toContain('<span class="ura-tok-comment">end */</span>');
  expect(lines[2]?.innerHTML).toContain('<span class="ura-tok-keyword">const</span>');
  expect(lines.map((line) => line.textContent)).toEqual([
    'const a = 1; /* start',
    'middle const fake = 2;',
    'end */ const b = 2;',
  ]);
});

test('JS template literals nest ${} interpolations and span lines', () => {
  const lines = renderLines([
    '```js',
    'const label = `outer ${fmt(`inner ${value}`)} tail',
    'second ${count} end`;',
    'const after = 1;',
    '```',
  ]);
  expect(lines).toHaveLength(3);
  expect(lines[0]?.innerHTML).toContain('<span class="ura-tok-string">`outer ${</span>');
  expect(lines[0]?.innerHTML).toContain('<span class="ura-tok-fn">fmt</span>');
  expect(lines[1]?.textContent).toBe('second ${count} end`;');
  expect(lines[1]?.innerHTML).toBe(
    '<span class="ura-tok-string">second ${</span>count<span class="ura-tok-string">} end`</span>;',
  );
  expect(lines[2]?.innerHTML).toContain('<span class="ura-tok-keyword">const</span>');
});

test('Python triple-quoted strings span lines without swallowing following comments', () => {
  const lines = renderLines([
    '```py',
    'x = """first',
    'second # not a comment',
    'third"""',
    'y = 1 # trailing comment',
    '```',
  ]);
  expect(lines).toHaveLength(4);
  expect(lines[1]?.innerHTML).toBe('<span class="ura-tok-string">second # not a comment</span>');
  expect(lines[2]?.innerHTML).toContain('<span class="ura-tok-string">third"""</span>');
  expect(lines[3]?.innerHTML).toContain('<span class="ura-tok-comment"># trailing comment</span>');
  expect(lines[3]?.innerHTML).toContain('<span class="ura-tok-number">1</span>');
});

test('shell heredocs and multiline double quotes highlight as strings', () => {
  const lines = renderLines([
    '```bash',
    'cat <<EOF',
    'hello $name',
    'EOF',
    'echo "one',
    'two"',
    '```',
  ]);
  expect(lines).toHaveLength(5);
  expect(lines[1]?.innerHTML).toBe('<span class="ura-tok-string">hello $name</span>');
  expect(lines[2]?.innerHTML).toContain('<span class="ura-tok-string">EOF</span>');
  expect(lines[3]?.innerHTML).toContain('<span class="ura-tok-string">"one</span>');
  expect(lines[4]?.innerHTML).toContain('<span class="ura-tok-string">two"</span>');
});

test('CSS block comments and HTML comments/scripts/styles carry across lines', () => {
  const cssLines = renderLines(['```css', '/* a', 'b */', '.x { color: #fff; }', '```']);
  expect(cssLines[1]?.innerHTML).toBe('<span class="ura-tok-comment">b */</span>');
  expect(cssLines[2]?.innerHTML).toContain('<span class="ura-tok-attr">.x</span>');
  expect(cssLines[2]?.innerHTML).toContain('<span class="ura-tok-prop">color</span>');

  const htmlLines = renderLines([
    '```html',
    '<!-- a',
    'b -->',
    '<script>',
    'const s = `x',
    'y`;',
    '</script>',
    '<style>',
    '/* c',
    'd */',
    '</style>',
    '```',
  ]);
  expect(htmlLines).toHaveLength(10);
  expect(htmlLines[1]?.innerHTML).toBe('<span class="ura-tok-comment">b --&gt;</span>');
  expect(htmlLines[3]?.innerHTML).toContain('<span class="ura-tok-keyword">const</span>');
  expect(htmlLines[4]?.innerHTML).toContain('<span class="ura-tok-string">y`</span>');
  expect(htmlLines[8]?.innerHTML).toBe('<span class="ura-tok-comment">d */</span>');
});

test('UNC paths are preserved like drive paths while markdown escapes keep working', () => {
  const markdown = String.raw`See \\server\share\_work\main.ts and [share](\\server\share\_work\main.ts). Escaped \*stars\* and \_under\_.`;
  const html = renderSafeMarkdown(markdown);
  const root = document.createElement('div');
  root.innerHTML = html;
  expect(root.textContent).toContain(String.raw`\\server\share\_work\main.ts`);
  expect(root.textContent).toContain('*stars*');
  expect(root.textContent).toContain('_under_');
  expect(root.textContent).not.toContain('\\*stars');
  const localPath = root.querySelector('[data-local-path="true"]');
  expect(localPath?.getAttribute('title')).toBe(String.raw`\\server\share\_work\main.ts`);
  expect(localPath?.textContent).toBe('share');
});

test('multi-backtick code spans keep Windows path backslashes single while bare paths are preserved', () => {
  const markdown =
    'Span ``code ` with C:\\path\\_file`` end. Bare C:\\outside\\_file.txt. Escaped \\*stars\\*. Single `tick C:\\single\\file` span.';
  const html = renderSafeMarkdown(markdown);
  const root = document.createElement('div');
  root.innerHTML = html;
  const codes = [...root.querySelectorAll('code')];
  expect(codes).toHaveLength(2);
  expect(codes[0]?.textContent).toBe('code ` with C:\\path\\_file');
  expect(codes[1]?.textContent).toBe('tick C:\\single\\file');
  expect(root.textContent).toContain('Bare C:\\outside\\_file.txt.');
  expect(root.textContent).toContain('*stars*');
  expect(root.textContent).not.toContain('\\\\path');
  expect(root.textContent).not.toContain('\\\\outside');
  expect(root.textContent).not.toContain('\\\\_file');
});

test('fragment hrefs are allowlisted for same-document scrolling; relative links stay blocked', () => {
  expect(sanitizeExternalHref('#details-1')).toBe('#details-1');
  expect(sanitizeExternalHref('#a:b.c_d-e9')).toBe('#a:b.c_d-e9');
  expect(sanitizeExternalHref('#')).toBeNull();
  expect(sanitizeExternalHref('#bad space')).toBeNull();
  expect(sanitizeExternalHref('#x/y')).toBeNull();
  expect(sanitizeExternalHref('#x?y=1')).toBeNull();
  expect(sanitizeExternalHref('./local')).toBeNull();
  expect(sanitizeExternalHref('local/path')).toBeNull();
  expect(sanitizeExternalHref('/absolute')).toBeNull();
  expect(sanitizeExternalHref('//example.com/x')).toBeNull();

  const html = renderSafeMarkdown('[jump](#details-1) [rel](./local) [web](https://example.com)');
  expect(html).toContain('<a href="#details-1">jump</a>');
  expect(html).not.toContain('<a href="#details-1" target');
  expect(html).not.toContain('href="./local"');
  expect(html).toContain(
    '<a href="https://example.com" target="_blank" rel="noopener noreferrer">web</a>',
  );
});

test('MarkdownReplyBody fragment clicks preventDefault and scroll to the in-message target', () => {
  const view = render(() => (
    <MarkdownReplyBody turnId="t-1" text="[Details](#details) [Web](https://example.com)" />
  ));
  try {
    const body = view.container.querySelector('.ura-markdown');
    const anchor = body?.querySelector('a[href="#details"]');
    const target = document.createElement('section');
    target.id = 'details';
    body?.appendChild(target);
    const calls: unknown[] = [];
    target.scrollIntoView = (options?: ScrollIntoViewOptions) => {
      calls.push(options);
    };
    const event = new MouseEvent('click', { bubbles: true, cancelable: true });
    anchor?.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ block: 'start' });
  } finally {
    view.unmount();
  }
});

test('streaming fence-free text skips the probe lex and renders unchanged', () => {
  resetMarkdownHighlightCacheForTests();
  const source = 'Just a streaming sentence with C:\\path\\_file and **bold** text.\nStill typing';
  const html = renderSafeMarkdown(source, { streaming: true });
  expect(getMarkdownStreamingProbeRuns()).toBe(0);
  expect(getMarkdownHighlightStats().runs).toBe(0);
  const root = document.createElement('div');
  root.innerHTML = html;
  expect(root.textContent).toContain('Just a streaming sentence with C:\\path\\_file');
  expect(root.textContent).toContain('bold');
  expect(root.textContent).toContain('Still typing');

  // A trailing open fence still probes exactly once per render.
  const openHtml = renderSafeMarkdown('```ts\nconst probeUnique = 1;', { streaming: true });
  expect(getMarkdownStreamingProbeRuns()).toBe(1);
  expect(codeLineElements(openHtml)[0]?.innerHTML).not.toContain('ura-tok-');
});

test('streaming renders the open trailing block plain, then highlights it once it closes', () => {
  resetMarkdownHighlightCacheForTests();
  const openSource = [
    '```ts',
    'const a = 1;',
    '```',
    '',
    '```ts',
    'const b = "typing',
    'still typing',
  ].join('\n');

  const openHtml = renderSafeMarkdown(openSource);
  const openLines = codeLineElements(openHtml);
  expect(openLines).toHaveLength(3);
  expect(openLines[0]?.innerHTML).toContain('ura-tok-keyword');
  expect(openLines[1]?.innerHTML).not.toContain('ura-tok-');
  expect(openLines[2]?.innerHTML).not.toContain('ura-tok-');
  expect(openLines[1]?.textContent).toBe('const b = "typing');
  expect(openHtml).toContain('ura-code-line');
  expect(getMarkdownHighlightStats().runs).toBe(1);

  const closedLines = codeLineElements(renderSafeMarkdown(`${openSource}\n\`\`\`\n`));
  expect(closedLines[1]?.innerHTML).toContain('ura-tok-string');
  expect(getMarkdownHighlightStats().runs).toBe(2);
  expect(getMarkdownHighlightStats().cacheHits).toBeGreaterThanOrEqual(1);

  // Finished content highlights even an unterminated fence.
  const finishedLines = renderLines(['```ts', 'const streamingFalseUnique = 1;'], {
    streaming: false,
  });
  expect(finishedLines[0]?.innerHTML).toContain('ura-tok-keyword');
});

test('streaming 300 chunks over 10 blocks x 200 lines highlights each closed block once', () => {
  resetMarkdownHighlightCacheForTests();
  const blocks: string[] = [];
  for (let block = 0; block < 10; block++) {
    const lines: string[] = [`Intro ${block}`, '', '```ts'];
    for (let line = 0; line < 200; line++) {
      lines.push(`const value${block}_${line} = compute${line}(${line});`);
    }
    lines.push('```', '');
    blocks.push(lines.join('\n'));
  }
  const full = blocks.join('\n');
  let html = '';
  for (let chunk = 1; chunk <= 300; chunk++) {
    const end = Math.floor((full.length * chunk) / 300);
    html = renderSafeMarkdown(full.slice(0, end));
  }
  const stats = getMarkdownHighlightStats();
  expect(stats.runs).toBeLessThanOrEqual(10);
  expect(stats.runs).toBe(10);
  expect(html).toContain('ura-tok-keyword');
  expect(html.match(/ura-code-line/g)).toHaveLength(2000);
}, 30_000);

test('highlight cache is bounded at 500 entries', () => {
  resetMarkdownHighlightCacheForTests();
  const blocks: string[] = [];
  for (let i = 0; i < 501; i++) {
    blocks.push(['```ts', `const unique${i} = ${i};`, '```', ''].join('\n'));
  }
  renderSafeMarkdown(blocks.join('\n'));
  const stats = getMarkdownHighlightStats();
  expect(stats.runs).toBe(501);
  expect(stats.cacheEntries).toBeLessThanOrEqual(500);
});
