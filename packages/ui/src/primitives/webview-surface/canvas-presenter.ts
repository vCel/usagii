/**
 * Lightweight Canvas 2D (`alpha: false`) `ImageBitmap` presenter for `<WebView2Surface />`.
 * Both `ImageBitmap` and Canvas 2D share top-left `(0, 0)` coordinates, guaranteeing upright
 * frame rendering under CSS `backdrop-filter: blur(24px)` overlays with immediate GPU cleanup.
 */
export interface CanvasBgRgb {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

export interface CanvasFramePresenter {
  drawSource(
    source: ImageBitmap | HTMLImageElement,
    pixelWidth: number,
    pixelHeight: number,
    bgRgb?: CanvasBgRgb | null,
  ): boolean;
  clear(): void;
  dispose(): void;
}

const DEFAULT_CANVAS_BG: CanvasBgRgb = { r: 17, g: 16, b: 14 };

function resolveDrawPlacement(
  source: ImageBitmap | HTMLImageElement,
  canvasWidth: number,
  canvasHeight: number,
): {
  readonly drawX: number;
  readonly drawY: number;
  readonly drawW: number;
  readonly drawH: number;
  readonly aspectMatched: boolean;
} {
  const srcW = 'naturalWidth' in source ? source.naturalWidth : source.width;
  const srcH = 'naturalHeight' in source ? source.naturalHeight : source.height;
  if (srcW > 0 && srcH > 0 && canvasWidth > 0 && canvasHeight > 0) {
    const canvasAspect = canvasWidth / canvasHeight;
    const sourceAspect = srcW / srcH;
    if (Math.abs(sourceAspect - canvasAspect) / canvasAspect > 0.04) {
      const fit = Math.min(canvasWidth / srcW, canvasHeight / srcH);
      const drawW = Math.max(1, Math.round(srcW * fit));
      const drawH = Math.max(1, Math.round(srcH * fit));
      const drawX = Math.max(0, Math.round((canvasWidth - drawW) / 2));
      return {
        drawX,
        drawY: 0,
        drawW,
        drawH,
        aspectMatched: false,
      };
    }
  }
  return { drawX: 0, drawY: 0, drawW: canvasWidth, drawH: canvasHeight, aspectMatched: true };
}

/**
 * Creates a standard Canvas 2D (`{ alpha: false }`) frame presenter so `ImageBitmap` frames
 * render upright with zero double-flipping and preserve CSS `backdrop-filter: blur(24px)`.
 */
export function createCanvasFramePresenter(canvas: HTMLCanvasElement): CanvasFramePresenter | null {
  let ctx: CanvasRenderingContext2D | null = null;
  try {
    ctx = canvas.getContext('2d', { alpha: false });
  } catch {
    return null;
  }
  if (!ctx) return null;

  let disposed = false;
  return {
    drawSource(source, pixelWidth, pixelHeight, bgRgb) {
      if (disposed || !ctx) return false;
      const w = Math.max(1, Math.round(pixelWidth));
      const h = Math.max(1, Math.round(pixelHeight));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      const { drawX, drawY, drawW, drawH, aspectMatched } = resolveDrawPlacement(source, w, h);
      const bg = bgRgb ?? DEFAULT_CANVAS_BG;
      if (!aspectMatched || drawX > 0 || drawW !== w || drawH !== h) {
        ctx.fillStyle = `rgb(${bg.r}, ${bg.g}, ${bg.b})`;
        ctx.fillRect(0, 0, w, h);
      }
      ctx.drawImage(source, drawX, drawY, drawW, drawH);
      return true;
    },
    clear() {
      if (disposed || !ctx) return;
      ctx.fillStyle = `rgb(${DEFAULT_CANVAS_BG.r}, ${DEFAULT_CANVAS_BG.g}, ${DEFAULT_CANVAS_BG.b})`;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    },
    dispose() {
      disposed = true;
      ctx = null;
    },
  };
}
