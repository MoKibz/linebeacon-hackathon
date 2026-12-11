const assert = require("node:assert/strict");
const { test } = require("node:test");
const { setupStudentGuide } = require("../public/student-guide.mjs");

function setup(t, receive, callbacks = {}) {
  const elements = new Map();
  const makeElement = () => ({
    hidden: true, textContent: "", style: {}, listeners: new Map(),
    addEventListener(type, handle) { this.listeners.set(type, handle); },
    contains() { return false; }
  });
  const node = (selector) => {
    if (!elements.has(selector)) elements.set(selector, makeElement());
    return elements.get(selector);
  };
  const input = makeElement();
  t.mock.method(globalThis, "fetch", (url, options) => options.method === "POST"
    ? receive(options)
    : Promise.resolve(Response.json({ state: "ready", external: true, images: false })));
  for (const [name, value] of Object.entries({
    window: { addEventListener() {} }, document: { querySelector: node, activeElement: input }
  })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => original ? Object.defineProperty(globalThis, name, original) : delete globalThis[name]);
  }
  const guide = setupStudentGuide({
    roomId: "coding-demo", getCue: () => undefined, getContext: () => ({}), pointToTarget: () => true,
    goToCue: async () => assert.fail("unexpected cue lookup"), onLocal: () => false, ...callbacks
  });
  t.after(guide.stop);
  return { guide, node, input };
}

test("an AI response renders as text without moving focus", async (t) => {
  const targets = [];
  const explanation = "<strong>Lesson interpretation</strong>";
  const { guide, node, input } = setup(t, async () => Response.json({
    route: "ai", steps: [{ cueId: "@code:8", target: { targetId: "code-line-8" }, explanation }]
  }), { pointToTarget: (target) => { targets.push(target); return true; } });
  await guide.start("Explain why line 8 is incorrect");
  assert.equal(document.activeElement, input);
  assert.equal(node("#guide-narration").textContent, explanation);
  assert.match(node("#guide-caption").textContent, /^AI explanation/);
  assert.deepEqual(targets.at(-1), { targetId: "code-line-8" });
});

test("stopping a guide aborts its fetch and ignores a late explanation", async (t) => {
  let signal;
  let deliver;
  const { guide, node } = setup(t, (options) => {
    signal = options.signal;
    return new Promise((resolve) => { deliver = resolve; });
  });
  const inProgress = guide.start("Explain why line 8 is incorrect");
  assert.equal(node("#beacon-ai-status").textContent, "Preparing explanation");
  node("#guide-stop").listeners.get("click")();
  assert.equal(signal.aborted, true);
  deliver(Response.json({ route: "ai", steps: [{ cueId: "@code:8", explanation: "Late explanation" }] }));
  await inProgress;
  assert.equal(node("#beacon-guide").hidden, true);
  assert.equal(node("#guide-narration").textContent, "");
});
