import { createSpeechBuffer, encodeWav } from "./speech-audio.mjs";

export const whisperSetupMessage = "Start Whisper Small on port 8178, then enable the mic.";

export async function whisperReady() {
  try {
    const response = await fetch("/api/transcribe", { cache: "no-store" });
    return response.ok && (await response.json()).ready === true;
  } catch {
    return false;
  }
}

export async function startWhisperMicrophone({ getPosition = () => undefined, onTranscript, onError }) {
  if (!["127.0.0.1", "localhost", "[::1]"].includes(location.hostname)) {
    throw new Error("Open Beacon on this computer to use its local Whisper microphone.");
  }
  if (!navigator.mediaDevices?.getUserMedia || !window.AudioContext || !window.AudioWorkletNode) {
    throw new Error("This browser cannot open the microphone for Whisper.");
  }
  const audio = new AudioContext();
  const readyAudio = audio.resume().catch(() => false);
  let stream;
  let node;
  let closed = false;
  let paused = false;
  let flushing;
  const abort = new AbortController();

  function close() {
    if (closed) return;
    closed = true;
    abort.abort();
    node?.disconnect();
    stream?.getTracks().forEach((track) => track.stop());
    audio.close().catch(() => {});
  }

  try {
    if (!await whisperReady()) throw new Error(whisperSetupMessage);
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
      video: false
    });
    await audio.audioWorklet.addModule("/mic-worklet.mjs");
    if (await readyAudio === false) throw new Error("The browser could not start microphone audio.");
    node = new AudioWorkletNode(audio, "beacon-microphone");
    audio.createMediaStreamSource(stream).connect(node);
    const silent = audio.createGain();
    silent.gain.value = 0;
    node.connect(silent).connect(audio.destination);
  } catch (error) {
    close();
    throw error;
  }

  let queued = Promise.resolve();
  let pending = 0;
  const buffer = createSpeechBuffer(audio.sampleRate, getPosition, (samples, position) => {
    if (pending >= 6) {
      paused = true;
      queued.finally(() => {
        if (closed) return;
        close();
        onError("Whisper couldn’t keep up with the microphone. Enable the mic to continue.");
      });
      return;
    }
    pending++;
    queued = queued.then(async () => {
      if (closed) return;
      const response = await fetch("/api/transcribe", {
        method: "POST",
        headers: { "Content-Type": "audio/wav" },
        body: encodeWav(samples, audio.sampleRate),
        signal: abort.signal
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Whisper could not transcribe this clip.");
      if (!closed && data.text) onTranscript(data.text, position);
    }).catch((error) => {
      if (closed) return;
      close();
      onError(error.message || "The Whisper transcription connection stopped.");
    }).finally(() => { pending--; });
  });
  node.port.onmessage = ({ data }) => {
    if (!closed && !paused) buffer.push(data);
  };
  window.addEventListener("pagehide", close, { once: true, signal: abort.signal });

  return {
    close,
    async flush() {
      if (closed) return;
      if (flushing) return flushing;
      paused = true;
      buffer.flush();
      flushing = queued.finally(() => {
        paused = false;
        flushing = null;
      });
      return flushing;
    }
  };
}
