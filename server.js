const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { materialRequest } = require("./materials");
const { currentPresentation, presentationRequest } = require("./presentation-stream");
const { transcriptionRequest } = require("./whisper");
const { GeminiGuideError, planGeminiGuide } = require("./gemini-guide");

const port = Number(process.env.PORT ?? 3000);
const host = process.env.BEACON_HOST;
const publicDirectory = path.join(__dirname, "public");
const vendorDirectories = {
  "/vendor/pdf/": path.join(__dirname, "node_modules", "pdfjs-dist"),
  "/vendor/pptx/": path.join(__dirname, "node_modules", "pptx-browser", "src")
};
const rooms = new Map();
const cueWriterId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const contentTypes = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".wasm": "application/wasm",
  ".ttf": "font/ttf",
  ".otf": "font/otf"
};

function seedRoom() {
  const now = Date.now();
  return [
    {
      id: randomUUID(),
      createdAt: new Date(now - 60_000).toISOString(),
      reference: {
        targetId: "code-line-8",
        label: "Search.java, line 8",
        kind: "code",
        excerpt: "return results.subList(0, results.size() - 1);"
      },
      text: "Subtracting one from the size excludes the final result. Use the full size here so the last matching item is included."
    },
    {
      id: randomUUID(),
      createdAt: new Date(now - 30_000).toISOString(),
      reference: {
        targetId: "table-cell-trial-b-completion",
        label: "Results table, Trial B · Completion",
        kind: "table",
        excerpt: "Trial B · Completion: 7 / 8"
      },
      text: "Trial B is one item short of full completion. Compare it with Trial A before deciding whether the change improved the result."
    }
  ];
}

function getRoom(roomId) {
  if (!rooms.has(roomId)) {
    const seed = roomId === "coding-demo" ? seedRoom() : [];
    rooms.set(roomId, {
      cues: new Map(seed.map((cue) => [cue.id, { cue, revision: 1 }])),
      removed: new Map(),
      revision: 1
    });
  }
  return rooms.get(roomId);
}

function sendJson(response, statusCode, value) {
  response.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  });
  response.end(JSON.stringify(value));
}

function readJson(request, maxSize = 384 * 1024) {
  return new Promise((resolve, reject) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk) => {
      if (body === null) return;
      if (body.length + chunk.length > maxSize) {
        reject(new Error("Request body is too large."));
        body = null;
        return;
      }
      body += chunk;
    });
    request.on("end", () => {
      try {
        resolve(JSON.parse(body));
      } catch {
        reject(new Error("Request body must be valid JSON."));
      }
    });
    request.on("error", reject);
  });
}

function summarise(text) {
  const cleaned = text.trim().replace(/\s+/g, " ");
  const sentences = cleaned.match(/[^.!?]+[.!?]?/g) || [cleaned];
  const summary = sentences.slice(0, 2).join(" ").trim();
  return summary.length > 240 ? `${summary.slice(0, 237).trimEnd()}...` : summary;
}

