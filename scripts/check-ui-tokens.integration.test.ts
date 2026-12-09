import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

// These cases start real processes (the checker CLI and Biome), so they live in the
// integration suite (AGENTS.md §7). The same rules are unit-tested without processes in
// check-ui-tokens.test.ts.

const SCRIPT_PATH = resolve(import.meta.dir, 'check-ui-tokens.ts');
const REPO_ROOT = resolve(import.meta.dir, '..');
const tempRoots: string[] = [];

function createTempWorkspace(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'usagii-ui-tokens-'));
  tempRoots.push(root);
  for (const [relPath, content] of Object.entries(files)) {
    const abs = join(root, relPath);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content, 'utf8');
  }
  return root;
}

function runCheckerCli(rootDir: string) {
  return Bun.spawnSync(['bun', 'run', SCRIPT_PATH, '--root', rootDir], {
    cwd: REPO_ROOT,
    stdout: 'pipe',
    stderr: 'pipe',
  });
}

afterEach(() => {
  while (tempRoots.length > 0) {
    const dir = tempRoots.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('check-ui-tokens CLI and Biome (integration)', () => {
  test('fails with exit 1 on JSX classList in primitives/** and components/primitives/** and hsl/oklch raw colors in features/**', () => {
    const root = createTempWorkspace({
      'packages/ui/src/primitives/controls/BadClassList.tsx': [
        'export function BadClassList(props: { active?: boolean }) {',
        '  return <div class="ura-btn" classList={{ \'bg-accent-solid\': Boolean(props.active) }} />;',
        '}',
      ].join('\n'),
      'packages/ui/src/components/primitives/LeakyCore.tsx': [
        "import { foo } from '../../features/chat/foo';",
        'export function LeakyCore() {',
        '  return <div classList={{ hidden: Boolean(foo) }} />;',
        '}',
      ].join('\n'),
      'packages/ui/src/features/bad/ModernColors.css': [
        '.bad {',
        '  color: hsl(210 50% 40%);',
        '  background: oklch(0.7 0.1 120);',
        '}',
      ].join('\n'),
    });

    const proc = runCheckerCli(root);
    const stderr = proc.stderr.toString();
    expect(proc.exitCode).toBe(1);
    expect(stderr).toContain(
      'packages/ui/src/primitives/controls/BadClassList.tsx:2 [no-primitive-classlist]',
    );
    expect(stderr).toContain(
      'packages/ui/src/components/primitives/LeakyCore.tsx:1 [no-primitive-boundary-import]',
    );
    expect(stderr).toContain(
      'packages/ui/src/components/primitives/LeakyCore.tsx:3 [no-primitive-classlist]',
    );
    expect(stderr).toContain(
      'packages/ui/src/features/bad/ModernColors.css:2 [no-hardcoded-color]',
    );
    expect(stderr).toContain(
      'packages/ui/src/features/bad/ModernColors.css:3 [no-hardcoded-color]',
    );
  });

  test('biome noRestrictedImports blocks features/* and adapters/* inside primitives/**', () => {
    const root = createTempWorkspace({
      'biome.json': readFileSync(join(REPO_ROOT, 'biome.json'), 'utf8'),
      'packages/ui/src/primitives/controls/LeakyPrimitive.tsx': [
        "import { chat } from '../../features/chat/store';",
        "import { adapter } from '../../adapters/fake';",
        'export const refs = [chat, adapter];',
        '',
      ].join('\n'),
    });

    const lint = Bun.spawnSync(
      [
        join(
          REPO_ROOT,
          'node_modules',
          '.bin',
          process.platform === 'win32' ? 'biome.exe' : 'biome',
        ),
        'lint',
        '--vcs-enabled=false',
        'packages/ui/src/primitives/controls/LeakyPrimitive.tsx',
      ],
      {
        cwd: root,
        stdout: 'pipe',
        stderr: 'pipe',
      },
    );
    expect(lint.exitCode).toBe(1);
    const output = lint.stdout.toString() + lint.stderr.toString();
    expect(output).toContain('noRestrictedImports');
  });
});
