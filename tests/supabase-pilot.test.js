const assert = require("node:assert/strict");
const { once } = require("node:events");
const { test } = require("node:test");
const { createBeaconServer } = require("../server");
const { readAIConfig } = require("../services/ai/config");

const syntheticSettings = {
  BEACON_ACCESS_MODE: "supabase",
  SUPABASE_URL: "https://mock.supabase.co",
  SUPABASE_PUBLISHABLE_KEY: "sb_publishable_synthetic",
  BEACON_AI_EXTERNAL_ALLOWED: "true",
  BEACON_AI_ALLOWED_ROOMS: "coding-demo"
};

test("Supabase pilot validates its connection settings", () => {
  assert.throws(() => readAIConfig({ ...syntheticSettings, SUPABASE_URL: "http://mock.example" }), /SUPABASE_URL/);
  assert.throws(() => readAIConfig({ ...syntheticSettings, SUPABASE_PUBLISHABLE_KEY: "wrong" }), /SUPABASE_PUBLISHABLE_KEY/);
});

test("Supabase student sign-in uses an HttpOnly cookie and returns only authorised database notes", async (t) => {
  const token = "synthetic.user.token";
  const userId = "synthetic-user";
  const note = {
    id: "database-note", created_at: "2026-12-11T12:00:00Z", text: "The end index is exclusive.",
    reference: { targetId: "code-line-8", label: "Test source line 8", kind: "code", excerpt: "return results;" }
  };
  const config = readAIConfig(syntheticSettings);
  const server = createBeaconServer(config, {
    request: () => assert.fail("unexpected Gemini request"),
    supabaseRequest: async (url, { headers, body, method }) => {
      assert.equal(url.origin, syntheticSettings.SUPABASE_URL);
      assert.equal(headers.apikey, syntheticSettings.SUPABASE_PUBLISHABLE_KEY);
      if (url.pathname === "/auth/v1/token") {
        assert.equal(method, "POST");
        assert.equal(url.searchParams.get("grant_type"), "password");
        assert.deepEqual(JSON.parse(body), { email: "test@example.invalid", password: "fixture-password" });
        return Response.json({ access_token: token, refresh_token: "synthetic-refresh", expires_in: 3600 });
      }
      assert.equal(headers.Authorization, "Bearer " + token);
      if (url.pathname === "/auth/v1/user") return Response.json({ id: userId });
      if (url.pathname === "/rest/v1/room_members") {
        assert.equal(url.searchParams.get("user_id"), "eq." + userId);
        return Response.json(url.searchParams.get("room_id") === "eq.coding-demo" ? [{ role: "student" }] : []);
      }
      assert.equal(url.pathname, "/rest/v1/cues");
      assert.equal(url.searchParams.get("room_id"), "eq.coding-demo");
      return Response.json([note]);
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.shutdown());
  const base = "http://127.0.0.1:" + server.address().port;
  const headers = { "Content-Type": "application/json" };
  assert.equal((await fetch(base + "/api/cues?room=coding-demo")).status, 401);
  assert.deepEqual(await fetch(base + "/api/session").then((response) => response.json()),
    { mode: "supabase", signedIn: false, canRead: false });
  const login = await fetch(base + "/api/session", {
    method: "POST", headers, body: JSON.stringify({ email: "test@example.invalid", password: "fixture-password" })
  });
  assert.equal(login.status, 200);
  assert.deepEqual(await login.json(), { signedIn: true });
  const cookie = login.headers.get("set-cookie");
  assert.match(cookie, /HttpOnly; SameSite=Lax/);
  headers.Cookie = cookie.split(";")[0];
  const allowed = await fetch(base + "/api/cues?room=coding-demo&since=0", { headers }).then((response) => response.json());
  assert.equal(allowed.cues[0].id, "database-note");
  assert.equal(allowed.cues[0].createdAt, note.created_at);
  assert.equal((await fetch(base + "/api/cues?room=outside-room", { headers })).status, 403);
  const guide = await fetch(base + "/api/guide", {
    method: "POST", headers, body: JSON.stringify({ room: "coding-demo", question: "Guide me" })
  }).then((response) => response.json());
  assert.equal(guide.steps[0].cueId, "database-note");
  assert.equal((await fetch(base + "/api/cues", { method: "POST", headers })).status, 403);
  const logout = await fetch(base + "/api/session", { method: "DELETE", headers });
  assert.match(logout.headers.get("set-cookie"), /Max-Age=0/);
});

test("a room lecturer can publish and update a cue that the student then reads", async (t) => {
  const room = "coding-demo";
  const cueId = "18fc0c7b-a3d4-4c80-a9d3-464757e2bcb0";
  let stored;
  const teacherToken = "synthetic.teacher.token";
  const studentToken = "synthetic.student.token";
  const server = createBeaconServer(readAIConfig(syntheticSettings), {
    supabaseRequest: async (url, { headers, method = "GET", body }) => {
      const role = headers.Authorization === "Bearer " + teacherToken ? "lecturer" : "student";
      if (url.pathname === "/auth/v1/user") return Response.json({ id: role + "-fixture" });
      if (url.pathname === "/rest/v1/room_members") {
        return Response.json(url.searchParams.get("room_id") === "eq.coding-demo" ? [{ role }] : []);
      }
      assert.equal(url.pathname, "/rest/v1/cues");
      if (method === "GET") {
        assert.equal(url.searchParams.get("room_id"), "eq." + room);
        return Response.json(stored ? [stored] : []);
      }
      assert.equal(role, "lecturer");
      assert.equal(headers.Prefer, "return=representation");
      if (method === "DELETE") {
        assert.equal(url.searchParams.get("id"), "eq." + cueId);
        assert.equal(url.searchParams.get("room_id"), "eq." + room);
        const snapshot = stored;
        stored = undefined;
        return Response.json(snapshot ? [snapshot] : []);
      }
      if (method === "PATCH") {
        assert.equal(url.searchParams.get("id"), "eq." + cueId);
        assert.equal(url.searchParams.get("room_id"), "eq." + room);
        const changes = JSON.parse(body);
        assert.equal(Object.hasOwn(changes, "room_id"), false);
        if (!stored) return Response.json([]);
        Object.assign(stored, changes);
      } else {
        assert.equal(method, "POST");
        stored = { ...JSON.parse(body), created_at: "2026-12-12T12:00:00Z" };
      }
      return Response.json([stored], { status: method === "POST" ? 201 : 200 });
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.shutdown());
  const base = "http://127.0.0.1:" + server.address().port;
  const headers = (token) => ({ "Content-Type": "application/json", Cookie: "beacon_session=" + token });
  const teacher = await fetch(base + "/api/session?room=" + room, { headers: headers(teacherToken) }).then((r) => r.json());
  assert.equal(teacher.role, "lecturer");
  const reference = { targetId: "code-line-8", label: "Line 8", kind: "code", excerpt: "return results;" };
  const publish = (token, text, targetRoom = room) => fetch(base + "/api/cues", {
    method: "PUT", headers: headers(token),
    body: JSON.stringify({ room: targetRoom, id: cueId, reference, text })
  });
  assert.equal((await publish(studentToken, "unauthorised")).status, 403);
  assert.equal((await publish(teacherToken, "wrong classroom", "other-room")).status, 403);
  const saved = await publish(teacherToken, "First explanation");
  assert.equal(saved.status, 200);
  assert.equal((await saved.json()).cue.id, cueId);
  const studentFeed = (since = "") => fetch(base + "/api/cues?room=" + room + "&since=" + since,
    { headers: headers(studentToken) }).then((r) => r.json());
  const first = await studentFeed();
  assert.equal(first.cues[0].text, "First explanation");
  assert.equal((await studentFeed(first.revision)).reset, false);
  assert.equal((await publish(teacherToken, "Revised explanation")).status, 200);
  assert.deepEqual((await studentFeed(first.revision)).cues.map(({ id, text }) => ({ id, text })),
    [{ id: cueId, text: "Revised explanation" }]);
  const remove = (token) => fetch(base + "/api/cues", {
    method: "DELETE", headers: headers(token), body: JSON.stringify({ room, id: cueId })
  });
  assert.equal((await remove(studentToken)).status, 403);
  assert.deepEqual(await remove(teacherToken).then((r) => r.json()), { removed: true });
  assert.deepEqual((await studentFeed()).cues, []);
});
