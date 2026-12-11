const { readAIConfig } = require("./services/ai/config");
const { createGemini } = require("./services/ai/providers/gemini");
const { selectContext, validateGuide } = require("./services/ai/context");

class GeminiGuideError extends Error {
  constructor(code) {
    super(code === "credentials" ? "Google rejected the Gemini credential configured for this server." :
      "Gemini could not prepare the lesson guide.");
    this.code = "gemini_" + code;
  }
}

// Compatibility for callers that already supply their own authorised cue set and credential.
// HTTP requests go through createAIService for policy, accounting, caching, and retries.
async function planGeminiGuide(question, cues, credential, request = fetch, scene = null) {
  const config = readAIConfig({ BEACON_GEMINI_API_KEY: credential, BEACON_AI_ALLOW_IMAGES: "true" });
  const provider = createGemini(config.gemini, request);
  if (!provider.configured) throw new GeminiGuideError("unconfigured");
  const { lessonIntent } = await import("./public/lesson-intent.mjs");
  const context = await selectContext({ question, intent: lessonIntent(question), cues, scene, config });
  if (!context) return [];
  try {
    const result = await provider.generate(provider.model, context.payload, AbortSignal.timeout(config.timeout));
    return validateGuide(result.answer, context);
  } catch (error) {
    throw new GeminiGuideError(error.code || (error.name === "TimeoutError" ? "timeout" : "request"));
  }
}

module.exports = { GeminiGuideError, planGeminiGuide };
