import { loadDeck } from "./deck-files.mjs";
import { highlightStorageKey } from "./lecture.mjs";
import { normalizedPoint } from "./presenter-connection.mjs";
import { drawSlideSelection, selectedSlideText, setupPdfTextLayer } from "./slide-text.mjs";

const clamp = (value, maximum) => Math.max(0, Math.min(value, maximum));

function putMarker(element, point) {
  element.style.left = `${point.x * 100}%`;
  element.style.top = `${point.y * 100}%`;
}

export function slideScreenshot(canvas, point) {
  const { width, height } = canvas;
  const rectangles = point.rects || [];
  const left = Math.min(point.x, ...rectangles.map((rect) => rect.x));
  const top = Math.min(point.y, ...rectangles.map((rect) => rect.y));
  const right = Math.max(point.x, ...rectangles.map((rect) => rect.x + rect.width));
  const bottom = Math.max(point.y, ...rectangles.map((rect) => rect.y + rect.height));
  const cropWidth = Math.round(Math.min(width, Math.max(1, width * 0.55, (right - left) * width + 28)));
  const cropHeight = Math.round(Math.min(height, Math.max(1, height * 0.53, (bottom - top) * height + 28)));
  const x = clamp((left + right) * width / 2 - cropWidth / 2, width - cropWidth);
  const y = clamp((top + bottom) * height / 2 - cropHeight / 2, height - cropHeight);
  const result = document.createElement("canvas");
  const scale = Math.min(1, 680 / Math.max(cropWidth, cropHeight));
  result.width = Math.max(1, Math.round(cropWidth * scale));
  result.height = Math.max(1, Math.round(cropHeight * scale));
  const context = result.getContext("2d");
  context.fillStyle = "#fff";
  context.fillRect(0, 0, result.width, result.height);
  context.drawImage(canvas, x, y, cropWidth, cropHeight, 0, 0, result.width, result.height);

  if (rectangles.length) {
    context.fillStyle = "#00a5c542";
    for (const rect of rectangles) {
      context.fillRect((rect.x * width - x) * scale, (rect.y * height - y) * scale, rect.width * width * scale, rect.height * height * scale);
    }
    return result.toDataURL("image/jpeg", 0.76);
  }
  const markerX = (point.x * width - x) * scale;
  const markerY = (point.y * height - y) * scale;
  context.beginPath();
  context.arc(markerX, markerY, 11, 0, 2 * Math.PI);
  context.strokeStyle = "#fff";
  context.lineWidth = 6;
  context.stroke();
  context.strokeStyle = "#0075a9";
  context.lineWidth = 3;
  context.stroke();
  return result.toDataURL("image/jpeg", 0.76);
}

