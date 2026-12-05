import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const checker = fileURLToPath(new URL('./check-motion-boundaries.ts', import.meta.url));
const feature = 'packages/ui/src/features/sample';

function checkFixture(tracked: Record<string, string>, untracked: Record<string, string> = {}) {
  const cwd = mkdtempSync(join(tmpdir(), 'check-ui-tokens-'));
  try {
    function git(...args: string[]) {
      const result = Bun.spawnSync(['git', ...args], { cwd });
      if (result.exitCode !== 0) throw new Error(result.stderr.toString());
    }
    git('init', '-q');
    for (const [path, source] of Object.entries({ ...tracked, ...untracked })) {
      const target = join(cwd, path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, source);
    }
    git('add', '--', ...Object.keys(tracked));
    const result = Bun.spawnSync([process.execPath, checker], { cwd });
    return {
      code: result.exitCode,
      output: result.stdout.toString() + result.stderr.toString(),
    };
  } finally {
    rmSync(cwd, { force: true, recursive: true });
  }
}

test('rejects tracked Motion imports outside the motion primitive directory', () => {
  const sources = {
    'packages/shared/src/static.ts': "import { spring } from 'motion';",
    'packages/engine/src/dynamic.mts': 'void import(`motion/mini`);',
    'packages/ui/src/primitives/call.cjs': "const motion = require('motion/mini');",
    'packages/ui/src/primitives/member.js': "const motion = module.require('motion/mini');",
    'packages/ui/src/primitives/motion.ts': "export { animate } from 'motion/mini';",
    'packages/ui/src/primitives/dom.ts': "import { animate } from 'motion-dom';",
    'packages/ui/src/primitives/motion-other/all.ts': "export * from 'motion/mini';",
    'scripts/alias.cts': "import motion = require('motion');",
  };
  const result = checkFixture(sources);
  expect(result.code).toBe(1);
  for (const path of Object.keys(sources)) {
    expect(result.output).toContain(`${path}:1:`);
  }
});

test('rejects raw Tailwind motion utilities and feature-local inline motion', () => {
  const sources = {
    [`${feature}/attribute.tsx`]: '<div class="hover:transition-all motion-safe:animate-spin" />;',
    [`${feature}/custom.tsx`]: '<div class="motion-safe:animate-wiggle" />;',
    [`${feature}/class-list.tsx`]: "<div classList={{ 'group-hover:!transition': enabled }} />;",
    [`${feature}/template.tsx`]:
      '<div className={`base ${on ? "[&:hover]:animate-pulse!" : ""}`} />;',
    [`${feature}/arbitrary.tsx`]: '<div class="data-[state=open]:transition-[opacity,scale]" />;',
    [`${feature}/inline.tsx`]: '<div style={{ transitionProperty: "opacity" }} />;',
    [`${feature}/inline-string.tsx`]: '<div style="color: red; transition: opacity 1s" />;',
    [`${feature}/inline-keyframes.tsx`]:
      '<style>{`@keyframes fade { to { opacity: 1 } }`}</style>;',
    [`${feature}/js-assign.ts`]: 'el.style.transition = "opacity 1s";',
    [`${feature}/js-computed.ts`]: 'el.style["animation-name"] = "spin";',
    [`${feature}/js-set-property.ts`]: 'el.style.setProperty("transition-duration", "1s");',
  };
  const result = checkFixture(sources);
  expect(result.code).toBe(1);
  for (const path of Object.keys(sources)) {
    expect(result.output).toContain(`${path}:1:`);
  }
  for (const text of [
    'hover:transition-all',
    'motion-safe:animate-spin',
    '[&:hover]:animate-pulse!',
  ]) {
    expect(result.output).toContain(text);
  }
});

test('permits the primitive boundary, prose, tests, unrelated styles, and untracked files', () => {
  const result = checkFixture(
    {
      'packages/ui/src/primitives/motion/nested/allowed.ts':
        "import 'motion/mini'; export * from 'motion';",
      'packages/ui/src/primitives/other.tsx': '<div class="animate-spin" />;',
      'packages/ui/test/scenario.tsx': 'import "motion"; <div class="transition-all" />;',
      [`${feature}/scenario.test.tsx`]: 'import "motion"; <div class="transition-all" />;',
      [`${feature}/allowed.tsx`]: `
        // import 'motion/mini'; <div class="transition-all" />
        import 'motioning';
        import '../motion';
        const prose = "Use animate-spin and import 'motion/mini'";
        const properties = { transition: 'opacity', 'animation-name': 'spin' };
        <div title="animate-spin" style={{ '--transition-property': 'opacity' }}
          class="aura-animate-label aura-transition-help [color:var(--transition-color)]" />;
        <div style="--transition: fade; --text: 'transition: opacity'" />;
      `,
    },
    {
      [`${feature}/untracked.tsx`]: 'import "motion"; <div class="transition-all" />;',
    },
  );
  expect(result.code).toBe(0);
});
