/**
 * The GPU part of the editor (WebGL2). One pass maps every output pixel back to the source
 * (crop, straightening, turns and flips in one matrix, sampled from a mipmapped texture so zoomed-
 * out previews stay sharp) and applies the colour work: white balance and exposure in linear
 * light, highlights/shadows, levels, brightness, contrast, saturation, vibrance, hue, fade and
 * the filter's curves and toning. Blur, sharpening and clarity need neighbouring pixels: they
 * use separable Gaussian blurs on smaller, mipmapped copies. A last pass adds vignette and grain.
 *
 * The preview renders only what is on screen, at screen resolution; export renders the same way
 * at full size, so what you see is what you get.
 */
import type { Adjust } from './doc';
import { curveLut, type FilterDef } from './filters';
import { chain, imageToSource, multiply, scale, translate, type Affine, type Geometry } from './geometry';

const VERT = `#version 300 es
in vec2 aPos;
uniform vec2 uSize;
out vec2 vPx;
void main() {
  gl_Position = vec4(aPos, 0.0, 1.0);
  vec2 n = aPos * 0.5 + 0.5;
  vPx = vec2(n.x, 1.0 - n.y) * uSize;
}`;

const COMMON = `#version 300 es
precision highp float;
in vec2 vPx;
uniform vec2 uSize;
out vec4 outColor;
float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
vec2 texUV() { return vec2(vPx.x / uSize.x, 1.0 - vPx.y / uSize.y); }
`;

const BASE = `${COMMON}
uniform sampler2D uSrc;
uniform sampler2D uCurves;
uniform mat3 uToSrc;
uniform vec2 uSrcSize;
uniform float uPxPerSrc;
uniform int uOriginal;
uniform vec3 uWB;
uniform float uExposure;
uniform float uBrightness;
uniform float uContrast;
uniform float uHighlights;
uniform float uShadows;
uniform float uWhites;
uniform float uBlacks;
uniform float uSaturation;
uniform float uVibrance;
uniform float uHue;
uniform float uFade;
uniform float uFilterAmount;
uniform float uFilterSat;
uniform float uMono;
uniform vec3 uSplitShadow;
uniform vec3 uSplitHigh;

vec3 toLinear(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
vec3 toSrgb(vec3 c) { c = max(c, 0.0); return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
float sCurve(float x, float k) {
  x = clamp(x, 0.0, 1.0);
  return x < 0.5 ? 0.5 * pow(2.0 * x, k) : 1.0 - 0.5 * pow(2.0 * (1.0 - x), k);
}
vec3 hueRotate(vec3 c, float a) {
  const mat3 toYIQ = mat3(0.299, 0.596, 0.211, 0.587, -0.274, -0.523, 0.114, -0.322, 0.312);
  const mat3 toRGB = mat3(1.0, 1.0, 1.0, 0.956, -0.272, -1.106, 0.621, -0.647, 1.703);
  vec3 yiq = toYIQ * c;
  float cs = cos(a), sn = sin(a);
  yiq.yz = vec2(yiq.y * cs - yiq.z * sn, yiq.y * sn + yiq.z * cs);
  return toRGB * yiq;
}
vec3 curves(vec3 c) {
  vec3 x = clamp(c, 0.0, 1.0) * (255.0 / 256.0) + 0.5 / 256.0;
  return vec3(texture(uCurves, vec2(x.r, 0.5)).r, texture(uCurves, vec2(x.g, 0.5)).g, texture(uCurves, vec2(x.b, 0.5)).b);
}

void main() {
  vec2 uv = (uToSrc * vec3(vPx, 1.0)).xy;
  vec2 s = uv * uSrcSize;
  float edge = min(min(s.x, uSrcSize.x - s.x), min(s.y, uSrcSize.y - s.y));
  float cover = clamp(edge * uPxPerSrc + 0.5, 0.0, 1.0);
  if (cover <= 0.0) { outColor = vec4(0.0); return; }
  vec4 src = texture(uSrc, uv);
  float a = src.a * cover;
  vec3 c = src.rgb;
  if (uOriginal == 0) {
    vec3 lin = toLinear(c) * uWB * uExposure;
    c = toSrgb(lin);
    float L = luma(c);
    float shadowMask = 1.0 - smoothstep(0.05, 0.6, L);
    float highMask = smoothstep(0.45, 1.0, L);
    c *= 1.0 + uShadows * 0.9 * shadowMask;
    c *= 1.0 + uHighlights * 0.45 * highMask;
    float bp = -uBlacks * 0.08;
    float wp = 1.0 - uWhites * 0.2;
    c = (c - bp) / max(wp - bp, 0.05);
    c = pow(max(c, 0.0), vec3(uBrightness));
    c = vec3(sCurve(c.r, uContrast), sCurve(c.g, uContrast), sCurve(c.b, uContrast));
    L = luma(c);
    float sat = max(max(c.r, c.g), c.b) - min(min(c.r, c.g), c.b);
    c = mix(vec3(L), c, max(0.0, 1.0 + uSaturation + uVibrance * (1.0 - sat) * 1.1));
    if (uHue != 0.0) c = hueRotate(c, uHue);
    c = mix(c, vec3(0.11) + c * 0.82, uFade);
    if (uFilterAmount > 0.0) {
      vec3 f = clamp(c, 0.0, 1.0);
      f = mix(f, vec3(luma(f)), uMono);
      f = curves(f);
      float Lf = luma(f);
      f = mix(vec3(Lf), f, uFilterSat);
      f += uSplitShadow * (1.0 - Lf) * (1.0 - Lf) + uSplitHigh * Lf * Lf;
      c = mix(c, f, uFilterAmount);
    }
  }
  c = clamp(c, 0.0, 1.0);
  outColor = vec4(c * a, a);
}`;

