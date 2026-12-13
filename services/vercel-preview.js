let classroom;

function configurationIssues(env) {
  const settings = [];
  if (env.BEACON_ACCESS_MODE?.trim() !== "supabase") settings.push("BEACON_ACCESS_MODE");
  if (!env.SUPABASE_URL?.trim()) settings.push("SUPABASE_URL");
  if (!env.SUPABASE_PUBLISHABLE_KEY?.trim()) settings.push("SUPABASE_PUBLISHABLE_KEY");
  return settings;
}

function startClassroom() {
  const settings = configurationIssues(process.env);
  if (settings.length) return { settings };
  try {
    const { createBeaconServer } = require("../server");
    const { readAIConfig } = require("./ai/config");
    const env = { ...process.env, NODE_ENV: "production",
      BEACON_AI_ENABLED: process.env.BEACON_AI_ENABLED?.trim() || "false", BEACON_AI_ALLOW_IMAGES: "false" };
    let config;
    try {
      config = readAIConfig(env);
    } catch (error) {
      const setting = error.message.match(/^Invalid AI configuration: (BEACON_(?:AI|GEMINI)_[A-Z0-9_]+)$/)?.[1];
      if (!setting) throw error;
      console.error("LineBeacon Gemini disabled because of an invalid setting (" + setting + ").");
      for (const name of Object.keys(env)) {
        if (/^BEACON_(?:AI|GEMINI)_/.test(name)) delete env[name];
      }
      config = readAIConfig({ ...env, BEACON_AI_ENABLED: "false" });
    }
    return { application: createBeaconServer(config) };
  } catch (error) {
    const setting = error instanceof Error && error.message.match(/^Invalid AI configuration: ([A-Z0-9_]+)$/)?.[1];
    if (setting) return { settings: [setting] };
    const code = typeof error?.code === "string" && /^[A-Z0-9_]{1,60}$/.test(error.code) ? error.code : "STARTUP_FAILED";
    console.error("LineBeacon startup failed (" + code + ").");
    return { unavailable: code };
  }
}

function endpoint(pathname) {
  return (request, response) => {
    classroom ||= startClassroom();
    if (classroom.application) {
      const queryStart = request.url?.indexOf("?") ?? -1;
      request.url = pathname + (queryStart < 0 ? "" : request.url.slice(queryStart));
      classroom.application.emit("request", request, response);
      return;
    }
    response.writeHead(503, {
      "Cache-Control": "no-store",
      "Content-Type": "application/json; charset=utf-8",
      "X-Content-Type-Options": "nosniff"
    });
    response.end(JSON.stringify(classroom.settings ?
      { status: "setup_required", settings: classroom.settings } :
      { status: "unavailable", code: classroom.unavailable }));
  };
}

module.exports = { endpoint };
