import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { checkFeatureFile, checkPrimitiveFile } from './check-ui-tokens';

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

describe('check-ui-tokens', () => {
  test('exits 0 for compliant feature and primitive files', () => {
    const root = createTempWorkspace({
      'packages/ui/src/features/demo/DemoView.tsx': [
        "import { Button, Input, Select } from '../../primitives/controls';",
        '// Example comment mentioning #ff0000 and <button> and position: fixed must be ignored',
        'export function DemoView() {',
        '  return (',
        '    <div class="bg-bg-canvas text-fg-primary p-4 rounded-card" style={{ color: "var(--ura-fg-primary)" }}>',
        '      <Button variant="primary">Run</Button>',
        '      <Input placeholder="Search" />',
        '      <Select options={[]} />',
        '    </div>',
        '  );',
        '}',
      ].join('\n'),
      'packages/ui/src/features/demo/demo.css': [
        '/* Comment with rgb(0, 0, 0) and @keyframes ignored */',
        '.demo-row {',
        '  background: var(--ura-bg-surface);',
        '  border-color: var(--ura-border-subtle);',
        '}',
      ].join('\n'),
      'packages/ui/src/primitives/controls/DemoPrimitive.tsx': [
        "import type { ThemeColorMap } from '@usagii/shared';",
        "import { animate } from 'motion/mini';",
        'export function DemoPrimitive(props: { colors?: ThemeColorMap }) {',
        '  void animate;',
        '  return <div data-has-colors={Boolean(props.colors)} />;',
        '}',
      ].join('\n'),
    });

    const proc = runCheckerCli(root);
    expect(proc.exitCode).toBe(0);
    expect(proc.stderr.toString()).toBe('');
  });

  test('scans plain .ts files under features', () => {
    const root = createTempWorkspace({
      'packages/ui/src/features/bad/styles.ts': [
        "export const ROW = 'bg-[#11100e] transition-colors';",
        "export const OVERLAY = { position: 'fixed' };",
      ].join('\n'),
    });

    const proc = runCheckerCli(root);
    const stderr = proc.stderr.toString();
    expect(proc.exitCode).toBe(1);
    expect(stderr).toContain('packages/ui/src/features/bad/styles.ts:1 [no-hardcoded-color]');
    expect(stderr).toContain('packages/ui/src/features/bad/styles.ts:1 [no-adhoc-motion]');
    expect(stderr).toContain('packages/ui/src/features/bad/styles.ts:2 [no-feature-layout-chrome]');
  });

  test('fails with exit 1 on hardcoded colors, arbitrary brackets, and inline px styles', () => {
    const root = createTempWorkspace({
      'packages/ui/src/features/bad/BadStyles.tsx': [
        'export function BadStyles() {',
        '  return (',
        '    <div class="bg-[#11100e] text-[#fff] p-[12px] m-[8px] w-[320px] h-[40px] rounded-[10px]">',
        '      <span style={{ padding: "8px", color: "rgba(0, 0, 0, 0.5)" }}>Hi</span>',
        '      <span',
        '        style={{',
        '          marginTop: "12px",',
        '        }}',
        '      />',
        '    </div>',
        '  );',
        '}',
      ].join('\n'),
      'packages/ui/src/features/bad/bad.css': [
        '.bad {',
        '  color: #abc;',
        '  background: rgb(10, 20, 30);',
        '}',
      ].join('\n'),
    });

    const proc = runCheckerCli(root);
    const stderr = proc.stderr.toString();
    expect(proc.exitCode).toBe(1);
    expect(stderr).toContain('packages/ui/src/features/bad/BadStyles.tsx:3 [no-hardcoded-color]');
    expect(stderr).toContain(
      'packages/ui/src/features/bad/BadStyles.tsx:3 [no-arbitrary-tailwind]',
    );
    expect(stderr).toContain('packages/ui/src/features/bad/BadStyles.tsx:4 [no-hardcoded-color]');
    expect(stderr).toContain('packages/ui/src/features/bad/BadStyles.tsx:4 [no-inline-px-style]');
    expect(stderr).toContain('packages/ui/src/features/bad/BadStyles.tsx:7 [no-inline-px-style]');
    expect(stderr).toContain('packages/ui/src/features/bad/bad.css:2 [no-hardcoded-color]');
    expect(stderr).toContain('packages/ui/src/features/bad/bad.css:3 [no-hardcoded-color]');
  });

  test('fails with exit 1 on raw interactive tags, layout chrome, and ad-hoc motion in features', () => {
    const root = createTempWorkspace({
      'packages/ui/src/features/chrome/BadFeature.tsx': [
        'export function BadFeature() {',
        '  return (',
        '    <div class="transition-colors animate-pulse">',
        '      <button type="button">Raw</button>',
        '      <input type="text" />',
        '      <select />',
        '      <textarea />',
        '      <dialog open />',
        '    </div>',
        '  );',
        '}',
      ].join('\n'),
      'packages/ui/src/features/chrome/bad.css': [
        '.overlay { position: fixed; resize: both; }',
        '.scroll::-webkit-scrollbar { width: 4px; }',
        '@keyframes pulse-custom { from { opacity: 0; } to { opacity: 1; } }',
      ].join('\n'),
    });

    const proc = runCheckerCli(root);
    const stderr = proc.stderr.toString();
    expect(proc.exitCode).toBe(1);
    expect(stderr).toContain('packages/ui/src/features/chrome/BadFeature.tsx:3 [no-adhoc-motion]');
    expect(stderr).toContain(
      'packages/ui/src/features/chrome/BadFeature.tsx:4 [no-raw-interactive-tag]',
    );
    expect(stderr).toContain(
      'packages/ui/src/features/chrome/BadFeature.tsx:5 [no-raw-interactive-tag]',
    );
    expect(stderr).toContain(
      'packages/ui/src/features/chrome/BadFeature.tsx:6 [no-raw-interactive-tag]',
    );
    expect(stderr).toContain(
      'packages/ui/src/features/chrome/BadFeature.tsx:7 [no-raw-interactive-tag]',
    );
    expect(stderr).toContain(
      'packages/ui/src/features/chrome/BadFeature.tsx:8 [no-raw-interactive-tag]',
    );
    expect(stderr).toContain(
      'packages/ui/src/features/chrome/bad.css:1 [no-feature-layout-chrome]',
    );
    expect(stderr).toContain(
      'packages/ui/src/features/chrome/bad.css:2 [no-feature-layout-chrome]',
    );
    expect(stderr).toContain('packages/ui/src/features/chrome/bad.css:3 [no-adhoc-motion]');
  });

  test('fails with exit 1 when primitives import features, adapters, or domain schemas', () => {
    const root = createTempWorkspace({
      'packages/ui/src/primitives/shell/LeakyPrimitive.tsx': [
        "import { ChatView } from '../../features/chat/ChatView';",
        "import { createFakeAdapter } from '../../adapters/fake';",
        "import type { BrowserState, GitDiff } from '@usagii/shared';",
        "import type { SubagentStep } from '../../schemas/subagents';",
        'export const leaky = [ChatView, createFakeAdapter] as unknown as [BrowserState, GitDiff, SubagentStep];',
      ].join('\n'),
    });

    const proc = runCheckerCli(root);
    const stderr = proc.stderr.toString();
    expect(proc.exitCode).toBe(1);
    expect(stderr).toContain(
      'packages/ui/src/primitives/shell/LeakyPrimitive.tsx:1 [no-primitive-boundary-import]',
    );
    expect(stderr).toContain(
      'packages/ui/src/primitives/shell/LeakyPrimitive.tsx:2 [no-primitive-boundary-import]',
    );
    expect(stderr).toContain(
      'packages/ui/src/primitives/shell/LeakyPrimitive.tsx:3 [no-primitive-boundary-import]',
    );
    expect(stderr).toContain(
      'packages/ui/src/primitives/shell/LeakyPrimitive.tsx:4 [no-primitive-boundary-import]',
    );
  });

  test('unit helpers preserve exact line numbers and ignore URLs inside strings', () => {
    const featureViolations = checkFeatureFile(
      'packages/ui/src/features/url/Safe.tsx',
      'export const url = "https://example.com/#section";\nexport const bg = "var(--ura-bg-canvas)";\n',
    );
    expect(featureViolations).toEqual([]);

    const primitiveViolations = checkPrimitiveFile(
      'packages/ui/src/primitives/safe/Clean.ts',
      "import { COLOR_TOKEN_VARS } from '@usagii/shared';\nexport const tokens = COLOR_TOKEN_VARS;\n",
    );
    expect(primitiveViolations).toEqual([]);
  });

  test('biome noRestrictedImports blocks @kobalte/core and motion in features but allows them in primitives', () => {
    const restrictedSample = [
      "import { Dialog } from '@kobalte/core/dialog';",
      "import { animate } from 'motion/mini';",
      'export const refs = [Dialog, animate];',
      '',
    ].join('\n');
    const root = createTempWorkspace({
      'biome.json': readFileSync(join(REPO_ROOT, 'biome.json'), 'utf8'),
      'packages/ui/src/features/demo/BadImports.tsx': restrictedSample,
      'packages/ui/src/primitives/modal/GoodImports.tsx': restrictedSample,
    });

    const featureLint = Bun.spawnSync(
      [
        join(
          REPO_ROOT,
          'node_modules',
          '.bin',
          process.platform === 'win32' ? 'biome.exe' : 'biome',
        ),
        'lint',
        '--vcs-enabled=false',
        'packages/ui/src/features/demo/BadImports.tsx',
      ],
      {
        cwd: root,
        stdout: 'pipe',
        stderr: 'pipe',
      },
    );
    expect(featureLint.exitCode).toBe(1);
    const featureOutput = featureLint.stdout.toString() + featureLint.stderr.toString();
    expect(featureOutput).toContain('noRestrictedImports');

    const primitiveLint = Bun.spawnSync(
      [
        join(
          REPO_ROOT,
          'node_modules',
          '.bin',
          process.platform === 'win32' ? 'biome.exe' : 'biome',
        ),
        'lint',
        '--vcs-enabled=false',
        'packages/ui/src/primitives/modal/GoodImports.tsx',
      ],
      {
        cwd: root,
        stdout: 'pipe',
        stderr: 'pipe',
      },
    );
    expect(primitiveLint.exitCode).toBe(0);
  });

  test('fails with exit 1 when features/** imports @kobalte/core or motion/mini directly', () => {
    const root = createTempWorkspace({
      'packages/ui/src/features/bad/RestrictedImports.tsx': [
        "import { Dialog } from '@kobalte/core/dialog';",
        "import { animate } from 'motion/mini';",
        'export const x = [Dialog, animate];',
      ].join('\n'),
    });

    const proc = runCheckerCli(root);
    const stderr = proc.stderr.toString();
    expect(proc.exitCode).toBe(1);
    expect(stderr).toContain(
      'packages/ui/src/features/bad/RestrictedImports.tsx:1 [no-feature-restricted-import]',
    );
    expect(stderr).toContain(
      'packages/ui/src/features/bad/RestrictedImports.tsx:2 [no-feature-restricted-import]',
    );
  });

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
