import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

/**
 * Release gate: `scripts/check-ui-tokens.ts` is the first step of `bun run verify`. These tests drive the
 * CLI exactly as `verify` does (spawned, `--root` pointed at a scratch workspace) and assert on its exit
 * code and `file:line [rule]` output, so a regression in the gate fails CI rather than silently passing.
 */

const REPO_ROOT = resolve(import.meta.dir, '..');
const SCRIPT_PATH = join(REPO_ROOT, 'scripts/check-ui-tokens.ts');
const tempRoots: string[] = [];

function workspace(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'usagii-ui-gate-'));
  tempRoots.push(root);
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(root, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content, 'utf8');
  }
  return root;
}

function runGate(root: string): { exitCode: number; stderr: string } {
  const proc = Bun.spawnSync(['bun', 'run', SCRIPT_PATH, '--root', root], {
    cwd: REPO_ROOT,
    stdout: 'pipe',
    stderr: 'pipe',
  });
  return { exitCode: proc.exitCode ?? -1, stderr: proc.stderr.toString() };
}

afterEach(() => {
  for (const root of tempRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const FEATURE = 'packages/ui/src/features/settings/SkillsList.tsx';
const PRIMITIVE = 'packages/ui/src/primitives/list/SkillRow.tsx';

describe('check-ui-tokens release gate (CLI)', () => {
  test('clean --ura-* tokens and <PillButton /> pass with exit 0', () => {
    const root = workspace({
      [FEATURE]: [
        "import { PillButton } from '../../primitives/controls/PillButton';",
        'export const SkillsList = () => (',
        '  <div class="bg-bg-elevated rounded-pill text-accent-fg" style={{ color: "var(--ura-accent-fg)" }}>',
        '    <PillButton variant="secondary">Import</PillButton>',
        '  </div>',
        ');',
      ].join('\n'),
      'packages/ui/src/features/settings/skills.css':
        '.ura-skill-row { border-radius: var(--ura-radius-pill); color: var(--ura-accent-fg); }\n',
      [PRIMITIVE]: "import { cn } from '../../lib/cn';\nexport const SkillRow = () => cn('a');\n",
    });
    const result = runGate(root);
    expect(result.stderr).toBe('');
    expect(result.exitCode).toBe(0);
  });

  test.each([
    ['hex color', 'const c = "#ff8800";', 'no-hardcoded-color'],
    ['rgb() color', 'const c = "rgb(1, 2, 3)";', 'no-hardcoded-color'],
    ['hsl() color', 'const c = "hsl(20 80% 50%)";', 'no-hardcoded-color'],
    ['hsla() color', 'const c = "hsla(20, 80%, 50%, 0.5)";', 'no-hardcoded-color'],
    ['arbitrary color bracket', 'const k = "bg-[#123456]";', 'no-arbitrary-tailwind'],
    ['arbitrary spacing bracket', 'const k = "p-[13px]";', 'no-arbitrary-tailwind'],
    ['arbitrary radius bracket', 'const k = "rounded-[7px]";', 'no-arbitrary-tailwind'],
    [
      'raw <button>',
      'export const X = () => <button type="button">Go</button>;',
      'no-raw-interactive-tag',
    ],
    ['raw <input>', 'export const X = () => <input />;', 'no-raw-interactive-tag'],
    ['raw <select>', 'export const X = () => <select />;', 'no-raw-interactive-tag'],
    ['raw <textarea>', 'export const X = () => <textarea />;', 'no-raw-interactive-tag'],
    ['raw <dialog>', 'export const X = () => <dialog open />;', 'no-raw-interactive-tag'],
  ])('features/: %s fails with file:line output', (_label, line, rule) => {
    const root = workspace({ [FEATURE]: `// header\n${line}\n` });
    const result = runGate(root);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(`${FEATURE}:2 [${rule}]`);
  });

  test('custom ::-webkit-scrollbar in a feature stylesheet fails', () => {
    const root = workspace({
      'packages/ui/src/features/settings/skills.css':
        '.list {\n  overflow: auto;\n}\n.list::-webkit-scrollbar { width: 0; }\n',
    });
    const result = runGate(root);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(
      'packages/ui/src/features/settings/skills.css:4 [no-feature-layout-chrome]',
    );
  });

  test('primitives/ -> features/ import fails (static, re-export and dynamic)', () => {
    const root = workspace({
      [PRIMITIVE]: [
        "import { SkillsList } from '../../features/settings/SkillsList';",
        "export { x } from '../../features/chat/x';",
        "const lazy = () => import('../../features/diff/y');",
        'export { SkillsList, lazy };',
      ].join('\n'),
    });
    const result = runGate(root);
    expect(result.exitCode).toBe(1);
    for (const line of [1, 2, 3]) {
      expect(result.stderr).toContain(`${PRIMITIVE}:${line} [no-primitive-boundary-import]`);
    }
  });

  test('violations in comments are ignored', () => {
    const root = workspace({
      [FEATURE]: '// was #ff0000 and <button>\n/* hsl(1 2% 3%) */\nexport const ok = 1;\n',
    });
    expect(runGate(root).exitCode).toBe(0);
  });

  test('rejects legacy 20px-24px radius tokens and role-based .rounded-floating overrides', () => {
    const root = workspace({
      'packages/ui/src/styles/tokens.css': [
        ':root {',
        '  --ura-radius-row: 8px;',
        '  --ura-radius-control: 12px;',
        '  --ura-radius-floating: 24px;',
        '  --ura-radius-panel: 16px;',
        '  --ura-radius-pill: 9999px;',
        '  --ura-radius-card: 20px;',
        '}',
      ].join('\n'),
      'packages/ui/src/styles/index.css': [
        '[role="menu"].rounded-floating {',
        '  border-radius: 14px;',
        '}',
      ].join('\n'),
    });
    const result = runGate(root);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('[invalid-radius-scale-value]');
    expect(result.stderr).toContain('[no-deprecated-radius-token]');
    expect(result.stderr).toContain('[no-floating-radius-override]');
  });

  test('the real repository passes the gate', () => {
    const result = runGate(REPO_ROOT);
    expect(result.stderr).toBe('');
    expect(result.exitCode).toBe(0);
  });
});
