/**
 * @primitive NativeRuntimeLock (data)
 * @invariants
 * - Embedded as a module (not a sidecar JSON read via `import.meta.dir`) so it ships inside the
 *   compiled engine binary.
 * - `tools.<id>.version` is the install pin and must equal the shared catalog version for catalog
 *   tools (guarded by `env-sanitizer.test.ts`).
 * - `sha256` is set only for binaries usagii itself downloads; PATH-resolved user binaries
 *   (e.g. a user-installed `rg`) are never hash-checked.
 * @consumers `loadNativeRuntimeLock` / `ToolManager.install` (`tools/tool-manager.ts`)
 */
export const NATIVE_RUNTIME_LOCK = {
  schemaVersion: 1,
  tools: {
    'playwright-core': {
      version: '1.63.0',
      packageName: 'playwright-core',
      installStrategy: 'bun_add_ignore_scripts',
    },
    'agent-browser': {
      version: '0.1.0',
      packageName: 'agent-browser',
      installStrategy: 'bun_add_ignore_scripts',
    },
    ripgrep: {
      version: '14.1.1',
      binary: 'rg.exe',
    },
    'tree-sitter-wasms': {
      version: '0.1.13',
      packageName: 'tree-sitter-wasms',
      installStrategy: 'bun_add_ignore_scripts',
    },
  },
  fallbackClis: {
    'gemini-cli': { minVersion: '0.68.0', binary: 'gemini.cmd' },
    opencode: { minVersion: '2.0.0', binary: 'opencode.exe' },
    'claude-code': { minVersion: '1.0.0', binary: 'claude.cmd' },
    codex: { minVersion: '0.1.0', binary: 'codex.cmd' },
  },
} as const;
