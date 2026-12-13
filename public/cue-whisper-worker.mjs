import { env, pipeline } from "/vendor/whisper/runtime/transformers.min.js";

env.allowLocalModels = true;
env.allowRemoteModels = false;
env.localModelPath = new URL("/vendor/whisper/models/", self.location.origin).href;
env.backends.onnx.wasm.wasmPaths = new URL("/vendor/whisper/runtime/", self.location.origin).href;
env.backends.onnx.wasm.numThreads = 1;
env.backends.onnx.wasm.proxy = false;

let whisper;
function loadWhisper() {
  whisper ||= pipeline("automatic-speech-recognition", "Xenova/whisper-tiny.en", { device: "wasm", dtype: "q8" })
    .catch((error) => {
      whisper = null;
      throw error;
    });
  return whisper;
}

self.addEventListener("message", async ({ data }) => {
  try {
    const transcribe = await loadWhisper();
    if (data.type !== "transcribe") return;
    self.postMessage({ id: data.id, ready: true });
    const result = await transcribe(data.samples, { chunk_length_s: 25, stride_length_s: 4 });
    self.postMessage({ id: data.id, text: result.text });
  } catch {
    if (data.type === "transcribe") self.postMessage({ id: data.id, failed: true });
  }
});
