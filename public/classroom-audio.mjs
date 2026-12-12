const sampleRate = 16000;
const companding = Math.log(256);

function encodeVoice(samples) {
  const bytes = new Uint8Array(sampleRate);
  for (let i = 0; i < bytes.length; i++) {
    const start = Math.floor(i * samples.length / sampleRate);
    const end = Math.max(start + 1, Math.floor((i + 1) * samples.length / sampleRate));
    let sum = 0;
    for (let j = start; j < end; j++) sum += samples[j];
    const value = Math.max(-1, Math.min(1, sum / (end - start)));
    bytes[i] = Math.round((1 + Math.sign(value) * Math.log1p(255 * Math.abs(value)) / companding) * 127.5);
  }
  return btoa(String.fromCharCode(...bytes));
}

function decodeVoice(value, buffer) {
  const bytes = atob(value);
  for (let i = 0; i < buffer.length; i++) {
    const level = bytes.charCodeAt(i) / 127.5 - 1;
    buffer[i] = Math.sign(level) * Math.expm1(Math.abs(level) * companding) / 255;
  }
}

async function audioRequest(url, update) {
  const response = await fetch(url, {
    cache: "no-store", signal: AbortSignal.timeout(5000),
    ...(update && { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(update) })
  });
  if (response.status === 204) return;
  const payload = await response.json();
  if (!response.ok) {
    const error = new Error(payload.error || "The classroom audio connection stopped.");
    error.status = response.status;
    error.code = payload.code;
    throw error;
  }
  return payload;
}

function shareMicrophone(button, announce, url) {
  let active;

  function close(session) {
    if (active !== session) return false;
    active = null;
    session.node?.disconnect();
    session.stream?.getTracks().forEach((track) => track.stop());
    session.context.close().catch(() => {});
    button.textContent = "Share microphone";
    button.setAttribute("aria-pressed", "false");
    return true;
  }

  async function stop(session, message) {
    if (!close(session)) return;
    button.disabled = true;
    announce(message);
    if (session.started) {
      try {
        await audioRequest(url, { action: "stop", writer: session.writer });
      } catch {
        announce("Microphone off. Any remaining buffered audio will expire shortly.");
      }
    }
    button.disabled = false;
  }

  button.addEventListener("click", async () => {
    if (active) {
      await stop(active, "Microphone off.");
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia || !window.AudioContext || !window.AudioWorkletNode) {
      announce("Microphone sharing needs a browser with Web Audio and a secure connection.");
      return;
    }

    button.disabled = true;
    announce("Opening your microphone…");
    let session;
    try {
      const context = new AudioContext();
      const resumed = context.resume().catch(() => false);
      session = { context, writer: crypto.randomUUID() };
      active = session;
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true }, video: false
      });
      session.stream = stream;
      if (active !== session) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      await context.audioWorklet.addModule("/mic-worklet.mjs");
      if (await resumed === false) throw new Error("Your browser could not start microphone audio.");
      const track = stream.getAudioTracks()[0];
      if (track.readyState !== "live") throw new Error("The microphone was disconnected.");
      session.node = new AudioWorkletNode(context, "beacon-microphone");
      const silent = context.createGain();
      silent.gain.value = 0;
      await audioRequest(url, { action: "start", writer: session.writer });
      session.started = true;
      if (active !== session) {
        await audioRequest(url, { action: "stop", writer: session.writer });
        return;
      }
      context.createMediaStreamSource(stream).connect(session.node);
      session.node.connect(silent).connect(context.destination);
      track.addEventListener("ended", () => void stop(session, "The microphone was disconnected."), { once: true });

      const samples = new Float32Array(Math.round(context.sampleRate / 50) * 50);
      let offset = 0;
      let sequence = 0;
      let pending = null;
      let sending = false;
      let errors = 0;
      async function publish() {
        if (sending || !pending || active !== session) return;
        const chunk = pending;
        pending = null;
        sending = true;
        try {
          await audioRequest(url, { action: "chunk", writer: session.writer, ...chunk });
          errors = 0;
          if (active === session) announce("Microphone live. Students can click Listen live.");
        } catch (error) {
          if ([401, 403, 409].includes(error.status) || ++errors >= 3) await stop(session, error.message);
          else if (active === session) announce("Reconnecting microphone audio…");
        } finally {
          sending = false;
          void publish();
        }
      }
      session.node.port.onmessage = ({ data }) => {
        if (active !== session) return;
        samples.set(data, offset);
        offset += data.length;
        if (offset < samples.length) return;
        offset = 0;
        pending = { sequence: sequence++, audio: encodeVoice(samples) };
        void publish();
      };
      button.textContent = "Stop microphone";
      button.setAttribute("aria-pressed", "true");
      announce("Connecting microphone audio…");
    } catch (error) {
      const message = error.name === "NotAllowedError" ? "Allow microphone access in your browser, then try again."
        : error.name === "NotFoundError" ? "Connect a microphone, then try again." : error.message;
      if (session) await stop(session, message);
      else announce(message);
    } finally {
      button.disabled = false;
    }
  });

  window.addEventListener("pagehide", () => {
    if (!active) return;
    const session = active;
    close(session);
    if (session.started) navigator.sendBeacon(url, new Blob([
      JSON.stringify({ action: "stop", writer: session.writer })
    ], { type: "application/json" }));
  });
}

