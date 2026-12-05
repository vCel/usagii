import { expect, test } from 'bun:test';
import { isIMECompositionEvent } from '../src/lib/ime';
import { renderSafeMarkdown, sanitizeExternalHref } from '../src/lib/markdown';
import {
  canRedo,
  canSendDraft,
  canUndo,
  createOrderedDraft,
  failImageSlot,
  hasPendingOrFailedImages,
  insertForgeRefAt,
  insertTextAt,
  redo,
  removePart,
  reserveImageSlotAt,
  resolveImageSlot,
  toPlainPrompt,
  toWireParts,
  undo,
} from '../src/lib/ordered-draft';
import {
  capturePassageAnchorFromSelection,
  createPassageAnchor,
  formatAnchoredPassageQuote,
  locatePassageAnchor,
  snapOffsetsToGraphemes,
} from '../src/lib/passage-anchor';

test('isIMECompositionEvent blocks active IME composition and keyCode 229 frames', () => {
  expect(isIMECompositionEvent({ isComposing: true, keyCode: 13 })).toBe(true);
  expect(isIMECompositionEvent({ isComposing: false, keyCode: 229 })).toBe(true);
  expect(isIMECompositionEvent({ isComposing: false, keyCode: 13 })).toBe(false);
});

test('passage-anchor snaps surrogate pairs, ZWJ emoji, and CJK safely to grapheme boundaries', () => {
  const family = '\u{1F469}\u200D\u{1F469}\u200D\u{1F467}';
  const text = `Prefix ${family} こんにちは世界 suffix ${family} end`;
  const midEmoji = 'Prefix '.length + 2;
  const endMidKanji = text.indexOf('suffix') - 1;

  const snapped = snapOffsetsToGraphemes(text, midEmoji, endMidKanji);
  expect(snapped.utf16Start).toBe('Prefix '.length);
  expect(snapped.utf16End).toBe(text.indexOf(' suffix'));

  const anchor = createPassageAnchor(text, midEmoji, endMidKanji, {
    messageId: 'm-1',
    revision: 2,
    partOrdinal: 0,
  });
  expect(anchor).not.toBeNull();
  if (!anchor) {
    throw new Error('expected passage anchor');
  }
  expect(anchor.text).toBe(`${family} こんにちは世界`);
  expect(anchor.prefix).toBe('Prefix ');
  expect(anchor.suffix).toContain(' suffix ');

  // Disambiguates duplicate occurrences via surrounding context.
  const duplicate = `first ${anchor.text} alpha; second ${anchor.prefix}${anchor.text}${anchor.suffix}`;
  const located = locatePassageAnchor(duplicate, {
    ...anchor,
    utf16Start: 0,
    utf16End: anchor.text.length,
  });
  expect(located).not.toBeNull();
  expect(located?.start).toBeGreaterThan(duplicate.indexOf('second'));

  expect(formatAnchoredPassageQuote(anchor)).toContain(`> ${family}`);

  expect(
    createPassageAnchor('   \n  ', 0, 4, { messageId: 'm-1', revision: 0, partOrdinal: 0 }),
  ).toBeNull();

  // Collapsed cursor snap, >32 char context boundaries, single-occurrence & missing locate paths.
  expect(snapOffsetsToGraphemes(`ab${family}cd`, 4, 4)).toEqual({ utf16Start: 2, utf16End: 2 });
  const longText = `${'x'.repeat(40)}${family}${'y'.repeat(40)} needle ${'z'.repeat(40)}${family}${'w'.repeat(40)}`;
  const longAnchor = createPassageAnchor(
    longText,
    longText.indexOf('needle'),
    longText.indexOf('needle') + 'needle'.length,
    { messageId: 'm-2', revision: 1, partOrdinal: 0 },
  );
  expect(longAnchor).not.toBeNull();
  if (!longAnchor) {
    throw new Error('expected long passage anchor');
  }
  expect(
    locatePassageAnchor('unique needle text', { ...longAnchor, utf16Start: 99, utf16End: 105 }),
  ).toEqual({
    start: 7,
    end: 13,
  });
  expect(locatePassageAnchor('no match here', longAnchor)).toBeNull();
  expect(locatePassageAnchor(longText, { ...longAnchor, text: '' })).toBeNull();
  expect(
    locatePassageAnchor('dup foo and foo again', {
      messageId: 'm-3',
      revision: 1,
      partOrdinal: 0,
      utf16Start: 50,
      utf16End: 53,
      text: 'foo',
      prefix: '',
      suffix: '',
    }),
  ).toBeNull();
});

test('capturePassageAnchorFromSelection extracts exact text selection range', () => {
  const container = document.createElement('div');
  const p = document.createElement('p');
  p.textContent = 'First Alpha Second Alpha';
  container.appendChild(p);
  document.body.appendChild(container);

  try {
    const textNode = p.firstChild;
    const sel = window.getSelection();
    if (!textNode || !sel) {
      throw new Error('expected DOM text node and Selection');
    }
    const range = document.createRange();
    range.setStart(textNode, 19);
    range.setEnd(textNode, 24);
    sel.removeAllRanges();
    sel.addRange(range);

    const anchor = capturePassageAnchorFromSelection(
      container,
      { messageId: 'msg-9', revision: 1, partOrdinal: 0 },
      sel,
    );
    expect(anchor).not.toBeNull();
    expect(anchor?.text).toBe('Alpha');
    expect(anchor?.utf16Start).toBe(19);
    expect(anchor?.prefix).toBe('First Alpha Second ');
  } finally {
    window.getSelection()?.removeAllRanges();
    container.remove();
  }
});

