const MAX_WAV_SIZE = 480044;

function isLoopback(address) {
  return ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(address);
}

async function readWav(request) {
  const chunks = [];
  let length = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > MAX_WAV_SIZE) {
      request.resume();
      return null;
    }
    chunks.push(chunk);
  }
  const wav = Buffer.concat(chunks);
  if (wav.length < 46 || wav.toString("ascii", 0, 4) !== "RIFF" ||
      wav.toString("ascii", 8, 16) !== "WAVEfmt " || wav.toString("ascii", 36, 40) !== "data" ||
      wav.readUInt32LE(4) !== wav.length - 8 || wav.readUInt32LE(16) !== 16 ||
      wav.readUInt16LE(20) !== 1 || wav.readUInt16LE(22) !== 1 || wav.readUInt32LE(24) !== 16000 ||
      wav.readUInt16LE(34) !== 16 || wav.readUInt32LE(40) !== wav.length - 44 || wav.length % 2) return null;
  return wav;
}

async function transcriptionRequest(request, response, sendJson) {
  if (!isLoopback(request.socket.remoteAddress)) {
    return sendJson(response, 403, { error: "Whisper microphone audio is available on this computer only." });
  }
  const configured = Number(process.env.BEACON_WHISPER_PORT || 8178);
  const port = Number.isInteger(configured) && configured > 0 && configured < 65536 ? configured : 8178;
  const origin = `http://127.0.0.1:${port}`;
  if (request.method === "GET") {
    let ready = false;
    try {
      const probe = await fetch(origin, { signal: AbortSignal.timeout(1500), redirect: "error" });
      ready = probe.ok && /whisper/i.test(await probe.text());
    } catch {
      // The student may be reading notes while the lecturer's Whisper server is off.
    }
    return sendJson(response, 200, { ready });
  }
  if (request.method !== "POST" || request.headers["content-type"] !== "audio/wav") {
    request.resume();
    return sendJson(response, 400, { error: "Send 16 kHz mono WAV audio." });
  }
  let wav;
  try {
    wav = await readWav(request);
  } catch {
    if (response.destroyed) return;
  }
  if (!wav) return sendJson(response, 400, { error: "Invalid WAV clip." });
  const form = new FormData();
  form.append("file", new Blob([wav], { type: "audio/wav" }), "beacon-clip.wav");
  form.append("response_format", "json");
  form.append("temperature", "0.0");
  try {
    const reply = await fetch(`${origin}/inference`, {
      method: "POST", body: form, signal: AbortSignal.timeout(90000), redirect: "error"
    });
    if (!reply.ok) return sendJson(response, 502, { error: "Whisper could not transcribe this clip." });
    const result = await reply.json();
    if (typeof result.text !== "string") return sendJson(response, 502, { error: "Whisper returned an unreadable transcript." });
    return sendJson(response, 200, { text: result.text.trim().slice(0, 12000) });
  } catch {
    return sendJson(response, 503, { error: "Whisper is unavailable. Check that the local Whisper Small server is running." });
  }
}

module.exports = { transcriptionRequest };
