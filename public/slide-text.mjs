const clamp = (value) => Math.min(1, Math.max(0, value));

export function slideTextPosition(text, clientRects, page) {
  const excerpt = text.replace(/\s+/g, " ").trim().slice(0, 600);
  if (!excerpt || !page.width || !page.height) return null;
  const rects = Array.from(clientRects).flatMap((rect) => {
    const left = clamp((rect.left - page.left) / page.width);
    const right = clamp((rect.right - page.left) / page.width);
    const top = clamp((rect.top - page.top) / page.height);
    const bottom = clamp((rect.bottom - page.top) / page.height);
    return right > left && bottom > top ? [{ x: left, y: top, width: right - left, height: bottom - top }] : [];
  }).slice(0, 80);
  if (!rects.length) return null;
  const r = rects[0];
  return { excerpt, rects, x: r.x + r.width / 2, y: r.y + r.height / 2 };
}

export function selectedSlideText(layer, surface) {
  if (layer.hidden) return null;
  const selection = window.getSelection();
  if (!selection?.rangeCount || selection.isCollapsed) return null;
  const range = selection.getRangeAt(0);
  if (!layer.contains(range.startContainer) || !layer.contains(range.endContainer)) return null;
  return slideTextPosition(selection.toString(), range.getClientRects(), surface.getBoundingClientRect());
}

export function pdfGuideAnchors(runs, page) {
  const boxes = runs.flatMap(({ text, rect }) => {
    const position = slideTextPosition(text, [rect], page);
    return position ? [{ text: position.excerpt, ...position.rects[0], center: position.y }] : [];
  }).sort((a, b) => a.center - b.center);
  const rows = [];
  for (const box of boxes) {
    const row = rows.at(-1);
    if (row && Math.abs(row[0].center - box.center) <= Math.min(row[0].height, box.height) * 0.5) row.push(box);
    else rows.push([box]);
  }
  return rows.slice(0, 160).map((row) => {
    row.sort((a, b) => a.x - b.x);
    const words = row.length > 1 && /^\d{1,4}$/.test(row[0].text) ? row.slice(1) : row;
    const left = words[0].x;
    const right = Math.max(...words.map(({ x, width }) => x + width));
    const text = row.map((word) => word.text).join(" ").slice(0, 500);
    return { text, x: (left + right) / 2, y: words[0].center };
  });
}

export function drawSlideSelection(layer, rects = []) {
  const nodes = document.createDocumentFragment();
  for (const rect of rects) {
    if (!rect || ![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite)) continue;
    const mark = document.createElement("span");
    mark.style.left = `${clamp(rect.x) * 100}%`;
    mark.style.top = `${clamp(rect.y) * 100}%`;
    mark.style.width = `${clamp(rect.width) * 100}%`;
    mark.style.height = `${clamp(rect.height) * 100}%`;
    nodes.append(mark);
  }
  layer.replaceChildren(nodes);
}

export function setupPdfTextLayer(host) {
  let data = null;
  let plane = null;
  let revision = 0;
  function resize() {
    if (!plane || !data || !host.clientWidth || !host.clientHeight) return;
    plane.style.transform = `scale(${host.clientWidth / data.width}, ${host.clientHeight / data.height})`;
  }
  const observer = new ResizeObserver(resize);
  observer.observe(host);

  return async (description) => {
    const current = ++revision;
    host.hidden = true;
    host.replaceChildren();
    data = plane = null;
    if (!description?.content?.items?.some((item) => item.str?.trim())) return;
    try {
      const { TextLayer } = await import("/vendor/pdf/build/pdf.min.mjs");
      if (current !== revision) return;
      data = description;
      plane = document.createElement("div");
      plane.className = "pdf-text-plane";
      plane.style.width = `${data.width}px`;
      plane.style.height = `${data.height}px`;
      const inner = document.createElement("div");
      inner.className = "pdf-text-runs";
      inner.style.width = `${data.viewport.rawDims.pageWidth * data.totalScale}px`;
      inner.style.height = `${data.viewport.rawDims.pageHeight * data.totalScale}px`;
      inner.style.setProperty("--pdf-page-scale", data.totalScale);
      plane.append(inner);
      host.append(plane);
      const layer = new TextLayer({ container: inner, textContentSource: data.content, viewport: data.viewport });
      await layer.render();
      if (current !== revision) return;
      host.hidden = false;
      resize();
    } catch {
      if (current === revision) {
        host.hidden = true;
        host.replaceChildren();
      }
    }
  };
}