const DOWN = `${COMMON}
uniform sampler2D uTex;
uniform float uLod;
void main() { outColor = textureLod(uTex, texUV(), uLod); }`;

const BLUR = `${COMMON}
uniform sampler2D uTex;
uniform vec2 uStep;
uniform float uSigma;
void main() {
  vec2 uv = texUV();
  vec4 sum = texture(uTex, uv);
  float wsum = 1.0;
  float r = ceil(uSigma * 3.0);
  float k = -1.0 / (2.0 * uSigma * uSigma);
  for (int i = 1; i <= 24; i++) {
    float fi = float(i);
    if (fi > r) break;
    float w = exp(fi * fi * k);
    sum += w * (texture(uTex, uv + uStep * fi) + texture(uTex, uv - uStep * fi));
    wsum += 2.0 * w;
  }
  outColor = sum / wsum;
}`;

const FINAL = `${COMMON}
uniform sampler2D uBase;
uniform sampler2D uColor;
uniform sampler2D uSmall;
uniform sampler2D uLarge;
uniform float uSharp;
uniform float uClarity;
uniform mat3 uToOut;
uniform vec2 uOutPx;
uniform float uVignette;
uniform float uGrain;
uniform float uGrainSize;
float hash(vec2 p) {
  p = fract(p * vec2(443.897, 441.423));
  p += dot(p, p.yx + 19.19);
  return fract((p.x + p.y) * p.x);
}
vec3 unpremul(vec4 v) { return v.a > 0.0 ? v.rgb / v.a : vec3(0.0); }
void main() {
  vec2 uv = texUV();
  vec4 base = texture(uBase, uv);
  if (base.a <= 0.0) { outColor = vec4(0.0); return; }
  vec3 c = unpremul(texture(uColor, uv));
  if (uSharp > 0.0) c += (c - unpremul(texture(uSmall, uv))) * uSharp;
  if (uClarity != 0.0) {
    float L = luma(c);
    float detail = L - luma(unpremul(texture(uLarge, uv)));
    float mid = 1.0 - pow(abs(L - 0.5) * 2.0, 2.0);
    c += detail * uClarity * mid;
  }
  vec2 n = (uToOut * vec3(vPx, 1.0)).xy;
  if (uVignette != 0.0) {
    float r = length((n - 0.5) * 2.0) / 1.41421;
    float m = smoothstep(0.3, 1.05, r);
    c = uVignette < 0.0 ? c * (1.0 + uVignette * m) : c + (1.0 - c) * uVignette * m;
  }
  if (uGrain > 0.0) {
    float g = hash(floor(n * uOutPx / uGrainSize)) - 0.5;
    c += g * uGrain * (0.75 - 0.5 * abs(luma(c) - 0.5));
  }
  c = clamp(c, 0.0, 1.0);
  outColor = vec4(c * base.a, base.a);
}`;

