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

test("homepage visits leave classroom invitations and direct sign-in entry points intact", async () => {
  const { isHomepage } = await import("../public/local-instance.mjs");
  const page = (route) => new URL(route, "https://linebeacon.example");
  assert.equal(isHomepage(page("/")), true);
  assert.equal(isHomepage(page("/?utm_source=bookmark")), true);
  assert.equal(isHomepage(page("/?entry=classroom")), false);
  assert.equal(isHomepage(page("/?entry=signin")), false);
  assert.equal(isHomepage(page("/?room=lab-101")), false);
  assert.equal(isHomepage(page("/?view=student&room=lab-101")), false);
});
