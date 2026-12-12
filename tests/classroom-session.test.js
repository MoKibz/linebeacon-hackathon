const assert = require("node:assert/strict");
const { test } = require("node:test");
const { openClassroomSession } = require("../public/classroom-session.mjs");

function mockPage(t, role) {
  const nodes = new Map();
  const node = (id) => {
    if (!nodes.has(id)) nodes.set(id, { hidden: true, addEventListener() {} });
    return nodes.get(id);
  };
  const redirects = [];
  const page = { querySelector: node, body: { dataset: {} } };
  for (const [name, value] of Object.entries({
    document: page, window: { location: { replace: (url) => redirects.push(url) } }
  })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => previous ? Object.defineProperty(globalThis, name, previous) : delete globalThis[name]);
  }
  t.mock.method(globalThis, "fetch", async () => Response.json({
    mode: "supabase", signedIn: true, canRead: true, role
  }));
  return { node, redirects, page };
}

const teachingUrl = new URL("https://fixture.invalid/?view=lecturer&room=coding-demo");

test("a lecturer can stay in the classroom teaching view", async (t) => {
  const { redirects, page } = mockPage(t, "lecturer");
  assert.equal(await openClassroomSession(teachingUrl), true);
  assert.deepEqual(redirects, []);
  assert.equal(page.body.dataset.classroomRole, "lecturer");
});

test("a student requesting teaching view gets a link to their student room", async (t) => {
  const { node, redirects } = mockPage(t, "student");
  assert.equal(await openClassroomSession(teachingUrl), false);
  assert.deepEqual(redirects, []);
  assert.match(node("#classroom-sign-in-status").textContent, /student access/i);
  assert.equal(node("#classroom-student-link").href, "/?view=student&room=coding-demo");
});