export interface RenderJob {
  geometry: Geometry;
  srcW: number;
  srcH: number;
  /** Effective adjustments (the user's plus the filter's). */
  adjust: Adjust;
  filter: FilterDef;
  filterAmount: number;
  /** Render size in pixels. */
  width: number;
  height: number;
  /** Render pixels → image space. */
  view: Affine;
  /** Full output size (blur radii and grain are relative to it). */
  outW: number;
  outH: number;
  /** Show the picture without colour work (before/after). */
  original?: boolean;
}

interface Target {
  tex: WebGLTexture;
  fb: WebGLFramebuffer;
  w: number;
  h: number;
  mips: boolean;
}

type Program = { prog: WebGLProgram; loc: Record<string, WebGLUniformLocation | null> };

function toMat3(m: Affine): Float32Array {
  return new Float32Array([m[0], m[1], 0, m[2], m[3], 0, m[4], m[5], 1]);
}

export class GlRenderer {
  readonly canvas: HTMLCanvasElement;
  private gl: WebGL2RenderingContext;
  private programs!: Record<'base' | 'down' | 'blur' | 'final', Program>;
  private vao!: WebGLVertexArrayObject;
  private srcTex: WebGLTexture | null = null;
  private lutTex!: WebGLTexture;
  private lutFor = '';
  private targets = new Map<string, Target>();
  private source: TexImageSource | null = null;
  private lost = false;
  readonly maxTexture: number;

