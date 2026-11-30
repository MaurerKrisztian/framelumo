import { Compositor, isWebGL2Supported, type ICompositor } from './compositor';
import { Canvas2DCompositor } from './compositor2d';

/** Creates the best available compositor: WebGL2 on the GPU, else the Canvas 2D fallback. */
export function createCompositor(canvas: HTMLCanvasElement | OffscreenCanvas, opts: { preserveDrawingBuffer?: boolean } = {}): ICompositor {
  if (isWebGL2Supported()) {
    try {
      return new Compositor(canvas, opts);
    } catch (e) {
      console.warn('[render] WebGL2 compositor failed, falling back to Canvas 2D', e);
    }
  }
  return new Canvas2DCompositor(canvas);
}

/** Canvas suitable for offscreen rendering with the active backend. */
export function makeRenderCanvas(w: number, h: number): HTMLCanvasElement | OffscreenCanvas {
  if (isWebGL2Supported() && typeof OffscreenCanvas !== 'undefined') {
    try {
      const probe = new OffscreenCanvas(1, 1);
      if (probe.getContext('webgl2')) return new OffscreenCanvas(w, h);
    } catch {
      /* fall through */
    }
  }
  // The 2D fallback needs a DOM canvas so SVG colour filters resolve.
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}
