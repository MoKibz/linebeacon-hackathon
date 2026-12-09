import { highlightStorageKey, roomFromSearch } from "./lecture.mjs";
import { normalizedPoint, openPresenterChannel } from "./presenter-connection.mjs";
import { startPresentationPublisher } from "./presentation-publisher.mjs";
import { startWhisperMicrophone } from "./whisper-mic.mjs";
import { drawSlideSelection, pdfGuideAnchors, selectedSlideText, setupPdfTextLayer } from "./slide-text.mjs";

const roomId = roomFromSearch(location.search);
const key = highlightStorageKey(roomId);
const byId = (id) => document.getElementById(id);
const point = byId("presentation-point");
const label = byId("presentation-label");
const excerpt = byId("presentation-excerpt");
const empty = byId("presentation-empty");
const slide = byId("presentation-slide");
const image = byId("presentation-image");
const marker = byId("presentation-marker");
const liveCircle = byId("presentation-live-cursor");
const pdfLayer = byId("presentation-text-layer");
const pdfHighlight = byId("presentation-text-highlight");
const renderPdfText = setupPdfTextLayer(pdfLayer);
const reader = byId("presentation-document");
const readerTitle = byId("presentation-document-title");
const readerContent = byId("presentation-document-content");
const controls = byId("presenter-controls");
const status = byId("presenter-status");
const enableMic = byId("presenter-mic");
const start = byId("presenter-start");
const stop = byId("presenter-stop");
const clear = byId("presenter-clear");
const discard = byId("presenter-discard");
const keep = byId("presenter-keep");
const previous = byId("presenter-previous");
const next = byId("presenter-next");
const audience = new URLSearchParams(location.search).get("view") === "student";
const channel = audience ? null : openPresenterChannel(roomId, location.hash.slice(1));
const clientId = channel ? crypto.randomUUID() : null;
const publisher = channel ? startPresentationPublisher(roomId, clientId) : null;
let scene = null;
let pageSignature = "";
let highlighted = null;
let lastPosition = null;
let pickedSlideText = null;
let pickedDocumentText = null;
let pdfKey = "";
let guideAnchors = [];
let hoveringOnProjection = false;
let microphone = null;
let microphoneBusy = false;
let ownsMicrophone = false;
let finishingLocally = false;
let connected = false;
let state = { phase: "idle", revision: 0 };
let temporaryStatus = "";
let menuAnchor = null;

function send(type, data = {}) {
  channel?.postMessage({ type, clientId, ...data });
}

function closeMenu() {
  controls.inert = true;
  menuAnchor = null;
}

function positionMenu() {
  if (!menuAnchor) return;
  const gap = 8;
  const { x, y } = menuAnchor;
  const { offsetWidth: width, offsetHeight: height } = controls;
  const opensRight = x + width + 2 * gap <= innerWidth;
  const opensDown = y + height + 2 * gap <= innerHeight;
  const left = opensRight ? x + gap : x - width - gap;
  const top = opensDown ? y + gap : y - height - gap;
  controls.style.left = `${Math.max(gap, left)}px`;
  controls.style.top = `${Math.max(gap, top)}px`;
  controls.style.transformOrigin = `${opensRight ? "left" : "right"} ${opensDown ? "top" : "bottom"}`;
}

function renderControls() {
  if (!channel) return;
  const focused = Boolean(scene?.sourceId);
  const active = ["armed", "capturing", "finishing", "review"].includes(state.phase);
  const recording = state.phase === "armed" || state.phase === "capturing";
  const phrasing = {
    idle: focused ? "Point at the material to start a cue." : "Open a slide or document in the lecturer tab.",
    armed: "Cue armed",
    capturing: state.microphone ? "Capturing cue" : "Cue started · enable mic to capture speech",
    finishing: "Finishing cue…",
    review: "Cue ready for review",
    published: "Cue published"
  };
  status.textContent = temporaryStatus || (connected ? phrasing[state.phase] : "Waiting for the lecturer tab…");
  status.classList.toggle("presenter-recording", state.phase === "capturing" && Boolean(state.microphone));
  controls.dataset.phase = state.phase;
  enableMic.disabled = !connected || microphoneBusy || finishingLocally;
  enableMic.textContent = microphone ? "Disable mic" : "Enable mic";
  enableMic.setAttribute("aria-pressed", String(Boolean(microphone)));
  start.hidden = recording || state.phase === "finishing";
  const hasSelection = pickedSlideText || pickedDocumentText;
  start.textContent = hasSelection ? "Start cue from selection" : "Start cue";
  start.disabled = !connected || !focused || finishingLocally;
  stop.hidden = !recording && state.phase !== "finishing";
  stop.disabled = !connected || state.phase === "finishing" || finishingLocally;
  clear.hidden = discard.hidden = !active;
  clear.disabled = discard.disabled = !connected || state.phase === "finishing" || finishingLocally;
  keep.hidden = state.phase !== "review";
  keep.disabled = !connected || !state.hasDraft;
  previous.hidden = next.hidden = !scene || scene.pageCount < 2 || !scene.pageCount;
  previous.disabled = !connected || !scene?.pageIndex || finishingLocally;
  next.disabled = !connected || scene?.pageIndex >= scene?.pageCount - 1 || finishingLocally;
}