  constructor() {
    this.canvas = document.createElement('canvas');
    this.canvas.width = 1;
    this.canvas.height = 1;
    const gl = this.canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
    if (!gl) throw new Error('This browser has no WebGL 2, which the editor needs. Update your browser or turn on hardware acceleration.');
    this.gl = gl;
    this.maxTexture = Math.min(gl.getParameter(gl.MAX_TEXTURE_SIZE) as number, 16384);
    this.init();
    this.canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      this.lost = true;
    });
    this.canvas.addEventListener('webglcontextrestored', () => {
      this.lost = false;
      this.targets.clear();
      this.srcTex = null;
      this.lutFor = '';
      this.init();
      if (this.source) this.setSource(this.source);
    });
  }

  private compile(fs: string): Program {
    const gl = this.gl;
    const sh = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(`Shader error: ${gl.getShaderInfoLog(s)}`);
      return s;
    };
    const prog = gl.createProgram()!;
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, VERT));
    gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, fs));
    gl.bindAttribLocation(prog, 0, 'aPos');
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(`Shader link error: ${gl.getProgramInfoLog(prog)}`);
    const loc: Record<string, WebGLUniformLocation | null> = {};
    const n = gl.getProgramParameter(prog, gl.ACTIVE_UNIFORMS) as number;
    for (let i = 0; i < n; i++) {
      const info = gl.getActiveUniform(prog, i);
      if (info) loc[info.name] = gl.getUniformLocation(prog, info.name);
    }
    return { prog, loc };
  }

  private init() {
    const gl = this.gl;
    this.programs = { base: this.compile(BASE), down: this.compile(DOWN), blur: this.compile(BLUR), final: this.compile(FINAL) };
    this.vao = gl.createVertexArray()!;
    gl.bindVertexArray(this.vao);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    this.lutTex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.lutTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 256, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, curveLut({ id: 'none', name: '' }));
    gl.disable(gl.BLEND);
  }

  /** Uploads the picture to edit (mipmapped, so zoomed-out previews are smooth). */
  setSource(img: TexImageSource) {
    this.source = img;
    if (this.lost) return;
    const gl = this.gl;
    if (this.srcTex) gl.deleteTexture(this.srcTex);
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, img);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const aniso = gl.getExtension('EXT_texture_filter_anisotropic');
    if (aniso) gl.texParameterf(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, gl.getParameter(aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT) as number));
    this.srcTex = tex;
  }

  private target(key: string, w: number, h: number, mips = false): Target {
    const gl = this.gl;
    let t = this.targets.get(key);
    if (t && t.w === w && t.h === h && t.mips === mips) return t;
    if (t) {
      gl.deleteTexture(t.tex);
      gl.deleteFramebuffer(t.fb);
    }
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    const levels = mips ? Math.floor(Math.log2(Math.max(w, h))) + 1 : 1;
    gl.texStorage2D(gl.TEXTURE_2D, levels, gl.RGBA8, w, h);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mips ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const fb = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    t = { tex, fb, w, h, mips };
    this.targets.set(key, t);
    return t;
  }

  private draw(p: Program, out: Target | null, w: number, h: number, setup: (loc: Program['loc']) => void) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, out ? out.fb : null);
    gl.viewport(0, 0, w, h);
    gl.useProgram(p.prog);
    gl.uniform2f(p.loc.uSize, w, h);
    setup(p.loc);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  private bind(unit: number, tex: WebGLTexture, loc: WebGLUniformLocation | null) {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.uniform1i(loc, unit);
  }

  /** Gaussian blur with standard deviation `sigma` (render pixels); returns a (smaller) target. */
  private blur(src: Target, sigma: number, key: string): Target {
    const gl = this.gl;
    const f = Math.max(1, Math.floor(sigma / 2.5));
    const w = Math.max(1, Math.ceil(src.w / f));
    const h = Math.max(1, Math.ceil(src.h / f));
    let from = src;
    if (f > 1) {
      const down = this.target(`${key}-down`, w, h);
      this.draw(this.programs.down, down, w, h, (loc) => {
        this.bind(0, src.tex, loc.uTex);
        gl.uniform1f(loc.uLod, src.mips ? Math.log2(f) : 0);
      });
      from = down;
    }
    const s = Math.max(0.5, sigma / f);
    const a = this.target(`${key}-a`, w, h);
    this.draw(this.programs.blur, a, w, h, (loc) => {
      this.bind(0, from.tex, loc.uTex);
      gl.uniform2f(loc.uStep, 1 / w, 0);
      gl.uniform1f(loc.uSigma, s);
    });
    const b = this.target(`${key}-b`, w, h);
    this.draw(this.programs.blur, b, w, h, (loc) => {
      this.bind(0, a.tex, loc.uTex);
      gl.uniform2f(loc.uStep, 0, 1 / h);
      gl.uniform1f(loc.uSigma, s);
    });
    return b;
  }

  /** Renders a job into `this.canvas` (resized to the job). Copy it out right away. */
  render(job: RenderJob): void {
    if (this.lost || !this.srcTex) return;
    const gl = this.gl;
    const { width: W, height: H, adjust: A, geometry: g } = job;
    if (this.canvas.width !== W || this.canvas.height !== H) {
      this.canvas.width = W;
      this.canvas.height = H;
    }

    if (this.lutFor !== job.filter.id) {
      gl.bindTexture(gl.TEXTURE_2D, this.lutTex);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 256, 1, gl.RGBA, gl.UNSIGNED_BYTE, curveLut(job.filter));
      this.lutFor = job.filter.id;
    }

    // Image pixels per render pixel, and render pixels per output pixel.
    const viewScale = Math.sqrt(Math.abs(job.view[0] * job.view[3] - job.view[1] * job.view[2]));
    const perOut = g.crop.w / Math.max(1e-6, viewScale * job.outW);
    const outMax = Math.max(job.outW, job.outH);
    const toSrcUV = multiply(chain(scale(1 / job.srcW, 1 / job.srcH), imageToSource(job.srcW, job.srcH, g)), job.view);
    const toOut = multiply(chain(scale(1 / g.crop.w, 1 / g.crop.h), translate(-g.crop.x, -g.crop.y)), job.view);
    const original = !!job.original;

    const t = A.temperature / 100;
    const u = A.tint / 100;
    let wb: [number, number, number] = [(1 + 0.22 * t) * (1 + 0.04 * u), 1 - 0.12 * u, (1 - 0.22 * t) * (1 + 0.04 * u)];
    const wl = 0.2126 * wb[0] + 0.7152 * wb[1] + 0.0722 * wb[2];
    wb = [wb[0] / wl, wb[1] / wl, wb[2] / wl];
    const f = job.filter;
    const amount = f.id === 'none' ? 0 : job.filterAmount;

    const blurSigma = original ? 0 : (A.blur / 100) * 0.012 * outMax * perOut;
    const sharp = original || blurSigma > 0 ? 0 : (A.sharpness / 100) * 1.4;
    const clarity = original ? 0 : (A.clarity / 100) * 0.9;
    const needMips = blurSigma >= 5 || (clarity !== 0 && 0.012 * outMax * perOut >= 5);

    const base = this.target('base', W, H, needMips);
    this.draw(this.programs.base, base, W, H, (loc) => {
      this.bind(0, this.srcTex!, loc.uSrc);
      this.bind(1, this.lutTex, loc.uCurves);
      gl.uniformMatrix3fv(loc.uToSrc, false, toMat3(toSrcUV));
      gl.uniform2f(loc.uSrcSize, job.srcW, job.srcH);
      gl.uniform1f(loc.uPxPerSrc, 1 / Math.max(1e-6, viewScale));
      gl.uniform1i(loc.uOriginal, original ? 1 : 0);
      gl.uniform3f(loc.uWB, wb[0], wb[1], wb[2]);
      gl.uniform1f(loc.uExposure, Math.pow(2, A.exposure / 50));
      gl.uniform1f(loc.uBrightness, Math.pow(2, (-A.brightness / 100) * 0.85));
      gl.uniform1f(loc.uContrast, Math.pow(2, (A.contrast / 100) * 1.3));
      gl.uniform1f(loc.uHighlights, A.highlights / 100);
      gl.uniform1f(loc.uShadows, A.shadows / 100);
      gl.uniform1f(loc.uWhites, A.whites / 100);
      gl.uniform1f(loc.uBlacks, A.blacks / 100);
      gl.uniform1f(loc.uSaturation, A.saturation / 100);
      gl.uniform1f(loc.uVibrance, A.vibrance / 100);
      gl.uniform1f(loc.uHue, (A.hue * Math.PI) / 180);
      gl.uniform1f(loc.uFade, A.fade / 100);
      gl.uniform1f(loc.uFilterAmount, amount);
      gl.uniform1f(loc.uFilterSat, f.sat ?? 1);
      gl.uniform1f(loc.uMono, f.mono ?? 0);
      const sh = f.shadows ?? [0, 0, 0];
      const hi = f.highlights ?? [0, 0, 0];
      gl.uniform3f(loc.uSplitShadow, sh[0], sh[1], sh[2]);
      gl.uniform3f(loc.uSplitHigh, hi[0], hi[1], hi[2]);
    });
    if (needMips) {
      gl.bindTexture(gl.TEXTURE_2D, base.tex);
      gl.generateMipmap(gl.TEXTURE_2D);
    }

    const color = blurSigma > 0.3 ? this.blur(base, blurSigma, 'soft') : base;
    // Sharpening works on a pixel or so of the full-size picture (a bit more on big photos).
    const small = sharp > 0 ? this.blur(base, Math.min(2.4, Math.max(0.5, (outMax > 2400 ? 1.4 : 1) * perOut)), 'small') : base;
    const large = clarity !== 0 ? this.blur(base, Math.max(1, 0.012 * outMax * perOut), 'large') : base;

    this.draw(this.programs.final, null, W, H, (loc) => {
      this.bind(0, base.tex, loc.uBase);
      this.bind(1, color.tex, loc.uColor);
      this.bind(2, small.tex, loc.uSmall);
      this.bind(3, large.tex, loc.uLarge);
      gl.uniform1f(loc.uSharp, sharp);
      gl.uniform1f(loc.uClarity, clarity);
      gl.uniformMatrix3fv(loc.uToOut, false, toMat3(toOut));
      gl.uniform2f(loc.uOutPx, job.outW, job.outH);
      gl.uniform1f(loc.uVignette, original ? 0 : A.vignette / 100);
      gl.uniform1f(loc.uGrain, original ? 0 : (A.grain / 100) * 0.22);
      gl.uniform1f(loc.uGrainSize, Math.max(1, outMax / 1600));
    });
  }

  dispose() {
    const gl = this.gl;
    for (const t of this.targets.values()) {
      gl.deleteTexture(t.tex);
      gl.deleteFramebuffer(t.fb);
    }
    this.targets.clear();
    if (this.srcTex) gl.deleteTexture(this.srcTex);
    this.srcTex = null;
    this.source = null;
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
}
