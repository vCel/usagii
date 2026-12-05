import { describe, expect, test } from 'bun:test';
import type {
  AnnotationShape,
  CssSpaceRect,
  DomAccessibilityNode,
  FrozenFrameMetadata,
  LocatorCandidate,
  NormalizedPoint,
  NormalizedRect,
} from '@usagii/shared';

type ImageAnnotationShape =
  | { readonly tool: 'box'; readonly rect: { x: number; y: number; width: number; height: number } }
  | { readonly tool: 'freehand'; readonly points: ReadonlyArray<{ x: number; y: number }> }
  | {
      readonly tool: 'arrow';
      readonly from: { x: number; y: number };
      readonly to: { x: number; y: number };
    }
  | { readonly tool: 'text'; readonly at: { x: number; y: number }; readonly label: string };

interface AnnotationCoordsModule {
  imageToNormalized(point: { x: number; y: number }, frame: FrozenFrameMetadata): NormalizedPoint;
  normalizedToImage(point: NormalizedPoint, frame: FrozenFrameMetadata): { x: number; y: number };
  normalizedToCssSpace(rect: NormalizedRect, frame: FrozenFrameMetadata): CssSpaceRect;
  cssSpaceToNormalized(rect: CssSpaceRect, frame: FrozenFrameMetadata): NormalizedRect;
  transformAnnotationShapeToNormalized(
    shape: ImageAnnotationShape,
    frame: FrozenFrameMetadata,
  ): AnnotationShape;
  projectAnnotationShapeToCss(shape: AnnotationShape, frame: FrozenFrameMetadata): CssSpaceRect;
  computeBoundingNormalizedRect(shapes: readonly AnnotationShape[]): NormalizedRect;
  extractStableLocators(
    nodes: readonly DomAccessibilityNode[],
    cssRect: CssSpaceRect,
  ): {
    readonly matchedNodes: readonly DomAccessibilityNode[];
    readonly candidates: readonly LocatorCandidate[];
  };
}

const coordsPath = '../src/preview/annotation-coords';

async function loadCoords(): Promise<AnnotationCoordsModule> {
  return (await import(coordsPath)) as AnnotationCoordsModule;
}

const FRAME_MIXED_DPI: FrozenFrameMetadata = {
  targetId: 'preview-1',
  frameId: 'frame-main',
  navigationGeneration: 3,
  pageUrl: 'http://127.0.0.1:4173/checkout',
  viewportWidthCss: 1000,
  viewportHeightCss: 800,
  imageWidthPx: 2500,
  imageHeightPx: 2000,
  scrollX: 120,
  scrollY: 480,
  zoom: 1.25,
  deviceScaleFactor: 2,
  hostDpiScale: 1.5,
  screenshotHash: 'a'.repeat(64),
  capturedAt: 1_763_000_000_000,
};

