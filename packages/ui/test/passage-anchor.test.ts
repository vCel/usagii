import { afterEach, expect, test } from 'bun:test';
import { renderSafeMarkdown } from '../src/lib/markdown';
import {
  capturePassageAnchorFromSelection,
  createPassageAnchor,
  getLegacyPassageText,
  getPassageText,
  getPassageTextModel,
  locatePassageAnchor,
  type PassageAnchor,
  passageContentRevision,
  resolvePassageAnchor,
  resolvePassageAnchorInElement,
  snapOffsetsToGraphemes,
} from '../src/lib/passage-anchor';

const META = { messageId: 'm-1', revision: 1, partOrdinal: 0 } as const;
const mounted: HTMLElement[] = [];

afterEach(() => {
  window.getSelection()?.removeAllRanges();
  for (const el of mounted.splice(0)) el.remove();
});

function mount(html: string): HTMLDivElement {
  const root = document.createElement('div');
  root.innerHTML = html;
  document.body.appendChild(root);
  mounted.push(root);
  return root;
}

function textNodeContaining(root: Node, needle: string): Text {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if ((node as Text).data.includes(needle)) return node as Text;
  }
  throw new Error(`no text node contains ${needle}`);
}

function select(startNode: Node, startOffset: number, endNode: Node, endOffset: number): Selection {
  const selection = window.getSelection();
  if (!selection) throw new Error('expected Selection');
  const range = document.createRange();
  range.setStart(startNode, startOffset);
  range.setEnd(endNode, endOffset);
  selection.removeAllRanges();
  selection.addRange(range);
  return selection;
}

function requireAnchor(anchor: PassageAnchor | null): PassageAnchor {
  if (!anchor) throw new Error('expected passage anchor');
  return anchor;
}

/** Reference snapping over the whole text, as the module did before windowing. */
function referenceSnap(text: string, lo: number, hi: number): [number, number] {
  const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  let start = lo;
  let end = hi;
  for (const seg of segmenter.segment(text)) {
    const segEnd = seg.index + seg.segment.length;
    if (seg.index <= lo && lo < segEnd) start = seg.index;
    if (lo === hi) {
      if (seg.index <= lo && lo < segEnd) end = seg.index;
    } else if (seg.index < hi && hi <= segEnd) {
      end = segEnd;
    }
  }
  return [start, lo === hi ? start : end];
}

test('cross-paragraph selections keep a separator instead of merging words', () => {
  const root = mount(
    '<p>Hello world</p>\n<p>Next para</p>\n<ul>\n<li>one</li>\n<li>two</li>\n</ul>',
  );
  expect(getPassageText(root)).toBe('Hello world\nNext para\none\ntwo');

  const first = textNodeContaining(root, 'Hello');
  const second = textNodeContaining(root, 'Next');
  const anchor = requireAnchor(
    capturePassageAnchorFromSelection(root, META, select(first, 6, second, 4)),
  );
  expect(anchor.v).toBe(2);
  expect(anchor.text).toBe('world\nNext');
  expect(anchor.prefix).toBe('Hello ');
  expect(anchor.suffix).toBe(' para\none\ntwo');
  expect(resolvePassageAnchorInElement(root, anchor, META)).toEqual({
    status: 'exact',
    confidence: 1,
    start: 6,
    end: 16,
  });

  // Element-level boundaries (e.g. triple-click) map to the same model.
  const li = root.querySelectorAll('li');
  const items = requireAnchor(
    capturePassageAnchorFromSelection(root, META, select(li[0] as Node, 0, li[1] as Node, 1)),
  );
  expect(items.text).toBe('one\ntwo');
});

test('tables use tabs between cells and newlines between rows; <br> is a newline', () => {
  const root = mount(
    '<table>\n<thead>\n<tr>\n<th>A</th>\n<th>B</th>\n</tr>\n</thead>\n<tbody>\n<tr>\n<td><p>1</p></td>\n<td>2</td>\n</tr>\n</tbody>\n</table>\n<p>x<br>y<br></p><p>z</p>',
  );
  expect(getPassageText(root)).toBe('A\tB\n1\t2\nx\ny\nz');

  const anchor = requireAnchor(
    capturePassageAnchorFromSelection(
      root,
      META,
      select(textNodeContaining(root, 'x'), 0, textNodeContaining(root, 'y'), 1),
    ),
  );
  expect(anchor.text).toBe('x\ny');
});

test('non-rendered and decorative nodes are skipped (code-block chrome, hidden, aria-hidden)', () => {
  const root = mount(
    `${renderSafeMarkdown('Intro\n\n```ts\nconst a = 1;\nlet b;\n```\n\nOutro')}` +
      '<span aria-hidden="true">decor</span><script>evil()</script><style>.x{}</style>' +
      '<div hidden>secret</div><span class="sr-only">Assistant</span><button type="button">Show more</button>',
  );
  const text = getPassageText(root);
  expect(text).toContain('Intro\n');
  expect(text).toContain('const a = 1;\nlet b;');
  expect(text).toContain('\nOutro');
  for (const junk of ['decor', 'evil', '.x{}', 'secret', 'Assistant', 'Show more', 'Copy']) {
    expect(text).not.toContain(junk);
  }
  // Line numbers and the language label are not part of the passage.
  expect(text).not.toMatch(/(^|\n)ts/);
  expect(text).not.toMatch(/\n1const/);

  // A selection that ends inside a skipped node clamps to the surrounding text.
  const decor = textNodeContaining(root, 'decor');
  const anchor = requireAnchor(
    capturePassageAnchorFromSelection(
      root,
      META,
      select(textNodeContaining(root, 'Outro'), 0, decor, 3),
    ),
  );
  expect(anchor.text).toBe('Outro');
});