test('renderSafeMarkdown strips unsafe HTML/URLs while keeping fenced code and Windows paths', () => {
  expect(sanitizeExternalHref('https://example.com/docs')).toBe('https://example.com/docs');
  expect(sanitizeExternalHref('mailto:test@example.com')).toBe('mailto:test@example.com');
  expect(sanitizeExternalHref('javascript:alert(1)')).toBeNull();
  expect(sanitizeExternalHref('java\tscript:alert(1)')).toBeNull();
  expect(sanitizeExternalHref('&#106;avascript:alert(1)')).toBeNull();
  expect(sanitizeExternalHref('data:text/html,<script>alert(1)</script>')).toBeNull();

  const md = [
    'See C:\\Users\\demo\\_work\\main.ts and [local](C:\\repo\\README.md).',
    '',
    'Valid: [site](https://example.com) and <script>alert(1)</script>',
    '',
    'Bad: [xss](javascript:alert(1)) and ![beacon](data:text/html,boom)',
    '',
    '```ts',
    'const path = "C:\\\\win\\\\file.ts";',
    '```',
  ].join('\n');

  const html = renderSafeMarkdown(md);
  expect(html).not.toContain('<script>');
  expect(html).not.toContain('javascript:');
  expect(html).not.toContain('<img');
  expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
  expect(html).toContain('C:\\Users\\demo\\_work\\main.ts');
  expect(html).toContain('data-local-path="true"');
  expect(html).toContain('href="https://example.com"');
  expect(html).toContain('rel="noopener noreferrer"');
  expect(html).toContain('<code class="language-ts">');
});

test('ordered-draft preserves paste order despite reversed async decode, mid-text typing, and undo/redo', () => {
  let doc = createOrderedDraft();
  doc = insertTextAt(doc, 'Before ');

  const first = reserveImageSlotAt(doc, { slotId: 'slot-1', label: 'first.png' });
  doc = first.state;

  const second = reserveImageSlotAt(doc, { slotId: 'slot-2', label: 'second.png' });
  doc = second.state;

  // Type between image 1 and image 2 while both are still decoding.
  doc = insertTextAt(doc, ' middle ', { partIndex: 2, offset: 0 });
  expect(hasPendingOrFailedImages(doc)).toBe(true);
  expect(canSendDraft(doc)).toBe(false);
  expect(() => toWireParts(doc)).toThrow('draft_has_incomplete_images');

  // Reversed async decode completion: slot-2 finishes before slot-1!
  doc = resolveImageSlot(doc, 'slot-2', {
    digest: 'b'.repeat(64),
    mediaType: 'image/png',
    width: 20,
    height: 20,
  });
  doc = resolveImageSlot(doc, 'slot-1', {
    digest: 'a'.repeat(64),
    mediaType: 'image/png',
    width: 10,
    height: 10,
  });

  doc = insertForgeRefAt(doc, { refId: 'ISS-42', label: 'Fix pipe', kindTag: 'issue' });

  expect(hasPendingOrFailedImages(doc)).toBe(false);
  expect(canSendDraft(doc)).toBe(true);
  expect(doc.parts.map((p) => p.kind)).toEqual(['text', 'image', 'text', 'image', 'forge_ref']);
  expect(doc.parts[1]?.kind === 'image' && doc.parts[1].label).toBe('first.png');
  expect(doc.parts[3]?.kind === 'image' && doc.parts[3].label).toBe('second.png');

  const prompt = toPlainPrompt(doc);
  expect(prompt).toContain(
    'Before [image: first.png] middle [image: second.png][issue ISS-42: Fix pipe]',
  );

  const wire = toWireParts(doc);
  expect(wire.length).toBe(5);
  expect(wire[1]).toMatchObject({ kind: 'image', digest: 'a'.repeat(64), label: 'first.png' });
  expect(wire[3]).toMatchObject({ kind: 'image', digest: 'b'.repeat(64), label: 'second.png' });
  expect(wire[4]).toMatchObject({ kind: 'forge_ref', refId: 'ISS-42', resourceKind: 'issue' });

  // Undo & redo keep resolved image metadata intact.
  expect(canUndo(doc)).toBe(true);
  doc = undo(doc); // removes forge_ref
  expect(doc.parts.map((p) => p.kind)).toEqual(['text', 'image', 'text', 'image']);
  expect(canRedo(doc)).toBe(true);
  doc = redo(doc);
  expect(doc.parts.map((p) => p.kind)).toEqual(['text', 'image', 'text', 'image', 'forge_ref']);

  // Fail-closed send blocking while failed image remains; removing clears block.
  const third = reserveImageSlotAt(doc, { slotId: 'slot-3', label: 'bad.png' });
  doc = failImageSlot(third.state, 'slot-3', 'invalid_image_header');
  expect(hasPendingOrFailedImages(doc)).toBe(true);
  expect(canSendDraft(doc)).toBe(false);

  const badPart = doc.parts.find((p) => p.kind === 'image' && p.slotId === 'slot-3');
  if (!badPart) {
    throw new Error('expected failed slot part');
  }
  doc = removePart(doc, badPart.id);
  expect(hasPendingOrFailedImages(doc)).toBe(false);
  expect(canSendDraft(doc)).toBe(true);
});