describe('S5.9 Frozen-frame coordinate transforms & stable locators (RED until S5.13)', () => {
  test('maps image <-> normalized <-> CSS space consistently across mixed DPI, zoom and scroll', async () => {
    const mod = await loadCoords();

    const normPt = mod.imageToNormalized({ x: 1250, y: 1000 }, FRAME_MIXED_DPI);
    expect(normPt.x).toBeCloseTo(0.5, 6);
    expect(normPt.y).toBeCloseTo(0.5, 6);
    expect(mod.normalizedToImage(normPt, FRAME_MIXED_DPI)).toEqual({ x: 1250, y: 1000 });

    const cssRect = mod.normalizedToCssSpace(
      { x: 0.25, y: 0.5, width: 0.5, height: 0.25 },
      FRAME_MIXED_DPI,
    );
    // Viewport width 1000 / zoom 1.25 = 800 logical CSS viewport units + scrollX 120.
    // Viewport height 800 / zoom 1.25 = 640 logical CSS viewport units + scrollY 480.
    expect(cssRect.x).toBeCloseTo(120 + 0.25 * (1000 / 1.25), 5);
    expect(cssRect.y).toBeCloseTo(480 + 0.5 * (800 / 1.25), 5);
    expect(cssRect.width).toBeCloseTo(0.5 * (1000 / 1.25), 5);
    expect(cssRect.height).toBeCloseTo(0.25 * (800 / 1.25), 5);

    const roundTripped = mod.cssSpaceToNormalized(cssRect, FRAME_MIXED_DPI);
    expect(roundTripped.x).toBeCloseTo(0.25, 6);
    expect(roundTripped.y).toBeCloseTo(0.5, 6);
    expect(roundTripped.width).toBeCloseTo(0.5, 6);
    expect(roundTripped.height).toBeCloseTo(0.25, 6);
  });

  test('box, freehand, arrow and text share the exact same normalized and CSS coordinate transform', async () => {
    const mod = await loadCoords();

    const boxNorm = mod.transformAnnotationShapeToNormalized(
      { tool: 'box', rect: { x: 250, y: 400, width: 500, height: 200 } },
      FRAME_MIXED_DPI,
    );
    const freehandNorm = mod.transformAnnotationShapeToNormalized(
      {
        tool: 'freehand',
        points: [
          { x: 250, y: 400 },
          { x: 750, y: 600 },
        ],
      },
      FRAME_MIXED_DPI,
    );
    const arrowNorm = mod.transformAnnotationShapeToNormalized(
      { tool: 'arrow', from: { x: 250, y: 400 }, to: { x: 750, y: 600 } },
      FRAME_MIXED_DPI,
    );
    const textNorm = mod.transformAnnotationShapeToNormalized(
      { tool: 'text', at: { x: 250, y: 400 }, label: 'Spacing off' },
      FRAME_MIXED_DPI,
    );

    const boxCss = mod.projectAnnotationShapeToCss(boxNorm, FRAME_MIXED_DPI);
    const freeCss = mod.projectAnnotationShapeToCss(freehandNorm, FRAME_MIXED_DPI);
    const arrowCss = mod.projectAnnotationShapeToCss(arrowNorm, FRAME_MIXED_DPI);
    const textCss = mod.projectAnnotationShapeToCss(textNorm, FRAME_MIXED_DPI);

    expect(freeCss).toEqual(boxCss);
    expect(arrowCss).toEqual(boxCss);
    expect(textCss.x).toBeCloseTo(boxCss.x, 6);
    expect(textCss.y).toBeCloseTo(boxCss.y, 6);

    const bounds = mod.computeBoundingNormalizedRect([boxNorm, freehandNorm, arrowNorm, textNorm]);
    expect(bounds.x).toBeCloseTo(0.1, 6);
    expect(bounds.y).toBeCloseTo(0.2, 6);
    expect(bounds.width).toBeCloseTo(0.2, 6);
    expect(bounds.height).toBeCloseTo(0.1, 6);
  });

  test('clamps out-of-bounds image points and extracts prioritized stable locators', async () => {
    const mod = await loadCoords();
    const clamped = mod.imageToNormalized({ x: -50, y: 9999 }, FRAME_MIXED_DPI);
    expect(clamped).toEqual({ x: 0, y: 1 });

    const nodes: DomAccessibilityNode[] = [
      {
        nodeId: 'n-bg',
        role: 'main',
        name: 'Workspace',
        tagName: 'main',
        boundsCss: { x: 0, y: 0, width: 1200, height: 900 },
      },
      {
        nodeId: 'n-submit',
        role: 'button',
        name: 'Confirm order',
        tagName: 'button',
        boundsCss: { x: 300, y: 780, width: 140, height: 40 },
        testId: 'checkout-submit',
        domId: 'btn-submit',
        ariaLabel: 'Confirm order',
        textExcerpt: 'Confirm order',
      },
    ];

    const extracted = mod.extractStableLocators(nodes, { x: 310, y: 785, width: 120, height: 30 });
    expect(extracted.matchedNodes[0]?.nodeId).toBe('n-submit');
    expect(extracted.candidates[0]).toMatchObject({
      locatorKind: 'testid',
      selector: '[data-testid="checkout-submit"]',
    });
    expect(extracted.candidates.some((c) => c.locatorKind === 'role-name')).toBe(true);
    expect(extracted.candidates.some((c) => c.locatorKind === 'id')).toBe(true);
  });
});