export function setupSlides({ roomId, selectCue, leaveCue, showMenu, cueAction, showToast, onSourceChange, onFrame, sharePointer, readOnly }) {
  const workspace = document.querySelector("#slide-workspace");
  const input = document.querySelector("#material-input");
  const uploadStatus = document.querySelector("#material-status");
  const empty = document.querySelector("#slide-empty");
  const frame = document.querySelector("#slide-frame");
  const materialTitle = document.querySelector("#material-title");
  const stage = document.querySelector("#slide-stage");
  const canvas = document.querySelector("#slide-canvas");
  const marker = document.querySelector("#slide-marker");
  const liveMarker = document.querySelector("#slide-live-cursor");
  const textLayer = document.querySelector("#slide-text-layer");
  const textHighlight = document.querySelector("#slide-text-highlight");
  const showTextLayer = setupPdfTextLayer(textLayer);
  const cursorHint = document.querySelector("#slide-cursor-hint");
  const counter = document.querySelector("#slide-count");
  const previous = document.querySelector("#previous-slide");
  const next = document.querySelector("#next-slide");
  if (readOnly) {
    stage.setAttribute("aria-label", "Current slide");
    stage.tabIndex = -1;
  }
  let deck = null;
  let slideIndex = 0;
  let image = "";
  let selection = null;
  let pointer = null;
  let pickedText = null;
  let pdfText = null;
  let lastPointerSent = 0;
  let busy = false;

  function displayFrame() {
    if (readOnly || workspace.hidden || !deck || !image) return;
    const scene = {
      kind: "slide",
      image,
      label: `${deck.title} · Slide ${slideIndex + 1}`,
      sourceId: deck.id,
      pageIndex: slideIndex,
      pageCount: deck.count,
      pdfText,
      rects: selection?.rects,
      x: selection?.x,
      y: selection?.y
    };
    if (onFrame) {
      onFrame(scene);
      return;
    }
    const stored = JSON.stringify(scene);
    try {
      localStorage.setItem(highlightStorageKey(roomId), stored.length <= 2000000 ? stored : JSON.stringify({ ...scene, pdfText: null }));
    } catch {
      showToast("The screen-share tab could not receive the slide.");
    }
  }

  function updateControls() {
    input.disabled = busy;
    stage.setAttribute("aria-disabled", String(busy));
    previous.disabled = busy || !deck || slideIndex === 0;
    next.disabled = busy || !deck || slideIndex === deck.count - 1;
  }

  async function showSlide(source, index) {
    const temp = document.createElement("canvas");
    await source.render(index, temp);
    if (!temp.width || !temp.height) throw new Error("This slide could not be rendered.");
    canvas.width = temp.width;
    canvas.height = temp.height;
    const context = canvas.getContext("2d");
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(temp, 0, 0);
    image = canvas.toDataURL("image/jpeg", 0.77);
    if (onFrame && image.length > 1_500_000) image = canvas.toDataURL("image/jpeg", 0.6);
    const previousDeck = deck;
    deck = source;
    slideIndex = index;
    selection = pointer = pickedText = null;
    pdfText = source.selectableText
      ? await source.selectableText(index, canvas.width, canvas.height).catch(() => null)
      : null;
    await showTextLayer(pdfText);
    drawSlideSelection(textHighlight);
    leaveCue?.();
    marker.hidden = liveMarker.hidden = cursorHint.hidden = true;
    materialTitle.textContent = source.title;
    counter.textContent = `${index + 1} / ${source.count}`;
    stage.style.setProperty("--slide-width", `${Math.round(490 * canvas.width / canvas.height)}px`);
    empty.hidden = true;
    frame.hidden = false;
    displayFrame();
    if (previousDeck && previousDeck !== source) await previousDeck.dispose?.();
  }

  async function goTo(index) {
    if (busy || !deck || index < 0 || index >= deck.count) return false;
    busy = true;
    updateControls();
    try {
      await showSlide(deck, index);
      return true;
    } catch (error) {
      uploadStatus.textContent = error.message;
      return false;
    } finally {
      busy = false;
      updateControls();
    }
  }

  async function openFiles(files, id = crypto.randomUUID(), page = 0) {
    if (!files.length || busy) return false;
    let source;
    busy = true;
    updateControls();
    uploadStatus.textContent = "Opening material…";
    try {
      source = await loadDeck(files);
      source.id = id;
      source.files = files;
      await showSlide(source, Math.min(page, source.count - 1));
      uploadStatus.textContent = "";
      onSourceChange();
      return true;
    } catch (error) {
      if (source && source !== deck) await source.dispose?.();
      uploadStatus.textContent = error.message || "Beacon could not open this material.";
      return false;
    } finally {
      busy = false;
      updateControls();
    }
  }
  input?.addEventListener("change", () => {
    const files = [...input.files];
    input.value = "";
    openFiles(files);
  });
  previous.addEventListener("click", () => goTo(slideIndex - 1));
  next.addEventListener("click", () => goTo(slideIndex + 1));

  function pointAt(event) {
    const bounds = canvas.getBoundingClientRect();
    return {
      x: clamp((event.clientX - bounds.left) / bounds.width, 1),
      y: clamp((event.clientY - bounds.top) / bounds.height, 1)
    };
  }

  function placeCue(point, existing = null) {
    if (!deck || busy || readOnly) return false;
    const reference = existing || {
      targetId: `slide-${crypto.randomUUID()}`,
      kind: "slide",
      sourceId: deck.id,
      pageIndex: slideIndex,
      label: `${deck.title} · Slide ${slideIndex + 1}`,
      excerpt: point.excerpt || "Highlighted slide area",
      x: point.x,
      y: point.y,
      rects: point.rects,
      snapshot: slideScreenshot(canvas, point)
    };
    selection = reference;
    putMarker(marker, selection);
    marker.hidden = Boolean(selection.rects?.length);
    drawSlideSelection(textHighlight, selection.rects);
    pickedText = null;
    if (!textLayer.hidden) window.getSelection()?.removeAllRanges();
    cursorHint.hidden = true;
    selectCue(reference);
    displayFrame();
    return true;
  }

  stage.addEventListener("pointermove", (event) => {
    if (busy || readOnly) return;
    pointer = pointAt(event);
    liveMarker.hidden = false;
    putMarker(liveMarker, pointer);
    if (deck && performance.now() - lastPointerSent >= 18) {
      lastPointerSent = performance.now();
      sharePointer?.({ ...pointer, sourceId: deck.id, pageIndex: slideIndex });
    }
    putMarker(cursorHint, pointer);
    cursorHint.classList.toggle("at-right", pointer.x > 0.61);
    cursorHint.classList.toggle("at-bottom", pointer.y > 0.75);
    cursorHint.hidden = selection && cueAction(selection.targetId) === "Stop cue";
  });
  stage.addEventListener("pointerleave", () => {
    pointer = null;
    liveMarker.hidden = cursorHint.hidden = true;
    sharePointer?.(null);
  });
  stage.addEventListener("pointerdown", (event) => {
    if (event.button === 0 && !textLayer.hidden) pickedText = null;
  });
  stage.addEventListener("pointerup", () => {
    pickedText = selectedSlideText(textLayer, canvas) || pickedText;
  });
  stage.addEventListener("click", (event) => {
    if (pickedText || selectedSlideText(textLayer, canvas)) return;
    placeCue(event.detail ? pointAt(event) : { x: 0.5, y: 0.5 });
  });
  stage.addEventListener("keydown", (event) => {
    if (!readOnly && (event.key === "Enter" || event.key === " ")) {
      event.preventDefault();
      placeCue(selectedSlideText(textLayer, canvas) || pickedText || pointer || { x: 0.5, y: 0.5 });
    }
  });
  stage.addEventListener("contextmenu", (event) => {
    if (readOnly) return;
    event.preventDefault();
    if (!deck || busy) return;
    const highlighted = selectedSlideText(textLayer, canvas) || pickedText;
    const point = highlighted || (event.clientX || event.clientY ? pointAt(event) : pointer || { x: 0.5, y: 0.5 });
    const bounds = stage.getBoundingClientRect();
    const action = selection ? cueAction(selection.targetId) : "Start cue";
    const nearMarker = selection && Math.hypot((selection.x - point.x) * bounds.width, (selection.y - point.y) * bounds.height) < 36;
    const current = action === "Stop cue" || (action === "Review cue" && nearMarker);
    showMenu(stage, event.clientX || bounds.left, event.clientY || bounds.bottom, {
      action: current ? action : highlighted ? "Start cue from selection" : "Start cue",
      select: current ? () => true : () => placeCue(point)
    });
  });

  return {
    get source() { return deck; },
    get pageIndex() { return slideIndex; },
    openFiles,
    goTo,
    placeProjectedCue(position) {
      if (workspace.hidden || position?.sourceId !== deck?.id || position?.pageIndex !== slideIndex ||
          !normalizedPoint(position)) return false;
      const { x, y } = position;
      const excerpt = typeof position.excerpt === "string" ? position.excerpt.trim().slice(0, 600) : "";
      const rects = Array.isArray(position.rects) ? position.rects.slice(0, 80).filter((rect) =>
        normalizedPoint(rect) && Number.isFinite(rect.width) && Number.isFinite(rect.height) &&
        rect.width > 0 && rect.height > 0 && rect.width <= 1 && rect.height <= 1) : [];
      return placeCue({ x, y, excerpt, rects });
    },
    clearHighlight() {
      selection = null;
      marker.hidden = true;
      drawSlideSelection(textHighlight);
      displayFrame();
    },
    captureAtCursor() {
      if (workspace.hidden) return null;
      const position = selectedSlideText(textLayer, canvas) || pickedText || pointer;
      const currentDeck = deck;
      const index = slideIndex;
      return () => Boolean(position && currentDeck && currentDeck === deck && index === slideIndex && placeCue(position));
    },
    async reopen(reference) {
      workspace.hidden = false;
      if (deck?.id !== reference.sourceId) return false;
      if (reference.pageIndex !== slideIndex && !await goTo(reference.pageIndex)) return false;
      if (readOnly) {
        if (Number.isFinite(reference.x) && Number.isFinite(reference.y)) {
          putMarker(marker, reference);
          marker.hidden = Boolean(reference.rects?.length);
          drawSlideSelection(textHighlight, reference.rects);
        }
        stage.scrollIntoView({ block: "nearest" });
        return true;
      }
      return placeCue(reference, reference);
    },
    show() {
      workspace.hidden = false;
      displayFrame();
    }
  };
}
