const Busboy = require("busboy");

const MAX_UPLOAD = 40 * 1024 * 1024;
const MAX_SHARED = 160 * 1024 * 1024;
const SOURCE_ID = /^[a-z0-9-]{16,80}$/i;
const DOCUMENT = /\.(?:pdf|docx|odt|txt|md|csv)$/i;
const PRESENTATION = /\.(?:pdf|pptx|png|jpe?g|webp)$/i;
const sources = new Map();
let sharedBytes = 0;

function readSourceFiles(request, mode) {
  return new Promise((resolve, reject) => {
    const form = Busboy({
      headers: request.headers,
      defParamCharset: "utf8",
      limits: { fileSize: MAX_UPLOAD + 1, files: 60, fields: 0 }
    });
    const files = [];
    const accepted = mode === "document" ? DOCUMENT : PRESENTATION;
    let size = 0;
    let problem;
    const rejectUpload = (message) => {
      problem ||= message;
    };
    form.on("file", (field, stream, { filename }) => {
      const name = (filename || "").replace(/[\x00-\x1f\x7f]/g, "").trim().slice(0, 240);
      if (field !== "files" || !accepted.test(name)) {
        rejectUpload("Choose a supported file for this view.");
        stream.resume();
        return;
      }
      const chunks = [];
      const file = { name, size: 0, bytes: null };
      files.push(file);
      stream.on("data", (chunk) => {
        size += chunk.length;
        if (size > MAX_UPLOAD) rejectUpload("Choose source files totaling 40 MB or less.");
        if (problem) return;
        file.size += chunk.length;
        chunks.push(chunk);
      });
      stream.on("limit", () => rejectUpload("Choose source files totaling 40 MB or less."));
      stream.on("end", () => {
        if (!problem) file.bytes = Buffer.concat(chunks, file.size);
      });
      stream.on("error", reject);
    });
    form.on("filesLimit", () => rejectUpload("Share up to 60 source files at a time."));
    form.on("fieldsLimit", () => rejectUpload("Unexpected upload field."));
    form.on("error", reject);
    request.on("aborted", () => {
      form.destroy();
      reject(new Error("Upload was interrupted."));
    });
    request.on("error", reject);
    form.on("close", () => {
      if (!files.length || files.some((file) => !file.size)) rejectUpload("Add a non-empty source file.");
      const allImages = files.every((file) => /\.(?:png|jpe?g|webp)$/i.test(file.name));
      if (files.length > 1 && (mode === "document" || !allImages)) {
        rejectUpload("Share one document or presentation, or a group of images.");
      }
      if (problem) reject(new Error(problem));
      else resolve({ files, size });
    });
    request.pipe(form);
  });
}

function describe(source, room) {
  const { id, mode, name, files } = source;
  return {
    id, mode, name,
    files: files.map(({ name, size }, index) => ({
      name, size, url: `/api/material-file?${new URLSearchParams({ room, id, index })}`
    }))
  };
}

async function materialRequest(request, response, url, sendJson) {
  const room = (url.searchParams.get("room") || "lab-101").slice(0, 80);
  const id = url.searchParams.get("id");
  const roomSources = sources.get(room);
  if (request.method === "GET" && url.pathname === "/api/material-file") {
    const index = url.searchParams.get("index");
    const file = /^\d+$/.test(index || "") && roomSources?.get(id)?.files[Number(index)];
    if (!file) return sendJson(response, 404, { error: "Source file unavailable." });
    response.writeHead(200, {
      "Content-Type": "application/octet-stream",
      "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(file.name).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16)}`)}`,
      "Content-Length": file.size,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-store"
    });
    return response.end(file.bytes);
  }
  if (request.method === "GET" && url.pathname === "/api/materials") {
    return sendJson(response, 200, { materials: [...(roomSources?.values() || [])].map((item) => describe(item, room)) });
  }
  if (request.method !== "POST" || url.pathname !== "/api/materials") {
    return sendJson(response, 405, { error: "Unsupported source request." });
  }
  const mode = url.searchParams.get("mode");
  if (!SOURCE_ID.test(id || "") || !["slides", "document"].includes(mode)) {
    request.resume();
    return sendJson(response, 400, { error: "Choose a source to share." });
  }
  const existing = roomSources?.get(id);
  if (existing) {
    request.resume();
    return sendJson(response, 200, { material: describe(existing, room) });
  }
  try {
    const { files, size } = await readSourceFiles(request, mode);
    if (!sources.has(room)) sources.set(room, new Map());
    const currentRoom = sources.get(room);
    if (currentRoom.has(id)) return sendJson(response, 200, { material: describe(currentRoom.get(id), room) });
    if (sharedBytes + size > MAX_SHARED) {
      return sendJson(response, 507, { error: "The running Beacon session has reached its source storage limit." });
    }
    const source = { id, mode, name: files.length === 1 ? files[0].name : `Image set (${files.length})`, files };
    currentRoom.set(id, source);
    sharedBytes += size;
    return sendJson(response, 201, { material: describe(source, room) });
  } catch (error) {
    request.resume();
    if (!response.destroyed) return sendJson(response, 400, { error: error.message || "Could not share the source." });
  }
}

module.exports = { materialRequest };
