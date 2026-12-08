import { defineConfig } from 'oxlint';

export default defineConfig({
  options: {
    typeAware: true,
    typeCheck: false,
  },
  settings: {
    shadcn: {
      componentImports: [
        '(?:^|/)primitives(?:/index)?(?:/|$)',
        '(?:^|/)components/primitives(?:/index)?(?:/|$)',
      ],
      ignoreImports: ['(?:^|/)primitives/icon(?:/|$)', '(?:^|/)primitives/motion(?:/|$)'],
      themeImports: ['(?:^|/)styles/(?:index|tokens)\\.css$'],
      mergeFunctions: ['cn'],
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
            message: {
              color:
                '"{{className}}" cannot override color on <{{component}}>. Use a semantic variant/tone prop instead.',
              spacing:
                '"{{className}}" cannot override padding on <{{component}}>. Use the size/compact prop, or apply margin/gap on the parent.',
              shape:
                '"{{className}}" cannot override border-radius on <{{component}}>. Primitives own 9999px pill vs 8px row geometry via the radius prop.',
            },
            contracts: [
              {
                pattern: '^(?:Button|PillButton|IconButton)$',
                allow: [
                  'w-full',
                  'flex-1',
                  'min-w-0',
                  'shrink-0',
                  'mt-*',
                  'mr-*',
                  'mb-*',
                  'ml-*',
                  'mx-*',
                  'my-*',
                  'self-*',
                  'justify-self-*',
                  'col-span-*',
                  'order-*',
                ],
                deny: [
                  'bg-*',
                  'text-*',
                  'border-*',
                  'p-*',
                  'px-*',
                  'py-*',
                  'pt-*',
                  'pr-*',
                  'pb-*',
                  'pl-*',
                  'rounded-*',
                ],
                message: {
                  color:
                    '"{{className}}" is not allowed on <{{component}}>. Use variant ("primary" | "secondary" | "ghost" | "destructive") or tone.',
                  spacing:
                    '"{{className}}" is not allowed on <{{component}}>. Use size ("xs" | "sm" | "md" | "lg") instead of padding overrides.',
                  shape:
                    '"{{className}}" is not allowed on <{{component}}>. Use radius ("pill" 9999px | "row" 8px) instead of rounded-*.',
                },
              },
              {
                pattern: '^(?:SplitMenuButton|SegmentedControl|Input|Select|Switch)$',
                allow: [
                  'w-full',
                  'flex-1',
                  'min-w-0',
                  'shrink-0',
                  'mt-*',
                  'mr-*',
                  'mb-*',
                  'ml-*',
                  'mx-*',
                  'my-*',
                  'self-*',
                  'justify-self-*',
                  'col-span-*',
                  'order-*',
                ],
                deny: [
                  'bg-*',
                  'text-*',
                  'border-*',
                  'p-*',
                  'px-*',
                  'py-*',
                  'pt-*',
                  'pr-*',
                  'pb-*',
                  'pl-*',
                  'rounded-*',
                ],
                message: {
                  color:
                    '"{{className}}" is not allowed on <{{component}}>. Use its closed variant prop instead of color overrides.',
                  spacing:
                    '"{{className}}" is not allowed on <{{component}}>. Use its compact/size prop or parent gap/margin.',
                  shape:
                    '"{{className}}" is not allowed on <{{component}}>. Radius is locked by the design system (9999px pill / 12px field).',
                },
              },
              {
                pattern: '^(?:GlassMenu|ModalShell|PaneTabBar)$',
                allow: ['layout'],
                deny: [
                  'bg-*',
                  'text-*',
                  'border-*',
                  'p-*',
                  'px-*',
                  'py-*',
                  'pt-*',
                  'pr-*',
                  'pb-*',
                  'pl-*',
                  'rounded-*',
                ],
                message: {
                  color:
                    '"{{className}}" is not allowed on <{{component}}>. Surface colors are owned by the primitive.',
                  spacing:
                    '"{{className}}" is not allowed on <{{component}}>. Use its size/layout props instead of padding overrides.',
                  shape:
                    '"{{className}}" is not allowed on <{{component}}>. Corner radii are owned by the primitive.',
                },
              },
              {
                pattern: '^(?:GlassPopover|SmartScrollArea)$',
                allow: ['layout', 'spacing'],
                deny: ['bg-*', 'text-*', 'border-*', 'rounded-*'],
              },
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