function listenLive(button, announce, url) {
  let active;

  function stop(session, message) {
    if (active !== session) return;
    active = null;
    window.clearTimeout(session.timer);
    session.context.close().catch(() => {});
    button.textContent = "Listen live";
    button.setAttribute("aria-pressed", "false");
    announce(message);
  }

  button.addEventListener("click", async () => {
    if (active) {
      stop(active, "Live audio muted.");
      return;
    }
    if (!window.AudioContext) {
      announce("This browser does not support live audio playback.");
      return;
    }
    const context = new AudioContext();
    const session = { context };
    active = session;
    button.textContent = "Mute live audio";
    button.setAttribute("aria-pressed", "true");
    announce("Connecting to classroom audio…");
    try {
      await context.resume();
    } catch {
      stop(session, "Your browser could not play audio. Click Listen live to try again.");
      return;
    }

    const sources = new Set();
    let writer;
    let after = -1;
    let next = 0;
    let errors = 0;
    async function poll() {
      if (active !== session) return;
      try {
        const query = writer && after >= 0 ? "&" + new URLSearchParams({ writer, after }) : "";
        const result = await audioRequest(url + query);
        if (active !== session) return;
        if (result.writer !== writer) {
          for (const source of sources) source.stop();
          sources.clear();
          writer = result.writer;
          after = -1;
          next = 0;
        }
        errors = 0;
        const now = context.currentTime;
        const chunks = result.chunks.slice(next > now + 0.5 ? -1 : -2);
        for (const chunk of chunks) {
          after = chunk.sequence;
          if (context.state !== "running" || next > now + 2) continue;
          const buffer = context.createBuffer(1, sampleRate, sampleRate);
          decodeVoice(chunk.audio, buffer.getChannelData(0));
          const source = context.createBufferSource();
          source.buffer = buffer;
          source.connect(context.destination);
          source.addEventListener("ended", () => sources.delete(source), { once: true });
          sources.add(source);
          next = next > now ? next : now + 0.35;
          source.start(next);
          next += buffer.duration;
        }
        announce(writer ? "Listening to the lecturer live." : "Waiting for the lecturer to share their microphone.");
      } catch (error) {
        if ([401, 403].includes(error.status) || error.code === "audio_setup_required") {
          stop(session, error.message);
          return;
        }
        if (active === session && ++errors >= 2) announce("Reconnecting classroom audio…");
      }
      if (active === session) session.timer = window.setTimeout(poll, writer ? 650 : 1800);
    }
    void poll();
  });

  window.addEventListener("pagehide", () => {
    if (active) stop(active, "Live audio muted.");
  });
}

export function setupClassroomAudio(room, lecturer) {
  const button = document.querySelector("#classroom-audio");
  const status = document.querySelector("#classroom-audio-status");
  const announce = (message) => {
    if (status.textContent !== message) status.textContent = message;
  };
  const url = "/api/audio?" + new URLSearchParams({ room });
  button.textContent = lecturer ? "Share microphone" : "Listen live";
  button.hidden = false;
  status.hidden = false;
  if (lecturer) shareMicrophone(button, announce, url);
  else listenLive(button, announce, url);
}
