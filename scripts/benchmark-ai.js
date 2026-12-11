const assert = require("node:assert/strict");
const { performance } = require("node:perf_hooks");
const { setTimeout } = require("node:timers/promises");
const { createAIService } = require("../services/ai");
const { readAIConfig } = require("../services/ai/config");

async function benchmark() {
  const config = readAIConfig({
    BEACON_GEMINI_API_KEY: "mock-only", BEACON_AI_EXTERNAL_ALLOWED: "true",
    BEACON_AI_ALLOWED_ROOMS: "coding-demo", BEACON_AI_MAX_RETRIES: "0"
  });
  let attempts = 0;
  const ai = createAIService(config, { request: async () => {
    attempts++;
    await setTimeout(40);
    return Response.json({
      usageMetadata: { promptTokenCount: 600, candidatesTokenCount: 45, thoughtsTokenCount: 10, totalTokenCount: 655 },
      candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify({
        steps: [{ cueId: "@code:8", explanation: "Subtracting one omits the last result." }]
      }) }] } }]
    });
  } });
  const burst = () => Array.from({ length: 100 }, (_, index) => ({
    room: "coding-demo", scope: "synthetic", revision: 1, materialRevision: 0,
    scene: null, active: null, cues: [], isCurrent: () => true,
    access: { external: true, user: "test-" + index, role: "student" }
  }));
  async function phase(label, question, route, expectedAttempts) {
    const before = attempts;
    const durations = await Promise.all(burst().map(async (lesson) => {
      const start = performance.now();
      assert.equal((await ai.guide(question, lesson)).route, route);
      return performance.now() - start;
    }));
    durations.sort((a, b) => a - b);
    assert.equal(attempts - before, expectedAttempts);
    return { workload: label, requests: durations.length, providerCalls: attempts - before,
      p50Ms: Number(durations[49].toFixed(2)), p95Ms: Number(durations[94].toFixed(2)) };
  }
  const question = "Explain why line 8 is incorrect";
  console.table([
    await phase("local navigation", "Go to line 8", "local", 0),
    await phase("simultaneous explanation", question, "ai", 1),
    await phase("cached explanation", question, "ai", 0)
  ]);
  console.log("Mock provider only. Estimated USD for the single synthetic response:", ai.usage().estimatedDailyUsd);
}

benchmark().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
