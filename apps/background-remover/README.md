# Background Remover

Removes image backgrounds with segmentation models that run on the device (Transformers.js + ONNX Runtime Web, WebGPU when available, WebAssembly otherwise). Models are downloaded once from Hugging Face and cached; images never leave the device.

| Choice | Model | License | Download |
| --- | --- | --- | --- |
| People (fast) | `Xenova/modnet` | Apache-2.0 | ~26 MB |
| Everything | `onnx-community/ormbg-ONNX` | Apache-2.0 | ~44 MB (CPU) / 88 MB (GPU) |
| Fine detail | `onnx-community/BiRefNet_lite-ONNX` | MIT | ~115 MB (GPU) / 224 MB (CPU) |

The mask is composed on a canvas: transparent, solid colour, blurred original or a new image behind the subject, with edge softening and optional cropping to the subject. Output as PNG, WebP or JPG, one by one or all as a ZIP.

```bash
pnpm dev:background-remover   # http://localhost:5179
```
