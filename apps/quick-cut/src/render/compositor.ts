/**
 * WebGL2 compositor. Draws scene layers (video frames, images, text, solid colours) with all
 * effects evaluated on the GPU. Shared by the live preview and the exporter.
 */
import type { VideoSample } from 'mediabunny';
import type { SceneLayer } from '../core/scene';
import { FILTER_MAP } from '../core/presets';
import { renderText } from './text-render';
import { BLUR_FS, BLUR_VS, LAYER_FS, LAYER_VS } from './shaders';

export interface RenderParams {
  layers: SceneLayer[];
  projectWidth: number;
  projectHeight: number;
  background: string;
  time: number;
  getVideoFrame: (layer: SceneLayer) => VideoSample | null;
  getImage: (assetId: string) => ImageBitmap | null;
}

/** Rectangle of a drawn layer in project pixels (used by the on-canvas transform tool). */
export interface LayerRect {
  clipId: string;
  cx: number;
  cy: number;
  w: number;
  h: number;
  rotation: number;
}

interface GLTex {
  tex: WebGLTexture;
  w: number;
  h: number;
  contentKey: unknown;
  lastUsed: number;
  mipmapped: boolean;
}

interface Target {
  fbo: WebGLFramebuffer;
  tex: WebGLTexture;
  w: number;
  h: number;
}

interface SourceInfo {
  tex: GLTex | null;
  /** Display size (after rotation) in source pixels. */
  dispW: number;
  dispH: number;
  rot: number;
  srcFlip: boolean;
  solid: [number, number, number] | null;
  /** Natural size in project pixels for text. */
  natural?: { w: number; h: number };
}

const MASKS: Record<string, number> = {
  none: 0,
  'wipe-left': 1,
  'wipe-right': 2,
  'wipe-up': 3,
  'wipe-down': 4,
  circle: 5,
};

