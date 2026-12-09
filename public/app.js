import { highlightStorageKey, roomFromSearch } from "./lecture.mjs";
import { setupLecturer } from "./lecturer.mjs";
import { setupSlides } from "./slides.mjs";
import { setupDocuments } from "./documents.mjs";
import { setupSharedMaterials } from "./shared-materials.mjs";
import { setupStudentGuide } from "./student-guide.mjs";
import { startWhisperMicrophone } from "./whisper-mic.mjs";
import { openPresenterChannel, presenterToken } from "./presenter-connection.mjs";

(() => {
  const codeLines = [
    "import java.util.ArrayList;",
    "import java.util.List;",
    "public class Search {",
    "    public List<String> matching(List<String> items, String query) {",
    "        List<String> results = new ArrayList<>();",
    "        for (String item : items) if (item.contains(query)) results.add(item);",
    "        // The end index is exclusive; subtracting one drops the last result.",
    "        return results.subList(0, results.size() - 1);",
    "    }",
    "}"
  ];
  const params = new URLSearchParams(window.location.search);
  const view = params.get("view");
  const isLecturer = view === "lecturer";
  const roomId = roomFromSearch(window.location.search);
  const welcome = document.querySelector("#welcome");
  const room = document.querySelector("#room");
  const beaconPanel = document.querySelector("#beacon-panel");
  const feed = document.querySelector("#cue-feed");
  const cueEmpty = document.querySelector("#cue-empty");
  const roomNotes = document.querySelector("#student-notes");
  const liveFrame = document.querySelector("#student-screen-frame");
  const selectionStatus = document.querySelector("#selection-status");
  const toast = document.querySelector("#toast");
  const beaconRequest = document.querySelector("#beacon-request");
  const beaconTrace = document.querySelector("#beacon-trace");
  const beaconChoices = document.querySelector("#beacon-choices");
  const cuesById = new Map();
  let toastTimer;
  let studentRecognition = null;
  const workspaceGrid = document.querySelector("#workspace-grid");
  const material = document.querySelector("#lesson-material");
  const codingExample = document.querySelector("#coding-example");
  const slideWorkspace = document.querySelector("#slide-workspace");
  const documentWorkspace = document.querySelector("#document-workspace");
  const sourceToolbar = document.querySelector("#source-toolbar");
  const slidesMode = document.querySelector("#slides-mode");
  const documentMode = document.querySelector("#document-mode");
  const pdfMode = document.querySelector("#switch-pdf-view");
  let sourceMode = "slides";
  const screenShareToken = isLecturer ? presenterToken(roomId) : null;
  const presenterChannel = isLecturer ? openPresenterChannel(roomId, screenShareToken) : null;
  let presenterMicOwner = null;
  const lecturer = isLecturer ? setupLecturer(roomId, {
    openReference, showToast, cursorCue: () => activeViewer().captureAtCursor(), onCueState: broadcastCueState
  }) : null;
  const viewerOptions = {
    roomId,
    selectCue: lecturer?.select,
    leaveCue: lecturer?.leave,
    showMenu: openCueContext,
    cueAction: lecturer?.cueAction,
    showToast,
    sharePointer: (position) => presenterChannel?.postMessage({ type: "pointer", position }),
    onSourceChange: updateSourceActions,
    readOnly: !isLecturer
  };
  const slides = setupSlides(viewerOptions);
  const documents = setupDocuments(viewerOptions);
  const sharedMaterials = setupSharedMaterials({
    roomId, isLecturer, currentSource, openSource: openShared, showToast
  });
  const studentGuide = view === "student" ? setupStudentGuide({ roomId, goToCue: guideTarget, pointInPresentation }) : null;
  const cueContext = document.querySelector("#cue-context");
  const cueContextAction = document.querySelector("#cue-context-action");
  let contextTarget = null;
  let contextChoice = null;
  let cueRevision = 0;
  let loadingCues = false;

  function broadcastCueState(state) {
    if (state.microphone !== "presenter") presenterMicOwner = null;
    presenterChannel?.postMessage({ type: "state", state, micOwner: presenterMicOwner });
  }

  presenterChannel?.addEventListener("message", ({ data }) => {
    if (!data || typeof data.clientId !== "string") return;
    const viewer = activeViewer();
    switch (data.type) {
      case "connect":
        lecturer.publishState();
        break;
      case "claim-mic":
        presenterMicOwner = data.clientId;
        lecturer.remoteMic(true);
        break;
      case "release-mic":
        if (presenterMicOwner === data.clientId) lecturer.remoteMic(false);
        break;
      case "speech":
        if (presenterMicOwner === data.clientId) {
          const target = data.position ? () => viewer.placeProjectedCue(data.position) : null;
          lecturer.acceptProjectedSpeech(data.text, target, data.revision);
        }
        break;
      case "page":
        if (data.sourceId === viewer.source?.id && [1, -1].includes(data.direction)) {
          viewer.goTo(viewer.pageIndex + data.direction);
        }
        break;
      case "cue":
        if (data.action === "start" && viewer.placeProjectedCue(data.position)) {
          lecturer.runCueAction("Start cue");
        } else if (data.action === "stop") {
          lecturer.runCueAction("Stop cue");
        } else if (data.action === "clear") {
          lecturer.clear();
        } else if (data.action === "discard" && lecturer.discard()) {
          clearCueHighlight();
        } else if (data.action === "keep") {
          lecturer.runCueAction("Review cue");
        }
        break;
    }
  });
  if (presenterChannel) {
    window.addEventListener("pagehide", () => {
      presenterChannel.postMessage({ type: "presenter-disconnected" });
      presenterChannel.close();
    }, { once: true });
  }
  const spokenHints = {
    "code-line-6": "for loop; contains query; matching item; add it to the results",
    "code-line-7": "exclusive end; end index; drops the last result",
    "code-line-8": "sub list; sublist; exclusive end; end index; final match; last result; subtracting one; minus one",
    "table-cell-trial-a-completion": "trial a",
    "table-cell-trial-b-completion": "trial b; seven out of eight; seven of eight",
    "table-cell-trial-c-completion": "trial c"
  };

  function makeCodeLine(line, number) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "code-line reference-target";
    button.dataset.targetId = `code-line-${number}`;
    button.dataset.label = `Search.java, line ${number}`;
    button.dataset.excerpt = line.trim() || "(blank line)";
    button.setAttribute("aria-label", `Line ${number}: ${line.trim() || "blank line"}. Select as cue reference.`);
    button.tabIndex = 0;
    const lineNumber = document.createElement("span");
    lineNumber.className = "line-number";
    lineNumber.textContent = String(number).padStart(2, "0");
    const code = document.createElement("code");
    code.innerHTML = highlightCode(line);
    button.append(lineNumber, code);
    return button;
  }

  function highlightCode(line) {
    const safe = line.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    return safe
      .replace(/\b(import|public|class|static|void|new|for|if|return)\b/g, '<span class="code-keyword">$1</span>')
      .replace(/\b(matching|contains|add|subList|size)\b/g, '<span class="code-method">$1</span>')
      .replace(/(\/\/.*$)/g, '<span class="code-comment">$1</span>');
  }

  const codeExample = document.querySelector("#code-example");
  codeLines.forEach((line, index) => codeExample.append(makeCodeLine(line, index + 1)));

  function showToast(message) {
    toast.textContent = message;
    toast.classList.add("is-visible");
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => toast.classList.remove("is-visible"), 2400);
  }

  function setReference(element) {
    if (!element || !element.dataset.targetId) return;
    document.querySelectorAll(".reference-target.is-selected, .table-target.is-selected").forEach((item) => {
      item.classList.remove("is-selected");
    });
    element.classList.add("is-selected");
    const reference = {
      targetId: element.dataset.targetId,
      label: element.dataset.label,
      kind: element.dataset.targetId.startsWith("table-") ? "table" : "code",
      excerpt: element.dataset.excerpt,
      spokenHints: spokenHints[element.dataset.targetId]
    };
    selectionStatus.textContent = `Highlighted: ${reference.label}.`;
    lecturer?.select(reference);
  }

  function lessonTargetFromEvent(event) {
    return event.target.closest(".reference-target, .table-target");
  }

  function closeCueContext(restoreFocus = false) {
    if (restoreFocus) contextTarget?.focus();
    cueContext.hidden = true;
    contextTarget = null;
    contextChoice = null;
  }

  function openCueContext(target, x, y, choice = null) {
    contextTarget = target;
    contextChoice = choice || {
      action: lecturer.cueAction(target.dataset.targetId),
      select: () => setReference(target)
    };
    cueContextAction.textContent = contextChoice.action;
    cueContext.hidden = false;
    cueContext.style.left = `${Math.max(4, Math.min(x, innerWidth - cueContext.offsetWidth - 4))}px`;
    cueContext.style.top = `${Math.max(4, Math.min(y, innerHeight - cueContext.offsetHeight - 4))}px`;
    cueContextAction.focus();
  }

  cueContextAction.addEventListener("click", () => {
    const choice = contextChoice;
    closeCueContext(true);
    if (choice && choice.select() !== false) lecturer.runCueAction(choice.action, true);
  });
  document.addEventListener("pointerdown", (event) => {
    if (!cueContext.hidden && !cueContext.contains(event.target)) closeCueContext();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !cueContext.hidden) closeCueContext(true);
  });
  cueContext.addEventListener("focusout", (event) => {
    if (!cueContext.contains(event.relatedTarget)) closeCueContext();
  });

  function showCodingExample() {
    material.hidden = false;
    codingExample.hidden = false;
    slideWorkspace.hidden = true;
    documentWorkspace.hidden = true;
    sourceToolbar.hidden = true;
  }

  function clearCueHighlight() {
    if (codingExample.hidden) {
      activeViewer().clearHighlight();
      return;
    }
    codingExample.querySelector(".is-selected")?.classList.remove("is-selected");
    selectionStatus.textContent = "Choose a line or table cell to set the lesson reference.";
    try {
      localStorage.removeItem(highlightStorageKey(roomId));
    } catch {
      // The lecturer can still discard the cue with browser storage disabled.
    }
  }

  function activeViewer() {
    return sourceMode === "document" ? documents : slides;
  }

  function currentSource() {
    const viewer = activeViewer();
    const source = viewer.source;
    return source && codingExample.hidden ? {
      id: source.id, mode: sourceMode, files: source.files, pageIndex: viewer.pageIndex
    } : null;
  }

  function updateSourceActions() {
    const source = currentSource();
    pdfMode.hidden = !source || source.files.length !== 1 || !/\.pdf$/i.test(source.files[0].name);
    pdfMode.textContent = sourceMode === "document" ? "View PDF as slides" : "Read PDF as text";
    sharedMaterials.updateShare();
  }

  function showSourceMode(mode) {
    if (sourceMode !== mode) lecturer?.leave();
    sourceMode = mode;
    material.hidden = false;
    codingExample.hidden = true;
    sourceToolbar.hidden = false;
    slideWorkspace.hidden = mode !== "slides";
    documentWorkspace.hidden = mode !== "document";
    slidesMode.setAttribute("aria-pressed", String(mode === "slides"));
    documentMode.setAttribute("aria-pressed", String(mode === "document"));
    const viewer = activeViewer();
    if (viewer.source) viewer.show();
    else if (isLecturer) {
      try {
        localStorage.removeItem(highlightStorageKey(roomId));
      } catch {
        // The room still works when browser storage is disabled.
      }
    }
    updateSourceActions();
  }

  async function openShared(id, reference, stillActive = () => true) {
    try {
      const shared = sharedMaterials.get(id);
      if (!shared) return false;
      const mode = reference?.kind === "slide" ? "slides" : reference?.kind === "document" ? "document" : shared.mode;
      const viewer = mode === "document" ? documents : slides;
      if (viewer.source?.id !== id) {
        const { files } = await sharedMaterials.fetchFiles(id);
        if (!stillActive()) return false;
        if (!await viewer.openFiles(files, id, reference?.pageIndex)) return false;
      }
      if (!stillActive()) return false;
      showSourceMode(mode);
      if (reference) await viewer.reopen(reference);
      if (!stillActive()) return false;
      material.scrollIntoView({ block: "nearest" });
      return true;
    } catch (error) {
      showToast(error.message || "Could not open this shared source.");
      return false;
    }
  }

  slidesMode.addEventListener("click", () => showSourceMode("slides"));
  documentMode.addEventListener("click", () => showSourceMode("document"));
  pdfMode.addEventListener("click", () => {
    const source = currentSource();
    if (!source) return;
    showSourceMode(sourceMode === "document" ? "slides" : "document");
    if (activeViewer().source?.id !== source.id) activeViewer().openFiles(source.files, source.id, source.pageIndex);
    else activeViewer().goTo(source.pageIndex);
  });
  document.querySelector("#open-coding-example").addEventListener("click", () => {
    lecturer.leave();
    showCodingExample();
  });
  document.querySelector("#back-to-slides").addEventListener("click", () => {
    lecturer.leave();
    showSourceMode(sourceMode);
  });
  document.querySelector("#clear-note").addEventListener("click", () => lecturer?.clear());
  document.querySelector("#discard-note").addEventListener("click", () => {
    if (lecturer?.discard()) clearCueHighlight();
  });

  document.querySelectorAll(".lesson-source, .table-card").forEach((source) => {
    source.addEventListener("click", (event) => {
      const target = lessonTargetFromEvent(event);
      if (target) setReference(target);
    });
    source.addEventListener("contextmenu", (event) => {
      const target = lessonTargetFromEvent(event);
      if (!target || !lecturer) return;
      event.preventDefault();
      openCueContext(target, event.clientX, event.clientY);
    });
    source.addEventListener("keydown", (event) => {
      const target = lessonTargetFromEvent(event);
      if (!target || !lecturer || (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10"))) return;
      event.preventDefault();
      const bounds = target.getBoundingClientRect();
      openCueContext(target, bounds.left, bounds.bottom);
    });
  });

  document.querySelector("#share-room").addEventListener("click", async () => {
    const link = new URL(window.location.href);
    link.searchParams.set("view", "student");
    link.searchParams.set("room", roomId);
    try {
      await navigator.clipboard.writeText(link.toString());
      showToast("Student room link copied.");
    } catch {
      window.prompt("Copy this student room link:", link.toString());
    }
  });

  function formatTime(iso) {
    const date = new Date(iso);
    return new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(date);
  }

  function createCueCard(cue) {
    const article = document.createElement("article");
    article.className = "cue-card";
    article.dataset.cueId = cue.id;

    const meta = document.createElement("div");
    meta.className = "cue-meta";
    const reference = document.createElement("div");
    reference.className = "cue-reference";
    const icon = document.createElement("span");
    icon.className = "cue-reference-icon";
    icon.setAttribute("aria-hidden", "true");
    icon.textContent = { table: "▦", slide: "◫", code: "⌘", document: "¶" }[cue.reference.kind] || "◫";
    const label = document.createElement("span");
    label.textContent = cue.reference.label;
    reference.append(icon, label);
    const time = document.createElement("time");
    time.className = "cue-time";
    time.dateTime = cue.createdAt;
    time.textContent = formatTime(cue.createdAt);
    const live = document.createElement("span");
    live.className = "cue-live";
    live.textContent = "Live";
    meta.append(reference, live, time);

    const text = document.createElement("p");
    text.className = "cue-text";
    const actions = document.createElement("div");
    actions.className = "cue-actions";
    const goButton = document.createElement("button");
    goButton.className = "cue-action";
    goButton.type = "button";
    goButton.textContent = cue.reference.snapshot ? "View screenshot" : cue.reference.kind === "document" ? "Go to passage" : "Go to reference →";
    goButton.addEventListener("click", () => openReference(cue));
    const readButton = document.createElement("button");
    readButton.className = "cue-action";
    readButton.type = "button";
    readButton.textContent = "Read aloud";
    readButton.addEventListener("click", () => readCue(cue));
    actions.append(goButton);
    if (studentGuide) {
      const explainButton = document.createElement("button");
      explainButton.className = "cue-action";
      explainButton.type = "button";
      explainButton.textContent = "Explain";
      explainButton.addEventListener("click", () => studentGuide.start(`Explain ${cue.reference.label}`, [cue]));
      actions.append(explainButton);
    }
    actions.append(readButton);
    article.append(meta, text);
    if (cue.reference.kind === "document" ||
        (cue.reference.kind === "slide" && cue.reference.excerpt !== "Highlighted slide area")) {
      const passage = document.createElement("blockquote");
      passage.className = "note-passage";
      passage.textContent = cue.reference.excerpt;
      passage.tabIndex = -1;
      article.append(passage);
    }
    if (cue.reference.snapshot) {
      const screenshot = document.createElement("img");
      screenshot.className = "cue-snapshot";
      screenshot.alt = `Highlighted area of ${cue.reference.label}`;
      screenshot.src = cue.reference.snapshot;
      screenshot.loading = "lazy";
      screenshot.hidden = true;
      article.append(screenshot);
    }
    if (cue.reference.sourceId && cue.reference.snapshot) {
      const original = document.createElement("button");
      original.type = "button";
      original.className = "cue-action";
      original.textContent = "Open source";
      original.addEventListener("click", async () => {
        if (!await openShared(cue.reference.sourceId, cue.reference)) showToast("The lecturer has not shared the original.");
      });
      actions.insertBefore(original, readButton);
    }
    const details = document.createElement("details");
    details.className = "cue-details";
    const toggle = document.createElement("summary");
    toggle.textContent = "Full notes";
    details.append(toggle, document.createElement("p"));
    article.append(details, actions);
    updateCueCard(article, cue);
    return article;
  }

  function updateCueCard(card, cue) {
    card.querySelector(".cue-text").textContent = cue.text;
    card.querySelector(".cue-live").hidden = !cue.live;
    const details = card.querySelector(".cue-details");
    details.querySelector("p").textContent = cue.notes || "";
    details.hidden = !cue.notes || cue.notes === cue.text;
  }

  function upsertCue(cue, announce) {
    const previous = cuesById.get(cue.id);
    if (previous) {
      Object.assign(previous, cue, { notes: cue.notes });
      const card = feed.querySelector(`[data-cue-id="${CSS.escape(cue.id)}"]`);
      updateCueCard(card, previous);
      return;
    }
    cuesById.set(cue.id, cue);
    feed.append(createCueCard(cue));
    if (announce) {
      document.querySelector("#feed-status").textContent = `New note received: ${cue.reference.label}.`;
    }
  }

  async function loadCues(initial) {
    if (loadingCues) return;
    loadingCues = true;
    try {
      const query = new URLSearchParams({ room: roomId, since: cueRevision });
      const response = await fetch(`/api/cues?${query}`, { cache: "no-store" });
      if (!response.ok) throw new Error(`Could not load cues (${response.status}).`);
      const data = await response.json();
      if (data.reset) {
        cuesById.clear();
        feed.replaceChildren();
      }
      for (const id of data.removed || []) {
        cuesById.delete(id);
        feed.querySelector(`[data-cue-id="${CSS.escape(id)}"]`)?.remove();
      }
      data.cues.forEach((cue) => upsertCue(cue, !initial));
      cueRevision = data.revision || 0;
      document.querySelector("#cue-count").textContent = String(cuesById.size);
      cueEmpty.hidden = cuesById.size > 0;
      roomNotes.hidden = isLecturer && cuesById.size === 0;
    } catch (error) {
      document.querySelector("#feed-status").textContent = error.message;
    } finally {
      loadingCues = false;
    }
  }

  function openReference(cue) {
    if (["slide", "document"].includes(cue.reference.kind)) {
      if (lecturer) {
        showSourceMode(cue.reference.kind === "slide" ? "slides" : "document");
        activeViewer().reopen(cue.reference).then((opened) => {
          if (!opened) lecturer.select(cue.reference);
        });
        return true;
      }
      const card = feed.querySelector(`[data-cue-id="${CSS.escape(cue.id)}"]`);
      const screenshot = card?.querySelector(".cue-snapshot");
      if (screenshot) {
        screenshot.hidden = false;
        screenshot.scrollIntoView({ block: "nearest" });
        return true;
      }
      const passage = card?.querySelector(".note-passage");
      if (sharedMaterials.get(cue.reference.sourceId)) openShared(cue.reference.sourceId, cue.reference);
      else passage?.focus();
      return Boolean(passage);
    }
    showCodingExample();
    const target = document.querySelector(`[data-target-id="${CSS.escape(cue.reference.targetId)}"]`);
    if (!target) {
      showToast("That reference is not available in this lesson.");
      return false;
    }
    target.scrollIntoView({ behavior: "smooth", block: "center" });
    target.focus({ preventScroll: true });
    setReference(target);
    return true;
  }

  function pointInPresentation(target) {
    const stage = liveFrame.contentDocument?.querySelector(".presentation-stage");
    const matches = target?.sourceId && stage && stage.dataset.sourceId === target.sourceId &&
      stage.dataset.pageIndex === String(target.pageIndex) &&
      (Number.isSafeInteger(target.blockIndex) || (Number.isFinite(target.x) && Number.isFinite(target.y)));
    liveFrame.contentWindow?.postMessage({ type: "beacon-target", target: matches ? target : null }, location.origin);
    if (matches) liveFrame.scrollIntoView({ block: "nearest" });
    return Boolean(matches);
  }

  async function guideTarget(cue, stillActive) {
    const { reference } = cue;
    if (reference.sourceId && sharedMaterials.get(reference.sourceId) &&
        await openShared(reference.sourceId, reference, stillActive)) {
      if (reference.kind === "slide") {
        return slideWorkspace.querySelector(".slide-marker:not([hidden])") || document.querySelector("#slide-stage");
      }
      return documentWorkspace.querySelector(".exact-passage, .doc-passage-active") ||
        document.querySelector("#document-reader");
    }
    if (!stillActive()) return null;
    if (["code", "table"].includes(reference.kind)) {
      openReference(cue);
      const target = document.querySelector(`[data-target-id="${CSS.escape(reference.targetId)}"]`);
      if (target) return target;
    }
    const card = feed.querySelector(`[data-cue-id="${CSS.escape(cue.id)}"]`);
    const snapshot = card?.querySelector(".cue-snapshot");
    if (snapshot) snapshot.hidden = false;
    return snapshot || card?.querySelector(".note-passage") || card;
  }

  function readCue(cue) {
    if (!("speechSynthesis" in window)) {
      showToast("Read aloud is not supported in this browser.");
      return false;
    }
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(`${cue.reference.label}. ${cue.text}`);
    utterance.lang = navigator.language || "en-US";
    window.speechSynthesis.speak(utterance);
    return true;
  }

  function tokens(text) {
    return new Set(
      text.toLowerCase().replace(/[^a-z0-9\s-]/g, " ").split(/\s+/)
        .filter((word) => word.length > 2 && !["the", "and", "for", "one", "about", "back", "find", "take", "cue", "with", "this", "that", "from"].includes(word))
    );
  }

  function findCue(request) {
    const queryTokens = tokens(request);
    const ranked = Array.from(cuesById.values()).map((cue) => {
      const content = `${cue.reference.label} ${cue.reference.excerpt} ${cue.text} ${cue.notes || ""}`;
      const cueTokens = tokens(content);
      const overlap = Array.from(queryTokens).filter((token) => cueTokens.has(token)).length;
      return { cue, score: overlap / Math.max(1, queryTokens.size) };
    }).filter((result) => result.score > 0).sort((a, b) => b.score - a.score);
    return ranked;
  }

  function traceStep(label, value) {
    const item = document.createElement("div");
    item.className = "trace-item";
    const heading = document.createElement("span");
    heading.className = "trace-label";
    heading.textContent = label;
    const content = document.createElement("span");
    content.textContent = value;
    item.append(heading, content);
    beaconTrace.append(item);
  }

  function runBeacon(request, chosenCue) {
    const normalized = request.toLowerCase();
    beaconTrace.replaceChildren();
    beaconChoices.replaceChildren();
    beaconChoices.hidden = true;
    traceStep("REQUEST", request);

    if (!chosenCue && studentGuide && (studentGuide.usesGemini ||
        /\b(explain|guide|teach)\b|walk me through|^(where|what|why|how)\b/.test(normalized))) {
      runGuide(request);
      return;
    }

    if (/\b(read|say|speak|hear)\b/.test(normalized) && /\b(current|this|it)\b/.test(normalized) && !/\babout\b/.test(normalized)) {
      const cue = chosenCue || Array.from(cuesById.values()).at(-1);
      if (!cue) {
        traceStep("MATCH", "No lesson note is available yet.");
        traceStep("ACTION", "No action taken.");
        return;
      }
      traceStep("MATCH", `${cue.reference.label} — ${cue.text}`);
      const read = readCue(cue);
      traceStep("ACTION", read ? "readCue · reading the matched cue aloud" : "Read aloud is unavailable.");
      return;
    }

    const ranked = chosenCue ? [{ cue: chosenCue, score: 1 }] : findCue(request);
    if (!ranked.length || ranked[0].score < 0.18) {
      traceStep("MATCH", "No matching cue found. Try a phrase from the explanation or reference.");
      traceStep("ACTION", "No action taken.");
      return;
    }
    const closeMatches = ranked.filter((result) => result.score >= ranked[0].score * 0.8);
    if (!chosenCue && closeMatches.length > 1) {
      traceStep("MATCH", `${closeMatches.length} cues are a close match.`);
      traceStep("ACTION", "Choose which reference to open.");
      closeMatches.slice(0, 3).forEach(({ cue }) => {
        const choice = document.createElement("button");
        choice.type = "button";
        choice.className = "choice-button";
        choice.textContent = `${cue.reference.label} — ${cue.text}`;
        choice.addEventListener("click", () => runBeacon(request, cue));
        beaconChoices.append(choice);
      });
      beaconChoices.hidden = false;
      return;
    }
    const cue = ranked[0].cue;
    traceStep("MATCH", `${cue.reference.label} — ${cue.text}`);
    const opened = openReference(cue);
    if (/\b(read|say|speak|hear)\b/.test(normalized)) {
      const read = readCue(cue);
      traceStep("ACTION", `openReference · moved focus to source; readCue · ${read ? "reading aloud" : "unavailable"}`);
    } else {
      traceStep("ACTION", opened ? "openReference · scrolled to the source and moved keyboard focus" : "openReference · source unavailable");
    }
  }

  function runGuide(request) {
    const ranked = request ? findCue(request).map(({ cue }) => cue) : [];
    const cues = Array.from(cuesById.values());
    const candidates = [...new Set([...ranked, ...cues])].slice(0, 12);
    studentGuide?.start(request || "Walk me through the lesson notes.", candidates);
  }

  document.querySelector("#start-guide").addEventListener("click", () => runGuide(beaconRequest.value.trim()));

  document.querySelector("#ask-beacon").addEventListener("click", () => {
    const request = beaconRequest.value.trim();
    if (!request) {
      beaconRequest.focus();
      return;
    }
    runBeacon(request);
  });
  beaconRequest.addEventListener("keydown", (event) => {
    if (event.key === "Enter") document.querySelector("#ask-beacon").click();
  });

  document.querySelector("#enable-voice").addEventListener("click", async (event) => {
    const button = event.currentTarget;
    function stopVoice() {
      studentRecognition?.close();
      studentRecognition = null;
      button.textContent = "Enable voice";
      button.setAttribute("aria-pressed", "false");
    }
    if (studentRecognition) return stopVoice();
    button.disabled = true;
    try {
      studentRecognition = await startWhisperMicrophone({
        onTranscript(text) {
          const question = text.replace(/^hey\s+beacon[\s,:.!-]*/i, "").trim();
          if (!question) return;
          stopVoice();
          beaconRequest.value = question;
          runBeacon(question);
        },
        onError(message) {
          stopVoice();
          showToast(message);
        }
      });
      button.textContent = "Stop listening";
      button.setAttribute("aria-pressed", "true");
      showToast("Whisper is listening for your question.");
    } catch (error) {
      showToast(error.name === "NotAllowedError" ? "Allow microphone access to use Whisper." : error.message);
    } finally {
      button.disabled = false;
    }
  });

  if (view === "lecturer" || view === "student") {
    welcome.hidden = true;
    room.hidden = false;
    material.hidden = !isLecturer;
    slideWorkspace.hidden = !isLecturer;
    workspaceGrid.classList.toggle("student-workspace", !isLecturer);
    workspaceGrid.classList.toggle("teaching-workspace", isLecturer);
    document.querySelector("#back-to-slides").hidden = !isLecturer;
    document.querySelector("#lecturer-mic").hidden = !isLecturer;
    document.querySelector("#microphone-status").hidden = !isLecturer;
    document.querySelector("#capture-status").hidden = !isLecturer;
    beaconPanel.hidden = isLecturer;
    roomNotes.hidden = isLecturer;
    document.querySelector("#student-footer").hidden = isLecturer;
    document.querySelector("#source-modes").hidden = !isLecturer;
    document.querySelector("#slide-upload-actions").hidden = !isLecturer;
    document.querySelector("#document-upload-actions").hidden = !isLecturer;
    document.querySelector("#document-cue-help").hidden = !isLecturer;
    const presentation = document.querySelector("#open-presentation");
    presentation.hidden = !isLecturer;
    presentation.href = `/present.html?room=${encodeURIComponent(roomId)}${screenShareToken ? `#${screenShareToken}` : ""}`;
    const displayRoom = roomId.toUpperCase();
    document.querySelector(".room-indicator strong").textContent = displayRoom;
    document.querySelector("#role-kicker").textContent = `${isLecturer ? "TEACHING" : "STUDENT"} VIEW · ${displayRoom}`;
    document.querySelector("#page-subtitle").textContent = isLecturer
      ? "Open slides or a document, point at a detail, and say “Start cue”."
      : "Follow the teacher’s screen and read live notes.";
    if (isLecturer) showSourceMode("slides");
    sharedMaterials.refresh();
    loadCues(true);
    window.setInterval(() => loadCues(false), 1000);
    if (!isLecturer) {
      document.querySelector("#student-presentation").hidden = false;
      liveFrame.src = `/present.html?${new URLSearchParams({ view: "student", room: roomId })}`;
      window.setInterval(sharedMaterials.refresh, 2200);
    }
  } else {
    welcome.hidden = false;
    room.hidden = true;
  }
})();
