export function createClassroomMicrophone() {
  const listeners = new Set();
  let input;
  let opening;
  let generation = 0;

  async function open() {
    if (!navigator.mediaDevices?.getUserMedia || !window.AudioContext || !window.AudioWorkletNode) {
      throw new Error("Microphone capture needs a browser with Web Audio and a secure connection.");
    }
    const requested = generation;
    const context = new AudioContext();
    const resumed = context.resume().then(() => true, () => false);
    let stream;
    let node;
    function close() {
      node?.disconnect();
      stream?.getTracks().forEach((track) => track.stop());
      context.close().catch(() => {});
    }

    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true }, video: false
      });
      if (requested !== generation) throw new DOMException("The page changed.", "AbortError");
      await context.audioWorklet.addModule("/mic-worklet.mjs");
      if (!await resumed) throw new Error("Your browser could not start microphone audio.");
      const track = stream.getAudioTracks()[0];
      if (requested !== generation) throw new DOMException("The page changed.", "AbortError");
      if (track?.readyState !== "live") throw new Error("The microphone was disconnected.");
      node = new AudioWorkletNode(context, "beacon-microphone");
      const silent = context.createGain();
      silent.gain.value = 0;
      context.createMediaStreamSource(stream).connect(node);
      node.connect(silent).connect(context.destination);
      node.port.onmessage = ({ data }) => {
        for (const listener of listeners) listener.frame(data);
      };
      track.addEventListener("ended", () => {
        if (input?.close !== close) return;
        input = null;
        close();
        const removed = [...listeners];
        listeners.clear();
        for (const listener of removed) listener.ended();
      }, { once: true });
      input = { sampleRate: context.sampleRate, close };
    } catch (error) {
      close();
      throw error;
    }
  }

  window.addEventListener("pagehide", () => {
    generation++;
    listeners.clear();
    input?.close();
    input = null;
  });

  return {
    async subscribe(frame, ended) {
      if (!input) {
        opening ||= open().finally(() => { opening = null; });
        await opening;
      }
      if (!input) throw new DOMException("The page changed.", "AbortError");
      const listener = { frame, ended };
      listeners.add(listener);
      return {
        sampleRate: input.sampleRate,
        close() {
          if (listeners.delete(listener) && !listeners.size) {
            input?.close();
            input = null;
          }
        }
      };
    }
  };
}

export function microphoneError(error) {
  if (error.name === "NotAllowedError") return "Allow microphone access in your browser, then try again.";
  if (error.name === "NotFoundError") return "Connect a microphone, then try again.";
  return error.message;
}
