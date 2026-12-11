import { loadDocument } from "./document-files.mjs";
import { slideScreenshot } from "./slides.mjs";
import { highlightStorageKey } from "./lecture.mjs";
import { normalizedPoint } from "./presenter-connection.mjs";

export function setupDocuments({ roomId, selectCue, leaveCue, showMenu, cueAction, onSourceChange, readOnly, showToast }) {
  const workspace = document.querySelector("#document-workspace");
  const input = document.querySelector("#document-input");
  const title = document.querySelector("#document-title");
  const status = document.querySelector("#document-status");
  const reader = document.querySelector("#document-reader");
  const content = document.querySelector("#document-content");
  const index = document.querySelector("#document-index");
  const canvas = document.querySelector("#document-page-image");
  const scanHint = document.querySelector("#document-scan-hint");
  const documentFrame = document.querySelector("#document-frame");
  let source = null;
  let page = 0;
  let hovering = null;
  let scanPoint = null;
  let selected = null;
  let pageBlocks = [];
  let scanImage = "";
  let busy = false;

  function displayPage() {
    if (readOnly || workspace.hidden || !source) return;
    const scene = {
      kind: scanImage ? "slide" : "document-page",
      label: source.count > 1 ? `${source.title} · Page ${page + 1}` : source.title,
      sourceId: source.id,
      pageIndex: page,
      pageCount: source.count
    };
    if (scanImage) {
      scene.image = scanImage;
      scene.x = selected?.x;
      scene.y = selected?.y;
    } else {
      let size = 0;
      const anchor = selected?.blockIndex || 0;
      scene.blocks = [];
      for (let index = Math.max(0, anchor - 120); index < pageBlocks.length; index++) {
        const { text, level } = pageBlocks[index];
        const displayText = text.slice(0, 18000);
        size += displayText.length + 64;
        if (size > 450000 && index > anchor) break;
        scene.blocks.push({ index, text: displayText, level });
        if (size > 450000 && index < anchor) {
          scene.blocks = [];
          size = 0;
        }
      }
      scene.highlight = selected ? { index: selected.blockIndex, excerpt: selected.excerpt } : null;
    }
    try {
      localStorage.setItem(highlightStorageKey(roomId), JSON.stringify(scene));
    } catch {
      showToast("The screen-share tab could not receive the document page.");
    }
  }

  function addIndexItem(label, handler, current = false) {
    const item = document.createElement("li");
    const link = document.createElement("button");
    link.type = "button";
    link.textContent = label;
    if (current) link.setAttribute("aria-current", "page");
    link.addEventListener("click", handler);
    item.append(link);
    index.append(item);
  }

  async function display(documentSource, pageIndex) {
    const text = await documentSource.read(pageIndex);
    const rasterPage = !text.length && documentSource.render;
    if (rasterPage) await documentSource.render(pageIndex, canvas);
    const previous = source;
    source = documentSource;
    page = pageIndex;
    pageBlocks = text;
    scanImage = rasterPage ? canvas.toDataURL("image/jpeg", 0.77) : "";
    selected = hovering = scanPoint = null;
    leaveCue?.();
    title.textContent = documentSource.title;
    canvas.hidden = !rasterPage;
    scanHint.hidden = !rasterPage;
    content.hidden = Boolean(rasterPage);
    const blocks = document.createDocumentFragment();
    text.forEach(({ text: passage, level }, blockIndex) => {
      const element = document.createElement(level > 0 ? `h${Math.min(Math.max(level, 2), 6)}` : "p");
      element.dataset.docBlock = blockIndex;
      element.textContent = passage;
      element.tabIndex = -1;
      blocks.append(element);
    });
    content.replaceChildren(blocks);
    index.replaceChildren();
    if (documentSource.count > 1 || rasterPage) {
      for (let position = 0; position < documentSource.count; position++) {
        addIndexItem(`Page ${position + 1}`, () => goTo(position), position === pageIndex);
      }
    }
    content.querySelectorAll("h2,h3,h4,h5,h6").forEach((heading) => {
      addIndexItem(heading.textContent, () => {
        heading.scrollIntoView({ block: "start" });
        heading.focus({ preventScroll: true });
      });
    });
    index.closest("nav").hidden = !index.childElementCount;
    status.textContent = text.length || rasterPage ? "" : "No selectable text was found in this document.";
    documentFrame.hidden = false;
    reader.scrollTop = 0;
    displayPage();
    if (previous && previous !== documentSource) await previous.dispose?.();
  }

  async function goTo(index) {
    if (!source || busy || index < 0 || index >= source.count) return false;
    if (index === page) return true;
    busy = true;
    try {
      await display(source, index);
      return true;
    } catch (error) {
      status.textContent = error.message;
      return false;
    } finally {
      busy = false;
    }
  }

  async function openFiles(files, id = crypto.randomUUID(), pageIndex = 0) {
    if (files.length !== 1 || busy) return false;
    busy = true;
    if (input) input.disabled = true;
    status.textContent = "Opening document…";
    let documentSource;
    try {
      documentSource = await loadDocument(files[0]);
      documentSource.id = id;
      documentSource.files = files;
      await display(documentSource, Math.min(pageIndex, documentSource.count - 1));
      onSourceChange();
      return true;
    } catch (error) {
      if (documentSource && documentSource !== source) await documentSource.dispose?.();
      status.textContent = error.message || "Beacon could not read this document.";
      return false;
    } finally {
      if (input) input.disabled = false;
      busy = false;
    }
  }

  input?.addEventListener("change", () => {
    const files = [...input.files];
    input.value = "";
    openFiles(files);
  });

  function positionAt(event) {
    const bounds = canvas.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width)),
      y: Math.max(0, Math.min(1, (event.clientY - bounds.top) / bounds.height))
    };
  }

  function currentPassage(element, point) {
    const selection = window.getSelection();
    const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
    if (range && !range.collapsed && content.contains(range.startContainer) && content.contains(range.endContainer)) {
      const node = range.startContainer;
      const start = (node instanceof Element ? node : node.parentElement)?.closest("[data-doc-block]");
      if (start && (!element || range.intersectsNode(element))) {
        const text = range.toString().trim();
        if (text) return { element: start, excerpt: text };
      }
    }
    if (element) return { element, excerpt: element.textContent };
    return point ? { point, excerpt: `Highlighted area on page ${page + 1}` } : null;
  }

  function showPassage(reference, focus = false) {
    content.querySelector(".doc-passage-active")?.classList.remove("doc-passage-active");
    const priorMark = content.querySelector(".exact-passage");
    if (priorMark) {
      const parent = priorMark.parentNode;
      priorMark.replaceWith(priorMark.textContent);
      parent.normalize();
    }
    const passage = Number.isInteger(reference.blockIndex)
      ? content.querySelector(`[data-doc-block="${reference.blockIndex}"]`) : canvas;
    if (!passage) return false;
    if (passage !== canvas && reference.excerpt) {
      const text = passage.textContent;
      const start = text.indexOf(reference.excerpt);
      if (start >= 0 && reference.excerpt.length < text.length) {
        const mark = document.createElement("mark");
        mark.className = "exact-passage";
        mark.textContent = reference.excerpt;
        passage.replaceChildren(text.slice(0, start), mark, text.slice(start + reference.excerpt.length));
      }
    }
    passage.classList.add("doc-passage-active");
    if (focus) {
      passage.scrollIntoView({ block: "center" });
      passage.focus({ preventScroll: true });
    }
    return true;
  }

  function placeCue(passage) {
    if (readOnly || !passage || !source || busy || workspace.hidden) return false;
    const reference = {
      kind: "document",
      targetId: `document-${crypto.randomUUID()}`,
      sourceId: source.id,
      pageIndex: page,
      label: source.count > 1 ? `${source.title} · Page ${page + 1}` : source.title,
      excerpt: passage.excerpt.replace(/\s+/g, " ").trim().slice(0, 600)
    };
    if (passage.element) reference.blockIndex = Number(passage.element.dataset.docBlock);
    if (passage.point) {
      reference.x = passage.point.x;
      reference.y = passage.point.y;
      reference.snapshot = slideScreenshot(canvas, passage.point);
    }
    selected = reference;
    showPassage(reference);
    selectCue(reference);
    displayPage();
    return true;
  }

  reader.addEventListener("pointermove", (event) => {
    if (readOnly) return;
    hovering = event.target.closest("[data-doc-block]");
    scanPoint = event.target === canvas ? positionAt(event) : null;
  });
  reader.addEventListener("pointerleave", () => {
    hovering = scanPoint = null;
  });
  reader.addEventListener("contextmenu", (event) => {
    if (readOnly || busy) return;
    const target = event.target.closest("[data-doc-block]");
    const point = event.target === canvas ? positionAt(event) : null;
    const passage = currentPassage(target, point);
    if (!passage) return;
    const action = selected && cueAction(selected.targetId);
    const isCurrent = action === "Stop cue" ||
      (action === "Review cue" && selected.blockIndex === Number(target?.dataset.docBlock));
    event.preventDefault();
    showMenu(target || canvas, event.clientX, event.clientY, {
      action: isCurrent ? action : "Start cue",
      select: isCurrent ? () => true : () => placeCue(passage)
    });
  });

  return {
    get source() { return source; },
    get pageIndex() { return page; },
    openFiles,
    goTo,
    show: displayPage,
    clearHighlight() {
      selected = null;
      content.querySelector(".doc-passage-active")?.classList.remove("doc-passage-active");
      const mark = content.querySelector(".exact-passage");
      if (mark) mark.replaceWith(mark.textContent);
      displayPage();
    },
    placeProjectedCue(position) {
      if (workspace.hidden || position?.sourceId !== source?.id || position?.pageIndex !== page) return false;
      if (scanImage && normalizedPoint(position)) return placeCue(currentPassage(null, position));
      if (!Number.isInteger(position.blockIndex) || !pageBlocks[position.blockIndex]) return false;
      const element = content.querySelector(`[data-doc-block="${position.blockIndex}"]`);
      const text = pageBlocks[position.blockIndex].text.replace(/\s+/g, " ").trim();
      const excerpt = typeof position.excerpt === "string" ? position.excerpt.replace(/\s+/g, " ").trim() : "";
      return element && placeCue({ element, excerpt: excerpt && text.includes(excerpt) ? excerpt : text });
    },
    captureAtCursor() {
      if (workspace.hidden) return null;
      const passage = currentPassage(hovering, scanPoint);
      const currentSource = source;
      const currentPage = page;
      return () => source === currentSource && page === currentPage && placeCue(passage);
    },
    async reopen(reference, { focus = true } = {}) {
      if (source?.id !== reference.sourceId) return false;
      if (reference.pageIndex !== page && !await goTo(reference.pageIndex)) return false;
      if (!showPassage(reference, focus)) return false;
      if (!readOnly) {
        selected = reference;
        selectCue(reference);
        displayPage();
      }
      return true;
    }
  };
}
