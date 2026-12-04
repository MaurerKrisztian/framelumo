/**
 * The GPU part of the editor (WebGL2). One pass maps every output pixel back to the source
 * (crop, straightening, turns and flips in one matrix, sampled from a mipmapped texture so zoomed-
 * out previews stay sharp) and applies the colour work: white balance and exposure in linear
 * light, highlights/shadows, levels, brightness, contrast, saturation, vibrance, hue, fade and
 * the filter's curves and toning. Blur, sharpening and clarity need neighbouring pixels: they
 * use separable Gaussian blurs on smaller, mipmapped copies. A last pass adds vignette and grain.
 *
 * Masks (local adjustments) each add a pass over the result: the mask's weight comes from an
 * ellipse, a gradient, an AI subject mask and/or brush strokes (all in source space), and its
 * adjustments are blended in by that weight. A mask that blurs first blurs a copy weighted by the
 * mask, so a blurred background never smears the subject into it.
 *
 * The preview renders only what is on screen, at screen resolution; export renders the same way
 * at full size, so what you see is what you get.
 */
import type { Adjust, LocalAdjust } from './doc';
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

/** Colour functions shared by the main pass and the masks. */
const COLOR = `
vec3 toLinear(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
vec3 toSrgb(vec3 c) { c = max(c, 0.0); return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
float sCurve(float x, float k) {
  x = clamp(x, 0.0, 1.0);
  return x < 0.5 ? 0.5 * pow(2.0 * x, k) : 1.0 - 0.5 * pow(2.0 * (1.0 - x), k);
}
// White balance and exposure in linear light, then highlights/shadows, levels, brightness, contrast.
vec3 light(vec3 c, vec3 wb, float expo, float shadows, float highs, float whites, float blacks, float bright, float contrast) {
  c = toSrgb(toLinear(c) * wb * expo);
  float L = luma(c);
  float shadowMask = 1.0 - smoothstep(0.05, 0.6, L);
  float highMask = smoothstep(0.45, 1.0, L);
  c *= 1.0 + shadows * 0.9 * shadowMask;
  c *= 1.0 + highs * 0.45 * highMask;
  float bp = -blacks * 0.08;
  float wp = 1.0 - whites * 0.2;
  c = (c - bp) / max(wp - bp, 0.05);
  c = pow(max(c, 0.0), vec3(bright));
  return vec3(sCurve(c.r, contrast), sCurve(c.g, contrast), sCurve(c.b, contrast));
}
// Saturation, and vibrance (which lifts dull colours more than bright ones).
vec3 colour(vec3 c, float sat, float vib) {
  float L = luma(c);
  float s = max(max(c.r, c.g), c.b) - min(min(c.r, c.g), c.b);
  return mix(vec3(L), c, max(0.0, 1.0 + sat + vib * (1.0 - s) * 1.1));
}
vec3 unpremul(vec4 v) { return v.a > 0.0 ? v.rgb / v.a : vec3(0.0); }
`;

