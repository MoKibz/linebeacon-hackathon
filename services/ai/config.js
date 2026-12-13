const { readGeminiConfig } = require("./providers/gemini");

const roomPattern = /^[\p{L}\p{N}_. -]{1,80}$/u;

function readAIConfig(env) {
  const invalid = (name) => { throw new Error(`Invalid AI configuration: ${name}`); };
  const option = (name, fallback, allowed) => {
    const value = env[name]?.trim() || fallback;
    return allowed.includes(value) ? value : invalid(name);
  };
  const flag = (name, fallback = false) =>
    option(name, String(fallback), ["true", "false"]) === "true";
  const number = (name, fallback, min, max, integer = true) => {
    const raw = env[name]?.trim();
    const value = raw ? Number(raw) : fallback;
    if ((raw && !/^\d+(?:\.\d+)?$/.test(raw)) || !Number.isFinite(value) ||
        (integer && !Number.isSafeInteger(value)) || value < min || value > max) invalid(name);
    return value;
  };
  const mode = option("BEACON_ACCESS_MODE", "demo", ["demo", "gateway", "supabase"]);
  const gateway = mode === "gateway";
  const gatewayToken = env.BEACON_GATEWAY_TOKEN?.trim();
  if (gateway && !/^[A-Za-z0-9_-]{32,256}$/.test(gatewayToken || "")) invalid("BEACON_GATEWAY_TOKEN");
  let supabase;
  if (mode === "supabase") {
    const url = URL.parse(env.SUPABASE_URL?.trim() || "");
    if (!url || url.protocol !== "https:" || url.href !== url.origin + "/") invalid("SUPABASE_URL");
    const publishableKey = env.SUPABASE_PUBLISHABLE_KEY?.trim();
    if (!/^sb_publishable_[A-Za-z0-9_-]+$/.test(publishableKey || "")) invalid("SUPABASE_PUBLISHABLE_KEY");
    const geminiQuotaSecret = env.BEACON_GEMINI_QUOTA_SECRET?.trim();
    if (geminiQuotaSecret && !/^[0-9a-f]{64}$/.test(geminiQuotaSecret)) invalid("BEACON_GEMINI_QUOTA_SECRET");
    supabase = { origin: url.origin, publishableKey, secureCookie: env.NODE_ENV === "production", geminiQuotaSecret };
  }
  const tenant = env.BEACON_TENANT_ID?.trim() || "local";
  if (!/^[a-z0-9_-]{1,80}$/i.test(tenant)) invalid("BEACON_TENANT_ID");
  const approvedRooms = new Set((env.BEACON_AI_ALLOWED_ROOMS || "").split(",").map((room) => room.trim()).filter(Boolean));
  if ([...approvedRooms].some((room) => !roomPattern.test(room))) invalid("BEACON_AI_ALLOWED_ROOMS");
  const production = env.NODE_ENV === "production";
  const localAI = !production && ["127.0.0.1", "::1", "localhost"].includes(env.BEACON_HOST);
  return {
    gateway, gatewayToken, supabase, tenant, localAI, approvedRooms,
    enabled: flag("BEACON_AI_ENABLED", true),
    externalAllowed: flag("BEACON_AI_EXTERNAL_ALLOWED"),
    imagesAllowed: flag("BEACON_AI_ALLOW_IMAGES"),
    provider: option("BEACON_AI_PROVIDER", "gemini", ["gemini", "local"]),
    maxInput: number("BEACON_AI_MAX_INPUT_TOKENS", 3000, 1000, 10000),
    maxOutput: number("BEACON_AI_MAX_OUTPUT_TOKENS", 600, 150, 1000),
    maxQuestion: number("BEACON_AI_MAX_QUESTION_CHARS", 500, 50, 1000),
    maxImageBytes: number("BEACON_AI_MAX_IMAGE_BYTES", 480_000, 1, 1_000_000),
    timeout: number("BEACON_AI_REQUEST_TIMEOUT_MS", 15000, 100, 60000),
    retries: number("BEACON_AI_MAX_RETRIES", 1, 0, 3),
    concurrency: number("BEACON_AI_MAX_CONCURRENT_REQUESTS", 5, 1, 50),
    queue: number("BEACON_AI_MAX_QUEUE", 8, 0, 100),
    cacheTtl: 1000 * number("BEACON_AI_CACHE_TTL_SECONDS", 1800, 0, 86400),
    cacheEntries: number("BEACON_AI_CACHE_MAX_ENTRIES", 512, 0, 10000),
    userRate: number("BEACON_AI_RATE_LIMIT_PER_MINUTE", 10, 1, 120),
    roomRate: number("BEACON_AI_ROOM_RATE_LIMIT_PER_MINUTE", 60, 1, 1000),
    globalRate: number("BEACON_AI_GLOBAL_RATE_LIMIT_PER_MINUTE", 120, 1, 5000),
    dailyBudget: number("BEACON_AI_DAILY_BUDGET_USD", 5, 0, 10000, false),
    monthlyBudget: number("BEACON_AI_MONTHLY_BUDGET_USD", 100, 0, 100000, false),
    gemini: readGeminiConfig(env, invalid)
  };
}

module.exports = { readAIConfig, roomPattern };
