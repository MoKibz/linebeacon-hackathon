const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { materialRequest } = require("./materials");
const { currentPresentation, presentationRequest, closePresentations } = require("./presentation-stream");
const { transcriptionRequest } = require("./whisper");
const { createAIService } = require("./services/ai");
const { readAIConfig } = require("./services/ai/config");
const { createAccess, sameOrigin } = require("./services/ai/access");
const { guideRequest } = require("./services/ai/http");
const { createSupabasePilot } = require("./services/supabase-pilot");

const publicDirectory = path.join(__dirname, "public");
const vendorDirectories = {
  "/vendor/pdf/": path.join(__dirname, "node_modules", "pdfjs-dist"),
  "/vendor/pptx/": path.join(__dirname, "node_modules", "pptx-browser", "src"),
  "/vendor/whisper/": path.join(__dirname, "dist", "vendor", "whisper")
};
const rooms = new Map();
const cueWriterId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const contentTypes = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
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
    let size = 0;
    let chunks = [];
    const tooLarge = () => Object.assign(new Error("Request body is too large."), { status: 413 });
    if (Number(request.headers["content-length"]) > maxSize) {
      request.resume();
      reject(tooLarge());
      return;
    }
    request.on("data", (chunk) => {
      if (!chunks) return;
      size += chunk.length;
      if (size > maxSize) {
        chunks = null;
        reject(tooLarge());
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => {
      if (!chunks) return;
      try {
        resolve(JSON.parse(Buffer.concat(chunks, size).toString("utf8")));
      } catch {
        reject(new Error("Request body must be valid JSON."));
      }
    });
    request.once("aborted", () => reject(new Error("Request interrupted.")));
    request.on("error", reject);
  });
}

function summarise(text) {
  const cleaned = text.trim().replace(/\s+/g, " ");
  const sentences = cleaned.match(/[^.!?]+[.!?]?/g) || [cleaned];
  const summary = sentences.slice(0, 2).join(" ").trim();
  return summary.length > 240 ? `${summary.slice(0, 237).trimEnd()}...` : summary;
}

async function handleRequest(request, response, { ai, access, config, closing, supabase }) {
  const requestUrl = new URL(request.url, "http://localhost");
  const endpoint = requestUrl.pathname;
  if (request.method === "GET" && ["/healthz", "/readyz"].includes(endpoint)) {
    return sendJson(response, closing ? 503 : 200, { status: closing ? "stopping" : "ok" });
  }
  if (supabase && endpoint.startsWith("/api/")) {
    return supabase(request, response, requestUrl, { ai, config, sendJson, readJson });
  }
  if (endpoint === "/api/session" && request.method === "GET") {
    return sendJson(response, 200, { mode: "existing" });
  }
  const principal = endpoint.startsWith("/api/") ? access.principal(request) : null;
  function denied(status = principal ? 403 : 401) {
    request.resume();
    return sendJson(response, status, { error: status === 401 ? "Sign in to access this lesson." : "This request is not permitted." });
  }
  if (endpoint.startsWith("/api/") && config.gateway && !principal) return denied();
  if (endpoint.startsWith("/api/") && !["GET", "HEAD"].includes(request.method) &&
      !sameOrigin(request, config.gateway)) return denied(403);

  if (requestUrl.pathname === "/api/transcribe") {
    return transcriptionRequest(request, response, sendJson);
  }
  if (endpoint === "/api/ai/usage" && request.method === "GET") {
    return principal?.admin ? sendJson(response, 200, ai.usage()) : denied();
  }
  const queryRoom = (requestUrl.searchParams.get("room") || "lab-101").slice(0, 80);
  if (endpoint === "/api/guide" && request.method === "GET") {
    const permission = access.forRoom(principal, queryRoom);
    return permission ? sendJson(response, 200, ai.status(queryRoom, permission)) : denied();
  }
  if (endpoint === "/api/guide" && request.method === "POST") {
    return guideRequest(request, response, { principal, access, ai, config, denied, readJson, sendJson, lessonFor });
  }
  if (["/api/materials", "/api/material-file", "/api/presentation"].includes(endpoint) &&
      !access.forRoom(principal, queryRoom, request.method === "POST")) return denied();
  if (["/api/materials", "/api/material-file"].includes(requestUrl.pathname)) {
    return materialRequest(request, response, requestUrl, sendJson);
  }
  if (requestUrl.pathname === "/api/presentation") {
    return presentationRequest(request, response, requestUrl, readJson, sendJson);
  }

  if (requestUrl.pathname === "/api/cues" && request.method === "GET") {
    if (!access.forRoom(principal, queryRoom)) return denied();
    const room = getRoom(queryRoom);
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
      if (!access.forRoom(principal, roomId, true)) return denied();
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
}

function createBeaconServer(config, options) {
  const ai = createAIService(config, options);
  const access = createAccess(config);
  const supabase = config.supabase && createSupabasePilot(config.supabase, options?.supabaseRequest);
  let closing = false;
  const server = http.createServer(async (request, response) => {
    try {
      await handleRequest(request, response, { ai, access, config, closing, supabase });
    } catch {
      if (!response.headersSent && !response.destroyed) sendJson(response, 500, { error: "Beacon could not complete the request." });
      else if (!response.writableEnded) response.destroy();
    }
  });
  server.shutdown = () => {
    if (closing) return;
    closing = true;
    ai.close();
    closePresentations();
    server.close();
    setTimeout(() => server.closeAllConnections(), 5000).unref();
  };
  server.on("close", ai.close);
  return server;
}

function lessonFor(room) {
  const state = rooms.get(room) || (room === "coding-demo" ? getRoom(room) : null);
  const cues = state ? Array.from(state.cues.values(), ({ cue }) => cue) : [];
  const revision = state?.revision || 1;
  const { scene, revision: materialRevision } = currentPresentation(room);
  return {
    cues, revision, scene, materialRevision,
    isCurrent: () => (rooms.get(room)?.revision || 1) === revision && currentPresentation(room).revision === materialRevision
  };
}

if (require.main === module) {
  try {
    const config = readAIConfig(process.env);
    const port = Number(process.env.PORT ?? 3000);
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("Invalid server configuration: PORT");
    const server = createBeaconServer(config);
    process.once("SIGTERM", server.shutdown);
    process.once("SIGINT", server.shutdown);
    server.listen(port, process.env.BEACON_HOST, () => {
      console.log("LineBeacon is ready at http://localhost:" + server.address().port);
    });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { createBeaconServer };
