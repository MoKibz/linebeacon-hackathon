const assert = require("node:assert/strict");
const { once } = require("node:events");
const { createHash, createHmac } = require("node:crypto");
const { test } = require("node:test");
const { createBeaconServer } = require("../server");
const { readAIConfig } = require("../services/ai/config");
const { createAIService } = require("../services/ai");

const quotaSecret = "a".repeat(64);

test("hosted Gemini stays off without a reservation secret", () => {
  const config = readAIConfig({
    BEACON_ACCESS_MODE: "supabase", SUPABASE_URL: "https://fixture.invalid", SUPABASE_PUBLISHABLE_KEY: "sb_publishable_fixture",
    BEACON_GEMINI_API_KEY: "synthetic-placeholder", BEACON_AI_ENABLED: "true", BEACON_AI_EXTERNAL_ALLOWED: "true",
    BEACON_AI_ALLOWED_ROOMS: "coding-demo"
  });
  const service = createAIService(config, { request: () => assert.fail("Gemini should stay disabled") });
  assert.deepEqual(service.status("coding-demo", { external: true }), { state: "local", external: false, images: false });
  service.close();
});

test("hosted Gemini requires membership, room approval, student opt-in, and an attempt reservation", async (t) => {
  const room = "pilot-room";
  const slide = { kind: "slide", sourceId: "2e5bafb3-f6dc-4984-8781-6d47bb1f18a1", pageIndex: 1, pageCount: 3,
    revision: "fixture-revision", label: "Slide 2", text: "Binary search checks the middle of a sorted range." };
  const cue = { id: "test-note", text: "The median reduces the influence of outliers.", notes: "Sort the values and choose the middle one.",
    reference: { kind: "table", targetId: "median", label: "Median", excerpt: "Find the median." }, live: false };
  let memberApproved = true;
  let roomApproved = true;
  let slotAvailable = true;
  let quotaMigrationApplied = true;
  let reservationAllowed = true;
  let reservations = 0;
  let received = 0;
  const server = createBeaconServer(readAIConfig({
    BEACON_ACCESS_MODE: "supabase", SUPABASE_URL: "https://fixture.invalid", SUPABASE_PUBLISHABLE_KEY: "sb_publishable_fixture",
    BEACON_GEMINI_API_KEY: "synthetic-placeholder", BEACON_AI_ENABLED: "true", BEACON_AI_EXTERNAL_ALLOWED: "true",
    BEACON_AI_ALLOWED_ROOMS: room, BEACON_AI_MAX_RETRIES: "0", BEACON_GEMINI_QUOTA_SECRET: quotaSecret
  }), {
    supabaseRequest: async (url, { method, body, headers }) => {
      assert.equal(headers["x-linebeacon-gemini-quota"], undefined);
      switch (url.pathname) {
        case "/auth/v1/user": return Response.json({ id: "student-fixture" });
        case "/rest/v1/room_members": return Response.json(url.searchParams.get("room_id") === "eq." + room ?
          [{ role: "student", external_ai_allowed: memberApproved }] : []);
        case "/rest/v1/rooms": return Response.json([{ external_ai_allowed: roomApproved }]);
        case "/rest/v1/cues": return Response.json([cue]);
        default:
          assert.equal(headers.Authorization, "Bearer fixture.student.token");
          assert.equal(method, "POST");
          const params = JSON.parse(body);
          assert.equal(params.p_room, room);
          if (url.pathname.endsWith("/read_classroom_guide_slide")) {
            assert.deepEqual(params, { p_room: room });
            return Response.json(slide);
          }
          assert.equal(url.pathname, "/rest/v1/rpc/reserve_classroom_gemini");
          assert.ok(Number.isInteger(params.p_estimated_nanos) && params.p_estimated_nanos > 0);
          assert.match(params.p_nonce, /^[0-9a-f-]{36}$/);
          assert.ok(Math.abs(Date.now() / 1000 - params.p_issued_at) < 15);
          const proof = ["linebeacon-gemini-v2", room, "student-fixture", params.p_estimated_nanos, params.p_nonce, params.p_issued_at].join("|");
          const fingerprint = createHash("sha256").update(quotaSecret).digest();
          assert.equal(params.p_signature, createHmac("sha256", fingerprint).update(proof).digest("hex"));
          reservations++;
          if (!reservationAllowed) return Response.json({ message: "Synthetic backend detail" }, { status: 403 });
          return quotaMigrationApplied ? Response.json(slotAvailable) : Response.json({ code: "PGRST202" }, { status: 404 });
      }
    },
    request: async (url, { body, headers }) => {
      assert.match(url, /^https:\/\/generativelanguage\.googleapis\.com\/v1beta\/models\//);
      assert.equal(headers["x-linebeacon-gemini-quota"], undefined);
      const prompt = JSON.parse(body);
      const [part] = prompt.contents[0].parts;
      assert.equal(prompt.contents[0].parts.length, 1);
      const { sources } = JSON.parse(part.text);
      assert.match(sources[0].passage, received++ ? /median/i : /Binary search/);
      return Response.json({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify({
        steps: [{ cueId: sources[0].cueId, explanation: "A grounded explanation." }]
      }) }] } }] });
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.shutdown());
  const base = "http://127.0.0.1:" + server.address().port + "/api/guide";
  const headers = { "Content-Type": "application/json", Cookie: "beacon_session=fixture.student.token" };
  const current = { sourceId: slide.sourceId, pageIndex: slide.pageIndex };
  const guide = async (fields, authorised = true) => {
    const response = await fetch(base, {
      method: "POST", headers: authorised ? headers : { "Content-Type": "application/json" },
      body: JSON.stringify({ room, question: "Explain this slide", active: current, includePresentation: true, ...fields })
    });
    return { status: response.status, ...(await response.json()) };
  };

  assert.equal((await guide({ allowExternalAI: true }, false)).status, 401);
  assert.equal((await guide({ room: "outside", allowExternalAI: true })).status, 403);
  assert.equal((await guide({ allowExternalAI: "true" })).status, 400);
  assert.equal((await guide({ allowExternalAI: true, p_estimated_nanos: 0 })).status, 400);
  assert.equal((await guide({})).route, "local");
  assert.equal((await guide({ question: "Open this slide", allowExternalAI: true })).route, "local");
  memberApproved = false;
  assert.equal((await guide({ allowExternalAI: true })).route, "local");
  memberApproved = true;
  roomApproved = false;
  assert.equal((await guide({ allowExternalAI: true })).route, "local");
  roomApproved = true;
  assert.equal(reservations, 0);
  assert.equal(received, 0);

  const status = await fetch(base + "?room=" + room, { headers }).then((response) => response.json());
  assert.deepEqual(status, { state: "ready", external: true, images: false });
  slotAvailable = false;
  assert.match((await guide({ allowExternalAI: true })).message, /request limit/);
  slotAvailable = true;
  quotaMigrationApplied = false;
  assert.match((await guide({ allowExternalAI: true })).message, /signed Gemini reservations migration in Supabase/);
  quotaMigrationApplied = true;
  reservationAllowed = false;
  const denied = await guide({ allowExternalAI: true });
  assert.match(denied.message, /reservation secret fingerprint/);
  assert.doesNotMatch(denied.message, /Synthetic backend detail/);
  reservationAllowed = true;
  assert.equal(received, 0);

  const answer = await guide({ allowExternalAI: true });
  assert.equal(answer.route, "ai");
  assert.deepEqual(answer.steps[0].target, current);
  assert.equal((await guide({ allowExternalAI: true })).route, "ai");
  assert.equal(reservations, 4);
  assert.equal(received, 1);

  const notes = await guide({ question: "Explain how the median reduces outliers", allowExternalAI: true,
    active: null, includePresentation: false });
  assert.equal(notes.steps[0].cueId, cue.id);
  assert.equal(received, 2);
});
