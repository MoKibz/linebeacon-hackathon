import { microphoneError } from "./classroom-microphone.mjs";
import { resampleSpeech } from "./speech-audio.mjs";
import { studentCueNote } from "./lecture.mjs";

const maxSeconds = 90;
const selectPrompt = "Select a slide point, code line, or table cell to record a cue.";

export function setupCueRecorder({ microphone, publish, onSaved }) {
  const button = document.querySelector("#record-classroom-cue");
  const discard = document.querySelector("#discard-cue-recording");
  const status = document.querySelector("#cue-recording-status");
  let selection;
  let clip;
  let worker;
  let job;

  function show(phase, text) {
    if (clip) clip.phase = phase;
    const recording = phase === "recording" || phase === "ready";
    button.disabled = phase === "opening" || phase === "working" || (!clip && !selection);
    button.textContent = recording ? "Stop cue" : phase === "retry" ? (clip.note ? "Retry posting" : "Retry transcription") : "Start cue";
    button.setAttribute("aria-pressed", String(recording));
    discard.hidden = phase !== "retry" && !recording;
    status.textContent = text;
  }

  function transcriptionFailed() {
    worker?.terminate();
    worker = null;
    job?.reject(new Error("Could not transcribe this cue. Retry transcription."));
  }

  function getWorker() {
    if (worker) return worker;
    worker = new Worker("/cue-whisper-worker.mjs", { type: "module" });
    worker.addEventListener("error", (event) => {
      event.preventDefault();
      transcriptionFailed();
    });
    worker.addEventListener("message", ({ data }) => {
      if (!job || job.id !== data.id) return;
      if (data.ready) show("working", "Transcribing this cue…");
      else if (data.failed) job.reject(new Error("Could not transcribe this cue. Retry transcription."));
      else job.resolve(data.text);
    });
    return worker;
  }

  async function transcribe(item) {
    const model = getWorker();
    const samples = resampleSpeech(item.frames, item.capture.sampleRate);
    show("working", "Preparing Whisper and transcribing. The first cue may take longer.");
    let timeout;
    try {
      return await new Promise((resolve, reject) => {
        job = { id: item.id, resolve, reject };
        timeout = window.setTimeout(transcriptionFailed, 150000);
        model.postMessage({ type: "transcribe", id: item.id, samples }, [samples.buffer]);
      });
    } finally {
      window.clearTimeout(timeout);
      job = null;
    }
  }

  async function stopAndPublish() {
    const item = clip;
    item.capture.close();
    show("working", "Preparing the recorded cue…");
    if (!item.note && item.voiced < item.capture.sampleRate * 0.18) {
      clip = null;
      show("idle", "No speech was detected. Record the cue again.");
      return;
    }
    try {
      if (!item.note) {
        const text = await transcribe(item);
        if (clip !== item) return;
        item.note = studentCueNote({ phase: "review", notes: text.trim().slice(0, 12000), summary: "" });
        item.frames = [];
        if (!item.note) {
          clip = null;
          show("idle", "No words were recognised. Record the cue again.");
          return;
        }
      }

      show("working", "Posting the transcript to students…");
      try {
        await publish(item);
      } catch (error) {
        if (error.status && error.status < 500 && ![408, 429].includes(error.status)) throw error;
        if (clip !== item) return;
        await publish(item);
      }
      if (clip !== item) return;
      clip = null;
      show("idle", "Cue transcribed and posted to students.");
      onSaved();
    } catch (error) {
      if (clip === item) show("retry", item.note ? (error.message || "Could not post the transcript. Retry posting.") :
        "Could not transcribe this cue. Retry transcription.");
    }
  }

  button.addEventListener("click", async () => {
    if (clip) {
      if (["recording", "ready", "retry"].includes(clip.phase)) await stopAndPublish();
      return;
    }
    if (!selection) return;
    const item = { id: crypto.randomUUID(), reference: selection, frames: [], count: 0, voiced: 0 };
    clip = item;
    show("opening", "Opening your microphone…");
    try {
      item.capture = await microphone.subscribe((frame) => {
        if (clip !== item || item.phase !== "recording") return;
        item.frames.push(frame);
        item.count += frame.length;
        const energy = frame.reduce((sum, value) => sum + value * value, 0);
        if (energy > frame.length * 0.003 ** 2) item.voiced += frame.length;
        if (item.count >= maxSeconds * item.capture.sampleRate) {
          item.capture.close();
          show("ready", "The 90-second recording limit was reached. Press Stop cue to transcribe and post it.");
        }
      }, () => {
        if (clip === item && item.phase === "recording") {
          show("ready", "Your microphone was disconnected. Press Stop cue to post the captured audio as text.");
        }
      });
      if (clip !== item) {
        item.capture.close();
        return;
      }
      show("recording", "Recording cue for " + item.reference.label + ". Press Stop cue to transcribe and post it.");
      try {
        getWorker().postMessage({ type: "prepare" });
      } catch {
        // Stop cue retries initialization, keeping the recording available if it fails.
      }
    } catch (error) {
      if (clip !== item) return;
      clip = null;
      show("idle", microphoneError(error));
    }
  });

  discard.addEventListener("click", () => {
    clip?.capture?.close();
    clip = null;
    show("idle", "Cue recording discarded.");
  });

  window.addEventListener("pagehide", () => {
    clip?.capture?.close();
    clip = null;
    transcriptionFailed();
    show("idle", selection ? "Ready to record a cue." : selectPrompt);
  });

  button.hidden = status.hidden = false;
  show("idle", selectPrompt);
  return (reference) => {
    selection = reference;
    if (!clip) show("idle", reference ? "Ready to record a cue for " + reference.label + "." : selectPrompt);
  };
}
