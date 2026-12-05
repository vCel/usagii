/** Deterministic CJK pretokenization shared by document and query runs (S2.36). */

/**
 * Splits a string into Unicode code points joined by spaces. Applied to both
 * documents and queries so unspaced zh-Hans/zh-Hant/ja substrings match.
 */
export function pretokenize(text: string): string {
  return Array.from(text).join(' ');
}

/** Strips enclosing double quotes from a literal MATCH phrase. */
export function literalTerm(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

/** True when text contains a CJK code point. */
export function hasCjk(text: string): boolean {
  return /[\u3400-\u9fff\uf900-\ufaff]/.test(text);
}
