const { uuid } = require("./classroom-presentation");

const roomName = /^[a-z0-9-]{1,80}$/;
const audioChunk = /^[A-Za-z0-9+/]{21333}[AQgw]==$/;
const sequenceNumber = (value) => Number.isInteger(value) && value >= 0 && value <= 2_147_483_647;

async function classroomAudio(req, res, url, { api, token, readJson, sendJson, deny }) {
  const room = url.searchParams.get("room") || "";
  if (!token) return deny(401);
  if (!roomName.test(room)) return deny();

  let name = "read_classroom_audio";
  let body = { p_room: room };
  if (req.method === "GET") {
    const writer = url.searchParams.get("writer");
    const after = url.searchParams.get("after");
    if (writer && uuid.test(writer) && after !== null && /^\d{1,10}$/.test(after) && sequenceNumber(Number(after))) {
      body = { ...body, p_writer: writer, p_after: Number(after) };
    }
  } else if (req.method === "POST") {
    if (!/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"] || "")) {
      req.resume();
      return sendJson(res, 415, { error: "Send a JSON audio update." });
    }
    let update;
    try {
      update = await readJson(req, 22_000);
    } catch (error) {
      return sendJson(res, error.status || 400, { error: "Could not read the audio update." });
    }
    const { action, writer, sequence, audio } = update || {};
    if (typeof writer !== "string" || !uuid.test(writer) || !["start", "chunk", "stop"].includes(action) ||
        (action === "chunk" && (!sequenceNumber(sequence) || typeof audio !== "string" || !audioChunk.test(audio))) ||
        (action !== "chunk" && (audio !== undefined || sequence !== undefined))) {
      return sendJson(res, 400, { error: "The microphone update is invalid." });
    }
    name = "publish_classroom_audio";
    body = { ...body, p_writer: writer, p_action: action };
    if (action === "chunk") body = { ...body, p_sequence: sequence, p_audio: audio };
  } else {
    req.resume();
    return sendJson(res, 405, { error: "Method not supported." });
  }

  const result = await api("/rest/v1/rpc/" + name, { token, method: "POST", body });
  if ([401, 403].includes(result.status)) return deny(result.status);
  if (!result.ok) {
    const { code } = await result.json().catch(() => ({}));
    if (code === "PGRST202") return sendJson(res, 503, {
      code: "audio_setup_required", error: "Apply the live audio migration in Supabase to use the classroom microphone."
    });
    return sendJson(res, 503, { error: "Live audio is temporarily unavailable." });
  }
  const payload = await result.json();
  if (req.method === "GET") return sendJson(res, 200, payload);
  if (!payload) return sendJson(res, 409, { error: "The live microphone stopped or another lecturer is using it." });
  res.writeHead(204, { "Cache-Control": "no-store" }).end();
}

module.exports = { classroomAudio };