test('the text model is memoized per element and rebuilt when nodes are replaced', () => {
  const root = mount('<p>alpha beta</p><p>gamma</p>');
  const model = getPassageTextModel(root);
  expect(getPassageTextModel(root)).toBe(model);

  // Same text, new nodes: capture must still map the selection correctly.
  root.innerHTML = '<p>alpha beta</p><p>gamma</p>';
  const anchor = requireAnchor(
    capturePassageAnchorFromSelection(
      root,
      META,
      select(textNodeContaining(root, 'gamma'), 0, textNodeContaining(root, 'gamma'), 5),
    ),
  );
  expect(anchor.utf16Start).toBe('alpha beta\n'.length);

  root.innerHTML = '<p>alpha beta</p><p>gamma delta</p>';
  expect(getPassageTextModel(root)).not.toBe(model);
  expect(getPassageText(root)).toBe('alpha beta\ngamma delta');
});

test('v1 anchors (no version) still resolve against the legacy concatenation model', () => {
  const root = mount('<p>Hello world</p><p>Next para</p>');
  const legacy = getLegacyPassageText(root);
  expect(legacy).toBe('Hello worldNext para');
  const start = legacy.indexOf('worldNext');
  const created = requireAnchor(createPassageAnchor(legacy, start, start + 9, META));
  const { v: _v, ...v1 } = created;
  expect(v1.text).toBe('worldNext');

  expect(resolvePassageAnchorInElement(root, v1)).toMatchObject({ status: 'exact', start });
  expect(resolvePassageAnchorInElement(root, { ...v1, v: 1 })).toMatchObject({ status: 'exact' });
  // The same anchor marked v2 does not exist in the block-aware model.
  expect(resolvePassageAnchorInElement(root, { ...v1, v: 2 }).status).toBe('not_found');
});

test('occurrences beyond the first 200 are found', () => {
  const text = `${'needle filler '.repeat(500)}needle UNIQUE tail`;
  const start = text.lastIndexOf('needle');
  const anchor = requireAnchor(createPassageAnchor(text, start, start + 6, META));
  const shifted = { ...anchor, utf16Start: 0, utf16End: 6 };
  expect(resolvePassageAnchor(text, shifted)).toMatchObject({ status: 'relocated', start });
  expect(locatePassageAnchor(text, shifted)).toEqual({ start, end: start + 6 });
});

test('closest exact-context occurrence wins and the scan stops early', () => {
  const block = 'ctx-a needle ctx-b. ';
  const text = block.repeat(50);
  const anchor = requireAnchor(createPassageAnchor(text, 6, 12, META));
  const origin = block.length * 30 + 6;
  expect(
    resolvePassageAnchor(text, { ...anchor, utf16Start: origin + 3, utf16End: origin + 9 }),
  ).toMatchObject({ status: 'relocated', start: origin });
});

test('a changed revision requires a context match; duplicates never resolve blindly', () => {
  const original = 'alpha foo beta. gamma foo delta.';
  const second = original.lastIndexOf('foo');
  const anchor = requireAnchor(createPassageAnchor(original, second, second + 3, META));

  // Reordered content: follows the context, not the stale offset.
  const reordered = 'gamma foo delta. alpha foo beta.';
  expect(resolvePassageAnchor(reordered, anchor, { ...META, revision: 2 })).toMatchObject({
    status: 'relocated',
    start: reordered.indexOf('foo'),
  });

  // Context gone, duplicates remain: ambiguous rather than the wrong `foo`.
  const rewritten = 'one foo two. three foo four, five six seven.';
  expect(resolvePassageAnchor(rewritten, anchor, { ...META, revision: 2 }).status).toBe(
    'ambiguous',
  );
  expect(locatePassageAnchor(rewritten, anchor, { ...META, revision: 2 })).toBeNull();

  // A lone occurrence without context: accepted only when the revision is unchanged.
  const lone = 'nothing but foo remains here at all';
  expect(resolvePassageAnchor(lone, anchor, { ...META, revision: 2 }).status).toBe('ambiguous');
  expect(resolvePassageAnchor(lone, anchor, META)).toMatchObject({
    status: 'relocated',
    start: lone.indexOf('foo'),
  });

  // Partially edited context still relocates to the most similar occurrence.
  const tweaked = 'alpha foo beta. gamma foo delta!';
  expect(resolvePassageAnchor(tweaked, anchor, { ...META, revision: 2 })).toMatchObject({
    status: 'relocated',
    start: tweaked.lastIndexOf('foo'),
  });
});

