/**
 * WebGPU for the on-device AI: is there a graphics card to run models on, and if not, would a
 * browser setting give one? No DOM use, so workers can import it.
 */

/**
 * What the AI tools ask WebGPU for: the fast graphics card on computers with two (a laptop's
 * NVIDIA or AMD card rather than its Intel one). Give the same to ONNX Runtime
 * (`env.backends.onnx.webgpu.powerPreference`), so models run on the card that was checked.
 */
export const GPU_POWER_PREFERENCE = 'high-performance' as const;

interface Adapter {
  features: { has(feature: string): boolean };
  info?: { isFallbackAdapter?: boolean };
  /** Where older browsers put the flag. */
  isFallbackAdapter?: boolean;
}

type GpuNavigator = Navigator & { gpu?: { requestAdapter(options?: { powerPreference?: typeof GPU_POWER_PREFERENCE }): Promise<Adapter | null> } };

export interface Gpu {
  /** 16-bit floats in shaders: smaller and faster models. */
  f16: boolean;
}

/**
 * The graphics card WebGPU offers this page or worker, or null. A software stand-in doesn't count:
 * Chrome offers SwiftShader when WebGPU is forced on without a usable GPU driver, and models run
 * slower on that than on the CPU path (WebAssembly).
 */
export async function findGpu(): Promise<Gpu | null> {
  try {
    const gpu = typeof navigator === 'undefined' ? undefined : (navigator as GpuNavigator).gpu;
    const adapter = gpu ? await gpu.requestAdapter({ powerPreference: GPU_POWER_PREFERENCE }) : null;
    if (!adapter || adapter.info?.isFallbackAdapter || adapter.isFallbackAdapter) return null;
    return { f16: adapter.features.has('shader-f16') };
  } catch {
    return null;
  }
}

/**
 * How to turn WebGPU on in this browser, when a setting would do it: Chrome and Edge on Linux keep
 * it behind two flags. Null elsewhere (where a browser that has WebGPU has it on).
 */
export function gpuSettingHint(userAgent = typeof navigator === 'undefined' ? '' : navigator.userAgent): string | null {
  if (!/Linux/.test(userAgent) || /Android|CrOS/.test(userAgent) || !/Chrome\//.test(userAgent)) return null;
  const [browser, flags] = /Edg\//.test(userAgent) ? ['Edge', 'edge://flags'] : ['Chrome', 'chrome://flags'];
  return `${browser} on Linux keeps WebGPU off: to use your graphics card, turn on “Unsafe WebGPU Support” and “Vulkan” in ${flags}, then restart ${browser}.`;
}
