/// <reference lib="webworker" />
/**
 * Decodes songs for the engine worker, in a thread of its own: while the engine renders one block
 * of the mix, the next ones are being decoded here. Decoded chunks are transferred, not copied.
 */
import { LocalDecoder, type DecoderMessage, type DecoderRequest } from './source';

declare const self: DedicatedWorkerGlobalScope;

const post = (m: DecoderMessage, transfer: Transferable[] = []) => self.postMessage(m, transfer);
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

const files = new Map<number, LocalDecoder>();

self.onmessage = async (e: MessageEvent<DecoderRequest>) => {
  const m = e.data;
  try {
    switch (m.op) {
      case 'open': {
        const d = await LocalDecoder.open(m.file);
        d.onError = (err) => post({ damaged: m.id, error: message(err) });
        files.set(m.id, d);
        post({ re: m.call, ok: true, value: d.info });
        return;
      }
      case 'decode': {
        const d = files.get(m.id);
        if (!d) throw new Error('The song was closed.');
        await d.decode(m.chunks, (c, planes) =>
          post(
            { chunk: m.call, c, planes },
            planes.map((p) => p.buffer),
          ),
        );
        post({ re: m.call, ok: true });
        return;
      }
      case 'close': {
        const d = files.get(m.id);
        files.delete(m.id);
        await d?.close();
        post({ re: m.call, ok: true });
        return;
      }
    }
  } catch (err) {
    post({ re: m.call, ok: false, error: message(err) });
  }
};