test('passageContentRevision is stable per text and changes when message text changes', () => {
  const original = 'alpha foo beta. gamma foo delta.';
  const revision = passageContentRevision(original);
  expect(passageContentRevision(original)).toBe(revision);
  // Same-length substitution and streamed appends both count as a new revision.
  expect(passageContentRevision(original.replace('alpha', 'Alpha'))).not.toBe(revision);
  expect(passageContentRevision(`${original} streamed more`)).not.toBe(revision);

  // Anchors created with the content revision trip the changed-revision guard
  // after an edit, instead of blindly trusting a lone remaining occurrence.
  const second = original.lastIndexOf('foo');
  const anchor = requireAnchor(
    createPassageAnchor(original, second, second + 3, {
      messageId: 'm-1',
      revision,
      partOrdinal: 0,
    }),
  );
  expect(anchor.revision).toBe(revision);
  const rewritten = 'one foo two. three foo four, five six seven.';
  expect(
    resolvePassageAnchor(rewritten, anchor, {
      messageId: 'm-1',
      revision: passageContentRevision(rewritten),
      partOrdinal: 0,
    }).status,
  ).toBe('ambiguous');
  // The unchanged revision (hash of the original text) keeps the lone-match path.
  const lone = 'nothing but foo remains here at all';
  expect(
    resolvePassageAnchor(lone, anchor, { messageId: 'm-1', revision, partOrdinal: 0 }),
  ).toMatchObject({ status: 'relocated', start: lone.indexOf('foo') });
});

test('a different messageId or partOrdinal does not resolve', () => {
  const text = 'some unique passage';
  const anchor = requireAnchor(createPassageAnchor(text, 5, 11, META));
  expect(resolvePassageAnchor(text, anchor, { messageId: 'm-2' })).toEqual({
    status: 'not_found',
    confidence: 0,
  });
  expect(locatePassageAnchor(text, anchor, { messageId: 'm-2' })).toBeNull();
  expect(resolvePassageAnchor(text, anchor, { ...META, partOrdinal: 3 }).status).toBe('not_found');
  expect(resolvePassageAnchor(text, anchor, META).status).toBe('exact');
});

test('windowed snapping matches full segmentation for ZWJ emoji, flags and surrogates', () => {
  const family = '\u{1F469}‍\u{1F469}‍\u{1F467}';
  const flag = '\u{1F1EF}\u{1F1F5}';
  const zalgo = `e${'́'.repeat(150)}`;
  const samples = [
    `${'x'.repeat(70)}${family}${'y'.repeat(70)}`,
    family.repeat(80),
    `${flag.repeat(90)}a${flag.repeat(3)}`,
    `abc${zalgo}def`,
    `pre ${'こんにちは世界'.repeat(30)} ${family} post`,
    `؀123 ${'\u{1F600}'.repeat(60)}`,
  ];
  for (const text of samples) {
    for (let i = 0; i <= text.length; i += 7) {
      const j = Math.min(text.length, i + 13);
      const [rs, re] = referenceSnap(text, i, j);
      expect(snapOffsetsToGraphemes(text, i, j)).toEqual({ utf16Start: rs, utf16End: re });
      const [cs] = referenceSnap(text, i, i);
      expect(snapOffsetsToGraphemes(text, i, i)).toEqual({ utf16Start: cs, utf16End: cs });
    }
  }

  // Anchors never split a cluster, so their text round-trips through locate.
  const text = `intro ${family.repeat(40)} outro`;
  const anchor = requireAnchor(createPassageAnchor(text, 50, 60, META));
  expect(anchor.text.codePointAt(0)).toBe(0x1f469);
  expect([...new Intl.Segmenter().segment(anchor.text)].every((s) => s.segment === family)).toBe(
    true,
  );
  expect(locatePassageAnchor(text, anchor, META)).toEqual({
    start: anchor.utf16Start,
    end: anchor.utf16End,
  });
});

test('capture and locate stay fast on a 200 KB message', () => {
  const paragraphs: string[] = [];
  let size = 0;
  for (let i = 0; size < 200_000; i++) {
    const line = `Paragraph ${i} with some ordinary prose, a family \u{1F469}‍\u{1F469}‍\u{1F467} and more words.`;
    paragraphs.push(`<p>${line}</p>`);
    size += line.length;
  }
  const root = mount(paragraphs.join('\n'));
  const target = textNodeContaining(root, 'Paragraph 1500 ');

  const started = performance.now();
  let anchor: PassageAnchor | null = null;
  for (let i = 0; i < 20; i++) {
    anchor = capturePassageAnchorFromSelection(root, META, select(target, 3, target, 40));
  }
  const captured = requireAnchor(anchor);
  for (let i = 0; i < 20; i++) {
    expect(resolvePassageAnchorInElement(root, captured, META).status).toBe('exact');
    expect(
      resolvePassageAnchorInElement(root, { ...captured, utf16Start: 0, utf16End: 37 }, META)
        .status,
    ).toBe('relocated');
  }
  const elapsed = performance.now() - started;
  expect(getPassageText(root).length).toBeGreaterThan(200_000);
  expect(elapsed).toBeLessThan(2_000);
});