function showDocument(nextScene) {
  const signature = JSON.stringify([nextScene.sourceId, nextScene.pageIndex, nextScene.blocks.map(({ index }) => index)]);
  const rerender = signature !== pageSignature;
  if (rerender) {
    pageSignature = signature;
    readerTitle.textContent = nextScene.label;
    const nodes = document.createDocumentFragment();
    for (const block of nextScene.blocks) {
      const level = Number(block.level);
      const paragraph = document.createElement(level > 0 && level <= 6 ? `h${Math.max(2, level)}` : "p");
      paragraph.dataset.blockIndex = block.index;
      paragraph.textContent = block.text;
      nodes.append(paragraph);
    }
    readerContent.replaceChildren(nodes);
    reader.scrollTop = 0;
    highlighted = null;
  }

  const selection = nextScene.highlight;
  if (highlighted?.index === selection?.index && highlighted?.excerpt === selection?.excerpt) return;
  const prior = readerContent.querySelector(".projected-passage");
  if (prior) {
    prior.classList.remove("projected-passage");
    if (prior.firstElementChild) prior.textContent = prior.textContent;
  }
  highlighted = selection;
  if (!selection || !Number.isInteger(selection.index)) return;
  const target = readerContent.querySelector(`[data-block-index="${selection.index}"]`);
  if (!target) return;
  target.classList.add("projected-passage");
  const text = target.textContent;
  const index = selection.excerpt ? text.indexOf(selection.excerpt) : -1;
  if (index >= 0 && selection.excerpt.length < text.length) {
    const mark = document.createElement("mark");
    mark.textContent = selection.excerpt;
    target.replaceChildren(text.slice(0, index), mark, text.slice(index + selection.excerpt.length));
  }
  if (rerender || target.getBoundingClientRect().bottom > innerHeight - 90 || target.getBoundingClientRect().top < 0) {
    target.scrollIntoView({ block: "center" });
  }
}

function publishScene() {
  if (connected) publisher?.show(guideAnchors.length ? { ...scene, guideAnchors } : scene);
}

function collectGuideAnchors() {
  if (!publisher || !pdfKey || guideAnchors.length || pdfLayer.hidden || !image.complete || !image.naturalWidth) return;
  const runs = Array.from(pdfLayer.querySelectorAll('[role="presentation"]'), (span) => ({
    text: span.textContent, rect: span.getBoundingClientRect()
  }));
  guideAnchors = pdfGuideAnchors(runs, image.getBoundingClientRect());
  if (guideAnchors.length) publishScene();
}

function showHighlight(value) {
  let nextScene;
  try {
    nextScene = JSON.parse(value);
  } catch {
    nextScene = null;
  }
  if (nextScene?.sourceId !== scene?.sourceId || nextScene?.pageIndex !== scene?.pageIndex) {
    lastPosition = pickedSlideText = pickedDocumentText = null;
    liveCircle.hidden = true;
    closeMenu();
  }
  scene = nextScene;
  const showingSlide = scene?.kind === "slide" && typeof scene.image === "string" && scene.image.startsWith("data:image/jpeg;base64,");
  const showingDoc = scene?.kind === "document-page" && Array.isArray(scene.blocks);
  const showingPoint = !showingSlide && !showingDoc && typeof scene?.label === "string" && typeof scene?.excerpt === "string";
  slide.hidden = !showingSlide;
  reader.hidden = !showingDoc;
  point.hidden = !showingPoint;
  empty.hidden = showingSlide || showingDoc || showingPoint;
  if (showingSlide) {
    image.alt = scene.label || "Current slide";
    if (image.getAttribute("src") !== scene.image) image.src = scene.image;
    const hasMarker = !scene.rects?.length && [scene.x, scene.y].every((number) => Number.isFinite(number) && number >= 0 && number <= 1);
    marker.hidden = !hasMarker;
    if (hasMarker) {
      marker.style.left = `${scene.x * 100}%`;
      marker.style.top = `${scene.y * 100}%`;
    }
    drawSlideSelection(pdfHighlight, scene.rects);
  }
  const textKey = showingSlide && scene.pdfText ? `${scene.sourceId}:${scene.pageIndex}` : "";
  if (textKey !== pdfKey) {
    pdfKey = textKey;
    guideAnchors = [];
    void renderPdfText(textKey ? scene.pdfText : null).then(() => {
      if (textKey === pdfKey) collectGuideAnchors();
    });
  }
  if (showingDoc) showDocument(scene);
  if (showingPoint) {
    label.textContent = scene.label;
    excerpt.textContent = scene.excerpt;
    point.dataset.kind = scene.kind === "code" ? "code" : "table";
  }
  renderControls();
  publishScene();
}

