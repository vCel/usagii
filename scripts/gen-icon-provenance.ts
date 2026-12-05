/**
 * Regenerates `packages/ui/src/assets/provider-icons/PROVENANCE.md` from the icon manifest
 * (`packages/ui/src/assets/provider-icons/manifest.ts`).
 *
 *   bun scripts/gen-icon-provenance.ts           write the file
 *   bun scripts/gen-icon-provenance.ts --check   exit 1 if the file is out of date
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { renderProvenance } from '../packages/ui/src/assets/provider-icons/provenance';

const PROVENANCE_PATH = fileURLToPath(
  new URL('../packages/ui/src/assets/provider-icons/PROVENANCE.md', import.meta.url),
);

const expected = renderProvenance();
const current = readFileSync(PROVENANCE_PATH, 'utf8').replace(/\r\n/g, '\n');

if (process.argv.includes('--check')) {
  if (current !== expected) {
    console.error('PROVENANCE.md is out of date; run `bun scripts/gen-icon-provenance.ts`.');
    process.exit(1);
  }
  console.log('PROVENANCE.md is up to date.');
} else if (current === expected) {
  console.log('PROVENANCE.md already up to date.');
} else {
  writeFileSync(PROVENANCE_PATH, expected);
  console.log(`Wrote ${PROVENANCE_PATH}`);
}
