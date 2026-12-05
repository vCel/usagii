import type {
  AnnotationShape,
  CssSpaceRect,
  DomAccessibilityNode,
  FrozenFrameMetadata,
  LocatorCandidate,
  NormalizedPoint,
  NormalizedRect,
} from '@usagii/shared';

export type ImageAnnotationShape =
  | {
      readonly tool: 'box';
      readonly rect: {
        readonly x: number;
        readonly y: number;
        readonly width: number;
        readonly height: number;
      };
    }
  | {
      readonly tool: 'freehand';
      readonly points: ReadonlyArray<{ readonly x: number; readonly y: number }>;
    }
  | {
      readonly tool: 'arrow';
      readonly from: { readonly x: number; readonly y: number };
      readonly to: { readonly x: number; readonly y: number };
    }
  | {
      readonly tool: 'text';
      readonly at: { readonly x: number; readonly y: number };
      readonly label: string;
    };

function assertValidFrame(frame: FrozenFrameMetadata): void {
  if (
    frame.imageWidthPx <= 0 ||
    frame.imageHeightPx <= 0 ||
    frame.viewportWidthCss <= 0 ||
    frame.viewportHeightCss <= 0 ||
    frame.zoom <= 0
  ) {
    throw new Error('invalid frozen frame dimensions');
  }
}

function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

/** Converts frozen screenshot pixel coordinates to unit `[0, 1]` coordinates. */
export function imageToNormalized(
  point: { readonly x: number; readonly y: number },
  frame: FrozenFrameMetadata,
): NormalizedPoint {
  assertValidFrame(frame);
  return {
    x: clampUnit(point.x / frame.imageWidthPx),
    y: clampUnit(point.y / frame.imageHeightPx),
  };
}

/** Converts normalized `[0, 1]` coordinates back into frozen image pixel coordinates. */
export function normalizedToImage(
  point: NormalizedPoint,
  frame: FrozenFrameMetadata,
): { x: number; y: number } {
  assertValidFrame(frame);
  return {
    x: clampUnit(point.x) * frame.imageWidthPx,
    y: clampUnit(point.y) * frame.imageHeightPx,
  };
}

/** Maps a normalized `[0, 1]` rectangle onto document CSS coordinates accounting for scroll and zoom. */
export function normalizedToCssSpace(
  rect: NormalizedRect,
  frame: FrozenFrameMetadata,
): CssSpaceRect {
  assertValidFrame(frame);
  const logicalViewportW = frame.viewportWidthCss / frame.zoom;
  const logicalViewportH = frame.viewportHeightCss / frame.zoom;
  return {
    x: frame.scrollX + rect.x * logicalViewportW,
    y: frame.scrollY + rect.y * logicalViewportH,
    width: rect.width * logicalViewportW,
    height: rect.height * logicalViewportH,
  };
}

/** Maps a document CSS rectangle back into normalized `[0, 1]` frozen-frame coordinates. */
export function cssSpaceToNormalized(
  rect: CssSpaceRect,
  frame: FrozenFrameMetadata,
): NormalizedRect {
  assertValidFrame(frame);
  const logicalViewportW = frame.viewportWidthCss / frame.zoom;
  const logicalViewportH = frame.viewportHeightCss / frame.zoom;
  return {
    x: clampUnit((rect.x - frame.scrollX) / logicalViewportW),
    y: clampUnit((rect.y - frame.scrollY) / logicalViewportH),
    width: clampUnit(rect.width / logicalViewportW),
    height: clampUnit(rect.height / logicalViewportH),
  };
}

/** Applies the single unified coordinate transform to box, freehand, arrow and text annotations. */
export function transformAnnotationShapeToNormalized(
  shape: ImageAnnotationShape,
  frame: FrozenFrameMetadata,
): AnnotationShape {
  assertValidFrame(frame);
  switch (shape.tool) {
    case 'box': {
      const topLeft = imageToNormalized({ x: shape.rect.x, y: shape.rect.y }, frame);
      const bottomRight = imageToNormalized(
        { x: shape.rect.x + shape.rect.width, y: shape.rect.y + shape.rect.height },
        frame,
      );
      return {
        tool: 'box',
        rect: {
          x: topLeft.x,
          y: topLeft.y,
          width: clampUnit(bottomRight.x - topLeft.x),
          height: clampUnit(bottomRight.y - topLeft.y),
        },
      };
    }
    case 'freehand':
      return {
        tool: 'freehand',
        points: shape.points.map((pt) => imageToNormalized(pt, frame)),
      };
    case 'arrow':
      return {
        tool: 'arrow',
        from: imageToNormalized(shape.from, frame),
        to: imageToNormalized(shape.to, frame),
      };
    case 'text':
      return {
        tool: 'text',
        at: imageToNormalized(shape.at, frame),
        label: shape.label,
      };
  }
}

