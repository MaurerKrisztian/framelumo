# Object Remover

Erases things from photos with [LaMa](https://github.com/advimman/lama) (Apache-2.0) inpainting
running on the device: ONNX Runtime Web on the graphics card (WebGPU) when there is one,
WebAssembly otherwise. The model is [othytenk/lama-int4-int8](https://huggingface.co/othytenk/lama-int4-int8)
(`lama_int4_int8_r4.onnx`, 37 MB, Apache-2.0, pinned to a revision): Carve's ONNX export of
big-lama with its convolution weights stored as int4/int8, turned back into fp32 when the session
is created (`session.disable_quant_qdq`). It is downloaded once and kept in Cache Storage
(`framelumo-models`); the photo never leaves the device.

How it works (`src/editor.ts`):

1. The user paints over what should go, on a mask canvas the size of the photo.
2. A square crop around the painted area with as much context again (at least 512 px where the
   photo allows) is scaled to 512×512, LaMa's input size, with the mask grown by a few pixels so
   soft brush edges count as part of the hole.
3. The fill is scaled back and blended in only where the paint was, with a feathered rim, so the
   rest of the photo keeps its full resolution. Each edit stores the patch before and after for
   undo and redo.

The model loads while the photo opens, so it is usually ready by the time the first stroke is
painted. A fill takes about a second on a graphics card and 10–20 s on a processor.

```bash
pnpm dev:object-remover   # http://localhost:5188
```