const server = http.createServer(async (request, response) => {
  const requestUrl = new URL(request.url, `http://${request.headers.host || "localhost"}`);

  if (requestUrl.pathname === "/api/transcribe") {
    return transcriptionRequest(request, response, sendJson);
  }
  if (requestUrl.pathname === "/api/guide" && request.method === "GET") {
    return sendJson(response, 200, { gemini: Boolean(process.env.BEACON_GEMINI_API_KEY) });
  }
  if (requestUrl.pathname === "/api/guide" && request.method === "POST") {
    const credential = process.env.BEACON_GEMINI_API_KEY;
    if (!credential) {
      request.resume();
      return sendJson(response, 503, { error: "Gemini is not configured for this Beacon server." });
    }
    let guide;
    try {
      const body = await readJson(request);
      const room = typeof body?.room === "string" ? body.room.slice(0, 80) : "";
      const question = typeof body?.question === "string" ? body.question.trim().slice(0, 500) : "";
      if (!room || !question || !Array.isArray(body.cueIds)) {
        return sendJson(response, 400, { error: "Choose lesson notes and enter a question." });
      }
      const { cues: available } = getRoom(room);
      const cues = [...new Set(body.cueIds.slice(0, 12))].map((id) => available.get(id)?.cue).filter(Boolean);
      const scene = body.includePresentation === true ? currentPresentation(room) : null;
      if (!cues.length && !scene) return sendJson(response, 400, { error: "This room has no shared page or matching notes." });
      guide = await planGeminiGuide(question, cues, credential, fetch, scene);
    } catch (error) {
      if (error instanceof GeminiGuideError) {
        return sendJson(response, 502, { code: error.code, error: error.message });
      }
      return sendJson(response, 502, { error: "Gemini could not prepare this guide." });
    }
    return sendJson(response, 200, { steps: guide });
  }
  if (["/api/materials", "/api/material-file"].includes(requestUrl.pathname)) {
    return materialRequest(request, response, requestUrl, sendJson);
  }
  if (requestUrl.pathname === "/api/presentation") {
    return presentationRequest(request, response, requestUrl, readJson, sendJson);
  }

  if (requestUrl.pathname === "/api/cues" && request.method === "GET") {
    const roomId = (requestUrl.searchParams.get("room") || "lab-101").slice(0, 80);
    const room = getRoom(roomId);
    const since = Number(requestUrl.searchParams.get("since"));
    if (requestUrl.searchParams.has("since")) {
      const reset = !Number.isSafeInteger(since) || since <= 0 || since > room.revision;
      const cues = Array.from(room.cues.values())
        .filter(({ revision }) => reset || revision > since)
        .map(({ cue }) => cue);
      const removed = reset ? [] : Array.from(room.removed)
        .filter(([, revision]) => revision > since)
        .map(([id]) => id);
      return sendJson(response, 200, { cues, removed, reset, revision: room.revision });
    }
    const cues = Array.from(room.cues.values(), ({ cue }) => cue);
    const after = requestUrl.searchParams.get("after");
    const lastSeen = after ? cues.findIndex((cue) => cue.id === after) : -1;
    return sendJson(response, 200, { cues: cues.slice(lastSeen + 1) });
  }

  if (requestUrl.pathname === "/api/cues" && ["POST", "PUT", "DELETE"].includes(request.method)) {
    try {
      const body = await readJson(request);
      const roomId = typeof body.room === "string" ? body.room.slice(0, 80) : "lab-101";
      const room = getRoom(roomId);
      const creating = request.method === "POST";
      const id = creating ? randomUUID() : body.id;
      if (!creating && (typeof id !== "string" || !cueWriterId.test(id) ||
          typeof body.writer !== "string" || !cueWriterId.test(body.writer))) {
        return sendJson(response, 400, { error: "A cue ID and writer are required." });
      }
      const existing = room.cues.get(id);
      if (existing && existing.writer !== body.writer) {
        return sendJson(response, 403, { error: "This cue belongs to another lecturer session." });
      }
      if (request.method === "DELETE") {
        if (existing) {
          room.cues.delete(id);
          room.removed.set(id, ++room.revision);
        }
        return sendJson(response, 200, { removed: Boolean(existing) });
      }
      const text = typeof body.text === "string" ? body.text : "";
      const notes = body.notes;
      const reference = body.reference;
      if (!text.trim() || text.length > 4000) {
        return sendJson(response, 400, { error: "Enter an explanation of 1–4000 characters." });
      }
      if (notes !== undefined && (typeof notes !== "string" || notes.length > 12000)) {
        return sendJson(response, 400, { error: "Notes must be text and no longer than 12000 characters." });
      }
      if (
        !reference ||
        typeof reference.targetId !== "string" ||
        typeof reference.label !== "string" ||
        typeof reference.excerpt !== "string"
      ) {
        return sendJson(response, 400, { error: "Select a lesson reference before publishing." });
      }
      if ((reference.kind === "slide" || (reference.kind === "document" && reference.snapshot)) && (
        typeof reference.snapshot !== "string" ||
        reference.snapshot.length > 320000 ||
        !/^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]*={0,2}$/.test(reference.snapshot)
      )) {
        return sendJson(response, 400, { error: "This cue needs a valid slide screenshot." });
      }

      const cue = {
        id,
        createdAt: existing?.cue.createdAt || new Date().toISOString(),
        reference: {
          targetId: reference.targetId.slice(0, 120),
          label: reference.label.slice(0, 160),
          kind: ["table", "slide", "document"].includes(reference.kind) ? reference.kind : "code",
          excerpt: reference.excerpt.slice(0, 600)
        },
        text: notes === undefined ? summarise(text) : text.trim()
      };
      if (["slide", "document"].includes(cue.reference.kind)) {
        if (reference.snapshot) cue.reference.snapshot = reference.snapshot;
        if (typeof reference.sourceId === "string" && /^[a-z0-9-]{16,80}$/i.test(reference.sourceId)) {
          cue.reference.sourceId = reference.sourceId;
        }
        for (const field of ["pageIndex", "blockIndex"]) {
          if (Number.isSafeInteger(reference[field]) && reference[field] >= 0) cue.reference[field] = reference[field];
        }
        for (const field of ["x", "y"]) {
          if (Number.isFinite(reference[field]) && reference[field] >= 0 && reference[field] <= 1) {
            cue.reference[field] = reference[field];
          }
        }
      }
      if (notes?.trim()) cue.notes = notes.trim();
      if (!creating) cue.live = body.live === true;
      if (!existing || JSON.stringify(existing.cue) !== JSON.stringify(cue)) {
        room.cues.set(id, { cue, revision: ++room.revision, writer: creating ? undefined : body.writer });
        room.removed.delete(id);
      }
      return sendJson(response, creating ? 201 : 200, { cue });
    } catch (error) {
      if (!response.destroyed) {
        return sendJson(response, 400, { error: error.message });
      }
    }
  }

  const requestedPath = requestUrl.pathname === "/" ? "/index.html" : requestUrl.pathname;
  const vendorPrefix = Object.keys(vendorDirectories).find((prefix) => requestedPath.startsWith(prefix));
  const directory = vendorPrefix ? vendorDirectories[vendorPrefix] : publicDirectory;
  const relativePath = vendorPrefix ? requestedPath.slice(vendorPrefix.length) : requestedPath.slice(1);
  const filePath = path.resolve(directory, relativePath);
  if (!filePath.startsWith(`${directory}${path.sep}`)) {
    response.writeHead(403);
    return response.end("Forbidden");
  }
  fs.readFile(filePath, (error, content) => {
    if (error) {
      response.writeHead(404);
      return response.end("Not found");
    }
    response.writeHead(200, {
      "Content-Type": contentTypes[path.extname(filePath)] || "application/octet-stream",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; font-src 'self' blob: data:; worker-src 'self' blob:"
    });
    response.end(content);
  });
});

server.listen(port, host, () => {
  console.log(`LineBeacon is ready at http://localhost:${server.address().port}`);
});