function shapeToNormalizedRect(shape: AnnotationShape): NormalizedRect {
  switch (shape.tool) {
    case 'box':
      return shape.rect;
    case 'freehand': {
      let minX = 1;
      let minY = 1;
      let maxX = 0;
      let maxY = 0;
      for (const pt of shape.points) {
        minX = Math.min(minX, pt.x);
        minY = Math.min(minY, pt.y);
        maxX = Math.max(maxX, pt.x);
        maxY = Math.max(maxY, pt.y);
      }
      return {
        x: minX,
        y: minY,
        width: clampUnit(maxX - minX),
        height: clampUnit(maxY - minY),
      };
    }
    case 'arrow': {
      const minX = Math.min(shape.from.x, shape.to.x);
      const minY = Math.min(shape.from.y, shape.to.y);
      const maxX = Math.max(shape.from.x, shape.to.x);
      const maxY = Math.max(shape.from.y, shape.to.y);
      return {
        x: minX,
        y: minY,
        width: clampUnit(maxX - minX),
        height: clampUnit(maxY - minY),
      };
    }
    case 'text':
      return { x: shape.at.x, y: shape.at.y, width: 0, height: 0 };
  }
}

/** Projects any normalized shape into CSS-space bounds using the shared transform. */
export function projectAnnotationShapeToCss(
  shape: AnnotationShape,
  frame: FrozenFrameMetadata,
): CssSpaceRect {
  return normalizedToCssSpace(shapeToNormalizedRect(shape), frame);
}

/** Computes the enclosing normalized `[0, 1]` bounding rectangle across a list of shapes. */
export function computeBoundingNormalizedRect(shapes: readonly AnnotationShape[]): NormalizedRect {
  if (shapes.length === 0) {
    return { x: 0, y: 0, width: 0, height: 0 };
  }
  let minX = 1;
  let minY = 1;
  let maxX = 0;
  let maxY = 0;
  for (const shape of shapes) {
    const r = shapeToNormalizedRect(shape);
    minX = Math.min(minX, r.x);
    minY = Math.min(minY, r.y);
    maxX = Math.max(maxX, r.x + r.width);
    maxY = Math.max(maxY, r.y + r.height);
  }
  return {
    x: minX,
    y: minY,
    width: clampUnit(maxX - minX),
    height: clampUnit(maxY - minY),
  };
}

function intersectionArea(a: CssSpaceRect, b: CssSpaceRect): number {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + Math.max(1, a.width), b.x + Math.max(1, b.width));
  const y2 = Math.min(a.y + Math.max(1, a.height), b.y + Math.max(1, b.height));
  if (x2 <= x1 || y2 <= y1) return 0;
  return (x2 - x1) * (y2 - y1);
}

function escapeSelectorAttr(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

/** Ranks DOM/accessibility nodes overlapping `cssRect` and derives stable locator candidates. */
export function extractStableLocators(
  nodes: readonly DomAccessibilityNode[],
  cssRect: CssSpaceRect,
): {
  readonly matchedNodes: readonly DomAccessibilityNode[];
  readonly candidates: readonly LocatorCandidate[];
} {
  const overlapping = nodes
    .map((node) => {
      const overlap = intersectionArea(node.boundsCss, cssRect);
      const area = Math.max(1, node.boundsCss.width * node.boundsCss.height);
      return { node, overlap, area };
    })
    .filter((entry) => entry.overlap > 0)
    .sort((a, b) => a.area - b.area || b.overlap - a.overlap)
    .map((entry) => entry.node);

  const candidates: LocatorCandidate[] = [];
  const seen = new Set<string>();
  const push = (candidate: LocatorCandidate): void => {
    const key = `${candidate.locatorKind}:${candidate.selector}`;
    if (!seen.has(key)) {
      seen.add(key);
      candidates.push(candidate);
    }
  };

  for (const node of overlapping) {
    if (node.testId) {
      push({
        locatorKind: 'testid',
        selector: `[data-testid="${escapeSelectorAttr(node.testId)}"]`,
        confidence: 0.98,
      });
    }
    if (node.role && node.name) {
      push({
        locatorKind: 'role-name',
        selector: `role=${node.role}[name="${escapeSelectorAttr(node.name)}"]`,
        confidence: 0.9,
      });
    }
    if (node.domId) {
      push({
        locatorKind: 'id',
        selector: `#${node.domId}`,
        confidence: 0.85,
      });
    }
    if (node.ariaLabel) {
      push({
        locatorKind: 'aria-label',
        selector: `[aria-label="${escapeSelectorAttr(node.ariaLabel)}"]`,
        confidence: 0.8,
      });
    }
    push({
      locatorKind: 'css-path',
      selector: node.domId ? `${node.tagName}#${node.domId}` : node.tagName,
      confidence: 0.6,
    });
    if (node.textExcerpt) {
      push({
        locatorKind: 'text-exact',
        selector: `text="${escapeSelectorAttr(node.textExcerpt)}"`,
        confidence: 0.55,
      });
    }
  }

  return { matchedNodes: overlapping, candidates };
}
