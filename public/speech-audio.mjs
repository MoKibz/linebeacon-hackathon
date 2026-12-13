export function createSpeechBuffer(rate, getPosition, emit) {
  const leadFrames = 8;
  let lead = [];
  let frames = [];
  let position;
  let samples = 0;
  let voiced = 0;
  let consecutive = 0;
  let quiet = 0;
  let noiseFloor = 0.001;

  function flush() {
    if (voiced >= rate * 0.18) emit(frames, position);
    lead = [];
    frames = [];
    position = undefined;
    samples = voiced = consecutive = quiet = 0;
  }

  return {
    flush,
    push(frame) {
      const rms = Math.sqrt(frame.reduce((energy, value) => energy + value * value, 0) / frame.length);
      const isVoice = rms >= Math.max(0.003, noiseFloor * 2.6);
      if (!frames.length) {
        if (!isVoice) noiseFloor += (rms - noiseFloor) * 0.04;
        if (isVoice && !consecutive) position = getPosition();
        consecutive = isVoice ? consecutive + 1 : 0;
        lead.push(frame);
        if (lead.length > leadFrames) lead.shift();
        if (consecutive < 3) return;
        frames = lead;
        lead = [];
        samples = frames.reduce((count, chunk) => count + chunk.length, 0);
        voiced = consecutive * frame.length;
        return;
      }
      frames.push(frame);
      samples += frame.length;
      if (isVoice) voiced += frame.length;
      quiet = isVoice ? 0 : quiet + frame.length;
      if (quiet >= rate * 0.55 || samples >= rate * 6) flush();
    }
  };
}

export function resampleSpeech(frames, inputRate) {
  const sampleCount = frames.reduce((total, frame) => total + frame.length, 0);
  const joined = new Float32Array(sampleCount);
  let offset = 0;
  for (const frame of frames) {
    joined.set(frame, offset);
    offset += frame.length;
  }

  const stride = inputRate / 16000;
  const samples = new Float32Array(Math.floor(sampleCount / stride));
  for (let index = 0; index < samples.length; index++) {
    const begin = Math.floor(index * stride);
    const end = Math.max(begin + 1, Math.floor((index + 1) * stride));
    let average = 0;
    for (let sample = begin; sample < end; sample++) average += joined[sample];
    samples[index] = Math.max(-1, Math.min(1, average / (end - begin)));
  }
  return samples;
}

export function encodeWav(frames, inputRate) {
  const samples = resampleSpeech(frames, inputRate);
  const data = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(data);
  const label = (position, text) => {
    for (const [index, char] of Array.from(text).entries()) view.setUint8(position + index, char.charCodeAt(0));
  };
  label(0, "RIFF");
  view.setUint32(4, data.byteLength - 8, true);
  label(8, "WAVE");
  label(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 16000, true);
  view.setUint32(28, 32000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  label(36, "data");
  view.setUint32(40, samples.length * 2, true);
  for (const [index, value] of samples.entries()) {
    view.setInt16(44 + index * 2, value < 0 ? value * 32768 : value * 32767, true);
  }
  return data;
}