export function parseColor(hex: string): [number, number, number] {
  let h = (hex || '#000').replace('#', '');
  if (h.length === 3) h = h.split('').map((x) => x + x).join('');
  const n = parseInt(h.slice(0, 6), 16) || 0;
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

export class WebGLUnsupportedError extends Error {}

/** Common interface of the WebGL2 compositor and the Canvas 2D fallback. */
export interface ICompositor {
  readonly canvas: HTMLCanvasElement | OffscreenCanvas;
  readonly backend: 'webgl2' | 'canvas2d';
  lastRects: LayerRect[];
  setSize(w: number, h: number): void;
  render(p: RenderParams): LayerRect[];
  releaseClip(clipId: string): void;
  dispose(): void;
}

export interface LayerBox {
  /** Display-space crop rectangle (0..1). */
  crop: [number, number, number, number];
  cropW: number;
  cropH: number;
  /** Size in project pixels. */
  w: number;
  h: number;
  cx: number;
  cy: number;
}

/** Geometry of a layer in project pixels; shared by both compositors so they match exactly. */
export function layerBox(
  layer: SceneLayer,
  dispW: number,
  dispH: number,
  natural: { w: number; h: number } | undefined,
  PW: number,
  PH: number,
): LayerBox {
  const c = layer.crop;
  const crop: [number, number, number, number] = [
    Math.min(0.99, c.left),
    Math.min(0.99, c.top),
    Math.max(c.left + 0.01, 1 - c.right),
    Math.max(c.top + 0.01, 1 - c.bottom),
  ];
  const cropW = dispW * (crop[2] - crop[0]);
  const cropH = dispH * (crop[3] - crop[1]);
  let w: number;
  let h: number;
  if (layer.kind === 'text' && natural) {
    w = natural.w * layer.scale;
    h = natural.h * layer.scale;
  } else if (layer.kind === 'color') {
    w = PW * layer.scale;
    h = PH * layer.scale;
  } else {
    let sx = PW / cropW;
    let sy = PH / cropH;
    if (layer.fit === 'contain') sx = sy = Math.min(sx, sy);
    else if (layer.fit === 'cover') sx = sy = Math.max(sx, sy);
    w = cropW * sx * layer.scale;
    h = cropH * sy * layer.scale;
  }
  return { crop, cropW, cropH, w, h, cx: layer.x * PW, cy: layer.y * PH };
}

let webgl2Support: boolean | null = null;


export class Compositor implements ICompositor {
  readonly canvas: HTMLCanvasElement | OffscreenCanvas;
  readonly backend = 'webgl2' as const;
  private gl!: WebGL2RenderingContext;
  private layerProg!: WebGLProgram;
  private blurProg!: WebGLProgram;
  private vao!: WebGLVertexArrayObject;
  private uniforms = new Map<string, WebGLUniformLocation | null>();
  private blurUniforms = new Map<string, WebGLUniformLocation | null>();
  private textures = new Map<string, GLTex>();
  private targets = new Map<string, Target>();
  private frameNo = 0;
  private preserve: boolean;
  lastRects: LayerRect[] = [];
  lost = false;

  constructor(canvas: HTMLCanvasElement | OffscreenCanvas, opts: { preserveDrawingBuffer?: boolean } = {}) {
    this.canvas = canvas;
    this.preserve = !!opts.preserveDrawingBuffer;
    this.init();
    const c = canvas as HTMLCanvasElement;
    if ('addEventListener' in c) {
      c.addEventListener('webglcontextlost', (e) => {
        e.preventDefault();
        this.lost = true;
      });
      c.addEventListener('webglcontextrestored', () => {
        this.textures.clear();
        this.targets.clear();
        this.uniforms.clear();
        this.blurUniforms.clear();
        this.init();
        this.lost = false;
      });
    }
  }

  private init() {
    const gl = this.canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: true,
      preserveDrawingBuffer: this.preserve,
      powerPreference: 'high-performance',
    }) as WebGL2RenderingContext | null;
    if (!gl) throw new WebGLUnsupportedError('WebGL2 is not available in this browser.');
    this.gl = gl;
    this.layerProg = this.program(LAYER_VS, LAYER_FS);
    this.blurProg = this.program(BLUR_VS, BLUR_FS);
    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 0, 1, 1, 0, 1, 1]), gl.STATIC_DRAW);
    for (const prog of [this.layerProg, this.blurProg]) {
      const loc = gl.getAttribLocation(prog, 'a_pos');
      if (loc >= 0) {
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
      }
    }
    this.vao = vao;
    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
  }

  private program(vs: string, fs: string): WebGLProgram {
    const gl = this.gl;
    const compile = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
        throw new Error(`Shader compile error: ${gl.getShaderInfoLog(s)}`);
      }
      return s;
    };
    const p = gl.createProgram()!;
    gl.attachShader(p, compile(gl.VERTEX_SHADER, vs));
    gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fs));
    gl.bindAttribLocation(p, 0, 'a_pos');
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(`Program link error: ${gl.getProgramInfoLog(p)}`);
    return p;
  }

  private u(name: string): WebGLUniformLocation | null {
    let loc = this.uniforms.get(name);
    if (loc === undefined) {
      loc = this.gl.getUniformLocation(this.layerProg, name);
      this.uniforms.set(name, loc);
    }
    return loc;
  }

  private bu(name: string): WebGLUniformLocation | null {
    let loc = this.blurUniforms.get(name);
    if (loc === undefined) {
      loc = this.gl.getUniformLocation(this.blurProg, name);
      this.blurUniforms.set(name, loc);
    }
    return loc;
  }

  setSize(w: number, h: number) {
    w = Math.max(2, Math.round(w));
    h = Math.max(2, Math.round(h));
    if (this.canvas.width !== w) this.canvas.width = w;
    if (this.canvas.height !== h) this.canvas.height = h;
  }

  // -------------------------------------------------------------------------
  // Textures & targets
  // -------------------------------------------------------------------------

  private getTex(key: string): GLTex {
    let t = this.textures.get(key);
    if (!t) {
      const gl = this.gl;
      const tex = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      t = { tex, w: 0, h: 0, contentKey: null, lastUsed: 0, mipmapped: false };
      this.textures.set(key, t);
    }
    t.lastUsed = this.frameNo;
    return t;
  }

  private uploadTex(t: GLTex, source: TexImageSource, w: number, h: number, mipmap: boolean) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, t.tex);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    if (mipmap) {
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    } else if (t.mipmapped) {
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    }
    t.mipmapped = mipmap;
    t.w = w;
    t.h = h;
  }

  private getTarget(tag: string, w: number, h: number): Target {
    w = Math.max(1, Math.round(w));
    h = Math.max(1, Math.round(h));
    const key = tag;
    let t = this.targets.get(key);
    if (t && (t.w !== w || t.h !== h)) {
      this.gl.deleteFramebuffer(t.fbo);
      this.gl.deleteTexture(t.tex);
      t = undefined;
    }
    if (!t) {
      const gl = this.gl;
      const tex = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      const fbo = gl.createFramebuffer()!;
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      t = { fbo, tex, w, h };
      this.targets.set(key, t);
    }
    return t;
  }

  private collectGarbage() {
    if (this.frameNo % 120 !== 0) return;
    for (const [k, t] of this.textures) {
      if (this.frameNo - t.lastUsed > 600) {
        this.gl.deleteTexture(t.tex);
        this.textures.delete(k);
      }
    }
  }

  // -------------------------------------------------------------------------
  // Sources
  // -------------------------------------------------------------------------

  private resolveSource(layer: SceneLayer, p: RenderParams, outScale: number): SourceInfo | null {
    const clip = layer.clip;
    switch (layer.kind) {
      case 'color':
        return { tex: null, dispW: p.projectWidth, dispH: p.projectHeight, rot: 0, srcFlip: false, solid: parseColor(clip.color) };
      case 'image': {
        const img = layer.assetId ? p.getImage(layer.assetId) : null;
        if (!img) return null;
        const t = this.getTex(`img:${layer.assetId}`);
        if (t.contentKey !== img) {
          this.uploadTex(t, img, img.width, img.height, true);
          t.contentKey = img;
        }
        return { tex: t, dispW: img.width, dispH: img.height, rot: 0, srcFlip: false, solid: null };
      }
      case 'text': {
        if (!clip.textStyle) return null;
        const scale = (p.projectHeight / 1080) * outScale;
        const raster = renderText(clip.text, clip.textStyle, scale, layer.textChars);
        const t = this.getTex(`txt:${clip.id}`);
        if (t.contentKey !== raster.key) {
          this.uploadTex(t, raster.canvas as TexImageSource, raster.width, raster.height, false);
          t.contentKey = raster.key;
        }
        return {
          tex: t,
          dispW: raster.width,
          dispH: raster.height,
          rot: 0,
          srcFlip: false,
          solid: null,
          natural: { w: raster.width / outScale, h: raster.height / outScale },
        };
      }
      case 'video': {
        const sample = p.getVideoFrame(layer);
        if (!sample) return null;
        const t = this.getTex(`vid:${clip.id}`);
        const key = sample;
        if (t.contentKey !== key || t.w === 0) {
          try {
            const src = sample.toCanvasImageSource();
            const w = 'displayWidth' in src ? (src as VideoFrame).displayWidth : src.width;
            const h = 'displayHeight' in src ? (src as VideoFrame).displayHeight : src.height;
            this.uploadTex(t, src as TexImageSource, w, h, false);
            t.contentKey = key;
          } catch (e) {
            // A closed frame can't be uploaded; keep whatever we had.
            if (t.w === 0) return null;
          }
        }
        const rot = ((sample.rotation ?? 0) / 90) & 3;
        return {
          tex: t,
          dispW: sample.displayWidth,
          dispH: sample.displayHeight,
          rot,
          srcFlip: !!sample.flip,
          solid: null,
        };
      }
    }
  }

  // -------------------------------------------------------------------------
  // Drawing
  // -------------------------------------------------------------------------

  private matrix(cx: number, cy: number, sx: number, sy: number, rotDeg: number, W: number, H: number): Float32Array {
    const r = (rotDeg * Math.PI) / 180;
    const cos = Math.cos(r);
    const sin = Math.sin(r);
    const a = (cos * sx * 2) / W;
    const b = (-sin * sy * 2) / W;
    const c = ((cx - (cos * sx) / 2 + (sin * sy) / 2) * 2) / W - 1;
    const d = (-sin * sx * 2) / H;
    const e = (-cos * sy * 2) / H;
    const f = 1 - ((cy - (sin * sx) / 2 - (cos * sy) / 2) * 2) / H;
    return new Float32Array([a, d, 0, b, e, 0, c, f, 1]);
  }

  private static FULL = new Float32Array([2, 0, 0, 0, 2, 0, -1, -1, 1]);

  private setBlend(mode: string) {
    const gl = this.gl;
    gl.blendEquation(gl.FUNC_ADD);
    switch (mode) {
      case 'multiply':
        gl.blendFunc(gl.DST_COLOR, gl.ONE_MINUS_SRC_ALPHA);
        break;
      case 'screen':
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_COLOR);
        break;
      case 'add':
        gl.blendFunc(gl.ONE, gl.ONE);
        break;
      case 'lighten':
        gl.blendEquation(gl.MAX);
        gl.blendFunc(gl.ONE, gl.ONE);
        break;
      default:
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    }
  }

  private setEffectUniforms(layer: SceneLayer | null, time: number) {
    const gl = this.gl;
    const on = !!layer;
    gl.uniform1i(this.u('u_effects'), on ? 1 : 0);
    if (!layer) {
      gl.uniform1f(this.u('u_filterMix'), 0);
      gl.uniform1i(this.u('u_chroma'), 0);
      gl.uniform1f(this.u('u_sharpen'), 0);
      return;
    }
    const a = layer.clip.adjust;
    gl.uniform1f(this.u('u_brightness'), a.brightness);
    gl.uniform1f(this.u('u_contrast'), a.contrast);
    gl.uniform1f(this.u('u_saturation'), a.saturation);
    gl.uniform1f(this.u('u_exposure'), a.exposure);
    gl.uniform1f(this.u('u_temperature'), a.temperature);
    gl.uniform1f(this.u('u_tint'), a.tint);
    gl.uniform1f(this.u('u_hue'), a.hue);
    gl.uniform1f(this.u('u_highlights'), a.highlights);
    gl.uniform1f(this.u('u_shadows'), a.shadows);
    gl.uniform1f(this.u('u_vignette'), a.vignette);
    gl.uniform1f(this.u('u_sharpen'), a.sharpen);
    gl.uniform1f(this.u('u_grain'), a.grain);
    gl.uniform1f(this.u('u_time'), time);
    const f = layer.clip.filter ? FILTER_MAP[layer.clip.filter.id] : null;
    if (f && layer.clip.filter!.intensity > 0) {
      const m = f.matrix;
      gl.uniformMatrix4fv(
        this.u('u_filter'),
        false,
        new Float32Array([m[0], m[4], m[8], 0, m[1], m[5], m[9], 0, m[2], m[6], m[10], 0, m[3], m[7], m[11], 1]),
      );
      gl.uniform1f(this.u('u_filterMix'), layer.clip.filter!.intensity);
    } else {
      gl.uniform1f(this.u('u_filterMix'), 0);
    }
    const ck = layer.clip.chroma;
    if (ck && ck.enabled) {
      gl.uniform1i(this.u('u_chroma'), 1);
      gl.uniform3fv(this.u('u_keyColor'), parseColor(ck.color));
      gl.uniform1f(this.u('u_keySim'), ck.similarity);
      gl.uniform1f(this.u('u_keySmooth'), ck.smoothness);
      gl.uniform1f(this.u('u_keySpill'), ck.spill);
    } else {
      gl.uniform1i(this.u('u_chroma'), 0);
    }
  }

  private drawQuad(opts: {
    tex: WebGLTexture | null;
    matrix: Float32Array;
    crop: [number, number, number, number];
    rot: number;
    srcFlip: boolean;
    texel: [number, number];
    opacity: number;
    layer: SceneLayer | null;
    solid: [number, number, number] | null;
    fadeColor: [number, number, number];
    fadeAmount: number;
    mask: number;
    maskProgress: number;
    viewport: [number, number];
    time: number;
  }) {
    const gl = this.gl;
    gl.useProgram(this.layerProg);
    gl.bindVertexArray(this.vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, opts.tex);
    gl.uniform1i(this.u('u_tex'), 0);
    gl.uniformMatrix3fv(this.u('u_matrix'), false, opts.matrix);
    gl.uniform4fv(this.u('u_crop'), opts.crop);
    gl.uniform1i(this.u('u_rot'), opts.rot);
    gl.uniform1i(this.u('u_srcFlip'), opts.srcFlip ? 1 : 0);
    gl.uniform1i(this.u('u_flipY'), 0);
    gl.uniform2fv(this.u('u_texel'), opts.texel);
    gl.uniform1f(this.u('u_opacity'), opts.opacity);
    gl.uniform1i(this.u('u_solid'), opts.solid ? 1 : 0);
    gl.uniform3fv(this.u('u_tintColor'), opts.solid ?? [0, 0, 0]);
    gl.uniform3fv(this.u('u_fadeColor'), opts.fadeColor);
    gl.uniform1f(this.u('u_fadeAmount'), opts.fadeAmount);
    gl.uniform1i(this.u('u_mask'), opts.mask);
    gl.uniform1f(this.u('u_maskProgress'), opts.maskProgress);
    gl.uniform2fv(this.u('u_viewport'), opts.viewport);
    this.setEffectUniforms(opts.layer, opts.time);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }

  /** Separable Gaussian blur, in place on `a` (uses `b` as scratch). */
  private blur(a: Target, b: Target, radius: number) {
    const gl = this.gl;
    if (radius <= 0.25) return;
    gl.useProgram(this.blurProg);
    gl.bindVertexArray(this.vao);
    gl.disable(gl.BLEND);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1i(this.bu('u_tex'), 0);
    const passes = radius > 24 ? 3 : radius > 6 ? 2 : 1;
    const spread = radius / (passes * 2.2);
    for (let i = 0; i < passes; i++) {
      const s = spread * (1 + i * 0.6);
      gl.bindFramebuffer(gl.FRAMEBUFFER, b.fbo);
      gl.viewport(0, 0, b.w, b.h);
      gl.bindTexture(gl.TEXTURE_2D, a.tex);
      gl.uniform2f(this.bu('u_dir'), s / a.w, 0);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
      gl.bindFramebuffer(gl.FRAMEBUFFER, a.fbo);
      gl.viewport(0, 0, a.w, a.h);
      gl.bindTexture(gl.TEXTURE_2D, b.tex);
      gl.uniform2f(this.bu('u_dir'), 0, s / b.h);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
    }
    gl.enable(gl.BLEND);
  }

  /** Renders the cropped, colour-graded source into an offscreen target, then blurs it. */
  private blurredSource(
    tag: string,
    src: SourceInfo,
    crop: [number, number, number, number],
    layer: SceneLayer,
    outW: number,
    outH: number,
    radiusOut: number,
    time: number,
  ): Target {
    const ds = Math.max(1, Math.min(8, radiusOut / 6));
    const tw = Math.max(8, Math.min(2048, outW / ds));
    const th = Math.max(8, Math.min(2048, outH / ds));
    const a = this.getTarget(`${tag}:a`, tw, th);
    const b = this.getTarget(`${tag}:b`, tw, th);
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, a.fbo);
    gl.viewport(0, 0, a.w, a.h);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.blendFunc(gl.ONE, gl.ZERO);
    this.drawQuad({
      tex: src.tex?.tex ?? null,
      matrix: Compositor.FULL,
      crop,
      rot: src.rot,
      srcFlip: src.srcFlip,
      texel: [1 / Math.max(1, src.dispW), 1 / Math.max(1, src.dispH)],
      opacity: 1,
      layer,
      solid: src.solid,
      fadeColor: [0, 0, 0],
      fadeAmount: 0,
      mask: 0,
      maskProgress: 1,
      viewport: [a.w, a.h],
      time,
    });
    this.blur(a, b, radiusOut / ds);
    return a;
  }

  render(p: RenderParams): LayerRect[] {
    if (this.lost) return this.lastRects;
    const gl = this.gl;
    this.frameNo++;
    const W = this.canvas.width;
    const H = this.canvas.height;
    const PW = p.projectWidth;
    const PH = p.projectHeight;
    const outScale = W / PW;
    const rects: LayerRect[] = [];
    const bg = parseColor(p.background);

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, W, H);
    gl.clearColor(bg[0], bg[1], bg[2], 1);
    gl.clear(gl.COLOR_BUFFER_BIT);

    let blurIdx = 0;
    for (const layer of p.layers) {
      const src = this.resolveSource(layer, p, outScale);
      if (!src) continue;
      const clip = layer.clip;
      const box = layerBox(layer, src.dispW, src.dispH, src.natural, PW, PH);
      const { crop, cropW, cropH, w, h } = box;
      const { cx, cy } = box;
      rects.push({ clipId: clip.id, cx, cy, w, h, rotation: layer.rotation });

      const texel: [number, number] = [1 / Math.max(1, cropW), 1 / Math.max(1, cropH)];
      const tag = `blur${blurIdx++}`;

      // Blurred background fill (popular for vertical video).
      if (layer.bgBlur && (layer.kind === 'video' || layer.kind === 'image')) {
        const coverS = Math.max(PW / cropW, PH / cropH);
        const bw = cropW * coverS;
        const bh = cropH * coverS;
        const radius = 0.045 * H;
        const target = this.blurredSource(`${tag}bg`, src, crop, layer, bw * outScale, bh * outScale, radius, p.time);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.viewport(0, 0, W, H);
        this.setBlend('normal');
        this.drawQuad({
          tex: target.tex,
          matrix: this.matrix(PW / 2, PH / 2, bw, bh, 0, PW, PH),
          crop: [0, 0, 1, 1],
          rot: 0,
          srcFlip: false,
          texel,
          opacity: layer.opacity,
          layer: null,
          solid: null,
          fadeColor: [0, 0, 0],
          fadeAmount: 0.25,
          mask: MASKS[layer.maskType] ?? 0,
          maskProgress: layer.maskProgress,
          viewport: [W, H],
          time: p.time,
        });
      }

      const fx = layer.flipH ? -1 : 1;
      const fy = layer.flipV ? -1 : 1;
      const m = this.matrix(cx, cy, w * fx, h * fy, layer.rotation, PW, PH);
      const blurAmt = Math.max(clip.adjust.blur, layer.extraBlur);

      if (blurAmt > 0.001 && layer.kind !== 'color') {
        const radius = blurAmt * 0.06 * H;
        const target = this.blurredSource(tag, src, crop, layer, Math.abs(w) * outScale, Math.abs(h) * outScale, radius, p.time);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.viewport(0, 0, W, H);
        this.setBlend(clip.blend);
        this.drawQuad({
          tex: target.tex,
          matrix: m,
          crop: [0, 0, 1, 1],
          rot: 0,
          srcFlip: false,
          texel,
          opacity: layer.opacity,
          layer: null,
          solid: null,
          fadeColor: layer.fadeColor,
          fadeAmount: layer.fadeAmount,
          mask: MASKS[layer.maskType] ?? 0,
          maskProgress: layer.maskProgress,
          viewport: [W, H],
          time: p.time,
        });
      } else {
        this.setBlend(clip.blend);
        this.drawQuad({
          tex: src.tex?.tex ?? null,
          matrix: m,
          crop,
          rot: src.rot,
          srcFlip: src.srcFlip,
          texel,
          opacity: layer.opacity,
          layer: layer.kind === 'text' ? textEffectsLayer(layer) : layer,
          solid: src.solid,
          fadeColor: layer.fadeColor,
          fadeAmount: layer.fadeAmount,
          mask: MASKS[layer.maskType] ?? 0,
          maskProgress: layer.maskProgress,
          viewport: [W, H],
          time: p.time,
        });
      }
    }
    this.setBlend('normal');
    this.collectGarbage();
    this.lastRects = rects;
    return rects;
  }

  /** Drops the cached texture for a clip (e.g. when the clip was deleted). */
  releaseClip(clipId: string) {
    for (const prefix of ['vid:', 'txt:']) {
      const t = this.textures.get(prefix + clipId);
      if (t) {
        this.gl.deleteTexture(t.tex);
        this.textures.delete(prefix + clipId);
      }
    }
  }

  dispose() {
    const gl = this.gl;
    for (const t of this.textures.values()) gl.deleteTexture(t.tex);
    for (const t of this.targets.values()) {
      gl.deleteFramebuffer(t.fbo);
      gl.deleteTexture(t.tex);
    }
    this.textures.clear();
    this.targets.clear();
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
}

/** Text layers only use the colour effects that make sense for them. */
function textEffectsLayer(layer: SceneLayer): SceneLayer {
  return layer;
}

export function isWebGL2Supported(): boolean {
  if (webgl2Support !== null) return webgl2Support;
  try {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl2');
    webgl2Support = !!gl;
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
  } catch {
    webgl2Support = false;
  }
  return webgl2Support;
}
