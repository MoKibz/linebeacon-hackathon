const assert = require("node:assert/strict");
const { test } = require("node:test");

test("Gemini receives published cue text and can choose only those cue IDs", async () => {
  const { planGeminiGuide } = require("../gemini-guide");
  const cue = {
    id: "tower",
    reference: { label: "Plan · East Tower", excerpt: "Tower entrance", snapshot: "data:image/jpg;base64,example" },
    text: "The tower protects the entrance.",
    notes: "The stair leads to a lookout."
  };
  const steps = await planGeminiGuide("How was this entrance protected?", [cue], "test-placeholder", async (url, options) => {
    assert.match(url, /^https:\/\/generativelanguage.googleapis.com\/v1beta\/models\//);
    const payload = JSON.parse(options.body);
    const prompt = payload.contents[0].parts[0].text;
    assert.match(prompt, /The stair leads to a lookout/);
    assert.doesNotMatch(prompt, /data:image/);
    return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify({ steps: [
      { cueId: "unknown", explanation: "Do not navigate here." },
      { cueId: "tower", explanation: "Look at the tower entrance." },
      { cueId: "tower", explanation: "Skip duplicates." }
    ] }) }] } }] });
  });
  assert.deepEqual(steps, [{ cueId: "tower", explanation: "Look at the tower entrance." }]);
});

test("asking for a numbered line anchors Gemini to its measured text position", async () => {
  const { planGeminiGuide } = require("../gemini-guide");
  const scene = {
    kind: "slide", label: "Search.java", sourceId: "java", pageIndex: 0,
    image: "data:image/jpeg;base64,/9j/2Q==",
    guideAnchors: [
      { text: "6 for (String item : items)", x: 0.38, y: 0.54 },
      { text: "7 return results.subList(0, results.size() - 1);", x: 0.41, y: 0.59 },
      { text: "8 }", x: 0.19, y: 0.63 }
    ]
  };
  const steps = await planGeminiGuide("Point to line 7 and explain the bug", [], "test-placeholder", async (url, options) => {
    const request = JSON.parse(options.body);
    assert.equal(request.contents[0].parts.length, 1);
    assert.match(request.contents[0].parts[0].text, /results\.subList/);
    const choices = request.generationConfig.responseJsonSchema.properties.steps.items.properties.cueId;
    assert.deepEqual(choices.enum, ["@line:1"]);
    return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify({ steps: [
      { cueId: "@line:1", explanation: "The end index is exclusive, so subtracting one drops the last match." }
    ] }) }] } }] });
  }, scene);
  assert.deepEqual(steps[0].target, { sourceId: "java", pageIndex: 0, x: 0.41, y: 0.59 });
});

test("Gemini retries an unavailable model and reports rejected credentials without provider details", async () => {
  const { planGeminiGuide } = require("../gemini-guide");
  const cues = [{ id: "tower", text: "The tower protects the entrance.", reference: { label: "Tower", excerpt: "Entrance" } }];
  const models = [];
  await planGeminiGuide("What is the tower for?", cues, "test-placeholder", async (url) => {
    models.push(new URL(url).pathname);
    if (models.length === 1) return new Response(null, { status: 503 });
    return Response.json({ candidates: [{ content: { parts: [{ text: '{"steps":[]}' }] } }] });
  });
  assert.equal(models.length, 2);
  assert.notEqual(models[0], models[1]);

  let count = 0;
  await assert.rejects(planGeminiGuide("What is the tower for?", cues, "test-placeholder", async () => {
    count++;
    return Response.json({ error: { message: "private provider details", details: [{ reason: "API_KEY_INVALID" }] } }, { status: 400 });
  }), { code: "gemini_credentials", message: "Google rejected the Gemini credential configured for this server." });
  assert.equal(count, 1);
});

test("Gemini can point at the shared slide without any existing cue notes", async () => {
  const { planGeminiGuide } = require("../gemini-guide");
  const scene = { kind: "slide", label: "Courtyard", sourceId: "castle", pageIndex: 0, image: "data:image/jpeg;base64,/9j/2Q==" };
  const steps = await planGeminiGuide("Where is the east tower?", [], "test-placeholder", async (url, options) => {
    const parts = JSON.parse(options.body).contents[0].parts;
    assert.deepEqual(parts[1]?.inlineData, { mimeType: "image/jpeg", data: "/9j/2Q==" });
    return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify({ steps: [
      { cueId: "@slide", explanation: "This is the east tower by the entrance.", box: [300, 700, 500, 900] },
      { cueId: "@slide", explanation: "Impossible coordinates.", box: [900, 0, 300, 1500] }
    ] }) }] } }] });
  }, scene);
  assert.deepEqual(steps, [{
    cueId: "@slide",
    explanation: "This is the east tower by the entrance.",
    target: { sourceId: "castle", pageIndex: 0, x: 0.8, y: 0.4 }
  }]);
});
