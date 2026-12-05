import { defineConfig } from 'oxlint';

export default defineConfig({
  options: {
    typeAware: true,
    typeCheck: false,
  },
  settings: {
    shadcn: {
      componentImports: ['(?:^|/)primitives(?:/|$)', '(?:^|/)components/primitives(?:/|$)'],
      ignoreImports: ['(?:^|/)primitives/icon(?:/|$)'],
      note: 'See docs/DESIGN_SYSTEM.md and docs/PRIMITIVES.md for Usagii component contracts.',
    },
  },
  plugins: ['typescript', 'unicorn', 'oxc', 'import'],
  categories: {
    correctness: 'error',
    suspicious: 'warn',
  },
  rules: {
    // Type-aware promise & correctness rules
    'typescript/no-floating-promises': 'error',
    'typescript/no-misused-promises': 'error',
    'typescript/await-thenable': 'error',
    'typescript/no-for-in-array': 'error',
    'typescript/no-implied-eval': 'error',
    'typescript/require-array-sort-compare': 'error',
    // SolidJS uses `let el!: HTMLElement;` for JSX `ref={el}` bindings.
    'eslint/no-unassigned-vars': 'off',
    // Bun tests and SolidJS accessors intentionally pass/assert unbound methods.
    'typescript/unbound-method': 'off',
    // Disable stylistic / noisy rules that overlap with Biome or intentional patterns
    'unicorn/filename-case': 'off',
    'unicorn/no-null': 'off',
    'unicorn/consistent-function-scoping': 'off',
    'unicorn/no-array-sort': 'off',
    'unicorn/no-array-reverse': 'off',
    'unicorn/no-useless-spread': 'off',
    'unicorn/no-new-array': 'off',
    'unicorn/no-useless-fallback-in-spread': 'off',
    'eslint/no-underscore-dangle': 'off',
    'typescript/consistent-return': 'off',
    'typescript/no-unsafe-type-assertion': 'off',
    'typescript/no-unnecessary-type-assertion': 'off',
    'typescript/no-meaningless-void-operator': 'off',
    'typescript/no-redundant-type-constituents': 'off',
    'typescript/no-base-to-string': 'off',
    'typescript/no-this-alias': 'off',
    'import/no-unassigned-import': 'off',
  },
  overrides: [
    {
      files: ['**/*.test.{ts,tsx}'],
      rules: {
        // `await expect(...).rejects.toThrow()` in bun:test types `rejects` as non-thenable.
        'typescript/await-thenable': 'off',
      },
    },
    {
      files: ['packages/ui/**/*.{ts,tsx}'],
      jsPlugins: ['eslint-plugin-solid'],
      rules: {
        'solid/reactivity': 'warn',
        'solid/no-destructure': 'error',
        'solid/prefer-for': 'error',
        'solid/components-return-once': 'error',
        'solid/jsx-no-duplicate-props': 'error',
        'solid/jsx-no-script-url': 'error',
        'solid/no-innerhtml': 'warn',
        'solid/no-react-deps': 'error',
        'solid/no-react-specific-props': 'error',
        'solid/event-handlers': 'warn',
      },
    },
    {
      files: ['packages/ui/src/features/**/*.{ts,tsx}', 'packages/ui/src/dev/**/*.{ts,tsx}'],
      jsPlugins: ['eslint-plugin-solid', '@shadcn/lint'],
      rules: {
        'shadcn/no-restyle': [
          'error',
          {
            allow: ['layout'],
            contracts: [
              { pattern: '^(?:GlassPopover|SmartScrollArea)$', allow: ['layout', 'spacing'] },
              { pattern: '^ActionRow$', allow: ['layout', 'ura-ctx-task-row'] },
            ],
          },
        ],
        'shadcn/no-raw-colors': 'error',
        'shadcn/no-arbitrary-values': 'error',
        'shadcn/no-inline-styles': 'error',
        'shadcn/no-unknown-classes': 'error',
      },
    },
  ],
  ignorePatterns: [
    'conductor/**',
    '**/dist/**',
    '**/.tsbuild/**',
    'src-tauri/**',
    'packages/engine/src/genui/baml_client/**',
    'packages/engine/test/fixtures/**',
    'docs/**',
    '.openchamber/**',
    '.tmp-test/**',
    'node_modules/**',
    'coverage/**',
  ],
});
