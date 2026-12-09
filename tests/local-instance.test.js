const assert = require("node:assert/strict");
const { test } = require("node:test");

test("an earlier local link keeps the room and view when Beacon moves", async () => {
  const { resolveLocalRedirect } = await import("../public/local-instance.mjs");
  const config = { origin: "http://127.0.0.1:7010", legacyPorts: [7008, 7009] };
  assert.equal(
    resolveLocalRedirect("http://localhost:7008/?view=lecturer&room=demo#main", config),
    "http://127.0.0.1:7010/?view=lecturer&room=demo#main"
  );
  assert.equal(
    resolveLocalRedirect("http://127.0.0.1:7009/present.html?room=demo", config),
    "http://127.0.0.1:7010/present.html?room=demo"
  );
  assert.equal(resolveLocalRedirect("http://127.0.0.1:7010/", config), null);
  assert.equal(resolveLocalRedirect("http://127.0.0.1:3000/", config), null);
  assert.equal(resolveLocalRedirect("https://beacon.example:7008/", config), null);
  assert.equal(resolveLocalRedirect("http://localhost:7008/", { ...config, origin: "https://beacon.example" }), null);
});
