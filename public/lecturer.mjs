import { createLectureCapture, highlightStorageKey, spokenCueAction, studentCueNote } from "./lecture.mjs";
import { startWhisperMicrophone, whisperReady, whisperSetupMessage } from "./whisper-mic.mjs";

export function setupLecturer(roomId, { openReference, showToast, cursorCue, onCueState }) {
  const capture = createLectureCapture();
  const micButton = document.querySelector("#lecturer-mic");
  const micStatus = document.querySelector("#microphone-status");
  const captureStatus = document.querySelector("#capture-status");
  const reviewPanel = document.querySelector("#point-capture");
  const editor = document.querySelector("#cue-editor");
  const referencePreview = document.querySelector("#point-reference");
  const screenshot = document.querySelector("#cue-snapshot-preview");
  const notes = document.querySelector("#point-notes");
  const summaryEditor = document.querySelector("#summary-editor");
  const summary = document.querySelector("#point-summary");
  const pendingDrafts = document.querySelector("#pending-drafts");
  const draftList = document.querySelector("#draft-list");
  const writer = crypto.randomUUID();
  const cueWrites = new WeakMap();
  let microphone = null;
  let listening = false;
  let remoteMicrophone = false;
  let stopping = false;
  let inputEpoch = 0;
  let choosingVoiceTarget = false;

  async function sendCueChanges(item, write) {
    if (write.busy) return;
    write.busy = true;
    try {
      while (write.sent !== write.desired) {
        const cue = write.desired;
        const response = await fetch("/api/cues", {
          method: cue ? "PUT" : "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            room: roomId, id: write.id, writer,
            ...(cue && { ...cue, reference: item.reference })
          })
        });
        if (!response.ok) {
          const data = await response.json().catch(() => ({}));
          const error = new Error(data.error || "Could not update this cue for students.");
          error.retryable = response.status >= 500 || response.status === 429;
          throw error;
        }
        write.sent = cue;
        write.retries = 0;
      }
    } catch (error) {
      write.sent = undefined;
      if (error.retryable !== false && write.retries < 2) {
        write.retries++;
        window.setTimeout(() => sendCueChanges(item, write), 1000);
      } else {
        showToast(error.message);
      }
    } finally {
      write.busy = false;
    }
  }

  function syncStudentCue(item, note = studentCueNote(item)) {
    if (!item) return;
    let write = cueWrites.get(item);
    if (!write) {
      if (!note) return;
      write = { id: crypto.randomUUID(), sent: null, desired: null, busy: false, retries: 0 };
      cueWrites.set(item, write);
    }
    if (note === write.desired || (note && note.text === write.desired?.text &&
        note.notes === write.desired.notes && note.live === write.desired.live)) return;
    write.desired = note;
    write.retries = 0;
    void sendCueChanges(item, write);
  }

  function publishState() {
    const item = capture.active;
    onCueState({
      phase: stopping ? "finishing" : item?.phase || "idle",
      label: item?.reference.label || "",
      hasDraft: Boolean(item?.notes.trim() || item?.summary.trim()),
      revision: inputEpoch,
      microphone: listening ? "lecturer" : remoteMicrophone ? "presenter" : null
    });
  }

  function render() {
    const item = capture.active;
    const phase = item?.phase;
    const reviewing = phase === "review";
    const showingTranscript = reviewing || (phase === "capturing" && Boolean(item.notes));
    const micActive = listening || remoteMicrophone;
    const statuses = {
      armed: micActive ? "Waiting for this topic · right-click to stop the cue" : "Right-click for cue options",
      capturing: micActive ? "Capturing explanation · right-click to stop the cue" : "Right-click to review this cue",
      review: "Ready for review",
      published: "Published to students"
    };
    captureStatus.textContent = stopping ? "Finishing the cue…" : statuses[phase] || "";
    captureStatus.classList.toggle("is-recording", phase === "capturing" && micActive);
    reviewPanel.hidden = !showingTranscript && !capture.pending.length;
    editor.hidden = !showingTranscript;
    referencePreview.textContent = item?.reference.label || "";
    const picture = reviewing ? item.reference.snapshot : undefined;
    if (picture) {
      if (screenshot.getAttribute("src") !== picture) screenshot.src = picture;
    } else {
      screenshot.removeAttribute("src");
    }
    screenshot.hidden = !picture;
    notes.disabled = !reviewing;
    if (notes.value !== (item?.notes || "")) notes.value = item?.notes || "";
    if (summary.value !== (item?.summary || "")) summary.value = item?.summary || "";
    summaryEditor.hidden = !reviewing;
    syncStudentCue(item);
    publishState();
  }

  function renderDraftList() {
    const pending = capture.pending;
    pendingDrafts.hidden = !pending.length;
    draftList.replaceChildren();
    pending.forEach((item) => {
      const li = document.createElement("li");
      const button = document.createElement("button");
      button.className = "cue-action";
      button.type = "button";
      button.textContent = item.reference.label;
      button.addEventListener("click", () => openReference(item));
      li.append(button);
      draftList.append(li);
    });
  }

  function setMicrophoneUi(enabled, message) {
    listening = enabled;
    micButton.textContent = enabled ? "Disable mic" : "Enable mic";
    micButton.setAttribute("aria-pressed", String(enabled));
    micStatus.textContent = message;
    render();
  }

  function turnOffMicrophone(message) {
    const current = microphone;
    microphone = null;
    current?.close();
    inputEpoch++;
    if (stopping) finishReview();
    setMicrophoneUi(false, message);
  }

  function acceptTranscript(transcript, target, epoch) {
    if (epoch !== inputEpoch || typeof transcript !== "string") return;
    const action = spokenCueAction(transcript);
    if (!stopping && target && (action === "start" || action === "add")) {
      choosingVoiceTarget = true;
      try {
        if (!target()) {
          showToast("Point to the part of the material you want to explain.");
          return;
        }
      } finally {
        choosingVoiceTarget = false;
      }
    }
    capture.receiveSpeech(transcript.slice(0, 12000));
    render();
  }

  whisperReady().then((ready) => {
    if (!microphone && !micButton.disabled) {
      micStatus.textContent = ready ? "Whisper Small is ready on this computer." : whisperSetupMessage;
    }
  });

  async function turnOnMicrophone(onlyIfUnclaimed = false) {
    if (microphone || micButton.disabled || (onlyIfUnclaimed && remoteMicrophone)) return;
    micButton.disabled = true;
    micStatus.textContent = "Opening the microphone for Whisper…";
    try {
      microphone = await startWhisperMicrophone({
        getPosition: () => ({ target: cursorCue(), epoch: inputEpoch }),
        onTranscript(transcript, { target, epoch }) {
          if (microphone) acceptTranscript(transcript, target, epoch);
        },
        onError: turnOffMicrophone
      });
      remoteMicrophone = false;
      setMicrophoneUi(true, "Mic on · transcribing through local Whisper");
    } catch (error) {
      setMicrophoneUi(false, error.name === "NotAllowedError" ? "Allow microphone access to use Whisper." : error.message);
    } finally {
      micButton.disabled = false;
    }
  }

  micButton.addEventListener("click", async () => {
    const current = microphone;
    if (!current) {
      await turnOnMicrophone();
      return;
    }
    micButton.disabled = true;
    try {
      await current.flush();
      if (microphone === current) turnOffMicrophone("Microphone off. You can still type notes.");
    } finally {
      micButton.disabled = false;
    }
  });

  function finishReview(focus = true) {
    stopping = false;
    capture.review();
    render();
    if (focus) {
      editor.scrollIntoView({ block: "nearest" });
      (notes.value ? summary : notes).focus({ preventScroll: true });
    }
  }

  async function stopCue() {
    if (stopping) return;
    if (!microphone) {
      finishReview();
      return;
    }
    stopping = true;
    render();
    await microphone.flush();
    if (stopping) finishReview();
  }

  notes.addEventListener("input", () => {
    capture.active.notes = notes.value;
    render();
  });
  summary.addEventListener("input", () => {
    capture.active.summary = summary.value;
    render();
  });
  return {
    publishState,
    remoteMic(active) {
      remoteMicrophone = active;
      if (active && microphone) turnOffMicrophone("The screen-share tab is using local Whisper.");
      else if (!listening) {
        micStatus.textContent = active ? "The screen-share tab is using local Whisper." : "Enable mic to use local Whisper.";
        render();
      }
    },
    acceptProjectedSpeech(transcript, target, revision) {
      if (remoteMicrophone) acceptTranscript(transcript, target, revision);
    },
    clear() {
      if (!capture.clear()) return false;
      inputEpoch++;
      stopping = false;
      render();
      return true;
    },
    discard() {
      const item = capture.active;
      if (!capture.discard()) return false;
      syncStudentCue(item, null);
      inputEpoch++;
      stopping = false;
      render();
      renderDraftList();
      return true;
    },
    cueAction(targetId) {
      const item = capture.active;
      if (item?.reference.targetId !== targetId || item.phase === "published") return "Add cue";
      return item.phase === "review" ? "Review cue" : "Stop cue";
    },
    runCueAction(action, fromTeacherMenu = false) {
      if (action === "Stop cue") stopCue();
      else if (action === "Review cue") finishReview();
      else {
        if (action === "Start cue" || action === "Start cue from selection") capture.start();
        else capture.arm();
        render();
        if (fromTeacherMenu) void turnOnMicrophone(true);
      }
    },
    leave() {
      const item = capture.active;
      inputEpoch++;
      if (stopping) {
        finishReview(false);
      }
      capture.leave();
      syncStudentCue(item);
      render();
      renderDraftList();
    },
    select(reference) {
      const previous = capture.active;
      if (capture.active?.reference.targetId !== reference.targetId && !choosingVoiceTarget) {
        inputEpoch++;
        if (stopping) finishReview(false);
      }
      capture.select(reference);
      if (previous !== capture.active) syncStudentCue(previous);
      const { label, excerpt, kind } = reference;
      if (!["slide", "document"].includes(kind)) {
        try {
          localStorage.setItem(highlightStorageKey(roomId), JSON.stringify({ label, excerpt, kind }));
        } catch {
          showToast("Screen sharing is unavailable while browser storage is blocked.");
        }
      }
      render();
      renderDraftList();
    }
  };
}
