import { parentPort } from "node:worker_threads";
import { OpusEncoder, OpusDecoder } from "./opus";

const port = parentPort!;
port.postMessage({ready:true});
let encoder: OpusEncoder | undefined;
const decoders = new Map<number, { decoder: OpusDecoder; used: number }>();
setInterval(() => {
  for (const [id, entry] of decoders) {
    if (Date.now() - entry.used > 30000) {
      decoders.delete(id);
      entry.decoder.dispose();
    }
  }
}, 5000).unref();

port.on("message", ({ id, kind, clientId, data }) => {
  try {
    let result: Uint8Array | Int16Array | null;
    if (kind === "encode") {
      encoder ??= new OpusEncoder();
      result = encoder.encodeForVoice(data);
    } else {
      let entry = decoders.get(clientId);
      if (!entry) {
        entry = {decoder:new OpusDecoder(),used:Date.now()};
        decoders.set(clientId,entry);
      }
      entry.used = Date.now();
      result = entry.decoder.decode(data);
    }
    port.postMessage({ id, result });
  } catch (error) {
    // WASM 异常意味着整块运行时内存可能已经损坏，交由主线程重建 Worker。
    if (error instanceof Error && error.name === "RuntimeError") throw error;
    port.postMessage({ id, result:null });
  }
});
