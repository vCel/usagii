import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  ACCORDION_CLOSE_DURATION_MS,
  ACCORDION_OPEN_DURATION_MS,
  BLOOM_CLOSE_DURATION_MS,
  BLOOM_FROM_SCALE,
  BLOOM_OPEN_DURATION_MS,
} from '../src/primitives/motion';

const REPO_ROOT = resolve(import.meta.dir, '../../..');

function readRepoFile(relPath: string): string {
  return readFileSync(resolve(REPO_ROOT, relPath), 'utf8');
}

describe('Design System & Primitive Enforcement', () => {
  test('motion pacing enforces expressive popovers and slower smooth accordions', () => {
    expect(BLOOM_OPEN_DURATION_MS).toBeLessThanOrEqual(400);
    expect(BLOOM_CLOSE_DURATION_MS).toBeLessThan(BLOOM_OPEN_DURATION_MS);
    expect(BLOOM_FROM_SCALE).toBeLessThanOrEqual(0.88);
    expect(ACCORDION_OPEN_DURATION_MS).toBeGreaterThanOrEqual(380);
    expect(ACCORDION_CLOSE_DURATION_MS).toBeLessThan(ACCORDION_OPEN_DURATION_MS);
    expect(BLOOM_OPEN_DURATION_MS).toBeLessThan(ACCORDION_OPEN_DURATION_MS);
  });

  test('animated accordions (.ura-accordion) never carry backdrop-filter rules', () => {
    const motionCss = readRepoFile('packages/ui/src/styles/motion.css');
    const accordionRule = motionCss.match(/\.ura-accordion\s*\{[^}]*\}/)?.[0] ?? '';
    expect(accordionRule).not.toContain('backdrop-filter');
  });

  test('ThinkingBlock uses OrbitalIconSpinner with BrainIcon and without yellow circle or repeating Sparkles icons', () => {
    const src = readRepoFile('packages/ui/src/components/chat/thinking/ThinkingBlock.tsx');
    expect(src).toContain('OrbitalIconSpinner');
    expect(src).toContain('BrainIcon');
    expect(src).not.toContain('ura-thinking-orb');
    expect(src).not.toContain('ura-thinking-orb-settled');
    expect(src).not.toMatch(/\bSparkles\b/);
  });

  test('ModelPicker does not render a redundant Use as default for new sessions toggle', () => {
    const src = readRepoFile('packages/ui/src/components/chat/composer/ModelPicker.tsx');
    expect(src).not.toContain('setNewDefault');
    expect(src).not.toContain('isNewDefault');
    expect(src).not.toContain('onToggleNewSessionDefault');
  });

  test('Timeline footer Retry button is an icon-only action matching the rest of the footer', () => {
    const src = readRepoFile('packages/ui/src/components/chat/Timeline.tsx');
    expect(src).toContain('ura-chat-icon-action ura-chat-retry-action');
    expect(src).not.toContain('ura-chat-retry-pill');
  });

  test('ThreadSidebar uses a calm top header with <=3 direct buttons and GlassPopover filter/sort', () => {
    const src = readRepoFile('packages/ui/src/components/chat/ThreadSidebar.tsx');
    const headerStart = src.indexOf('class="ura-sidebar-header');
    const headerEnd = src.indexOf('class="ura-sidebar-search', headerStart);
    expect(headerStart).toBeGreaterThan(-1);
    expect(headerEnd).toBeGreaterThan(headerStart);
    const headerBlock = src
      .slice(headerStart, headerEnd)
      .replace(/<GlassPopover[\s\S]*?<\/GlassPopover>/g, '');
    const buttonCount =
      (headerBlock.match(/<button\b/g) ?? []).length +
      (headerBlock.match(/<ChromeIconButton\b/g) ?? []).length;
    // Direct buttons in header: Add Project/Worktree, New Session (<=2; toggle lives in AppShell topbar)
    expect(buttonCount).toBeGreaterThanOrEqual(1);
    expect(buttonCount).toBeLessThanOrEqual(2);
    expect(src).toContain('ura-sidebar-filter-btn');
    expect(src).not.toContain('needsReviewFilter');
  });

  test('docs/PRIMITIVES.md and docs/DESIGN_SYSTEM.md document the enforced primitives and timings', () => {
    const primitivesDoc = readRepoFile('docs/PRIMITIVES.md');
    const designDoc = readRepoFile('docs/DESIGN_SYSTEM.md');
    for (const doc of [primitivesDoc, designDoc]) {
      expect(doc).toContain('OrbitalIconSpinner');
      expect(doc).toContain('BLOOM_OPEN_DURATION_MS');
      expect(doc).toContain('ACCORDION_OPEN_DURATION_MS');
      expect(doc).toContain('ACCORDION_CLOSE_DURATION_MS');
    }
  });
});
