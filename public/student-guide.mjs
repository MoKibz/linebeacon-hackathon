export function setupStudentGuide({ roomId, goToCue, pointInPresentation }) {
  const pointer = document.querySelector("#beacon-pointer");
  const panel = document.querySelector("#beacon-guide");
  const caption = document.querySelector("#guide-caption");
  const narration = document.querySelector("#guide-narration");
  const next = document.querySelector("#guide-next");
  const audio = document.querySelector("#guide-audio");
  const geminiOption = document.querySelector("#guide-gemini-option");
  const gemini = document.querySelector("#guide-gemini");
  let session = null;
  let target = null;
  let timer;

  fetch("/api/guide", { cache: "no-store" }).then(async (response) => {
    if (response.ok && (await response.json()).gemini) geminiOption.hidden = false;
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
    pointInPresentation(null);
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
      pointInPresentation(null);
      next.disabled = true;
      return;
    }
    next.disabled = current.moving = true;
    const stillActive = () => session === current;
    try {
      const liveTarget = step.target || step.cue?.reference;
      const pointedAtLivePage = pointInPresentation(liveTarget);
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
      const label = pointedAtLivePage ? "Live screen share" : step.cue?.reference.label || "Shared page";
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
    get usesGemini() {
      return !geminiOption.hidden && gemini.checked;
    },
    async start(question, cues) {
      stop();
      panel.hidden = false;
      const useGemini = !geminiOption.hidden && gemini.checked;
      if (!cues.length && !useGemini) {
        caption.textContent = "Lesson guide";
        narration.textContent = "Ask about a lesson note once a cue appears, or use Gemini to ask about the shared page.";
        next.disabled = true;
        return;
      }
      const current = {
        index: -1, moving: false, speaking: false, engine: "Lesson notes",
        steps: cues.slice(0, 4).map((cue) => ({ cue, explanation: cue.text })),
        controller: new AbortController()
      };
      session = current;
      caption.textContent = "Preparing guide";
      narration.textContent = "";
      next.disabled = true;
      if (useGemini) {
        try {
          const response = await fetch("/api/guide", {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ room: roomId, question, cueIds: cues.map(({ id }) => id), includePresentation: true }),
            signal: current.controller.signal
          });
          const data = await response.json();
          if (!response.ok || !Array.isArray(data.steps)) {
            throw new Error(typeof data.error === "string" ? data.error : "Beacon could not read the Gemini response.");
          }
          const choices = new Map(cues.map((cue) => [cue.id, cue]));
          current.steps = data.steps
            .filter((step) => (step.target || choices.has(step.cueId)) && typeof step.explanation === "string")
            .map((step) => ({ cue: choices.get(step.cueId), target: step.target, explanation: step.explanation }));
          current.engine = "Gemini";
        } catch (error) {
          current.engine = "Gemini unavailable";
          current.guideError = error.message;
        }
      }
      if (session !== current) return;
      if (!current.steps.length) {
        caption.textContent = current.engine;
        narration.textContent = current.engine === "Gemini"
          ? "I couldn’t find an answer on the shared page or in the lesson notes."
          : current.guideError || "I couldn’t connect to Gemini. Try again or check the server configuration.";
        return;
      }
      await advance(current);
    }
  };
}
