const { createHash } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");

const cache = path.join(__dirname, "node_modules", ".cache", "linebeacon-whisper");
const runtime = "https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1/";
const model = "https://huggingface.co/Xenova/whisper-tiny.en/resolve/79fb389fc764e7c395bd330e9531d9d32ada7049/";
const checksums = {
  "runtime/transformers.min.js": "aa5002b70e789798da263f5f99c62bd3e8fcd0c119258a493c40c180648365fa",
  "runtime/ort-wasm-simd-threaded.jsep.mjs": "08fb86ec433c78bfb032c5d84a68b8e8e5a8d81268fa39e24314179a5767a5b9",
  "runtime/ort-wasm-simd-threaded.jsep.wasm": "c46655e8a94afc45338d4cb2b840475f88e5012d524509916e505079c00bfa39",
  "runtime/LICENSE": "cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30",
  "models/Xenova/whisper-tiny.en/README.md": "2f4ddb95ec9d6c6d5f6a1374fc004f45e91f6d7f450ee479f765b8aca47e8b4d",
  "models/Xenova/whisper-tiny.en/config.json": "37a1073be00d19118c06557896c7c148598f4d8277edc0f5bc07c9f5554839f1",
  "models/Xenova/whisper-tiny.en/generation_config.json": "132c95ba9db45f4498f2eab3fea7c1d6a174005010f8f6b7d20cfd5e9795996b",
  "models/Xenova/whisper-tiny.en/preprocessor_config.json": "a6a76d28c93edb273669eb9e0b0636a2bddbb1272c3261e47b7ca6dfdbac1b8d",
  "models/Xenova/whisper-tiny.en/tokenizer.json": "c6ee8f089220a5b1188f6426456772572671c6141ae007eecb83c6a8349f5deb",
  "models/Xenova/whisper-tiny.en/tokenizer_config.json": "e082c1ad251541bf277967a703252cddd4bb37a71a43737e03d050c22ec08238",
  "models/Xenova/whisper-tiny.en/onnx/decoder_model_merged_quantized.onnx": "dbb2e063b7fbc41d9803b9698f93ecb035c50cbb3fb87b56cb131e4a5eb99059",
  "models/Xenova/whisper-tiny.en/onnx/encoder_model_quantized.onnx": "8cc3c6f8563d1b3fbd2c5af9f64c2bed8b020bc593c402d1ef53b9f08fbf1b90"
};

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

async function prepareWhisper(output) {
  await Promise.all(Object.entries(checksums).map(async ([file, hash]) => {
    const cached = path.join(cache, file);
    let bytes = await fs.readFile(cached).catch((error) => {
      if (error.code !== "ENOENT") throw error;
      return null;
    });
    if (!bytes || sha256(bytes) !== hash) {
      const name = file.replace(/^(runtime\/|models\/Xenova\/whisper-tiny\.en\/)/, "");
      const url = file.startsWith("runtime/") ? runtime + (name === "LICENSE" ? name : "dist/" + name) : model + name;
      const response = await fetch(url, { signal: AbortSignal.timeout(90000) });
      if (!response.ok) throw new Error("Whisper asset download failed for " + file + " (HTTP " + response.status + ")");
      bytes = Buffer.from(await response.arrayBuffer());
      if (sha256(bytes) !== hash) throw new Error("Whisper asset checksum failed for " + file);
      await fs.mkdir(path.dirname(cached), { recursive: true });
      await fs.writeFile(cached, bytes);
    }
    const destination = path.join(output, "vendor", "whisper", file);
    await fs.mkdir(path.dirname(destination), { recursive: true });
    await fs.copyFile(cached, destination);
  }));
}

module.exports = { prepareWhisper };
