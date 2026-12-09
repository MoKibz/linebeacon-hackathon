const assert = require("node:assert/strict");
const { once } = require("node:events");
const { spawn } = require("node:child_process");
const http = require("node:http");
const { test } = require("node:test");

test("the speech buffer preserves the cursor at speech onset and emits 16 kHz mono WAV", async () => {
  const { createSpeechBuffer, encodeWav } = await import("../public/speech-audio.mjs");
  const clips = [];
  let cursor = "tower";
  const buffer = createSpeechBuffer(48000, () => cursor, (samples, position) => clips.push({ samples, position }));
  const silence = new Float32Array(960);
  const speech = new Float32Array(960).fill(0.15);
  for (let count = 0; count < 8; count++) buffer.push(silence);
  for (let count = 0; count < 16; count++) {
    buffer.push(speech);
    if (count === 4) cursor = "courtyard";
  }
  for (let count = 0; count < 50; count++) buffer.push(silence);
  assert.equal(clips.length, 1);
  assert.equal(clips[0].position, "tower");
  const wav = Buffer.from(encodeWav(clips[0].samples, 48000));
  assert.equal(wav.toString("ascii", 0, 4), "RIFF");
  assert.equal(wav.toString("ascii", 8, 12), "WAVE");
  assert.equal(wav.readUInt16LE(22), 1);
  assert.equal(wav.readUInt32LE(24), 16000);
  assert.equal(wav.readUInt16LE(34), 16);
  assert.equal(wav.readUInt32LE(40), wav.length - 44);
});

test("quiet speech reaches Whisper before a long explanation ends", async () => {
  const { createSpeechBuffer } = await import("../public/speech-audio.mjs");
  const clips = [];
  const buffer = createSpeechBuffer(16000, () => "tower", (frames, position) => clips.push({ frames, position }));
  const roomNoise = new Float32Array(320).fill(0.001);
  const quietSpeech = new Float32Array(320).fill(0.004);
  for (let frame = 0; frame < 80; frame++) buffer.push(roomNoise);
  assert.equal(clips.length, 0);
  for (let frame = 0; frame < 315; frame++) buffer.push(quietSpeech);
  assert.equal(clips.length, 1);
  assert.equal(clips[0].position, "tower");
  assert.ok(clips[0].frames.length < 350);
});

test("Beacon forwards a WAV only to the loopback Whisper inference endpoint", async (t) => {
  const { encodeWav } = await import("../public/speech-audio.mjs");
  let received;
  const whisper = http.createServer(async (request, response) => {
    if (request.method === "GET") return response.end("Whisper.cpp");
    const body = await new Response(request, { headers: request.headers }).formData();
    received = { path: request.url, bytes: Buffer.from(await body.get("file").arrayBuffer()) };
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({ text: " Start cue. The tower stands above the wall. " }));
  }).listen(0, "127.0.0.1");
  await once(whisper, "listening");
  t.after(() => whisper.close());
  const beacon = spawn(process.execPath, ["server.js"], {
    env: {
      PORT: "0",
      BEACON_HOST: "127.0.0.1",
      BEACON_WHISPER_PORT: String(whisper.address().port),
      BEACON_GEMINI_API_KEY: "",
      SystemRoot: process.env.SystemRoot
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  t.after(() => beacon.kill());
  const [startup] = await Promise.race([
    once(beacon.stdout, "data"),
    once(beacon, "exit").then(([code]) => { throw new Error(`Beacon exited with code ${code}`); })
  ]);
  const endpoint = startup.toString().match(/http:\/\/localhost:\d+/)[0] + "/api/transcribe";
  assert.deepEqual(await fetch(endpoint).then((response) => response.json()), { ready: true });
  const audio = encodeWav([new Float32Array(8000).fill(0.1)], 16000);
  const reply = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "audio/wav" }, body: audio });
  assert.deepEqual(await reply.json(), { text: "Start cue. The tower stands above the wall." });
  assert.equal(received.path, "/inference");
  assert.deepEqual(received.bytes, Buffer.from(audio));
  const invalid = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "audio/wav" }, body: "invalid" });
  assert.equal(invalid.status, 400);
});
