function isLocal(url) {
  return url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
}

export function resolveLocalRedirect(href, config) {
  const url = new URL(href);
  if (!isLocal(url) || !Array.isArray(config?.legacyPorts) ||
      !config.legacyPorts.includes(Number(url.port)) || !URL.canParse(config.origin)) return null;
  const active = new URL(config.origin);
  if (!isLocal(active) || active.origin === url.origin) return null;
  active.pathname = url.pathname;
  active.search = url.search;
  active.hash = url.hash;
  return active.href;
}

export function isHomepage(page) {
  const params = page.searchParams;
  return !params.has("room") && !params.has("view") && !["classroom", "signin"].includes(params.get("entry"));
}

if (typeof window !== "undefined") {
  const page = new URL(window.location.href);
  let redirect;
  if (isLocal(page)) {
    try {
      const response = await fetch("/beacon-local.json", { cache: "no-store" });
      if (response.ok) redirect = resolveLocalRedirect(page.href, await response.json());
    } catch {
      // The workspace's local routing file is optional when running a standalone instance.
    }
  }
  if (redirect) {
    window.location.replace(redirect);
  } else if (page.pathname === "/present.html") {
    await import("./present.mjs");
  } else if (isHomepage(page)) {
    document.querySelector(".room-indicator").hidden = true;
    document.querySelector("#homepage-preview-slot").replaceWith(document.querySelector(".onboarding-preview"));
    document.querySelector("#homepage").hidden = false;
  } else {
    const { openClassroomSession } = await import("./classroom-session.mjs");
    if (await openClassroomSession(page)) await import("./app.js");
  }
}