function paintCircle(x, y) {
  liveCircle.hidden = false;
  liveCircle.style.left = `${x}px`;
  liveCircle.style.top = `${y}px`;
}

function capturePointer(event, surface) {
  const block = surface === reader ? event.target.closest("[data-block-index]") : null;
  const target = surface === slide ? image : block;
  if (!target) return null;
  const bounds = target.getBoundingClientRect();
  const pointer = { x: (event.clientX - bounds.left) / bounds.width, y: (event.clientY - bounds.top) / bounds.height };
  if (!normalizedPoint(pointer)) return null;
  if (block) pointer.blockIndex = Number(block.dataset.blockIndex);
  return pointer;
}

function documentSelection() {
  const selection = window.getSelection();
  const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
  if (!range || range.collapsed || !readerContent.contains(range.startContainer) ||
      !readerContent.contains(range.endContainer)) return null;
  return range;
}

if (audience) {
  document.body.classList.add("presentation-audience");
  empty.textContent = "Waiting for the teacher to share their screen";
  const events = new EventSource(`/api/presentation?${new URLSearchParams({ room: roomId })}`);
  const beaconPointer = byId("presentation-beacon-pointer");
  const stage = document.querySelector(".presentation-stage");
  let beaconTarget = null;
  let pointer = null;
  function drawBeaconPointer() {
    const target = beaconTarget;
    const block = !reader.hidden && Number.isSafeInteger(target?.blockIndex)
      ? readerContent.querySelector(`[data-block-index="${target.blockIndex}"]`) : null;
    const anchor = block || (!slide.hidden && normalizedPoint(target) ? image : null);
    if (!anchor || target.sourceId !== scene?.sourceId || target.pageIndex !== scene?.pageIndex) {
      beaconPointer.hidden = true;
      return;
    }
    const rect = anchor.getBoundingClientRect();
    const x = block ? rect.left + Math.min(rect.width / 2, 14) : rect.left + rect.width * target.x;
    const y = block ? rect.top + Math.min(rect.height / 2, 14) : rect.top + rect.height * target.y;
    if (beaconPointer.hidden) {
      beaconPointer.style.left = `${Math.max(8, innerWidth - 95)}px`;
      beaconPointer.style.top = "18px";
      beaconPointer.hidden = false;
      beaconPointer.getBoundingClientRect();
    }
    beaconPointer.style.left = `${Math.max(0, Math.min(x, innerWidth - 30))}px`;
    beaconPointer.style.top = `${Math.max(0, Math.min(y, innerHeight - 40))}px`;
  }
  function drawCursor() {
    const target = !slide.hidden ? image : !reader.hidden && Number.isSafeInteger(pointer?.blockIndex)
      ? readerContent.querySelector(`[data-block-index="${pointer.blockIndex}"]`) : null;
    if (!target || !normalizedPoint(pointer)) {
      liveCircle.hidden = true;
      return;
    }
    const bounds = target.getBoundingClientRect();
    const x = bounds.left + bounds.width * pointer.x;
    const y = bounds.top + bounds.height * pointer.y;
    const viewport = (slide.hidden ? reader : slide).getBoundingClientRect();
    if (bounds.width && bounds.height && y >= viewport.top && y <= viewport.bottom) paintCircle(x, y);
    else liveCircle.hidden = true;
  }
  events.addEventListener("scene", (event) => {
    pointer = null;
    showHighlight(event.data);
    stage.dataset.sourceId = scene?.sourceId || "";
    stage.dataset.pageIndex = String(scene?.pageIndex ?? "");
    if (beaconTarget?.sourceId !== scene?.sourceId || beaconTarget?.pageIndex !== scene?.pageIndex) beaconTarget = null;
    drawCursor();
    drawBeaconPointer();
  });
  events.addEventListener("pointer", (event) => {
    pointer = JSON.parse(event.data);
    drawCursor();
  });
  window.addEventListener("message", (event) => {
    if (event.source !== window.parent || event.origin !== location.origin || event.data?.type !== "beacon-target") return;
    beaconTarget = event.data.target;
    if (!reader.hidden && beaconTarget?.sourceId === scene?.sourceId &&
        beaconTarget?.pageIndex === scene?.pageIndex && Number.isSafeInteger(beaconTarget?.blockIndex)) {
      readerContent.querySelector(`[data-block-index="${beaconTarget.blockIndex}"]`)?.scrollIntoView({ block: "center" });
    }
    drawBeaconPointer();
  });
  function drawPointers() {
    drawCursor();
    drawBeaconPointer();
  }
  image.addEventListener("load", drawPointers);
  reader.addEventListener("scroll", drawPointers);
  window.addEventListener("resize", drawPointers);
  window.addEventListener("pagehide", () => events.close(), { once: true });
} else {
  try {
    showHighlight(localStorage.getItem(key));
    window.addEventListener("storage", (event) => {
      if (event.key === key || event.key === null) showHighlight(event.newValue);
    });
  } catch {
    empty.textContent = "Screen sharing is unavailable while browser storage is blocked.";
  }
}

