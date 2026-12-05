/**
 * @primitive Local schema-aligned macro parser (engine service).
 * @invariants Only generated synchronous parse APIs; no LLM/request/stream calls.
 * Results remain untrusted candidates until shared Zod validation. Latency is
 * checked against malformed fixtures, not promised for unbounded input.
 * @consumers GenerativeUiStreamTransformer, semantic tool bridge, packaging tests.
 * @see https://docs.boundaryml.com/guide/baml-advanced/modular-api
 */
import { AsyncResource } from 'node:async_hooks';

// BAML's context constructor uses enterWith(). Isolate initialization AND every
// parse so it cannot leak its async context into callers (or Bun test hooks).
// A literal lazy require also lets Bun bundle the generated module.
// https://nodejs.org/api/async_context.html#asyncresourceruninasyncscopefn-thisarg-args
const parserScope = new AsyncResource('genui-local-sap');
const MAX_SAP_INPUT_CHARS = 65_536;

/**
 * Preserve unescaped inner quotes when the containing JSON grammar makes the
 * boundary unambiguous. Unlike SAP's best-effort string coercion, never drop
 * the remainder of a string. SAP still repairs trailing commas/partial braces.
 */
function normalizeInnerQuotes(text: string): string {
  if (text.length > MAX_SAP_INPUT_CHARS) throw new RangeError('genui_input_too_large');
  try {
    JSON.parse(text);
    return text;
  } catch {
    // Continue through the bounded syntax scanner for malformed/partial JSON.
  }
  const stack: Array<{ kind: '{' | '['; expectsKey: boolean }> = [];
  let quoted = false;
  let key = false;
  let escaped = false;
  let result = '';
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quoted) {
      if (escaped) {
        escaped = false;
      } else if (char === '\\') {
        escaped = true;
      } else if (char === '"') {
        let next = index + 1;
        while (next < text.length && /\s/.test(text[next] ?? '')) next += 1;
        const delimiter = text[next];
        const parent = stack.at(-1);
        if (
          !key &&
          ((delimiter === ']' && parent?.kind === '{') ||
            (delimiter === '}' && parent?.kind === '[')) &&
          text.slice(next + 1).trim() === ''
        ) {
          throw new Error('genui_ambiguous_json');
        }
        const canClose =
          delimiter === undefined ||
          (key
            ? delimiter === ':'
            : delimiter === ',' ||
              (parent?.kind === '{' && delimiter === '}') ||
              (parent?.kind === '[' && delimiter === ']'));
        if (canClose) {
          quoted = false;
        } else {
          result += '\\';
        }
      }
      result += char;
      continue;
    }
    if (char === '"') {
      quoted = true;
      key = stack.at(-1)?.expectsKey ?? false;
    } else if (char === '{' || char === '[') {
      stack.push({ kind: char, expectsKey: char === '{' });
    } else if (char === '}' || char === ']') {
      const expected = char === '}' ? '{' : '[';
      if (stack.at(-1)?.kind !== expected) throw new Error('genui_ambiguous_json');
      stack.pop();
    } else if (char === ':' && stack.at(-1)?.kind === '{') {
      const parent = stack.at(-1);
      if (parent) parent.expectsKey = false;
    } else if (char === ',' && stack.at(-1)?.kind === '{') {
      const parent = stack.at(-1);
      if (parent) parent.expectsKey = true;
    }
    result += char;
  }
  return result;
}

function parseInScope(text: string, partial: boolean): unknown {
  const normalized = normalizeInnerQuotes(text);
  return parserScope.runInAsyncScope(() => {
    const { b }: typeof import('./baml_client') = require('./baml_client');
    return partial ? b.parseStream.ParseMacro(normalized) : b.parse.ParseMacro(normalized);
  });
}

/** Parse a complete or malformed macro candidate locally via BAML SAP. */
export function parseMacroSpec(text: string): unknown {
  return parseInScope(text, false);
}

/** Recover available fields from an incomplete macro without calling a model. */
export function parsePartialMacroSpec(text: string): unknown {
  return parseInScope(text, true);
}
