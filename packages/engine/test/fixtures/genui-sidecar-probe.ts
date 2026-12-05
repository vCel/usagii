import { createSpecStreamCompiler } from '@json-render/core';
import { parseMacroSpec, parsePartialMacroSpec } from '../../src/genui/baml-sap';
import {
  compileGenerativeUiPrompt,
  measureGenUiBundleTokens,
} from '../../src/genui/catalog-compiler';

const originalFetch = globalThis.fetch;
globalThis.fetch = Object.assign(
  () => {
    throw new Error('GenUI probe cannot access network');
  },
  { preconnect: originalFetch.preconnect },
);
const malformed = '{"type":"Diagram","props":{"kind":"flowchart","code":"A["Hello"]-->B",}}';
const partial = '{"type":"Diagram","props":{"kind":"flowchart","code":"A-->B"';
parseMacroSpec(malformed);
parsePartialMacroSpec(partial);
const started = performance.now();
const parsed = parseMacroSpec(malformed);
const streamed = parsePartialMacroSpec(partial);
const elapsedMs = performance.now() - started;
if (elapsedMs >= 10) throw new Error(`SAP repair exceeds 10ms: ${elapsedMs}`);
if (
  JSON.stringify(parsed) !==
  '{"type":"Diagram","props":{"kind":"flowchart","code":"A[\\"Hello\\"]-->B"}}'
) {
  throw new Error('SAP malformed string fidelity failed');
}
if (!streamed) throw new Error('SAP partial parse failed');
const compiler = createSpecStreamCompiler();
compiler.push('{"op":"add","path":"/root","value":"main"}\n');
if (JSON.stringify(compiler.getResult()) !== '{"root":"main"}') {
  throw new Error('Deterministic patch application failed');
}
const frontierTokens = measureGenUiBundleTokens(
  compileGenerativeUiPrompt('frontier-spec', 'auto'),
).totalBpeTokens;
const guidedTokens = measureGenUiBundleTokens(
  compileGenerativeUiPrompt('guided-tools', 'auto'),
).totalBpeTokens;
const markdownTokens = measureGenUiBundleTokens(
  compileGenerativeUiPrompt('markdown-only', 'auto'),
).totalBpeTokens;
if (frontierTokens > 360 || guidedTokens > 360 || markdownTokens !== 0) {
  throw new Error('GenUI catalog token budget exceeded');
}
console.log(JSON.stringify({ ok: true, elapsedMs, frontierTokens, guidedTokens }));
