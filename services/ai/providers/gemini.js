const { AIError } = require("../errors");

const DEFAULT_MODEL = "gemini-3.5-flash-lite";
const PRICES_VERIFIED = "2026-12-11";
// USD per million tokens. Flash uses the published post-2026 rate for a conservative estimate.
const STANDARD_RATES = {
  "gemini-3.1-flash-lite": [0.25, 1.5],
  "gemini-3.5-flash-lite": [0.30, 2.5],
  "gemini-3.6-flash": [1.50, 7.50]
};

function readGeminiConfig(env, invalid) {
  const model = env.BEACON_GEMINI_MODEL?.trim() || DEFAULT_MODEL;
  const fallback = env.BEACON_GEMINI_FALLBACK_MODEL?.trim() || null;
  const prices = new Map(Object.entries(STANDARD_RATES));
  const pricing = env.BEACON_GEMINI_PRICING_JSON;
  const priceDate = env.BEACON_GEMINI_PRICING_DATE?.trim() || PRICES_VERIFIED;
  const modelName = /^[a-z0-9][a-z0-9.-]{0,79}$/;
  if (pricing) {
    let rates;
    try {
      rates = JSON.parse(pricing);
    } catch {
      invalid("BEACON_GEMINI_PRICING_JSON");
    }
    if (!rates || typeof rates !== "object" || Array.isArray(rates)) invalid("BEACON_GEMINI_PRICING_JSON");
    for (const [name, rate] of Object.entries(rates)) {
      if (!modelName.test(name) || !Array.isArray(rate) || rate.length !== 2 ||
          rate.some((value) => !Number.isFinite(value) || value <= 0 || value > 1000)) {
        invalid("BEACON_GEMINI_PRICING_JSON");
      }
      prices.set(name, rate);
    }
    if (!env.BEACON_GEMINI_PRICING_DATE?.trim()) invalid("BEACON_GEMINI_PRICING_DATE");
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(priceDate) || !Number.isFinite(Date.parse(priceDate)) ||
      new Date(priceDate).toISOString().slice(0, 10) !== priceDate) invalid("BEACON_GEMINI_PRICING_DATE");
  if (!prices.has(model)) invalid("BEACON_GEMINI_MODEL");
  if (fallback && (fallback === model || !prices.has(fallback))) invalid("BEACON_GEMINI_FALLBACK_MODEL");
  return { model, fallback, prices, priceDate, credential: env.BEACON_GEMINI_API_KEY?.trim() || "" };
}

function retryDelay(response, details, now) {
  const header = response.headers.get("retry-after")?.trim() || "";
  const headerMs = /^\d+$/.test(header) ? Number(header) * 1000 :
    Math.max(0, Date.parse(header) - now) || 0;
  const hint = details.find((detail) => detail?.["@type"]?.endsWith?.("google.rpc.RetryInfo"))?.retryDelay;
  const hintMs = typeof hint === "string" && /^\d+(?:\.\d+)?s$/.test(hint) ? parseFloat(hint) * 1000 : 0;
  return Math.max(headerMs, hintMs);
}

async function providerError(response, now) {
  const { error } = await response.json().catch(() => null) || {};
  const details = Array.isArray(error?.details) ? error.details : [];
  const status = response.status;
  if (status === 401 || details.some((detail) => detail?.reason === "API_KEY_INVALID")) {
    return new AIError("credentials");
  }
  if (status === 402) return new AIError("billing");
  if (status === 403) return new AIError("permission");
  if (status === 404) return new AIError("model");
  const retryMs = retryDelay(response, details, now);
  if (status === 429) {
    const quotas = details.flatMap((detail) => Array.isArray(detail?.violations) ? detail.violations : []);
    const daily = quotas.some((quota) => /per.?day|daily|per.?month|monthly/i.test(
      `${quota?.quotaId || ""} ${quota?.quotaMetric || ""} ${quota?.description || ""}`));
    // Ambiguous quota responses without a recovery hint should cool down without an immediate retry.
    if (daily || (!retryMs && !quotas.some((quota) => /per.?minute/i.test(quota?.quotaId || "")))) {
      return new AIError("quota", { retryMs: Math.max(retryMs, daily ? 24 * 60 * 60 * 1000 : 60_000) });
    }
    return new AIError("rate", { retryable: true, retryMs });
  }
  if ([500, 502, 503, 504].includes(status)) {
    return new AIError("upstream", { retryable: true, retryMs, mayBeBilled: true });
  }
  return new AIError("provider_request");
}

function readUsage(raw) {
  const count = (value) => Number.isSafeInteger(value) && value >= 0 ? value : 0;
  if (!raw || !Number.isSafeInteger(raw.promptTokenCount) || raw.promptTokenCount < 0) return null;
  const input = count(raw.promptTokenCount);
  const thinking = count(raw.thoughtsTokenCount);
  const output = Math.max(count(raw.candidatesTokenCount), count(raw.totalTokenCount) - input - thinking);
  return { input, output, thinking };
}

function createGemini(config, request = fetch, now = Date.now) {
  return {
    name: "gemini",
    configured: Boolean(config.credential),
    model: config.model,
    fallback: config.fallback,
    priceDate: config.priceDate,
    cost(model, { input, output, thinking }) {
      const [inputPrice, outputPrice] = config.prices.get(model);
      return Math.ceil(1000 * (inputPrice * input + outputPrice * (output + thinking)));
    },
    async generate(model, payload, signal) {
      let result;
      try {
        const response = await request(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-goog-api-key": config.credential },
          redirect: "error",
          signal,
          body: JSON.stringify({
            ...payload,
            generationConfig: {
              ...payload.generationConfig,
              ...(model === "gemini-3.6-flash" && { thinkingConfig: { thinkingLevel: "LOW" } }),
              ...(model.endsWith("flash-lite") && model.startsWith("gemini-3.") &&
                { thinkingConfig: { thinkingLevel: "MINIMAL" } })
            }
          })
        });
        if (!response.ok) throw await providerError(response, now());
        result = await response.json().catch(() => null);
        signal.throwIfAborted();
      } catch (error) {
        if (signal.aborted) throw signal.reason;
        if (error instanceof AIError) throw error;
        throw new AIError("network", { retryable: true, mayBeBilled: true });
      }
      const usage = readUsage(result?.usageMetadata);
      const candidate = result?.candidates?.[0];
      const failure = (code) => new AIError(code, { usage, mayBeBilled: true });
      if (result?.promptFeedback?.blockReason || (candidate?.finishReason && candidate.finishReason !== "STOP")) {
        throw failure(candidate?.finishReason === "MAX_TOKENS" ? "truncated" : "blocked");
      }
      const parts = candidate?.content?.parts;
      const answer = Array.isArray(parts) && parts.filter((part) => !part?.thought && typeof part?.text === "string")
        .map((part) => part.text).join("");
      if (!answer) throw failure(result ? "empty" : "malformed");
      try {
        return { answer: JSON.parse(answer), usage };
      } catch {
        throw failure("malformed");
      }
    }
  };
}

module.exports = { createGemini, readGeminiConfig };