if (channel) {
  renderControls();
  image.addEventListener("load", collectGuideAnchors);
  new ResizeObserver(positionMenu).observe(controls);
  window.addEventListener("resize", positionMenu);

  function positionAt(target, x, y) {
    if (!scene?.sourceId) return null;
    const { sourceId, pageIndex } = scene;
    if (scene.kind === "slide" && slide.contains(target)) {
      const selected = selectedSlideText(pdfLayer, image) || pickedSlideText;
      if (selected) return { sourceId, pageIndex, ...selected };
      const bounds = image.getBoundingClientRect();
      if (!bounds.width || !bounds.height) return null;
      return {
        sourceId, pageIndex,
        x: Math.max(0, Math.min(1, (x - bounds.left) / bounds.width)),
        y: Math.max(0, Math.min(1, (y - bounds.top) / bounds.height))
      };
    }
    if (scene.kind === "document-page") {
      const range = documentSelection();
      const selection = window.getSelection();
      const block = target.closest("[data-block-index]");
      if (range && !range.collapsed && readerContent.contains(range.startContainer) && readerContent.contains(range.endContainer) &&
          (!block || range.intersectsNode(block))) {
        const node = range.startContainer;
        const selected = (node instanceof Element ? node : node.parentElement)?.closest("[data-block-index]");
        if (selected) return { sourceId, pageIndex, blockIndex: Number(selected.dataset.blockIndex), excerpt: range.toString().trim().slice(0, 600) };
      }
      if (block) return { sourceId, pageIndex, blockIndex: Number(block.dataset.blockIndex) };
    }
    return null;
  }

  function currentPosition() {
    const selection = scene?.kind === "document-page" ? positionAt(readerContent) : null;
    const slideSelection = scene?.kind === "slide" && (selectedSlideText(pdfLayer, image) || pickedSlideText);
    if (slideSelection) return { sourceId: scene.sourceId, pageIndex: scene.pageIndex, ...slideSelection };
    return selection || pickedDocumentText || lastPosition;
  }

  function cueAction(action) {
    temporaryStatus = "";
    closeMenu();
    if (action === "start") {
      const position = currentPosition();
      if (!position) {
        temporaryStatus = "Point at a detail or select a passage first.";
        renderControls();
        return;
      }
      send("cue", { action, position });
      pickedSlideText = pickedDocumentText = null;
      if (!pdfLayer.hidden || scene?.kind === "document-page") window.getSelection()?.removeAllRanges();
      return true;
    } else if (action === "stop") {
      finishingLocally = true;
      temporaryStatus = "Finishing cue…";
      renderControls();
      Promise.resolve(microphone?.flush()).finally(() => send("cue", { action }));
    } else {
      send("cue", { action });
      if (action === "keep") {
        temporaryStatus = "Cue kept in the lecturer’s review panel.";
        renderControls();
      }
    }
  }

  function closeMic(message = "") {
    const current = microphone;
    microphone = null;
    ownsMicrophone = false;
    if (current) {
      current.close();
      send("release-mic");
    }
    temporaryStatus = message;
    renderControls();
  }

  async function turnOnMicrophone(onlyIfUnclaimed = false) {
    if (microphone || microphoneBusy || (onlyIfUnclaimed && state.microphone)) return;
    microphoneBusy = true;
    temporaryStatus = "Opening the microphone for Whisper…";
    renderControls();
    try {
      microphone = await startWhisperMicrophone({
        getPosition: () => ({ position: currentPosition(), revision: state.revision }),
        onTranscript(text, detail) {
          send("speech", { text, position: detail.position, revision: detail.revision });
        },
        onError: closeMic
      });
      temporaryStatus = "";
      send("claim-mic");
    } catch (error) {
      temporaryStatus = error.name === "NotAllowedError" ? "Allow microphone access to capture cues in this tab." : error.message;
    } finally {
      microphoneBusy = false;
      renderControls();
    }
  }

  enableMic.addEventListener("click", async () => {
    const current = microphone;
    if (!current) {
      await turnOnMicrophone();
      return;
    }
    microphoneBusy = true;
    renderControls();
    try {
      await current.flush();
      if (microphone === current) closeMic();
    } finally {
      microphoneBusy = false;
      renderControls();
    }
  });

  start.addEventListener("click", () => {
    if (cueAction("start")) void turnOnMicrophone(true);
  });
  for (const [button, action] of [[stop, "stop"], [clear, "clear"], [discard, "discard"], [keep, "keep"]]) {
    button.addEventListener("click", () => cueAction(action));
  }
  previous.addEventListener("click", () => send("page", { sourceId: scene.sourceId, direction: -1 }));
  next.addEventListener("click", () => send("page", { sourceId: scene.sourceId, direction: 1 }));

  for (const surface of [slide, reader]) {
    surface.addEventListener("pointermove", (event) => {
      hoveringOnProjection = true;
      paintCircle(event.clientX, event.clientY);
      if (connected) publisher.move(capturePointer(event, surface));
      const position = positionAt(event.target, event.clientX, event.clientY);
      if (position) lastPosition = position;
    });
    surface.addEventListener("pointerleave", () => {
      hoveringOnProjection = false;
      liveCircle.hidden = true;
      publisher.move(null);
    });
    surface.addEventListener("contextmenu", (event) => {
      const position = positionAt(event.target, event.clientX, event.clientY);
      if (!connected || !position) return;
      event.preventDefault();
      lastPosition = position;
      menuAnchor = { x: event.clientX, y: event.clientY };
      renderControls();
      positionMenu();
      controls.inert = false;
    });
  }
  slide.addEventListener("pointerdown", (event) => {
    if (event.button === 0 && !pdfLayer.hidden) pickedSlideText = null;
  });
  slide.addEventListener("pointerup", () => {
    pickedSlideText = selectedSlideText(pdfLayer, image) || pickedSlideText;
    renderControls();
  });
  reader.addEventListener("pointerdown", (event) => {
    if (event.button === 0) pickedDocumentText = null;
  });
  document.addEventListener("selectionchange", () => {
    const selection = selectedSlideText(pdfLayer, image);
    if (selection) pickedSlideText = selection;
    if (scene?.kind === "document-page" && documentSelection()) {
      pickedDocumentText = positionAt(readerContent);
    }
    renderControls();
  });
  document.addEventListener("pointerdown", (event) => {
    if (!controls.contains(event.target)) closeMenu();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") closeMenu();
  });

  channel.addEventListener("message", ({ data }) => {
    if (data?.type === "state") {
      const previousPhase = state.phase;
      state = data.state;
      const wasConnected = connected;
      connected = true;
      if (!wasConnected) publishScene();
      if (state.phase !== "finishing" && previousPhase !== state.phase) finishingLocally = false;
      if (previousPhase !== state.phase) temporaryStatus = "";
      if (microphone && data.micOwner === clientId) ownsMicrophone = true;
      else if (microphone && ownsMicrophone && data.micOwner !== clientId) {
        closeMic("Local Whisper is using the mic in another tab.");
      }
      renderControls();
    } else if (data?.type === "presenter-disconnected") {
      connected = false;
      publisher.close();
      finishingLocally = false;
      closeMic("Open the lecturer tab again to continue.");
    } else if (data?.type === "pointer" && !hoveringOnProjection) {
      const position = data.position;
      if (!position || slide.hidden || position.sourceId !== scene?.sourceId || position.pageIndex !== scene?.pageIndex) {
        liveCircle.hidden = true;
        publisher.move(null);
      } else {
        const bounds = image.getBoundingClientRect();
        paintCircle(bounds.left + bounds.width * position.x, bounds.top + bounds.height * position.y);
        publisher.move({ x: position.x, y: position.y });
      }
    }
  });
  window.addEventListener("pagehide", () => {
    closeMic();
    publisher.close();
    channel.close();
  }, { once: true });
  send("connect");
}
