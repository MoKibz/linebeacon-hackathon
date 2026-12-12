const { test } = require("node:test");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { createBeaconServer } = require("../server");
const { readAIConfig } = require("../services/ai/config");

test("a member can follow the lecturer’s current slide through the hosted classroom API", async (t) => {
  const room = "coding-demo";
  const writer = "89c5a857-13b9-4487-8c8d-07fe93bed0c6";
  const revision = "30aa73ad-24b0-4c37-9832-37beccb51914";
  const slide = {
    sourceId: "014f46ff-3994-442b-99db-70fbde02770d", pageIndex: 0, pageCount: 2,
    label: "Example · Slide 1", image: "data:image/jpeg;base64,/9j/2Q=="
  };
  let published = null;
  const server = createBeaconServer(readAIConfig({
    BEACON_ACCESS_MODE: "supabase", SUPABASE_URL: "https://fixture.invalid",
    SUPABASE_PUBLISHABLE_KEY: "sb_publishable_fixture"
  }), {
    supabaseRequest: async (url, { method, body, headers }) => {
      assert.equal(method, "POST");
      const params = JSON.parse(body);
      const role = headers.Authorization.split(".")[1];
      if (params.p_room !== room || role === "outsider") {
        return Response.json({ code: "42501" }, { status: 403 });
      }
      if (url.pathname.endsWith("/read_classroom_slide")) {
        assert.equal(typeof params.p_room, "string");
        return Response.json(!published ? { revision: null, slide: null } :
          params.p_since === revision ? { revision } : { revision, slide: published });
      }
      assert.equal(url.pathname, "/rest/v1/rpc/publish_classroom_slide");
      if (role !== "lecturer") return Response.json({ code: "42501" }, { status: 403 });
      assert.equal(params.p_writer, writer);
      published = params.p_stop ? null : params.p_slide || published;
      return Response.json(true);
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.shutdown());
  const base = "http://127.0.0.1:" + server.address().port + "/api/presentation?room=" + room;
  const headers = (role) => ({ "Content-Type": "application/json", Cookie: "beacon_session=fixture." + role + ".token" });
  const send = (role, update, url = base) => fetch(url, { method: "POST", headers: headers(role),
    body: JSON.stringify({ writer, ...update }) });
  assert.equal((await fetch(base)).status, 401);
  assert.equal((await fetch(base, { headers: headers("outsider") })).status, 403);
  assert.equal((await send("student", { slide })).status, 403);
  assert.equal((await send("lecturer", { slide }, base.replace(room, "outside-room"))).status, 403);
  assert.equal((await send("lecturer", { slide: { ...slide, image: "https://fixture.invalid/not-a-frame.jpg" } })).status, 400);
  assert.equal((await send("lecturer", { slide })).status, 204);
  const student = await fetch(base, { headers: headers("student") });
  assert.equal(student.headers.get("cache-control"), "no-store");
  assert.deepEqual(await student.json(), { revision, slide: { ...slide, text: "" } });
  assert.deepEqual(await fetch(base + "&since=" + revision, { headers: headers("student") }).then((r) => r.json()), { revision });
  assert.equal((await send("lecturer", { ended: true })).status, 204);
  assert.deepEqual(await fetch(base, { headers: headers("student") }).then((r) => r.json()), { revision: null, slide: null });
});
