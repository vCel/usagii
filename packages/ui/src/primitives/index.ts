/**
 * @primitive @usagii/ui public primitives barrel
 * @invariants
 * - Single public entry point for the premade SolidJS component library organized into 5 modules:
 *   1. Layout & Workspace Hosts (`shell`, `split-pane`, `bottom-drawer`, `tabs`, `rail`, `webview-surface`, `list-detail`)
 *   2. Overlays & Feedback (`modal`, `overlay`)
 *   3. Stream & Content Containers (`inline-block`, `display`, `SmartScrollArea`, `ErrorBoundaryCard`)
 *   4. Form & Interactive Controls (`controls`, `form`, `icon`, `reorder`)
 *   5. Unified Motion Layer (`motion`)
 * - Zero imports from `features/*`, `adapters/*`, or domain schemas.
 * @consumers `packages/ui/src/features/**`, `packages/ui/src/pages/**`, `packages/ui/src/AppShell.tsx`, `packages/ui/src/dev/ComponentKitShowcase.tsx`
 */

// 1. Layout & Workspace Hosts
export * from './bottom-drawer';
// 4. Form & Interactive Controls
export * from './controls';
// 3. Stream & Content Containers
export * from './display';
export * from './form';
export * from './genui/openui-solid';
export * from './icon';
export * from './inline-block';
export * from './list-detail';

// 2. Overlays & Feedback
export * from './modal';
// 5. Unified Motion Layer
export * from './motion';
export * from './overlay';
export * from './rail';
export * from './reorder';
export * from './shell';
export * from './split-pane';
export * from './tabs';
export * from './virtual';
export * from './webview-surface';
