const { test } = require("node:test");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { createBeaconServer } = require("../server");
const { readAIConfig } = require("../services/ai/config");

test("hosted live voice uses the room session and sends only valid incremental audio updates", async (t) => {
  const room = "coding-demo";
  const writer = "89c5a857-13b9-4487-8c8d-07fe93bed0c6";
  const audio = Buffer.alloc(16000).toString("base64");
  let opened = false;
  let missingMigration = false;
  let chunks = [];
  const server = createBeaconServer(readAIConfig({
    BEACON_ACCESS_MODE: "supabase", SUPABASE_URL: "https://fixture.invalid",
    SUPABASE_PUBLISHABLE_KEY: "sb_publishable_fixture"
  }), {
    supabaseRequest: async (url, { method, body, headers }) => {
      assert.equal(method, "POST");
      const params = JSON.parse(body);
      const role = headers.Authorization.split(".")[1];
      if (missingMigration) return Response.json({ code: "PGRST202" }, { status: 404 });
      if (role === "outsider" || params.p_room !== room) return Response.json({ code: "42501" }, { status: 403 });
      if (url.pathname.endsWith("/read_classroom_audio")) {
        return Response.json({ writer: opened ? writer : null,
          chunks: params.p_writer === writer ? chunks.filter((chunk) => chunk.sequence > params.p_after) : chunks });
      }
      assert.equal(url.pathname, "/rest/v1/rpc/publish_classroom_audio");
      assert.equal(params.p_writer, writer);
      if (role !== "lecturer") return Response.json({ code: "42501" }, { status: 403 });
      if (params.p_action === "chunk") {
        if (!opened) return Response.json(false);
        chunks.push({ sequence: params.p_sequence, audio: params.p_audio });
      } else {
        opened = params.p_action === "start";
        if (!opened) chunks = [];
      }
      return Response.json(true);
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.shutdown());
  const base = "http://127.0.0.1:" + server.address().port + "/api/audio?room=" + room;
  const headers = (role) => ({ "Content-Type": "application/json", Cookie: "beacon_session=fixture." + role + ".token" });
  const get = (role, query = "") => fetch(base + query, { headers: headers(role) });
  const send = (role, action, update = {}) => fetch(base, {
    method: "POST", headers: headers(role), body: JSON.stringify({ writer, action, ...update })
  });
  assert.equal((await fetch(base)).status, 401);
  assert.equal((await get("outsider")).status, 403);
  assert.equal((await send("student", "start")).status, 403);
  assert.equal((await send("lecturer", "chunk", { sequence: 0, audio: "invalid" })).status, 400);
  assert.equal((await send("lecturer", "chunk", { sequence: 0, audio })).status, 409);
  assert.equal((await send("lecturer", "start")).status, 204);
  assert.equal((await send("lecturer", "chunk", { sequence: 0, audio })).status, 204);
  const heard = await get("student");
  assert.equal(heard.headers.get("cache-control"), "no-store");
  assert.deepEqual(await heard.json(), { writer, chunks: [{ sequence: 0, audio }] });
  assert.deepEqual(await get("student", "&writer=" + writer + "&after=0").then((r) => r.json()), { writer, chunks: [] });
  assert.equal((await send("lecturer", "stop")).status, 204);
  assert.equal((await send("lecturer", "chunk", { sequence: 1, audio })).status, 409);
  assert.deepEqual(await get("student").then((r) => r.json()), { writer: null, chunks: [] });
  missingMigration = true;
  const response = await send("lecturer", "start");
  assert.equal(response.status, 503);
  assert.equal((await response.json()).code, "audio_setup_required");
});
