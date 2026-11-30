export const LAYER_VS = /* glsl */ `#version 300 es
in vec2 a_pos;
uniform mat3 u_matrix;
out vec2 v_uv;
void main() {
  v_uv = a_pos;
  vec3 p = u_matrix * vec3(a_pos, 1.0);
  gl_Position = vec4(p.xy, 0.0, 1.0);
}`;

export const LAYER_FS = /* glsl */ `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 outColor;

uniform sampler2D u_tex;
uniform vec4 u_crop;        // display-space uv rect x0,y0,x1,y1
uniform int u_rot;          // source rotation in 90deg clockwise steps
uniform bool u_srcFlip;     // source horizontal flip (container metadata)
uniform bool u_flipY;       // texture origin is bottom-left (render targets)
uniform vec2 u_texel;       // one display pixel in uv units
uniform float u_opacity;
uniform bool u_effects;

uniform float u_brightness;
uniform float u_contrast;
uniform float u_saturation;
uniform float u_exposure;
uniform float u_temperature;
uniform float u_tint;
uniform float u_hue;
uniform float u_highlights;
uniform float u_shadows;
uniform float u_vignette;
uniform float u_sharpen;
uniform float u_grain;
uniform float u_time;

uniform mat4 u_filter;
uniform float u_filterMix;

uniform bool u_chroma;
uniform vec3 u_keyColor;
uniform float u_keySim;
uniform float u_keySmooth;
uniform float u_keySpill;

uniform vec3 u_fadeColor;
uniform float u_fadeAmount;
uniform vec3 u_tintColor;   // solid colour layers
uniform bool u_solid;

uniform int u_mask;         // 0 none, 1 wipe-left, 2 wipe-right, 3 wipe-up, 4 wipe-down, 5 circle
uniform float u_maskProgress;
uniform vec2 u_viewport;

const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);

vec2 toTex(vec2 d) {
  if (u_srcFlip) d.x = 1.0 - d.x;
  vec2 t = d;
  if (u_rot == 1) t = vec2(d.y, 1.0 - d.x);
  else if (u_rot == 2) t = vec2(1.0 - d.x, 1.0 - d.y);
  else if (u_rot == 3) t = vec2(1.0 - d.y, d.x);
  if (u_flipY) t.y = 1.0 - t.y;
  return t;
}

vec4 sampleDisp(vec2 d) {
  return texture(u_tex, toTex(clamp(d, vec2(0.0), vec2(1.0))));
}

vec3 hueRotate(vec3 c, float deg) {
  float a = radians(deg);
  float cosA = cos(a);
  float sinA = sin(a);
  mat3 m = mat3(
    0.299 + 0.701 * cosA + 0.168 * sinA, 0.299 - 0.299 * cosA - 0.328 * sinA, 0.299 - 0.3 * cosA + 1.25 * sinA,
    0.587 - 0.587 * cosA + 0.330 * sinA, 0.587 + 0.413 * cosA + 0.035 * sinA, 0.587 - 0.588 * cosA - 1.05 * sinA,
    0.114 - 0.114 * cosA - 0.497 * sinA, 0.114 - 0.114 * cosA + 0.292 * sinA, 0.114 + 0.886 * cosA - 0.203 * sinA
  );
  return m * c;
}

vec2 cbcr(vec3 c) {
  float y = dot(c, vec3(0.299, 0.587, 0.114));
  return vec2((c.b - y) * 0.565, (c.r - y) * 0.713);
}

float hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

void main() {
  vec4 c;
  if (u_solid) {
    c = vec4(u_tintColor, 1.0);
  } else {
    vec2 d = mix(u_crop.xy, u_crop.zw, v_uv);
    c = sampleDisp(d);
    if (u_effects && u_sharpen > 0.0) {
      vec2 tx = u_texel * (u_crop.zw - u_crop.xy);
      vec4 n = sampleDisp(d + vec2(tx.x, 0.0)) + sampleDisp(d - vec2(tx.x, 0.0))
             + sampleDisp(d + vec2(0.0, tx.y)) + sampleDisp(d - vec2(0.0, tx.y));
      c = clamp(c + (c - n * 0.25) * u_sharpen * 2.0, 0.0, 1.0);
    }
  }
  float a = c.a;
  vec3 rgb = a > 0.0001 ? c.rgb / a : vec3(0.0);

  if (u_effects) {
    if (u_chroma) {
      float dist = distance(cbcr(rgb), cbcr(u_keyColor));
      float th = u_keySim * 0.35;
      float sm = max(0.001, u_keySmooth * 0.3);
      float keyA = smoothstep(th, th + sm, dist);
      float spill = (1.0 - smoothstep(th, th + sm + 0.25, dist)) * u_keySpill;
      rgb = mix(rgb, vec3(dot(rgb, LUMA)), spill);
      a *= keyA;
    }
    rgb *= exp2(u_exposure);
    rgb *= vec3(1.0 + u_temperature * 0.12, 1.0 + u_tint * 0.08, 1.0 - u_temperature * 0.12);
    rgb += u_brightness * 0.3;
    rgb = (rgb - 0.5) * (1.0 + u_contrast) + 0.5;
    float l = dot(rgb, LUMA);
    rgb += u_shadows * 0.35 * (1.0 - smoothstep(0.0, 0.55, l));
    rgb += u_highlights * 0.35 * smoothstep(0.45, 1.0, l);
    l = dot(rgb, LUMA);
    rgb = mix(vec3(l), rgb, 1.0 + u_saturation);
    if (u_hue != 0.0) rgb = hueRotate(rgb, u_hue);
    if (u_filterMix > 0.0) rgb = mix(rgb, (u_filter * vec4(rgb, 1.0)).rgb, u_filterMix);
    if (u_vignette > 0.0) {
      vec2 q = v_uv - 0.5;
      float v = smoothstep(0.85, 0.25, length(q) * 1.35);
      rgb *= mix(1.0, v, u_vignette);
    }
    if (u_grain > 0.0) {
      float n = hash(v_uv * u_viewport + fract(u_time * 7.13) * 100.0) - 0.5;
      rgb += n * u_grain * 0.28;
    }
  }

  rgb = mix(rgb, u_fadeColor, u_fadeAmount);
  rgb = clamp(rgb, 0.0, 1.0);

  if (u_mask != 0) {
    vec2 fc = gl_FragCoord.xy / u_viewport; // origin bottom-left
    float p = u_maskProgress;
    float f = 0.002;
    float m = 1.0;
    if (u_mask == 1) m = smoothstep(1.0 - p - f, 1.0 - p + f, fc.x);
    else if (u_mask == 2) m = 1.0 - smoothstep(p - f, p + f, fc.x);
    else if (u_mask == 3) m = 1.0 - smoothstep(p - f, p + f, fc.y);
    else if (u_mask == 4) m = smoothstep(1.0 - p - f, 1.0 - p + f, fc.y);
    else if (u_mask == 5) {
      vec2 q = (fc - 0.5) * vec2(u_viewport.x / u_viewport.y, 1.0);
      float r = p * length(vec2(u_viewport.x / u_viewport.y, 1.0)) * 0.5;
      m = 1.0 - smoothstep(r - 0.004, r + 0.004, length(q));
    }
    a *= m;
  }

  a *= u_opacity;
  outColor = vec4(rgb * a, a);
}`;

export const BLUR_VS = /* glsl */ `#version 300 es
in vec2 a_pos;
out vec2 v_uv;
void main() {
  v_uv = a_pos;
  gl_Position = vec4(a_pos * 2.0 - 1.0, 0.0, 1.0);
}`;

/** 9-tap Gaussian using linear sampling (5 fetches). */
export const BLUR_FS = /* glsl */ `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 outColor;
uniform sampler2D u_tex;
uniform vec2 u_dir;
void main() {
  vec4 c = texture(u_tex, v_uv) * 0.2270270270;
  c += texture(u_tex, v_uv + u_dir * 1.3846153846) * 0.3162162162;
  c += texture(u_tex, v_uv - u_dir * 1.3846153846) * 0.3162162162;
  c += texture(u_tex, v_uv + u_dir * 3.2307692308) * 0.0702702703;
  c += texture(u_tex, v_uv - u_dir * 3.2307692308) * 0.0702702703;
  outColor = c;
}`;
