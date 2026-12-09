export function startPresentationPublisher(room, writer) {
  const url = `/api/presentation?${new URLSearchParams({ room })}`;
  let scene = null;
  let pendingScene;
  let pendingPointer;
  let busy = false;
  let stopped = false;
  let shared = false;
  let lastSent = 0;
  let retryAfter = 0;

  async function flush() {
    const now = Date.now();
    if (stopped || busy || now < retryAfter) return;
    let update;
    if (pendingScene !== undefined) {
      update = { scene: pendingScene };
      pendingScene = undefined;
    } else if (shared && pendingPointer !== undefined) {
      update = { pointer: pendingPointer };
      pendingPointer = undefined;
    } else if (shared && now - lastSent >= 15_000) {
      update = {};
    }
    if (!update) return;

    busy = true;
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ writer, ...update })
      });
      if (!response.ok) {
        if (response.status === 409) shared = false;
        throw new Error(`Presentation update failed (${response.status}).`);
      }
      shared = true;
      lastSent = Date.now();
    } catch {
      if (scene || shared) pendingScene = scene;
      retryAfter = Date.now() + 2000;
    } finally {
      busy = false;
    }
  }

  const timer = window.setInterval(flush, 80);
  return {
    show(page) {
      if (!page && !scene && !shared) return;
      if (page) {
        const { pdfText, ...frame } = page;
        scene = frame;
      } else {
        scene = null;
      }
      pendingScene = scene;
      pendingPointer = undefined;
      void flush();
    },
    move(pointer) {
      if (scene) pendingPointer = pointer;
    },
    close() {
      if (stopped) return;
      stopped = true;
      window.clearInterval(timer);
      if (scene || shared || busy) {
        navigator.sendBeacon(url, new Blob([JSON.stringify({ writer, ended: true })], { type: "application/json" }));
      }
    }
  };
}
