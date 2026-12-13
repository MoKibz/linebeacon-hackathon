const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { test } = require("node:test");
const path = require("node:path");

const demo = {
  BEACON_ACCESS_MODE: "supabase",
  SUPABASE_URL: "https://example.invalid",
  SUPABASE_PUBLISHABLE_KEY: "sb_publishable_fixture"
};

async function launch(t, settings = {}) {
  const script = [
    'const http = require("node:http")',
    'const health = require("./api/health")',
    'const session = require("./api/session")',
    'const cues = require("./api/cues")',
    'const server = http.createServer((req, res) => {',
    '  if (req.url.startsWith("/api/session")) return session(req, res)',
    '  if (req.url.startsWith("/api/cues")) return cues(req, res)',
    '  return health(req, res)',
    '})',
    'server.listen(0, "127.0.0.1", () => console.log("ready on port " + server.address().port))'
  ].join("\n");
  const child = spawn(process.execPath, ["--no-experimental-require-module", "-e", script], {
    cwd: path.join(__dirname, ".."),
    env: { PORT: "0", SystemRoot: process.env.SystemRoot, ...settings },
    windowsHide: true,
    stdio: ["ignore", "pipe", "ignore"]
  });
  t.after(() => child.kill());
  const [data] = await once(child.stdout, "data", { signal: AbortSignal.timeout(5000) });
  const port = data.toString().match(/ready on port (\d+)/)?.[1];
  assert(port);
  return "http://127.0.0.1:" + port;
}

test("a missing Vercel configuration returns setup information and keeps classroom endpoints closed", async (t) => {
  const base = await launch(t);
  const session = await fetch(base + "/api/session");
  assert.equal(session.status, 503);
  assert.equal((await session.json()).status, "setup_required");
  const health = await fetch(base + "/healthz");
  assert.equal(health.status, 503);
  assert.deepEqual(await health.json(), {
    status: "setup_required", settings: ["BEACON_ACCESS_MODE", "SUPABASE_URL", "SUPABASE_PUBLISHABLE_KEY"]
  });
  assert.equal((await fetch(base + "/api/cues?room=coding-demo")).status, 503);
});

test("an invalid hosted setting is identified without exposing its value", async (t) => {
  const base = await launch(t, { ...demo, SUPABASE_PUBLISHABLE_KEY: "synthetic-private-value" });
  const health = await fetch(base + "/healthz");
  assert.equal(health.status, 503);
  assert.deepEqual(await health.json(), { status: "setup_required", settings: ["SUPABASE_PUBLISHABLE_KEY"] });
});

test("valid hosted settings serve the Supabase sign-in flow", async (t) => {
  const base = await launch(t, demo);
  const health = await fetch(base + "/healthz");
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { status: "ok" });
  assert.deepEqual(await fetch(base + "/api/session").then((response) => response.json()),
    { mode: "supabase", signedIn: false, canRead: false });
});

test("an invalid optional Gemini configuration leaves the hosted classroom available", async (t) => {
  const base = await launch(t, { ...demo, BEACON_AI_ENABLED: "true", BEACON_GEMINI_MODEL: "unrecognised-model" });
  const health = await fetch(base + "/healthz");
  assert.equal(health.status, 200);
  assert.deepEqual(await fetch(base + "/api/session").then((response) => response.json()),
    { mode: "supabase", signedIn: false, canRead: false });
});