const BASE = `${COMMON}${COLOR}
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
uniform sampler2D uUserCurves;
uniform int uUserCurve;
uniform int uMix;
uniform float uMixHue[8];
uniform float uMixSat[8];
uniform float uMixLum[8];
uniform sampler2D uCutout;
uniform int uCutoutOn;

const float BAND[8] = float[8](0.0, 30.0, 60.0, 120.0, 180.0, 240.0, 270.0, 300.0);

vec3 rgb2hsv(vec3 c) {
  vec4 K = vec4(0.0, -1.0 / 3.0, 2.0 / 3.0, -1.0);
  vec4 p = mix(vec4(c.bg, K.wz), vec4(c.gb, K.xy), step(c.b, c.g));
  vec4 q = mix(vec4(p.xyw, c.r), vec4(c.r, p.yzx), step(p.x, c.r));
  float d = q.x - min(q.w, q.y);
  return vec3(abs(q.z + (q.w - q.y) / (6.0 * d + 1e-10)), d / (q.x + 1e-10), q.x);
}
vec3 hsv2rgb(vec3 c) {
  vec3 p = abs(fract(c.xxx + vec3(1.0, 2.0 / 3.0, 1.0 / 3.0)) * 6.0 - 3.0);
  return c.z * mix(vec3(1.0), clamp(p - 1.0, 0.0, 1.0), c.y);
}
// The colour mixer: hue, saturation and luminance per colour range, blended between neighbours.
vec3 colourMix(vec3 c) {
  vec3 hsv = rgb2hsv(clamp(c, 0.0, 1.0));
  float h = hsv.x * 360.0;
  int i = 7;
  for (int k = 0; k < 7; k++) if (h >= BAND[k] && h < BAND[k + 1]) i = k;
  int j = i == 7 ? 0 : i + 1;
  float a = BAND[i];
  float b = i == 7 ? 360.0 : BAND[i + 1];
  float t = smoothstep(0.0, 1.0, (h - a) / (b - a));
  float dh = mix(uMixHue[i], uMixHue[j], t);
  float ds = mix(uMixSat[i], uMixSat[j], t);
  float dl = mix(uMixLum[i], uMixLum[j], t);
  // Greys have no hue: leave them alone.
  float k = smoothstep(0.03, 0.22, hsv.y);
  hsv.x = fract(hsv.x + dh * k * (30.0 / 360.0) + 1.0);
  hsv.y = clamp(hsv.y * (1.0 + ds * k), 0.0, 1.0);
  vec3 o = hsv2rgb(hsv);
  return o * (1.0 + dl * k * (dl < 0.0 ? 0.6 : 0.45));
}
vec3 hueRotate(vec3 c, float a) {
  const mat3 toYIQ = mat3(0.299, 0.596, 0.211, 0.587, -0.274, -0.523, 0.114, -0.322, 0.312);
  const mat3 toRGB = mat3(1.0, 1.0, 1.0, 0.956, -0.272, -1.106, 0.621, -0.647, 1.703);
  vec3 yiq = toYIQ * c;
  float cs = cos(a), sn = sin(a);
  yiq.yz = vec2(yiq.y * cs - yiq.z * sn, yiq.y * sn + yiq.z * cs);
  return toRGB * yiq;
}
vec3 lut(sampler2D t, vec3 c) {
  vec3 x = clamp(c, 0.0, 1.0) * (255.0 / 256.0) + 0.5 / 256.0;
  return vec3(texture(t, vec2(x.r, 0.5)).r, texture(t, vec2(x.g, 0.5)).g, texture(t, vec2(x.b, 0.5)).b);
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
    if (uCutoutOn == 1) a *= texture(uCutout, uv).r;
    c = light(c, uWB, uExposure, uShadows, uHighlights, uWhites, uBlacks, uBrightness, uContrast);
    if (uUserCurve == 1) c = lut(uUserCurves, c);
    c = colour(c, uSaturation, uVibrance);
    if (uMix == 1) c = colourMix(c);
    if (uHue != 0.0) c = hueRotate(c, uHue);
    c = mix(c, vec3(0.11) + c * 0.82, uFade);
    if (uFilterAmount > 0.0) {
      vec3 f = clamp(c, 0.0, 1.0);
      f = mix(f, vec3(luma(f)), uMono);
      f = lut(uCurves, f);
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

const LOCAL = `${COMMON}${COLOR}
uniform sampler2D uTex;
uniform sampler2D uSoft;
uniform sampler2D uSmall;
uniform sampler2D uLarge;
uniform sampler2D uShape;
uniform sampler2D uRefine;
uniform mat3 uToSrc;
uniform vec2 uSrcSize;
uniform int uMode;
uniform int uKind;
uniform int uInvert;
uniform int uHasRefine;
uniform vec4 uRadial;
uniform vec3 uRadialRot;
uniform vec4 uLinear;
uniform int uLight;
uniform vec3 uWB;
uniform float uExposure;
uniform float uContrast;
uniform float uHighlights;
uniform float uShadows;
uniform float uWhites;
uniform float uBlacks;
uniform float uSaturation;
uniform float uVibrance;
uniform float uSharp;
uniform float uClarity;
uniform int uSoftOn;
uniform int uOverlay;

// How much of the effect a source point gets (0–1).
float maskWeight(vec2 suv) {
  vec2 p = suv * uSrcSize;
  float w = 0.0;
  if (uKind == 1) {
    vec2 d = p - uRadial.xy;
    vec2 q = vec2(d.x * uRadialRot.x + d.y * uRadialRot.y, -d.x * uRadialRot.y + d.y * uRadialRot.x) / max(uRadial.zw, vec2(1e-3));
    float f = max(uRadialRot.z, 0.002);
    w = 1.0 - smoothstep(1.0 - f, 1.0, length(q));
  } else if (uKind == 2) {
    vec2 ab = uLinear.zw - uLinear.xy;
    float t = dot(p - uLinear.xy, ab) / max(dot(ab, ab), 1e-6);
    w = 1.0 - smoothstep(0.0, 1.0, t);
  } else if (uKind == 3) {
    w = texture(uShape, suv).r;
  }
  if (uInvert == 1 && uKind != 0) w = 1.0 - w;
  if (uHasRefine == 1) {
    vec2 r = texture(uRefine, suv).rg;
    w = max(w * (1.0 - r.g), r.r);
  }
  return clamp(w, 0.0, 1.0);
}

