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
  const child = spawn(process.execPath, [path.join(__dirname, "..", "src", "server.ts")], {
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

test("a missing Vercel configuration gives a setup page and keeps classroom endpoints closed", async (t) => {
  const base = await launch(t);
  const home = await fetch(base + "/");
  assert.equal(home.status, 503);
  assert.match(await home.text(), /needs its Vercel environment settings/);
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
