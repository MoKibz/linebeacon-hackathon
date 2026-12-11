const rooms = new Map();
const publisherId = /^[a-f0-9-]{36}$/i;
const leaseTime = 65_000;
const maxSceneSize = 3 * 1024 * 1024;
const coordinate = (value) => Number.isFinite(value) && value >= 0 && value <= 1;

function validPosition(point) {
  return point && coordinate(point.x) && coordinate(point.y);
}

function validScene(scene) {
  if (scene === null) return true;
  if (!scene || typeof scene.label !== "string") return false;
  if (scene.kind === "slide") {
    return typeof scene.image === "string" && /^data:image\/jpeg;base64,\/9j\//.test(scene.image) &&
      (scene.guideAnchors === undefined || (Array.isArray(scene.guideAnchors) && scene.guideAnchors.length <= 160 &&
        scene.guideAnchors.every((anchor) => validPosition(anchor) &&
          typeof anchor.text === "string" && anchor.text.length <= 500))) &&
      (scene.rects === undefined || (Array.isArray(scene.rects) && scene.rects.every((rect) =>
        validPosition(rect) && coordinate(rect.width) && coordinate(rect.height))));
  }
  if (scene.kind === "document-page") {
    return Array.isArray(scene.blocks) && scene.blocks.every((block) =>
      block && Number.isSafeInteger(block.index) && typeof block.text === "string");
  }
  return ["code", "table"].includes(scene.kind) && typeof scene.excerpt === "string";
}

function getRoom(id) {
  if (!rooms.has(id)) {
    rooms.set(id, { listeners: new Set(), retired: new Set(), owner: null, scene: null, pointer: null, lease: null, revision: 0 });
  }
  return rooms.get(id);
}

function emit(room, type, data) {
  const event = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const listener of room.listeners) {
    if (listener.writableLength > maxSceneSize) listener.end();
    else listener.write(event);
  }
}

function endPresentation(room) {
  clearTimeout(room.lease);
  room.lease = null;
  room.revision++;
  room.owner = room.scene = room.pointer = null;
  emit(room, "scene", null);
}

async function presentationRequest(request, response, url, readJson, sendJson) {
  const room = getRoom((url.searchParams.get("room") || "lab-101").slice(0, 80));
  if (request.method === "GET") {
    response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform" });
    response.write(`event: scene\ndata: ${JSON.stringify(room.scene)}\n\n`);
    if (room.pointer) response.write(`event: pointer\ndata: ${JSON.stringify(room.pointer)}\n\n`);
    room.listeners.add(response);
    const heartbeat = setInterval(() => response.write(": keep-alive\n\n"), 20_000);
    response.on("close", () => {
      clearInterval(heartbeat);
      room.listeners.delete(response);
    });
    return;
  }
  if (request.method !== "POST") return sendJson(response, 405, { error: "Method not supported." });

  try {
    const update = await readJson(request, maxSceneSize);
    const { writer, scene, pointer, ended } = update;
    if (typeof writer !== "string" || !publisherId.test(writer)) {
      return sendJson(response, 400, { error: "A presentation publisher is required." });
    }
    if (ended === true) {
      room.retired.add(writer);
      if (room.retired.size > 64) room.retired.delete(room.retired.values().next().value);
      if (room.owner === writer) endPresentation(room);
    } else {
      if (room.retired.has(writer) || (room.owner ? room.owner !== writer : scene == null)) {
        return sendJson(response, 409, { error: "The room has no matching active presentation." });
      }
      if (scene !== undefined && !validScene(scene)) {
        return sendJson(response, 400, { error: "Invalid presentation page." });
      }
      if (pointer != null && (!validPosition(pointer) ||
          (pointer.blockIndex !== undefined && !Number.isSafeInteger(pointer.blockIndex)))) {
        return sendJson(response, 400, { error: "Invalid presentation cursor." });
      }
      room.owner = writer;
      if (scene !== undefined) {
        if (JSON.stringify(room.scene) !== JSON.stringify(scene)) room.revision++;
        room.scene = scene;
        room.pointer = null;
        emit(room, "scene", scene);
      }
      if (pointer !== undefined && room.scene) {
        room.pointer = pointer;
        emit(room, "pointer", pointer);
      }
      if (room.lease) room.lease.refresh();
      else room.lease = setTimeout(() => endPresentation(room), leaseTime).unref();
    }
    response.writeHead(204).end();
  } catch (error) {
    if (!response.destroyed) sendJson(response, 400, { error: error.message });
  }
}

function currentPresentation(room) {
  const state = rooms.get(room);
  return { scene: state?.scene || null, revision: state?.revision || 0 };
}

function closePresentations() {
  for (const room of rooms.values()) {
    clearTimeout(room.lease);
    for (const response of room.listeners) response.end();
  }
}

module.exports = { currentPresentation, presentationRequest, closePresentations };