void main() {
  vec2 uv = texUV();
  vec4 t = texture(uTex, uv);
  float w = maskWeight((uToSrc * vec3(vPx, 1.0)).xy);
  // The copy that a blurring mask blurs: weighted by the mask (premultiplied by it).
  if (uMode == 1) { outColor = t * w; return; }
  if (t.a <= 0.0 || w <= 0.0) { outColor = t; return; }
  vec3 c = t.rgb / t.a;
  vec3 d = c;
  if (uSoftOn == 1) {
    vec4 s = texture(uSoft, uv);
    if (s.a > 0.002) d = s.rgb / s.a;
  }
  if (uLight == 1) {
    d = light(d, uWB, uExposure, uShadows, uHighlights, uWhites, uBlacks, 1.0, uContrast);
    d = colour(d, uSaturation, uVibrance);
  }
  if (uSharp > 0.0) d += (c - unpremul(texture(uSmall, uv))) * uSharp;
  if (uClarity != 0.0) {
    float L = luma(d);
    float detail = luma(c) - luma(unpremul(texture(uLarge, uv)));
    d += detail * uClarity * (1.0 - pow(abs(L - 0.5) * 2.0, 2.0));
  }
  d = mix(c, clamp(d, 0.0, 1.0), w);
  if (uOverlay == 1) d = mix(d, vec3(1.0, 0.16, 0.32), w * 0.55);
  outColor = vec4(clamp(d, 0.0, 1.0) * t.a, t.a);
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

/** A picture the GPU samples besides the source (an AI mask, brush pixels). */
export interface TextureInput {
  /** Identity of the picture; textures are reused while it stays the same. */
  key: string;
  source: TexImageSource;
  width: number;
  height: number;
  /** For pictures that change: the current version. */
  version?: number;
  /** A version the GPU may already have, and what changed since then (partial upload). */
  dirtyFrom?: number;
  dirty?: { x: number; y: number; w: number; h: number } | null;
  ack?: (version: number) => void;
}

/** One mask: where (its shape and brush pixels) and what it does there. */
export interface MaskJob {
  kind: 'brush' | 'radial' | 'linear' | 'subject';
  invert: boolean;
  /** Centre, radii (source pixels), rotation (degrees) and feather (0–1). */
  radial?: { x: number; y: number; rx: number; ry: number; rotation: number; feather: number };
  /** Full effect at (x0, y0), none at (x1, y1), source pixels. */
  linear?: { x0: number; y0: number; x1: number; y1: number };
  shape?: TextureInput;
  refine?: TextureInput;
  adjust: LocalAdjust;
  /** Tint the masked area (while editing the mask). */
  overlay: boolean;
}

export interface RenderJob {
  geometry: Geometry;
  srcW: number;
  srcH: number;
  /** Effective adjustments (the user's plus the filter's). */
  adjust: Adjust;
  filter: FilterDef;
  filterAmount: number;
  /** The tone curve as a 256×1 lookup table (`curveLut`), with a key that changes with it; null = none. */
  curves?: { key: string; lut: Uint8Array } | null;
  /** Colour mixer, 8 ranges × hue, saturation, luminance (−1…1); null = none. */
  mix?: { hue: number[]; sat: number[]; lum: number[] } | null;
  /** Subject mask that cuts the picture out. */
  cutout?: TextureInput | null;
  masks?: MaskJob[];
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

interface Extra {
  tex: WebGLTexture;
  w: number;
  h: number;
  version: number;
  used: number;
}

type Program = { prog: WebGLProgram; loc: Record<string, WebGLUniformLocation | null> };

function toMat3(m: Affine): Float32Array {
  return new Float32Array([m[0], m[1], 0, m[2], m[3], 0, m[4], m[5], 1]);
}

/** White balance gains for temperature and tint (−100…100), keeping the brightness. */
function whiteBalance(temperature: number, tint: number): [number, number, number] {
  const t = temperature / 100;
  const u = tint / 100;
  const wb: [number, number, number] = [(1 + 0.22 * t) * (1 + 0.04 * u), 1 - 0.12 * u, (1 - 0.22 * t) * (1 + 0.04 * u)];
  const wl = 0.2126 * wb[0] + 0.7152 * wb[1] + 0.0722 * wb[2];
  return [wb[0] / wl, wb[1] / wl, wb[2] / wl];
}

const BLACK = new Uint8Array([0, 0, 0, 255]);

export class GlRenderer {
  readonly canvas: HTMLCanvasElement;
  private gl: WebGL2RenderingContext;
  private programs!: Record<'base' | 'down' | 'blur' | 'local' | 'final', Program>;
  private vao!: WebGLVertexArrayObject;
  private srcTex: WebGLTexture | null = null;
  private lutTex!: WebGLTexture;
  private userLutTex!: WebGLTexture;
  private blackTex!: WebGLTexture;
  private lutFor = '';
  private userLutFor = '';
  private targets = new Map<string, Target>();
  private extras = new Map<string, Extra>();
  private frame = 0;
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
      this.extras.clear();
      this.srcTex = null;
      this.lutFor = '';
      this.userLutFor = '';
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
      // Arrays are listed as "name[0]"; set them through the plain name.
      if (info) loc[info.name.replace(/\[0\]$/, '')] = gl.getUniformLocation(prog, info.name);
    }
    return { prog, loc };
  }

  private lutTexture(): WebGLTexture {
    const gl = this.gl;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 256, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, curveLut({ id: 'none', name: '' }));
    return tex;
  }

  private init() {
    const gl = this.gl;
    this.programs = { base: this.compile(BASE), down: this.compile(DOWN), blur: this.compile(BLUR), local: this.compile(LOCAL), final: this.compile(FINAL) };
    this.vao = gl.createVertexArray()!;
    gl.bindVertexArray(this.vao);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    this.lutTex = this.lutTexture();
    this.userLutTex = this.lutTexture();
    this.blackTex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.blackTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, BLACK);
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
    gl.bindTexture(gl.TEXTURE_2D, null);
    this.srcTex = tex;
  }

  /**
   * A texture for a mask picture, uploaded when new and updated when it changed: only the changed
   * region when the GPU still has the version the changes start from.
   */
  private extra(input: TextureInput): WebGLTexture {
    const gl = this.gl;
    const version = input.version ?? 0;
    let e = this.extras.get(input.key);
    if (e && e.w === input.width && e.h === input.height && e.version === version) {
      e.used = this.frame;
      return e.tex;
    }
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    const d = input.dirty;
    if (e && e.w === input.width && e.h === input.height && input.dirtyFrom !== undefined && e.version >= input.dirtyFrom && input.dirtyFrom >= 0) {
      gl.bindTexture(gl.TEXTURE_2D, e.tex);
      if (d && d.w > 0 && d.h > 0) {
        gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, d.x);
        gl.pixelStorei(gl.UNPACK_SKIP_ROWS, d.y);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, d.x, d.y, d.w, d.h, gl.RGBA, gl.UNSIGNED_BYTE, input.source);
        gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, 0);
        gl.pixelStorei(gl.UNPACK_SKIP_ROWS, 0);
      }
    } else {
      if (e) gl.deleteTexture(e.tex);
      const tex = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, input.source);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      e = { tex, w: input.width, h: input.height, version, used: this.frame };
      this.extras.set(input.key, e);
    }
    e.version = version;
    e.used = this.frame;
    input.ack?.(version);
    gl.bindTexture(gl.TEXTURE_2D, null);
    return e.tex;
  }

  /** Frees mask textures no recent frame used. */
  private pruneExtras() {
    if (this.extras.size <= 6) return;
    for (const [key, e] of this.extras) {
      if (this.frame - e.used < 3) continue;
      this.gl.deleteTexture(e.tex);
      this.extras.delete(key);
    }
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
    // Leave nothing bound: a target still bound to a sampler unit while drawn into is a feedback
    // loop, and WebGL skips the draw.
    gl.bindTexture(gl.TEXTURE_2D, null);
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

  private bind(unit: number, tex: WebGLTexture, loc: WebGLUniformLocation | null | undefined) {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.uniform1i(loc ?? null, unit);
  }

  private mipmap(t: Target) {
    if (!t.mips) return;
    this.gl.bindTexture(this.gl.TEXTURE_2D, t.tex);
    this.gl.generateMipmap(this.gl.TEXTURE_2D);
    this.gl.bindTexture(this.gl.TEXTURE_2D, null);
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
    this.frame++;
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
    const original = !!job.original;
    const userCurves = !original && job.curves ? job.curves : null;
    if (userCurves && this.userLutFor !== userCurves.key) {
      gl.bindTexture(gl.TEXTURE_2D, this.userLutTex);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 256, 1, gl.RGBA, gl.UNSIGNED_BYTE, userCurves.lut);
      this.userLutFor = userCurves.key;
    }

    // Image pixels per render pixel, and render pixels per output pixel.
    const viewScale = Math.sqrt(Math.abs(job.view[0] * job.view[3] - job.view[1] * job.view[2]));
    const perOut = g.crop.w / Math.max(1e-6, viewScale * job.outW);
    const outMax = Math.max(job.outW, job.outH);
    const toSrcUV = multiply(chain(scale(1 / job.srcW, 1 / job.srcH), imageToSource(job.srcW, job.srcH, g)), job.view);
    const toOut = multiply(chain(scale(1 / g.crop.w, 1 / g.crop.h), translate(-g.crop.x, -g.crop.y)), job.view);

    const wb = whiteBalance(A.temperature, A.tint);
    const f = job.filter;
    const amount = f.id === 'none' ? 0 : job.filterAmount;
    const mix = !original ? job.mix : null;
    const cutout = !original && job.cutout ? this.extra(job.cutout) : null;
    const masks = original ? [] : (job.masks ?? []);

    const blurSigma = original ? 0 : (A.blur / 100) * 0.012 * outMax * perOut;
    const sharp = original || blurSigma > 0 ? 0 : (A.sharpness / 100) * 1.4;
    const clarity = original ? 0 : (A.clarity / 100) * 0.9;
    const largeSigma = Math.max(1, 0.012 * outMax * perOut);
    const smallSigma = Math.min(2.4, Math.max(0.5, (outMax > 2400 ? 1.4 : 1) * perOut));
    const anyLocalClarity = masks.some((m) => m.adjust.clarity !== 0);
    const needMips = blurSigma >= 5 || ((clarity !== 0 || anyLocalClarity) && largeSigma >= 5);

    const base = this.target('base', W, H, needMips);
    this.draw(this.programs.base, base, W, H, (loc) => {
      this.bind(0, this.srcTex!, loc.uSrc);
      this.bind(1, this.lutTex, loc.uCurves);
      this.bind(2, userCurves ? this.userLutTex : this.lutTex, loc.uUserCurves);
      this.bind(3, cutout ?? this.blackTex, loc.uCutout);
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
      gl.uniform1i(loc.uUserCurve, userCurves ? 1 : 0);
      gl.uniform1i(loc.uMix, mix ? 1 : 0);
      if (mix) {
        gl.uniform1fv(loc.uMixHue, mix.hue);
        gl.uniform1fv(loc.uMixSat, mix.sat);
        gl.uniform1fv(loc.uMixLum, mix.lum);
      }
      gl.uniform1i(loc.uCutoutOn, cutout ? 1 : 0);
    });

    // Masks, one pass each, ping-ponging between two targets.
    let developed = base;
    if (needMips && masks.length) this.mipmap(base);
    if (masks.length) {
      const sharedSmall = masks.some((m) => m.adjust.sharpness > 0) ? this.blur(base, smallSigma, 'm-small') : base;
      const sharedLarge = anyLocalClarity ? this.blur(base, largeSigma, 'm-large') : base;
      masks.forEach((m, i) => {
        const last = i === masks.length - 1;
        const out = this.target(i % 2 ? 'loc-b' : 'loc-a', W, H, last && needMips);
        const shape = m.kind === 'subject' && m.shape ? this.extra(m.shape) : this.blackTex;
        const refine = m.refine ? this.extra(m.refine) : this.blackTex;
        const setMask = (loc: Program['loc']) => {
          this.bind(4, shape, loc.uShape);
          this.bind(5, refine, loc.uRefine);
          gl.uniformMatrix3fv(loc.uToSrc, false, toMat3(toSrcUV));
          gl.uniform2f(loc.uSrcSize, job.srcW, job.srcH);
          gl.uniform1i(loc.uKind, m.kind === 'radial' ? 1 : m.kind === 'linear' ? 2 : m.kind === 'subject' && m.shape ? 3 : 0);
          gl.uniform1i(loc.uInvert, m.invert ? 1 : 0);
          gl.uniform1i(loc.uHasRefine, m.refine ? 1 : 0);
          const r = m.radial ?? { x: 0, y: 0, rx: 1, ry: 1, rotation: 0, feather: 0.5 };
          gl.uniform4f(loc.uRadial, r.x, r.y, r.rx, r.ry);
          gl.uniform3f(loc.uRadialRot, Math.cos((r.rotation * Math.PI) / 180), Math.sin((r.rotation * Math.PI) / 180), r.feather);
          const l = m.linear ?? { x0: 0, y0: 0, x1: 0, y1: 1 };
          gl.uniform4f(loc.uLinear, l.x0, l.y0, l.x1, l.y1);
        };
        const L = m.adjust;
        // A blurring mask blurs a copy weighted by the mask, then blends it in.
        const softSigma = (L.blur / 100) * 0.03 * outMax * perOut;
        let soft: Target | null = null;
        if (softSigma > 0.3) {
          const weighted = this.target('m-weight', W, H, softSigma >= 5);
          this.draw(this.programs.local, weighted, W, H, (loc) => {
            this.bind(0, developed.tex, loc.uTex);
            // Every sampler gets a texture that isn't the one drawn into.
            this.bind(1, this.blackTex, loc.uSoft);
            this.bind(2, this.blackTex, loc.uSmall);
            this.bind(3, this.blackTex, loc.uLarge);
            setMask(loc);
            gl.uniform1i(loc.uMode, 1);
          });
          this.mipmap(weighted);
          soft = this.blur(weighted, softSigma, 'm-soft');
        }
        const mwb = whiteBalance(L.temperature, L.tint);
        const lightOn = L.exposure || L.contrast || L.highlights || L.shadows || L.whites || L.blacks || L.temperature || L.tint || L.saturation || L.vibrance;
        this.draw(this.programs.local, out, W, H, (loc) => {
          this.bind(0, developed.tex, loc.uTex);
          this.bind(1, soft ? soft.tex : developed.tex, loc.uSoft);
          this.bind(2, sharedSmall.tex, loc.uSmall);
          this.bind(3, sharedLarge.tex, loc.uLarge);
          setMask(loc);
          gl.uniform1i(loc.uMode, 0);
          gl.uniform1i(loc.uSoftOn, soft ? 1 : 0);
          gl.uniform1i(loc.uLight, lightOn ? 1 : 0);
          gl.uniform3f(loc.uWB, mwb[0], mwb[1], mwb[2]);
          gl.uniform1f(loc.uExposure, Math.pow(2, L.exposure / 50));
          gl.uniform1f(loc.uContrast, Math.pow(2, (L.contrast / 100) * 1.3));
          gl.uniform1f(loc.uHighlights, L.highlights / 100);
          gl.uniform1f(loc.uShadows, L.shadows / 100);
          gl.uniform1f(loc.uWhites, L.whites / 100);
          gl.uniform1f(loc.uBlacks, L.blacks / 100);
          gl.uniform1f(loc.uSaturation, L.saturation / 100);
          gl.uniform1f(loc.uVibrance, L.vibrance / 100);
          gl.uniform1f(loc.uSharp, (L.sharpness / 100) * 1.6);
          gl.uniform1f(loc.uClarity, (L.clarity / 100) * 1.1);
          gl.uniform1i(loc.uOverlay, m.overlay ? 1 : 0);
        });
        developed = out;
      });
    }
    if (needMips) this.mipmap(developed);

    const color = blurSigma > 0.3 ? this.blur(developed, blurSigma, 'soft') : developed;
    // Sharpening works on a pixel or so of the full-size picture (a bit more on big photos).
    const small = sharp > 0 ? this.blur(developed, smallSigma, 'small') : developed;
    const large = clarity !== 0 ? this.blur(developed, largeSigma, 'large') : developed;

    this.draw(this.programs.final, null, W, H, (loc) => {
      this.bind(0, developed.tex, loc.uBase);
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
    this.pruneExtras();
  }

  dispose() {
    const gl = this.gl;
    for (const t of this.targets.values()) {
      gl.deleteTexture(t.tex);
      gl.deleteFramebuffer(t.fb);
    }
    this.targets.clear();
    for (const e of this.extras.values()) gl.deleteTexture(e.tex);
    this.extras.clear();
    if (this.srcTex) gl.deleteTexture(this.srcTex);
    this.srcTex = null;
    this.source = null;
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
}
