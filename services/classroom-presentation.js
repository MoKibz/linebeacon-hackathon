const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const roomName = /^[a-z0-9-]{1,80}$/;
const jpeg = /^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]*={0,2}$/;

function isSlideImage(image, maxLength) {
  return typeof image === "string" && image.length <= maxLength &&
    (image.length - "data:image/jpeg;base64,".length) % 4 === 0 && jpeg.test(image);
}

function slideFrame(value) {
  if (!value || !isSlideImage(value.image, 1_500_000) ||
      typeof value.label !== "string" || !value.label.trim() || typeof value.sourceId !== "string" || !uuid.test(value.sourceId) ||
      !Number.isInteger(value.pageIndex) || value.pageIndex < 0 ||
      !Number.isInteger(value.pageCount) || value.pageCount > 5000 || value.pageCount <= value.pageIndex) return null;
  const { image, label, sourceId, pageIndex, pageCount, text } = value;
  return {
    image, label: label.trim().slice(0, 220), sourceId, pageIndex, pageCount,
    text: typeof text === "string" ? text.slice(0, 6000) : ""
  };
}

async function classroomPresentation(req, res, url, { api, token, readJson, sendJson, deny }) {
  const room = url.searchParams.get("room") || "";
  if (!token) return deny(401);
  if (!roomName.test(room)) return deny();
  let name = "read_classroom_slide";
  let body = { p_room: room };
  if (req.method === "GET") {
    const since = url.searchParams.get("since");
    if (since && uuid.test(since)) body.p_since = since;
  } else if (req.method === "POST") {
    if (!/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"] || "")) {
      req.resume();
      return sendJson(res, 415, { error: "Send a JSON slide update." });
    }
    let update;
    try {
      update = await readJson(req, 1_600_000);
    } catch (error) {
      return sendJson(res, error.status || 400, { error: "Could not read the slide update." });
    }
    const slide = slideFrame(update?.slide);
    if (typeof update?.writer !== "string" || !uuid.test(update.writer) ||
        (update.slide !== undefined && !slide) || (update.ended === true && slide)) {
      return sendJson(res, 400, { error: "The slide frame is invalid or too large." });
    }
    name = "publish_classroom_slide";
    body = { p_room: room, p_writer: update.writer, p_slide: slide, p_stop: update.ended === true };
  } else {
    req.resume();
    return sendJson(res, 405, { error: "Method not supported." });
  }
  const result = await api("/rest/v1/rpc/" + name, { token, method: "POST", body });
  if ([401, 403].includes(result.status)) return deny(result.status);
  if (!result.ok) {
    const { code } = await result.json().catch(() => ({}));
    if (code === "PGRST202") return sendJson(res, 503, {
      code: "slides_setup_required", error: "Apply the live slides migration in Supabase to start sharing."
    });
    return sendJson(res, 503, { error: "Live slides are temporarily unavailable." });
  }
  const payload = await result.json();
  if (req.method === "GET") return sendJson(res, 200, payload);
  if (!payload) return sendJson(res, 409, { error: "The live session expired or another lecturer is sharing." });
  res.writeHead(204, { "Cache-Control": "no-store" }).end();
}

module.exports = { classroomPresentation, isSlideImage, uuid };
