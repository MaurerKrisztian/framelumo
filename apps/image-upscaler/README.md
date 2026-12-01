# Image Upscaler

Makes pictures 2× or 4× bigger with [Real-ESRGAN](https://github.com/xinntao/Real-ESRGAN)
(BSD-3-Clause) running on the device: ONNX Runtime Web on the graphics card (WebGPU) when there is
one, WebAssembly otherwise. The models are ONNX exports of the official weights
([jonathanst29/tinier-upscale-models](https://huggingface.co/jonathanst29/tinier-upscale-models),
pinned to a revision), downloaded once and kept in Cache Storage (`framelumo-models`).

| Choice | Model | Download |
| --- | --- | --- |
| Fast | `realesr-general-x4v3` (SRVGGNetCompact, 1.2M parameters) | 5 MB |
| Best detail | `RealESRGAN_x4plus` (RRDBNet, 16.7M parameters) | 67 MB |

- The picture is processed in tiles (128–384 px depending on the model and device) with 12 px of
  context around each, so any size works and no seams show. 2× averages each 2×2 block of the 4×
  result, like Real-ESRGAN's own `--outscale 2`.
- Transparency isn't part of the model: the alpha channel is scaled smoothly and put back.
- The result is kept as a lossless PNG; JPG and WebP are encoded from it when saving.
- Results are limited to 64 megapixels, which browsers can still hold in a canvas.

```bash
pnpm dev:image-upscaler   # http://localhost:5187
```
