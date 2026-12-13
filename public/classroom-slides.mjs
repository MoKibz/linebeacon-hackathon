const presentationUrl = (room) => "/api/presentation?" + new URLSearchParams({ room });

export function setupClassroomSlideShare(room) {
  const button = document.querySelector("#share-live-slides");
  const status = document.querySelector("#slide-share-status");
  const endpoint = presentationUrl(room);
  let writer;
  let slide;
  let sent;
  let busy = false;
  let lastSent = 0;
  let retryAt = 0;

  function updateControls() {
    button.disabled = busy || (!writer && !slide);
    button.textContent = writer ? "Stop sharing slides" : "Share slides live";
    button.setAttribute("aria-pressed", String(Boolean(writer && sent)));
  }

  function announce(message) {
    if (status.textContent !== message) status.textContent = message;
  }

  async function send(update) {
    return fetch(endpoint, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ writer, ...update }),
      signal: AbortSignal.timeout(12000)
    });
  }

  async function flush() {
    if (!writer || busy || retryAt > Date.now() || (sent === slide && Date.now() - lastSent < 15000)) return;
    const next = slide;
    busy = true;
    updateControls();
    try {
      const heartbeat = sent === next;
      let response = await send(heartbeat ? {} : { slide: next });
      if (response.status === 409 && heartbeat) response = await send({ slide: next });
      if (!response.ok) {
        if ([401, 403, 409].includes(response.status)) writer = sent = null;
        throw new Error((await response.json()).error || "Could not share this slide.");
      }
      sent = next;
      lastSent = Date.now();
      announce("Live · slide " + (next.pageIndex + 1) + " of " + next.pageCount);
    } catch (error) {
      if (!sent) writer = null;
      retryAt = Date.now() + 3000;
      announce(error.message || "Could not share this slide.");
    } finally {
      busy = false;
      updateControls();
      if (writer && next !== slide) void flush();
    }
  }

  button.addEventListener("click", async () => {
    if (busy) return;
    if (!writer) {
      if (!slide) return;
      writer = crypto.randomUUID();
      sent = null;
      retryAt = 0;
      announce("Starting live slides…");
      await flush();
      return;
    }
    busy = true;
    updateControls();
    try {
      const response = await send({ ended: true });
      if (!response.ok && ![401, 403].includes(response.status)) throw new Error();
      writer = sent = null;
      announce("Slide sharing stopped.");
    } catch {
      announce("Could not stop sharing. Try again.");
    } finally {
      busy = false;
      updateControls();
    }
  });

  const timer = window.setInterval(flush, 1200);
  window.addEventListener("pagehide", (event) => {
    if (writer) {
      navigator.sendBeacon(endpoint, new Blob([JSON.stringify({ writer, ended: true })], { type: "application/json" }));
      writer = sent = null;
    }
    if (!event.persisted) window.clearInterval(timer);
    updateControls();
  });

  button.hidden = false;
  status.hidden = false;
  updateControls();
  return (frame) => {
    if (slide?.sourceId === frame.sourceId && slide.pageIndex === frame.pageIndex) return;
    const { image, label, sourceId, pageIndex, pageCount, pdfText } = frame;
    const text = (pdfText?.content?.items || []).flatMap((item) =>
      typeof item.str === "string" ? [item.str + (item.hasEOL ? "\n" : " ")] : []
    ).join("").trim().slice(0, 6000);
    slide = { image, label, sourceId, pageIndex, pageCount, text };
    updateControls();
    if (writer) void flush();
    else announce("Slides are ready to share.");
  };
}

export function watchClassroomSlides(room) {
  const panel = document.querySelector("#student-presentation");
  const picture = document.querySelector("#classroom-live-slide");
  const image = document.querySelector("#classroom-live-slide-image");
  const caption = document.querySelector("#classroom-live-slide-caption");
  const transcript = document.querySelector("#classroom-live-slide-text");
  const text = transcript.querySelector("p");
  const endpoint = presentationUrl(room);
  let revision;
  let polling = false;
  let stopped = false;
  let errors = 0;

  function show(slide) {
    panel.hidden = picture.hidden = !slide;
    if (!slide) {
      delete picture.dataset.sourceId;
      delete picture.dataset.pageIndex;
      image.removeAttribute("src");
      image.alt = "";
      text.textContent = "";
      return;
    }
    picture.dataset.sourceId = slide.sourceId;
    picture.dataset.pageIndex = String(slide.pageIndex);
    image.alt = slide.label;
    image.src = slide.image;
    caption.textContent = slide.label + " of " + slide.pageCount;
    text.textContent = slide.text || "";
    transcript.hidden = !slide.text;
  }

  async function refresh() {
    if (polling || stopped || document.hidden) return;
    polling = true;
    try {
      const query = revision ? "&since=" + encodeURIComponent(revision) : "";
      const response = await fetch(endpoint + query, { cache: "no-store", signal: AbortSignal.timeout(8000) });
      if ([401, 403].includes(response.status)) {
        stopped = true;
        show(null);
        return;
      }
      const payload = await response.json();
      if (!response.ok) {
        if (payload.code === "slides_setup_required") {
          stopped = true;
          show(null);
          return;
        }
        throw new Error();
      }
      errors = 0;
      revision = payload.revision;
      if (Object.hasOwn(payload, "slide")) show(payload.slide);
    } catch {
      if (++errors >= 3) {
        revision = null;
        show(null);
      }
    } finally {
      polling = false;
    }
  }

  document.querySelector("#student-presentation-title").textContent = "Live slides";
  document.querySelector(".student-screen").hidden = true;
  const timer = window.setInterval(() => {
    if (stopped) window.clearInterval(timer);
    else void refresh();
  }, 1800);
  document.addEventListener("visibilitychange", refresh);
  void refresh();
}
