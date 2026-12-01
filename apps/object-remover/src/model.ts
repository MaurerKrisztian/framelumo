/** The inpainting model. No DOM use: the worker imports it. */

export type Device = 'webgpu' | 'wasm';

/**
 * LaMa (big-lama, Samsung AI / Skoltech, Apache-2.0), the ONNX export by Carve with its
 * convolution weights stored as int4/int8 (37 MB instead of 208 MB; ONNX Runtime turns them back
 * into fp32 when loading). Pinned to a revision.
 */
export const MODEL = {
  url: 'https://huggingface.co/othytenk/lama-int4-int8/resolve/b52ebb642126086fe3da1524a3b1d7629ae4c6a9/lama_int4_int8_r4.onnx',
  bytes: 36_930_000,
  name: 'LaMa',
  license: 'Apache-2.0',
  /** The model works on 512×512 pictures. */
  size: 512,
};
