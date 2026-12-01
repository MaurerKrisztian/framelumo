import { afterEach, describe, expect, it, vi } from 'vitest';
import { findGpu, gpuSettingHint } from './gpu';

/** A navigator whose WebGPU hands out `adapter` (or fails). */
function stubGpu(adapter: unknown, fail = false) {
  const requestAdapter = vi.fn(async () => {
    if (fail) throw new Error('GPU process crashed');
    return adapter;
  });
  vi.stubGlobal('navigator', { gpu: { requestAdapter } });
  return requestAdapter;
}

const features = (...names: string[]) => new Set(names);

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('findGpu', () => {
  it('finds a graphics card and asks for the fast one', async () => {
    const requestAdapter = stubGpu({ features: features('shader-f16'), info: { vendor: 'nvidia', isFallbackAdapter: false } });
    expect(await findGpu()).toEqual({ f16: true });
    expect(requestAdapter).toHaveBeenCalledWith({ powerPreference: 'high-performance' });
  });

  it('reports cards without 16-bit float support', async () => {
    stubGpu({ features: features(), info: {} });
    expect(await findGpu()).toEqual({ f16: false });
  });

  it('ignores software adapters such as SwiftShader', async () => {
    stubGpu({ features: features(), info: { vendor: 'google', isFallbackAdapter: true } });
    expect(await findGpu()).toBeNull();
    stubGpu({ features: features(), isFallbackAdapter: true }); // older browsers
    expect(await findGpu()).toBeNull();
  });

  it('is null without WebGPU, without an adapter, or when asking fails', async () => {
    vi.stubGlobal('navigator', {});
    expect(await findGpu()).toBeNull();
    stubGpu(null);
    expect(await findGpu()).toBeNull();
    stubGpu(null, true);
    expect(await findGpu()).toBeNull();
  });
});

describe('gpuSettingHint', () => {
  const ua = {
    linuxChrome: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0.0.0 Safari/537.36',
    linuxEdge: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0.0.0 Safari/537.36 Edg/149.0.0.0',
    windowsChrome: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0.0.0 Safari/537.36',
    chromeOS: 'Mozilla/5.0 (X11; CrOS x86_64 16093.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0.0.0 Safari/537.36',
    android: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0.0.0 Mobile Safari/537.36',
    linuxFirefox: 'Mozilla/5.0 (X11; Linux x86_64; rv:150.0) Gecko/20100101 Firefox/150.0',
  };

  it('explains the flags in Chrome and Edge on Linux', () => {
    expect(gpuSettingHint(ua.linuxChrome)).toContain('“Unsafe WebGPU Support” and “Vulkan” in chrome://flags, then restart Chrome');
    expect(gpuSettingHint(ua.linuxEdge)).toContain('in edge://flags, then restart Edge');
  });

  it('says nothing where no setting is needed or would help', () => {
    for (const agent of [ua.windowsChrome, ua.chromeOS, ua.android, ua.linuxFirefox]) expect(gpuSettingHint(agent)).toBeNull();
  });
});
