import { lessonIntent } from "./lesson-intent.mjs";

export function setupStudentGuide({ roomId, goToCue, pointToTarget, getCue, getContext, onLocal, requireConsent }) {
  const pointer = document.querySelector("#beacon-pointer");
  const panel = document.querySelector("#beacon-guide");
  const caption = document.querySelector("#guide-caption");
  const narration = document.querySelector("#guide-narration");
  const next = document.querySelector("#guide-next");
  const audio = document.querySelector("#guide-audio");
  const status = document.querySelector("#beacon-ai-status");
  const privacy = document.querySelector("#beacon-ai-privacy");
  const geminiOption = document.querySelector("#beacon-gemini-option");
  const geminiCheckbox = document.querySelector("#beacon-use-gemini");
  let session = null;
  let target = null;
  let timer;

  const statusUrl = "/api/guide?" + new URLSearchParams({ room: roomId });
  fetch(statusUrl, { cache: "no-store" }).then(async (response) => {
    if (!response.ok) return;
    const state = await response.json();
    if (requireConsent) geminiOption.hidden = !state.external || state.state !== "ready";
    privacy.textContent = !state.external ? "Beacon uses lesson materials in this classroom." :
      requireConsent ? "If you turn on Gemini, Beacon may send your question and relevant notes or slide text to Google for an explanation." :
        "Beacon may send your question and relevant lesson excerpts" +
        (state.images ? " or a shared slide image" : "") + " to Google Gemini for an AI explanation.";
    if (!session) status.textContent = state.state === "unavailable" ? "AI temporarily unavailable" : "Beacon ready";
  }).catch(() => {});

  function movePointer() {
    if (!target?.isConnected) {
      pointer.hidden = true;
      return;
    }
    const bounds = target.getBoundingClientRect();
    const x = bounds.left + Math.min(18, bounds.width / 2);
    const y = bounds.top + Math.min(12, bounds.height / 2);
    pointer.style.left = `${Math.min(innerWidth - 18, Math.max(12, x))}px`;
    pointer.style.top = `${Math.min(innerHeight - 18, Math.max(12, y))}px`;
  }

  function stop() {
    if (session?.speaking) window.speechSynthesis?.cancel();
    session?.controller.abort();
    session = target = null;
    clearTimeout(timer);
    pointer.hidden = panel.hidden = true;
    pointToTarget(null);
    status.textContent = "Beacon ready";
  }

  function localVoice() {
    const language = (navigator.language || "en").split("-")[0].toLowerCase();
    return window.speechSynthesis?.getVoices().find((voice) => voice.localService &&
      voice.lang.toLowerCase().split("-")[0] === language);
  }

  async function advance(current) {
    if (session !== current || current.moving) return;
    clearTimeout(timer);
    if (current.speaking) window.speechSynthesis?.cancel();
    current.speaking = false;
    const step = current.steps[++current.index];
    if (!step) {
      caption.textContent = "Guide complete";
      pointer.hidden = true;
      pointToTarget(null);
      next.disabled = true;
      return;
    }
    next.disabled = current.moving = true;
    const stillActive = () => session === current;
    try {
      const liveTarget = step.target || step.cue?.reference;
      const pointedAtLivePage = pointToTarget(liveTarget);
      const destination = !pointedAtLivePage && step.cue ? await goToCue(step.cue, stillActive) : null;
      if (!stillActive()) return;
      target = destination;
      if (target) {
        target.scrollIntoView({ block: "center", inline: "nearest" });
        if (pointer.hidden) {
          pointer.style.left = `${Math.max(24, innerWidth - 96)}px`;
          pointer.style.top = "76px";
          pointer.hidden = false;
          // Lay out the pointer at its starting position before moving it to the cue.
          pointer.getBoundingClientRect();
        }
        movePointer();
      } else {
        pointer.hidden = true;
      }
      const label = pointedAtLivePage ? (requireConsent ? "Live classroom" : "Live screen share") :
        step.cue?.reference.label || "Shared page";
      caption.textContent = `${current.engine} · ${current.index + 1} of ${current.steps.length} · ${label}`;
      narration.textContent = step.explanation;
      const voice = audio.checked && localVoice();
      if (voice) {
        const utterance = new SpeechSynthesisUtterance(step.explanation);
        utterance.voice = voice;
        current.speaking = true;
        window.speechSynthesis.speak(utterance);
      }
      timer = setTimeout(() => advance(current), Math.max(4500, Math.min(36000, 1800 + step.explanation.length * 68)));
    } finally {
      if (stillActive()) next.disabled = current.moving = false;
    }
  }

  next.addEventListener("click", () => {
    if (session) advance(session);
  });
  document.querySelector("#guide-stop").addEventListener("click", stop);
  window.addEventListener("scroll", movePointer, { capture: true, passive: true });
  window.addEventListener("resize", movePointer);
  window.addEventListener("pagehide", stop);

  return {
    stop,
    async start(question) {
      stop();
      panel.hidden = false;
      const current = {
        index: -1, moving: false, speaking: false, steps: [],
        controller: new AbortController()
      };
      session = current;
      const intent = lessonIntent(question);
      status.textContent = ["explain", "visual", "guide"].includes(intent.category) ?
        "Preparing explanation" : "Searching lesson materials";
      caption.textContent = "";
      narration.textContent = "";
      next.disabled = true;
      let data;
      const context = getContext();
      const consent = requireConsent ? { allowExternalAI: !geminiOption.hidden && geminiCheckbox.checked } : {};
      try {
        const response = await fetch("/api/guide", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ room: roomId, question, ...context, ...consent }),
          signal: current.controller.signal
        });
        if (response.ok) data = await response.json();
        else if (response.status === 401) {
          data = { route: "unavailable", message: "Your classroom session ended. Sign in again to use Ask Beacon." };
        } else if (response.status === 403) {
          data = { route: "unavailable", message: "This request was denied. Reopen your classroom from the main LineBeacon site and try again." };
        } else if ([400, 413].includes(response.status)) {
          data = { route: "local", message: "Check the question length or choose a reference from this lesson." };
        }
      } catch {
        // Local actions can still use the notes already loaded in the browser.
      }
      if (session !== current) return;
      if ((data?.action && data.action !== "guide") || !data) {
        if (onLocal(data, question, intent)) {
          if (panel.contains(document.activeElement)) caption.textContent = "Using lesson notes";
          else panel.hidden = true;
          status.textContent = "Using lesson notes";
          return;
        }
      }
      current.engine = data?.route === "ai" ? (requireConsent ? "Gemini explanation" : "AI explanation") : "Lesson notes";
      current.steps = (data?.steps || []).map((step) => ({ ...step, cue: getCue(step.cueId) }))
        .filter((step) => step.target || step.cue);
      status.textContent = data?.route === "ai" ? "Beacon ready" :
        data?.route === "local" ? "Using lesson notes" : "AI temporarily unavailable";
      if (!current.steps.length) {
        caption.textContent = data?.route === "unavailable" || !data ? "AI temporarily unavailable" : current.engine;
        narration.textContent = data?.message || (data?.steps?.length
          ? "The guide reference changed. Ask Beacon again about the current page."
          : "You can still open and read lesson notes from the lesson feed.");
        return;
      }
      await advance(current);
    }
  };
}
