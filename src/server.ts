import { createServer } from "node:http";

async function startClassroom() {
  const settings = [];
  if (process.env.BEACON_ACCESS_MODE?.trim() !== "supabase") settings.push("BEACON_ACCESS_MODE");
  if (!process.env.SUPABASE_URL?.trim()) settings.push("SUPABASE_URL");
  if (!process.env.SUPABASE_PUBLISHABLE_KEY?.trim()) settings.push("SUPABASE_PUBLISHABLE_KEY");
  if (settings.length) return { settings };

  try {
    const [{ default: beacon }, { default: aiConfiguration }] = await Promise.all([
      import("../server.js"), import("../services/ai/config.js")
    ]);
    const config = aiConfiguration.readAIConfig({
      ...process.env,
      NODE_ENV: "production",
      BEACON_AI_ENABLED: "false"
    });
    return { application: beacon.createBeaconServer(config) };
  } catch (error) {
    const setting = error instanceof Error && error.message.match(/^Invalid AI configuration: ([A-Z0-9_]+)$/)?.[1];
    if (setting) return { settings: [setting] };
    const code = error instanceof Error && "code" in error && typeof error.code === "string" &&
      /^[A-Z0-9_]{1,60}$/.test(error.code) ? error.code : "STARTUP_FAILED";
    console.error("LineBeacon startup failed (" + code + ").");
    return { unavailable: true };
  }
}

const port = Number(process.env.PORT ?? 3000);
if (!Number.isInteger(port) || port < 0 || port > 65535) {
  throw new Error("Invalid server configuration: PORT");
}
const classroom = startClassroom();
const server = createServer(async (request, response) => {
  const state = await classroom;
  if (state.application) {
    state.application.emit("request", request, response);
    return;
  }
  const unavailable = !state.settings;
  const message = unavailable ? "LineBeacon is temporarily unavailable." :
    "The LineBeacon classroom needs its Vercel environment settings.";
  const json = request.url?.split("?", 1)[0] !== "/";
  response.writeHead(503, {
    "Cache-Control": "no-store",
    "Content-Type": json ? "application/json; charset=utf-8" : "text/html; charset=utf-8",
    "X-Content-Type-Options": "nosniff"
  });
  response.end(json ? JSON.stringify({
    status: unavailable ? "unavailable" : "setup_required",
    ...(state.settings && { settings: state.settings })
  }) : "<!doctype html><html lang=\"en\"><meta charset=\"utf-8\"><title>LineBeacon</title>" +
    "<main><h1>" + message + "</h1>" + (state.settings ?
      "<p>Set these for the deployment and redeploy.</p><ul><li>" + state.settings.join("</li><li>") + "</li></ul>" :
      "<p>Check the Vercel runtime logs for the startup error category.</p>") + "</main></html>");
});
async function shutdown() {
  server.close();
  (await classroom).application?.shutdown();
}
process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
server.listen(port, () => {
  const address = server.address();
  if (address && typeof address === "object") {
    console.log("LineBeacon classroom preview is ready on port " + address.port);
  }
});
