const { loadEnvFile } = require("node:process");
const { readAIConfig } = require("../services/ai/config");
const { createAIService } = require("../services/ai");

async function main() {
  if (!process.argv.includes("--confirm")) {
    console.log("Live Gemini smoke test skipped. Pass --confirm to send one synthetic question to Google.");
    return;
  }
  try {
    loadEnvFile(".env");
  } catch (error) {
    if (error.code !== "ENOENT") throw new Error("Could not load local configuration.");
  }
  const config = readAIConfig({ ...process.env, BEACON_AI_MAX_RETRIES: "0" });
  if (!config.gemini.credential || !config.enabled || !config.externalAllowed || !config.approvedRooms.has("coding-demo")) {
    throw new Error("Enable external AI for the synthetic coding-demo room and configure a Gemini credential first.");
  }
  const ai = createAIService(config);
  const result = await ai.guide("Explain why line 8 is incorrect", {
    room: "coding-demo", scope: "synthetic", revision: 1, scene: null, cues: [],
    access: { user: "synthetic", role: "student", external: true }, isCurrent: () => true
  });
  const latest = ai.usage().recent.at(-1);
  if (result.steps?.[0]?.target?.targetId !== "code-line-8") {
    throw new Error("Gemini smoke test did not return a valid reference (" + latest.outcome + ").");
  }
  console.log("Gemini smoke test passed for " + latest.model + ". Provider requests: " + latest.providerRequests + ".");
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
